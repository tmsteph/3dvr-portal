package tech.threedvr.companion

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Phone UI safety policy. Denylist always wins over any allowlist, including
 * a seeded/corrupted one. Mirrored in lib/src/ui_policy.dart +
 * lib/src/ui_command.dart; keep in sync.
 */
object CompanionUiPolicy {
    val uiCapabilities = setOf("ui.snapshot", "ui.screenshot", "ui.perform_known")

    val actionAllowlist = setOf(
        "tech.threedvr.companion",
        "com.openai.chatgpt",
        "com.google.android.apps.maps",
        "com.google.android.gm",
        "com.android.chrome",
        "com.google.android.calendar",
        "com.samsung.android.calendar",
        "com.sec.android.app.camera",
        "com.google.android.GoogleCamera",
        "com.google.android.apps.messaging",
        "com.samsung.android.messaging",
        "com.android.mms",
        "com.whatsapp",
        "com.whatsapp.w4b",
    )

    private val deniedExact = setOf(
        "com.android.settings",
        "com.samsung.android.settings",
        "com.android.packageinstaller",
        "com.google.android.packageinstaller",
        "com.samsung.android.packageinstaller",
        "com.android.permissioncontroller",
        "com.google.android.permissioncontroller",
        "com.x8bit.bitwarden",
        "com.agilebits.onepassword",
        "com.stripe.android",
        "com.schwab.mobile",
        "com.capitalone.mobile",
    )

    private val deniedTokens = listOf(
        "stripe", "schwab", "capitalone", "merrick", "bitwarden",
        "onepassword", "1password", "bank", "banking", "creditunion",
        "authenticator", "passwordmanager", "credentialmanager",
        "packageinstaller", "settings", "wallet", "venmo", "cashapp",
        "paypal", "coinbase", "fidelity", "vanguard", "chase",
        "wellsfargo", "bankofamerica", "americanexpress", "discovercard",
    )

    fun isDeniedPackage(packageName: String?): Boolean {
        val pkg = packageName?.trim()?.lowercase().orEmpty()
        if (pkg.isEmpty()) return true // unknown foreground: fail closed
        if (pkg in deniedExact) return true
        val squashed = pkg.replace(Regex("[^a-z0-9]"), "")
        return deniedTokens.any { squashed.contains(it) }
    }

    fun canObserve(packageName: String?): Boolean = !isDeniedPackage(packageName)

    fun canPerform(
        packageName: String?,
        allowlist: Set<String> = actionAllowlist,
    ): Boolean {
        if (isDeniedPackage(packageName)) return false
        return packageName?.trim() in allowlist
    }

    val knownActions = setOf(
        "back", "home", "scroll_forward", "scroll_backward",
        "click_label", "long_click_label", "focus_label", "set_text",
    )

    private val sensitiveLabel = Regex(
        "password|passcode|\\bpin\\b|one[- ]?time|otp|verification code|" +
            "cvv|cvc|card number|account number|routing|social security|" +
            "\\bssn\\b|secret|token",
        RegexOption.IGNORE_CASE,
    )

    fun isSensitiveField(
        isPassword: Boolean,
        contentDescription: String?,
        viewId: String?,
    ): Boolean = isPassword ||
        sensitiveLabel.containsMatchIn("${contentDescription.orEmpty()} ${viewId.orEmpty()}")

    private val longDigits = Regex("\\d[\\d -]{11,}\\d")

    fun redactText(value: String?): String? {
        if (value == null) return null
        val masked = longDigits.replace(value, "[redacted-number]")
        return if (masked.length > 160) masked.take(160) + "…" else masked
    }

    /** Canonical JSON with sorted keys; must match Dart canonicalJson. */
    fun canonicalJson(value: Any?): String = when (value) {
        null, JSONObject.NULL -> "null"
        is Boolean, is Number -> value.toString()
        is String -> JSONObject.quote(value)
        is JSONObject -> value.keys().asSequence().toList().sorted()
            .joinToString(",", "{", "}") { key ->
                "${JSONObject.quote(key)}:${canonicalJson(value.opt(key))}"
            }
        is JSONArray -> (0 until value.length())
            .joinToString(",", "[", "]") { canonicalJson(value.opt(it)) }
        else -> JSONObject.quote(value.toString())
    }

    /**
     * Hex HMAC-SHA256 keyed by the device relay token over
     * v1\n<requestId>\n<capability>\n<expiresAtEpochMs>\n<canonicalJson(args)>.
     * Unsigned or tampered ui.* commands fail closed.
     */
    fun verifySignature(
        deviceToken: String,
        requestId: String,
        capability: String,
        expiresAtMs: Long,
        arguments: JSONObject,
        signature: String,
    ): Boolean {
        if (!Regex("^[0-9a-f]{64}$").matches(signature)) return false
        val canonical = "v1\n$requestId\n$capability\n$expiresAtMs\n${canonicalJson(arguments)}"
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(deviceToken.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val expected = mac.doFinal(canonical.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        return MessageDigest.isEqual(
            expected.toByteArray(Charsets.UTF_8),
            signature.toByteArray(Charsets.UTF_8),
        )
    }
}

/** Persistent idempotency + audit + kill switch for relay ui.* commands. */
object CompanionUiGuard {
    private const val prefsName = "companion_ui_guard"
    private const val seenKey = "seen_request_ids"
    private const val auditKey = "audit_ring"
    private const val killKey = "ui_kill_switch"
    private const val maxSeen = 256
    private const val maxAudit = 100

    fun isKilled(context: Context): Boolean =
        context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
            .getBoolean(killKey, false)

    fun setKilled(context: Context, killed: Boolean) {
        context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
            .edit().putBoolean(killKey, killed).apply()
    }

    /** True exactly once per requestId, across restarts. */
    @Synchronized
    fun claim(context: Context, requestId: String): Boolean {
        val prefs = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
        val seen = (prefs.getString(seenKey, "") ?: "")
            .split("\n").filter { it.isNotEmpty() }.toMutableList()
        if (requestId in seen) return false
        seen += requestId
        while (seen.size > maxSeen) seen.removeAt(0)
        prefs.edit().putString(seenKey, seen.joinToString("\n")).apply()
        return true
    }

    /** Audit ids/capability/package/result only: never values or screen text. */
    @Synchronized
    fun audit(
        context: Context,
        requestId: String,
        capability: String,
        packageName: String?,
        action: String?,
        result: String,
    ) {
        val prefs = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
        val ring = try {
            JSONArray(prefs.getString(auditKey, "[]"))
        } catch (_: Exception) {
            JSONArray()
        }
        ring.put(JSONObject().apply {
            put("at", System.currentTimeMillis())
            put("requestId", requestId)
            put("capability", capability)
            put("packageName", packageName ?: JSONObject.NULL)
            if (action != null) put("action", action)
            put("result", result)
        })
        while (ring.length() > maxAudit) ring.remove(0)
        prefs.edit().putString(auditKey, ring.toString()).apply()
    }

    fun auditSnapshot(context: Context): String =
        context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
            .getString(auditKey, "[]") ?: "[]"
}
