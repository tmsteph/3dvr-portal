package tech.threedvr.companion

import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.TextView
import kotlin.math.abs

/**
 * Floating assistant bubble (SYSTEM_ALERT_WINDOW, user-granted in Settings).
 * Tap: open the assistant session. Long-press: kill switch — removes the
 * bubble and blocks relay ui.* until re-enabled from the dashboard.
 * Drag to move. Never shown without the overlay grant.
 */
class CompanionOverlayBubble : Service() {
    companion object {
        @Volatile var showing: Boolean = false
            private set

        fun canDraw(context: Context): Boolean =
            Build.VERSION.SDK_INT < Build.VERSION_CODES.M ||
                Settings.canDrawOverlays(context)

        fun start(context: Context): Boolean {
            if (!canDraw(context)) return false
            CompanionUiGuard.setKilled(context, false)
            context.startService(Intent(context, CompanionOverlayBubble::class.java))
            return true
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, CompanionOverlayBubble::class.java))
        }

        fun status(context: Context): Map<String, Any?> = mapOf(
            "overlayGranted" to canDraw(context),
            "bubbleShowing" to showing,
            "uiKilled" to CompanionUiGuard.isKilled(context),
        )
    }

    private var windowManager: WindowManager? = null
    private var bubble: TextView? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (bubble == null) showBubble()
        return START_STICKY
    }

    override fun onDestroy() {
        removeBubble()
        super.onDestroy()
    }

    private fun showBubble() {
        if (!canDraw(this)) {
            stopSelf()
            return
        }
        val density = resources.displayMetrics.density
        val size = (56 * density).toInt()
        val view = TextView(this).apply {
            text = "3D"
            setTextColor(Color.WHITE)
            textSize = 16f
            gravity = Gravity.CENTER
            contentDescription =
                "3DVR assistant bubble. Tap for assistant, long-press to kill phone UI control."
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.rgb(21, 101, 192))
                setStroke((2 * density).toInt(), Color.WHITE)
            }
        }
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
        val params = WindowManager.LayoutParams(
            size, size, type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = (16 * density).toInt()
            y = (160 * density).toInt()
        }
        var downX = 0f; var downY = 0f; var startX = 0; var startY = 0
        var moved = false; var downAt = 0L
        view.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX; downY = event.rawY
                    startX = params.x; startY = params.y
                    moved = false; downAt = System.currentTimeMillis()
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - downX).toInt()
                    val dy = (event.rawY - downY).toInt()
                    if (abs(dx) + abs(dy) > 12 * density) moved = true
                    if (moved) {
                        params.x = startX + dx; params.y = startY + dy
                        windowManager?.updateViewLayout(view, params)
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    val held = System.currentTimeMillis() - downAt
                    if (!moved && held >= 600) {
                        killSwitch()
                    } else if (!moved) {
                        openAssistantSession()
                    }
                    true
                }
                else -> false
            }
        }
        windowManager = getSystemService(WindowManager::class.java)
        windowManager?.addView(view, params)
        bubble = view
        showing = true
    }

    private fun openAssistantSession() {
        // Prefer the system assistant session (our VoiceInteractionService
        // when 3DVR holds the role); fall back to opening Companion.
        val assist = Intent(Intent.ACTION_ASSIST)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val launched = runCatching { startActivity(assist); true }
            .getOrDefault(false)
        if (!launched) {
            packageManager.getLaunchIntentForPackage(packageName)
                ?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ?.let { startActivity(it) }
        }
        CompanionUiGuard.audit(this, "overlay", "overlay.tap", packageName, null, "assistant_opened")
    }

    private fun killSwitch() {
        CompanionUiGuard.setKilled(this, true)
        CompanionUiGuard.audit(this, "overlay", "overlay.long_press", packageName, null, "ui_killed")
        removeBubble()
        stopSelf()
    }

    private fun removeBubble() {
        bubble?.let { view -> runCatching { windowManager?.removeView(view) } }
        bubble = null
        showing = false
    }
}
