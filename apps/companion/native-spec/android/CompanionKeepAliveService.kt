package tech.threedvr.companion

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * Always-on foreground service hosting the phone-local bridge
 * (127.0.0.1:38473) and the direct relay client.
 *
 * Hardening vs the previous version:
 * - Promotes to foreground first, in both onCreate and onStartCommand, with
 *   the explicit specialUse type on API 34+ (the manifest type alone is not
 *   the documented contract there). A service started with
 *   startForegroundService that does not promote promptly is killed by the
 *   system, so promotion must not wait on bridge/relay startup.
 * - Bridge, relay, and update checks each start inside their own
 *   runCatching: one failing subsystem (e.g. relay credentials not yet
 *   readable right after boot) must not take the FGS and the local bridge
 *   down with it. Failures are logged, never silent.
 * - onTaskRemoved schedules a restart attempt: Samsung swipe-away /
 *   "close all" is a common way this service died and stayed dead. The
 *   restart goes through CompanionStartupReceiver so it is logged and
 *   persisted like a boot start. (Background FGS start from that alarm is
 *   only permitted when battery-optimization exempt; the dashboard pushes
 *   that setting, and a denial leaves a tap-to-restart notification.)
 */
class CompanionKeepAliveService : Service() {
    companion object {
        const val channelId = "companion_bridge"
        const val EXTRA_START_SOURCE = "start_source"
        private const val notificationId = 38473
        private const val tag = "CompanionKeepAlive"

        /** Process-local liveness, so unlock self-heal does not churn. */
        @Volatile
        var isRunning: Boolean = false
            private set
    }

    private var remoteRelay: CompanionRemoteRelayClient? = null
    private var updateScheduler: ScheduledExecutorService? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        promoteToForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Re-promote on every start: after a sticky restart or a redundant
        // boot/unlock start this is cheap and keeps the FGS contract met.
        promoteToForeground()
        val source = intent?.getStringExtra(EXTRA_START_SOURCE)
            ?: if (flags and START_FLAG_REDELIVERY != 0) "redelivery" else "sticky_restart"
        isRunning = true
        CompanionBootState.recordServiceStarted(this, source)
        Log.i(tag, "keep-alive onStartCommand source=$source flags=$flags")
        ensureSubsystems()
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        Log.w(tag, "task removed; scheduling keep-alive restart")
        val restart = Intent(this, CompanionStartupReceiver::class.java)
            .setAction(CompanionStartupReceiver.ACTION_RESTART_KEEP_ALIVE)
        val pending = PendingIntent.getBroadcast(
            this,
            38478,
            restart,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val alarms = getSystemService(AlarmManager::class.java)
        runCatching {
            alarms?.setAndAllowWhileIdle(
                AlarmManager.ELAPSED_REALTIME_WAKEUP,
                SystemClock.elapsedRealtime() + 5_000L,
                pending,
            )
        }.onFailure { Log.e(tag, "restart alarm failed", it) }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        isRunning = false
        Log.w(tag, "keep-alive destroyed")
        updateScheduler?.shutdownNow()
        updateScheduler = null
        runCatching { remoteRelay?.stop() }
            .onFailure { Log.e(tag, "relay stop failed", it) }
        remoteRelay = null
        runCatching { CompanionNativeBridgeServer.stop() }
            .onFailure { Log.e(tag, "bridge stop failed", it) }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun promoteToForeground() {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                notificationId,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else {
            startForeground(notificationId, notification)
        }
    }

    private fun ensureSubsystems() {
        runCatching { CompanionNativeBridgeServer.ensureStarted(this) }
            .onFailure { Log.e(tag, "local bridge start failed", it) }
        if (remoteRelay == null) {
            runCatching {
                remoteRelay = CompanionRemoteRelayClient(this).also { it.start() }
            }.onFailure { Log.e(tag, "remote relay start failed", it) }
        }
        runCatching { startUpdateChecks() }
            .onFailure { Log.e(tag, "update checks start failed", it) }
    }

    private fun startUpdateChecks() {
        if (updateScheduler != null) return
        updateScheduler = Executors.newSingleThreadScheduledExecutor().also { scheduler ->
            scheduler.scheduleWithFixedDelay(
                { CompanionSelfUpdater.maybeCheckTrustedRelease(this) },
                20,
                30,
                TimeUnit.MINUTES,
            )
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            channelId,
            "3DVR Companion bridge",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Keeps the local and authenticated remote Companion bridges available while the app is in the background."
            setShowBadge(false)
        }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    private fun isBatteryExempt(): Boolean {
        val power = getSystemService(Context.POWER_SERVICE) as? PowerManager
            ?: return false
        return power.isIgnoringBatteryOptimizations(packageName)
    }

    private fun buildNotification(): Notification {
        val openIntent = packageManager.getLaunchIntentForPackage(packageName)
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, channelId)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("3DVR Companion active")
            .setContentText(
                if (isBatteryExempt()) {
                    "Always-on local + secure relay assistant bridge"
                } else {
                    "Tap to set Battery to Unrestricted so this survives reboot"
                },
            )
            .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
            .setOngoing(true)
            .setContentIntent(pendingIntent)
            .build()
    }
}
