#!/usr/bin/env python3
"""Static guard for Companion boot autostart.

Runs anywhere with python3 (no Flutter/Android SDK on the agent VM), so the
boot contract cannot silently regress back to the Dec 2026 state: a receiver
that swallowed failures, a manifest missing the actions the code claimed,
no battery-exemption surface, and a Termux installer that never started
anything. Exits non-zero listing every failed check.
"""
from pathlib import Path
import sys

APP = Path(__file__).resolve().parent.parent
failures = []


def check(label, condition):
    print(("ok   " if condition else "FAIL ") + label)
    if not condition:
        failures.append(label)


def read(rel):
    return (APP / rel).read_text()


receiver = read("native-spec/android/CompanionStartupReceiver.kt")
keepalive = read("native-spec/android/CompanionKeepAliveService.kt")
scaffold = read("scaffold.sh")
main_activity = read("native-spec/android/MainActivity.kt")
dashboard = read("lib/main.dart")
termux_boot = read("termux/termux-boot-3dvr.sh")
termux_install = read("termux/install-on-phone.sh")

# Receiver: no silent failure, real actions, persisted evidence.
check("receiver has no bare runCatching swallow",
      "runCatching {\n            if (Build.VERSION" not in receiver)
check("receiver logs denied starts", "Log.e(tag" in receiver)
check("receiver persists attempts", "CompanionBootState.recordAttempt" in receiver)
check("receiver posts tap-to-restart notification",
      "postRestartNotification" in receiver)
for action in ("ACTION_BOOT_COMPLETED", "ACTION_MY_PACKAGE_REPLACED",
               "ACTION_USER_PRESENT", "QUICKBOOT_POWERON",
               "ACTION_RESTART_KEEP_ALIVE"):
    check(f"receiver handles {action}", action in receiver)
check("receiver does not claim LOCKED_BOOT_COMPLETED handling",
      "Intent.ACTION_LOCKED_BOOT_COMPLETED" not in receiver)

# Manifest scaffold must match the code.
for action in ("android.intent.action.BOOT_COMPLETED",
               "android.intent.action.MY_PACKAGE_REPLACED",
               "android.intent.action.USER_PRESENT",
               "android.intent.action.QUICKBOOT_POWERON",
               "tech.threedvr.companion.action.RESTART_KEEP_ALIVE"):
    check(f"manifest declares {action}", action in scaffold)
check("manifest requests battery exemption permission",
      "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" in scaffold)
check("manifest keeps RECEIVE_BOOT_COMPLETED",
      "RECEIVE_BOOT_COMPLETED" in scaffold)
check("manifest FGS type specialUse + permission",
      "foregroundServiceType" in scaffold and "specialUse" in scaffold
      and "FOREGROUND_SERVICE_SPECIAL_USE" in scaffold)
check("manifest keep-alive stopWithTask=false",
      "stopWithTask" in scaffold)

# FGS: typed promotion, isolated subsystems, swipe-away restart.
check("FGS promotes with explicit specialUse type on API 34+",
      "FOREGROUND_SERVICE_TYPE_SPECIAL_USE" in keepalive)
check("FGS re-promotes in onStartCommand",
      keepalive.count("promoteToForeground()") >= 3)
check("FGS isolates bridge/relay startup failures",
      "local bridge start failed" in keepalive
      and "remote relay start failed" in keepalive)
check("FGS schedules restart on task removal",
      "onTaskRemoved" in keepalive and "ACTION_RESTART_KEEP_ALIVE" in keepalive)
check("FGS records service start evidence",
      "recordServiceStarted" in keepalive)

# Battery exemption surface: native check + request + dashboard guidance.
check("MainActivity checks isIgnoringBatteryOptimizations",
      "isIgnoringBatteryOptimizations" in main_activity)
check("MainActivity requests exemption with settings fallback",
      "ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" in main_activity
      and "ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS" in main_activity)
check("deviceStatus carries boot state",
      "CompanionBootState.snapshot" in main_activity)
check("dashboard has Always-on after reboot card",
      "Always-on after reboot" in dashboard)
check("dashboard has unrestricted battery button",
      "Allow unrestricted battery" in dashboard)
check("dashboard names Samsung never-sleeping apps",
      "Never sleeping" in dashboard and "Termux:Boot" in dashboard)
check("dashboard names Tailscale Always-on VPN",
      "Always-on VPN" in dashboard)

# Termux half: both forwards, detached, locked, logged, started by installer.
for needle in ("22106:localhost:8022", "38473:localhost:38473",
               "BatchMode=yes", "termux-wake-lock", "nohup", "flock",
               "phone-control.log", "ExitOnForwardFailure=yes"):
    check(f"termux boot script has {needle}", needle in termux_boot)
check("installer starts the boot script now, not only at reboot",
      '"$BOOT"' in termux_install and "sleep 3" in termux_install)
check("installer prints process evidence", "pgrep -af" in termux_install)
check("installer embeds a boot script for paste use",
      "BOOT_SCRIPT" in termux_install)

# UI relay/overlay (PR #4261) must survive boot changes: both surfaces live
# in scaffold.sh, MainActivity, and the dashboard, and a merge that keeps
# only one side silently breaks the other.
check("manifest keeps overlay permission + bubble service (ui relay)",
      "SYSTEM_ALERT_WINDOW" in scaffold
      and ".CompanionOverlayBubble" in scaffold
      and "CompanionUiPolicy.kt" in scaffold)
check("overlay + kill-switch handlers survive alongside battery handlers",
      '"overlayStatus"' in main_activity
      and '"setUiKilled"' in main_activity
      and '"requestBatteryExemption"' in main_activity
      and "ui.snapshot / ui.screenshot / ui.perform_known" in dashboard)

if failures:
    print(f"\n{len(failures)} boot-autostart check(s) failed")
    sys.exit(1)
print("\nall boot-autostart checks passed")
