package tech.threedvr.companion

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.view.Display
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

class CompanionAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile private var current: CompanionAccessibilityService? = null

        fun snapshot(): Map<String, Any?> = current?.snapshotInternal()
            ?: mapOf("available" to false)

        fun perform(action: Map<String, Any?>): Boolean = current?.performInternal(action) ?: false

        /** Relay ui.perform_known: named actions only, allowlist + denylist. */
        fun performKnown(action: String, label: String?, value: String?): Map<String, Any?> =
            current?.performKnownInternal(action, label, value)
                ?: mapOf("ok" to false, "code" to "accessibility_unavailable")

        /** Relay ui.screenshot: takeScreenshot with password bounds blacked out. */
        fun screenshot(): Map<String, Any?> =
            current?.screenshotInternal()
                ?: mapOf("ok" to false, "code" to "accessibility_unavailable")

        fun foregroundPackage(): String? =
            current?.rootInActiveWindow?.packageName?.toString()

        fun presenceStatus(): Map<String, Any?> = current?.presenceRecorder?.status()
            ?: mapOf("recording" to false, "accessibilityReady" to false)

        fun startPresenceAudio(): Map<String, Any?> = current?.presenceRecorder?.start()
            ?: mapOf("ok" to false, "error" to "Enable 3DVR Companion accessibility first.")

        fun stopPresenceAudio(): Map<String, Any?> = current?.presenceRecorder?.stop()
            ?: mapOf("ok" to true, "recording" to false)
    }

    private var presenceRecorder: CompanionPresenceAudioRecorder? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        current = this
        presenceRecorder = CompanionPresenceAudioRecorder(this)
        CompanionNativeBridgeServer.ensureStarted(this)
    }

    override fun onDestroy() {
        presenceRecorder?.shutdown()
        presenceRecorder = null
        if (current === this) current = null
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Actions are requested on demand through the authenticated local bridge.
        // Do not stream raw accessibility events or screen text off-device.
    }

    override fun onInterrupt() = Unit

    private fun snapshotInternal(): Map<String, Any?> {
        val root = rootInActiveWindow ?: return mapOf("available" to false)
        val rootPackage = root.packageName?.toString()
        if (!CompanionUiPolicy.canObserve(rootPackage)) {
            // Banking/credentials/Settings/installer: no tree leaves the phone.
            return mapOf(
                "available" to false,
                "blocked" to true,
                "code" to "denied_package",
                "packageName" to rootPackage,
            )
        }
        val nodes = mutableListOf<Map<String, Any?>>()
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        while (queue.isNotEmpty() && nodes.size < 200) {
            val node = queue.removeFirst()
            val bounds = Rect().also(node::getBoundsInScreen)
            val sensitive = CompanionUiPolicy.isSensitiveField(
                node.isPassword,
                node.contentDescription?.toString(),
                node.viewIdResourceName,
            )
            nodes += mapOf(
                "index" to nodes.size,
                "packageName" to node.packageName?.toString(),
                "className" to node.className?.toString(),
                "viewId" to node.viewIdResourceName,
                "text" to if (sensitive) "[redacted]"
                    else CompanionUiPolicy.redactText(node.text?.toString()),
                "contentDescription" to if (sensitive) "[redacted]"
                    else CompanionUiPolicy.redactText(node.contentDescription?.toString()),
                "isPassword" to node.isPassword,
                "redacted" to sensitive,
                "clickable" to node.isClickable,
                "longClickable" to node.isLongClickable,
                "editable" to node.isEditable,
                "scrollable" to node.isScrollable,
                "enabled" to node.isEnabled,
                "bounds" to mapOf(
                    "left" to bounds.left,
                    "top" to bounds.top,
                    "right" to bounds.right,
                    "bottom" to bounds.bottom,
                ),
            )
            for (index in 0 until node.childCount) {
                node.getChild(index)?.let(queue::add)
            }
        }
        return mapOf(
            "available" to true,
            "packageName" to root.packageName?.toString(),
            "className" to root.className?.toString(),
            "nodeCount" to nodes.size,
            "nodes" to nodes,
        )
    }

    private fun performInternal(action: Map<String, Any?>): Boolean {
        // Even the loopback bridge never acts on a denied package.
        if (!CompanionUiPolicy.canObserve(foregroundPackage())) return false
        return when ((action["kind"] as? String)?.trim()?.lowercase()) {
            "global" -> performGlobal(action["action"] as? String)
            "click" -> performNodeAction(action, AccessibilityNodeInfo.ACTION_CLICK)
            "long_click", "longclick" -> performNodeAction(action, AccessibilityNodeInfo.ACTION_LONG_CLICK)
            "focus" -> performNodeAction(action, AccessibilityNodeInfo.ACTION_FOCUS)
            "scroll_forward", "scrollforward" -> performNodeAction(action, AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
            "scroll_backward", "scrollbackward" -> performNodeAction(action, AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)
            "set_text", "settext" -> setNodeText(action)
            "tap" -> dispatchTap(action)
            "swipe" -> dispatchSwipe(action)
            else -> false
        }
    }

    private fun performGlobal(raw: String?): Boolean {
        val global = when (raw?.trim()?.lowercase()) {
            "back" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            "quick_settings", "quicksettings" -> GLOBAL_ACTION_QUICK_SETTINGS
            "power_dialog", "powerdialog" -> GLOBAL_ACTION_POWER_DIALOG
            "lock_screen", "lockscreen" -> GLOBAL_ACTION_LOCK_SCREEN
            else -> return false
        }
        return performGlobalAction(global)
    }

    private fun performNodeAction(action: Map<String, Any?>, nodeAction: Int): Boolean {
        val node = findNode(action) ?: return false
        if (!node.isEnabled) return false
        if (node.performAction(nodeAction)) return true
        if (nodeAction == AccessibilityNodeInfo.ACTION_CLICK) {
            var parent = node.parent
            repeat(5) {
                val candidate = parent ?: return@repeat
                if (candidate.isClickable && candidate.isEnabled && candidate.performAction(nodeAction)) {
                    return true
                }
                parent = candidate.parent
            }
        }
        return false
    }

    private fun setNodeText(action: Map<String, Any?>): Boolean {
        val node = findNode(action) ?: return false
        val text = action["value"] as? String ?: return false
        if (text.length > 4000 || !node.isEnabled) return false
        // set_text is non-password only, on every transport.
        if (CompanionUiPolicy.isSensitiveField(
                node.isPassword,
                node.contentDescription?.toString(),
                node.viewIdResourceName,
            )
        ) return false
        val arguments = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)
    }

    private fun findNode(action: Map<String, Any?>): AccessibilityNodeInfo? {
        val root = rootInActiveWindow ?: return null
        val viewId = (action["viewId"] as? String)?.trim().orEmpty()
        if (viewId.isNotEmpty()) {
            root.findAccessibilityNodeInfosByViewId(viewId).firstOrNull()?.let { return it }
        }
        val wantedText = (action["text"] as? String)?.trim().orEmpty()
        if (wantedText.isNotEmpty()) {
            val exact = root.findAccessibilityNodeInfosByText(wantedText).firstOrNull {
                it.text?.toString()?.equals(wantedText, ignoreCase = true) == true ||
                    it.contentDescription?.toString()?.equals(wantedText, ignoreCase = true) == true
            }
            if (exact != null) return exact
            root.findAccessibilityNodeInfosByText(wantedText).firstOrNull()?.let { return it }
        }
        val description = (action["contentDescription"] as? String)?.trim().orEmpty()
        if (description.isNotEmpty()) {
            val queue = ArrayDeque<AccessibilityNodeInfo>()
            queue.add(root)
            var visited = 0
            while (queue.isNotEmpty() && visited < 500) {
                val node = queue.removeFirst()
                visited += 1
                if (node.contentDescription?.toString()?.equals(description, ignoreCase = true) == true) {
                    return node
                }
                for (index in 0 until node.childCount) node.getChild(index)?.let(queue::add)
            }
        }
        return null
    }

    private fun performKnownInternal(
        action: String,
        label: String?,
        value: String?,
    ): Map<String, Any?> {
        val pkg = foregroundPackage()
        if (CompanionUiPolicy.isDeniedPackage(pkg)) {
            return mapOf("ok" to false, "code" to "denied_package", "packageName" to pkg)
        }
        if (action !in CompanionUiPolicy.knownActions) {
            return mapOf("ok" to false, "code" to "unknown_action")
        }
        // Global back/home still require an allowlisted foreground, so a
        // relay command cannot navigate inside a banking app either.
        if (!CompanionUiPolicy.canPerform(pkg)) {
            return mapOf("ok" to false, "code" to "package_not_allowlisted", "packageName" to pkg)
        }
        val ok = when (action) {
            "back" -> performGlobal("back")
            "home" -> performGlobal("home")
            "scroll_forward", "scroll_backward" -> {
                val nodeAction = if (action == "scroll_forward") {
                    AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                } else {
                    AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
                }
                val target = label?.let { findNode(mapOf("text" to it)) }
                    ?: firstScrollable()
                target?.performAction(nodeAction) ?: false
            }
            "click_label" -> performNodeAction(
                mapOf("text" to (label ?: "")), AccessibilityNodeInfo.ACTION_CLICK)
            "long_click_label" -> performNodeAction(
                mapOf("text" to (label ?: "")), AccessibilityNodeInfo.ACTION_LONG_CLICK)
            "focus_label" -> performNodeAction(
                mapOf("text" to (label ?: "")), AccessibilityNodeInfo.ACTION_FOCUS)
            "set_text" -> setNodeText(mapOf("text" to (label ?: ""), "value" to (value ?: "")))
            else -> false
        }
        return mapOf("ok" to ok, "code" to if (ok) "ok" else "action_failed",
            "packageName" to pkg, "action" to action)
    }

    private fun firstScrollable(): AccessibilityNodeInfo? {
        val root = rootInActiveWindow ?: return null
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        var visited = 0
        while (queue.isNotEmpty() && visited < 200) {
            val node = queue.removeFirst()
            visited += 1
            if (node.isScrollable && node.isEnabled) return node
            for (index in 0 until node.childCount) node.getChild(index)?.let(queue::add)
        }
        return null
    }

    private fun sensitiveBounds(): List<Rect> {
        val root = rootInActiveWindow ?: return emptyList()
        val rects = mutableListOf<Rect>()
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        var visited = 0
        while (queue.isNotEmpty() && visited < 500) {
            val node = queue.removeFirst()
            visited += 1
            if (CompanionUiPolicy.isSensitiveField(
                    node.isPassword,
                    node.contentDescription?.toString(),
                    node.viewIdResourceName,
                )
            ) {
                rects += Rect().also(node::getBoundsInScreen)
            }
            for (index in 0 until node.childCount) node.getChild(index)?.let(queue::add)
        }
        return rects
    }

    private fun screenshotInternal(): Map<String, Any?> {
        val pkg = foregroundPackage()
        if (!CompanionUiPolicy.canObserve(pkg)) {
            return mapOf("ok" to false, "code" to "denied_package", "packageName" to pkg)
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return mapOf("ok" to false, "code" to "screenshot_requires_android_11")
        }
        val redact = sensitiveBounds()
        val latch = CountDownLatch(1)
        var result: Map<String, Any?> = mapOf("ok" to false, "code" to "screenshot_failed")
        takeScreenshot(
            Display.DEFAULT_DISPLAY,
            Executors.newSingleThreadExecutor(),
            object : TakeScreenshotCallback {
                override fun onSuccess(screenshot: ScreenshotResult) {
                    result = runCatching {
                        val hardware = Bitmap.wrapHardwareBuffer(
                            screenshot.hardwareBuffer, screenshot.colorSpace)
                            ?: error("no bitmap")
                        val bitmap = hardware.copy(Bitmap.Config.ARGB_8888, true)
                        screenshot.hardwareBuffer.close()
                        // Black out password/sensitive bounds before encoding.
                        val canvas = Canvas(bitmap)
                        val paint = Paint().apply { color = Color.BLACK }
                        for (rect in redact) canvas.drawRect(rect, paint)
                        encodeBounded(bitmap) + mapOf(
                            "ok" to true,
                            "packageName" to pkg,
                            "redactedRegions" to redact.size,
                        )
                    }.getOrElse { mapOf("ok" to false, "code" to "screenshot_encode_failed") }
                    latch.countDown()
                }

                override fun onFailure(errorCode: Int) {
                    result = mapOf("ok" to false, "code" to "screenshot_failed_$errorCode")
                    latch.countDown()
                }
            },
        )
        if (!latch.await(5, TimeUnit.SECONDS)) {
            return mapOf("ok" to false, "code" to "screenshot_timeout")
        }
        return result
    }

    /** JPEG downscaled until base64 fits the relay result budget. */
    private fun encodeBounded(source: Bitmap): Map<String, Any?> {
        for ((maxWidth, quality) in listOf(720 to 70, 540 to 60, 400 to 50, 320 to 40)) {
            val scale = if (source.width > maxWidth) {
                maxWidth.toFloat() / source.width
            } else {
                1f
            }
            val scaled = if (scale < 1f) {
                Bitmap.createScaledBitmap(
                    source,
                    (source.width * scale).toInt().coerceAtLeast(1),
                    (source.height * scale).toInt().coerceAtLeast(1),
                    true,
                )
            } else {
                source
            }
            val out = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
            val base64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            if (base64.length <= 180_000 || maxWidth == 320) {
                return mapOf(
                    "mimeType" to "image/jpeg",
                    "width" to scaled.width,
                    "height" to scaled.height,
                    "imageBase64" to base64,
                )
            }
        }
        error("screenshot too large")
    }

    private fun dispatchTap(action: Map<String, Any?>): Boolean {
        val x = (action["x"] as? Number)?.toFloat() ?: return false
        val y = (action["y"] as? Number)?.toFloat() ?: return false
        val path = Path().apply { moveTo(x, y) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, 80))
            .build()
        return dispatchGesture(gesture, null, null)
    }

    private fun dispatchSwipe(action: Map<String, Any?>): Boolean {
        val x1 = (action["x1"] as? Number)?.toFloat() ?: return false
        val y1 = (action["y1"] as? Number)?.toFloat() ?: return false
        val x2 = (action["x2"] as? Number)?.toFloat() ?: return false
        val y2 = (action["y2"] as? Number)?.toFloat() ?: return false
        val duration = ((action["durationMs"] as? Number)?.toLong() ?: 350L).coerceIn(50L, 5000L)
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, duration))
            .build()
        return dispatchGesture(gesture, null, null)
    }
}
