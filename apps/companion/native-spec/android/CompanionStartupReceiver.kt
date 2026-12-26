package tech.threedvr.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log

/**
 * Boot / package-replace autostart for the keep-alive foreground service.
 *
 * Diagnosis this replaces: the old receiver swallowed every failure with a
 * bare `runCatching {}` (no log, no persisted state, no user-visible
 * fallback), and its manifest entry omitted actions the code claimed to
 * handle. A failed boot start was therefore indistinguishable from "the
 * broadcast never arrived" — exactly the state after the Dec 2026 restart,
 * when neither the Companion bridge (phone-local 127.0.0.1:38473, reached
 * from OVH only through the Termux reverse tunnel) nor the Termux tunnel
 * (OVH 127.0.0.1:22106) came back.
 *
 * Platform facts this relies on:
 * - Starting an FGS from BOOT_COMPLETED / MY_PACKAGE_REPLACED is an explicit
 *   exemption from the Android 12+ background FGS-start restrictions, and
 *   the declared `specialUse` type is not in the Android 15 list of FGS
 *   types blocked from BOOT_COMPLETED (dataSync, camera, mediaPlayback,
 *   phoneCall, mediaProjection, microphone).
 * - LOCKED_BOOT_COMPLETED is deliberately NOT handled: before the first
 *   unlock, credential-encrypted storage (bridge token prefs, relay
 *   secrets) is unavailable, so starting then would fail or, worse, create
 *   state in the wrong storage. First unlock after reboot is the one
 *   irreducible human step; BOOT_COMPLETED fires right after it.
 * - ACTION_USER_PRESENT is a self-heal: if the boot start was denied
 *   (OEM battery policy is the usual cause on Samsung), the next unlock
 *   retries. That retry is only permitted from the background when the app
 *   is exempt from battery optimizations, which is why the dashboard
 *   pushes the Unrestricted setting. A denied retry is logged and leaves a
 *   tap-to-restart notification instead of dying silently.
 * - The manifest receiver stays exported=false: these are protected system
 *   broadcasts, delivered by the system uid regardless of `exported`, and
 *   exported=false keeps other apps from spoofing the custom restart
 *   action. The app must still have been launched once after install and
 *   must not be force-stopped, or Android delivers nothing at all.
 */
class CompanionStartupReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action !in handledActions) return
        // Unlock self-heal only when the service is actually down; otherwise
        // every unlock would overwrite the boot evidence and churn the FGS.
        if (action == Intent.ACTION_USER_PRESENT &&
            CompanionKeepAliveService.isRunning
        ) return
        startKeepAlive(context, source = action)
    }

    companion object {
        private const val tag = "CompanionBoot"
        const val ACTION_RESTART_KEEP_ALIVE =
            "tech.threedvr.companion.action.RESTART_KEEP_ALIVE"

        private const val ACTION_QUICKBOOT_POWERON =
            "android.intent.action.QUICKBOOT_POWERON"

        val handledActions = setOf(
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_USER_PRESENT,
            ACTION_QUICKBOOT_POWERON,
            ACTION_RESTART_KEEP_ALIVE,
        )

        fun startKeepAlive(context: Context, source: String): Boolean {
            val appContext = context.applicationContext
            val service = Intent(appContext, CompanionKeepAliveService::class.java)
                .putExtra(CompanionKeepAliveService.EXTRA_START_SOURCE, source)
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    appContext.startForegroundService(service)
                } else {
                    appContext.startService(service)
                }
                CompanionBootState.recordAttempt(appContext, source, "started")
                Log.i(tag, "keep-alive start accepted source=$source")
                true
            } catch (error: Exception) {
                val result = "failed:${error.javaClass.simpleName}"
                CompanionBootState.recordAttempt(appContext, source, result)
                Log.e(tag, "keep-alive start denied source=$source", error)
                postRestartNotification(appContext)
                false
            }
        }

        private fun postRestartNotification(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
                ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                manager.createNotificationChannel(
                    NotificationChannel(
                        CompanionKeepAliveService.channelId,
                        "3DVR Companion bridge",
                        NotificationManager.IMPORTANCE_DEFAULT,
                    ).apply {
                        description =
                            "Keeps the local and authenticated remote Companion bridges available while the app is in the background."
                    },
                )
            }
            val launch = context.packageManager
                .getLaunchIntentForPackage(context.packageName) ?: return
            val pending = PendingIntent.getActivity(
                context,
                38476,
                launch,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(context, CompanionKeepAliveService.channelId)
            } else {
                @Suppress("DEPRECATION")
                Notification.Builder(context)
            }
            val notification = builder
                .setContentTitle("3DVR Companion did not restart")
                .setContentText("Tap to restart the bridge, then set Battery to Unrestricted.")
                .setSmallIcon(android.R.drawable.stat_notify_error)
                .setContentIntent(pending)
                .setAutoCancel(true)
                .build()
            runCatching { manager.notify(38477, notification) }
                .onFailure { Log.e(tag, "restart notification failed", it) }
        }
    }
}

/** Persisted boot-autostart evidence, surfaced on the dashboard. */
object CompanionBootState {
    private const val prefsName = "companion_boot_state"
    private const val keyLastAction = "last_action"
    private const val keyLastAttemptAt = "last_attempt_at"
    private const val keyLastResult = "last_result"
    private const val keyAttemptCount = "attempt_count"
    private const val keyServiceStartedAt = "service_started_at"
    private const val keyServiceStartSource = "service_start_source"

    fun recordAttempt(context: Context, source: String, result: String) {
        val prefs = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
        prefs.edit()
            .putString(keyLastAction, source)
            .putLong(keyLastAttemptAt, System.currentTimeMillis())
            .putString(keyLastResult, result)
            .putInt(keyAttemptCount, prefs.getInt(keyAttemptCount, 0) + 1)
            .apply()
    }

    fun recordServiceStarted(context: Context, source: String?) {
        context.getSharedPreferences(prefsName, Context.MODE_PRIVATE).edit()
            .putLong(keyServiceStartedAt, System.currentTimeMillis())
            .putString(keyServiceStartSource, source ?: "unknown")
            .apply()
    }

    fun snapshot(context: Context): Map<String, Any?> {
        val prefs = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
        return mapOf(
            "bootLastAction" to prefs.getString(keyLastAction, null),
            "bootLastAttemptAt" to prefs.getLong(keyLastAttemptAt, 0L)
                .takeIf { it > 0L },
            "bootLastResult" to prefs.getString(keyLastResult, null),
            "bootAttemptCount" to prefs.getInt(keyAttemptCount, 0),
            "keepAliveStartedAt" to prefs.getLong(keyServiceStartedAt, 0L)
                .takeIf { it > 0L },
            "keepAliveStartSource" to prefs.getString(keyServiceStartSource, null),
        )
    }
}
