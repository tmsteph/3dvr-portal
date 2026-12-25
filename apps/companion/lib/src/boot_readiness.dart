/// Pure boot-autostart readiness logic for the dashboard.
///
/// Kept free of Flutter/platform imports so it is unit-testable and so the
/// dashboard wording is driven by the same state the native side persists
/// (CompanionBootState + PowerManager battery-exemption), not by optimism.
///
/// Two independent autostart paths must both survive a reboot:
/// 1. Companion itself: BOOT_COMPLETED -> keep-alive FGS -> local bridge
///    on phone-local 127.0.0.1:38473 + direct relay client.
/// 2. Termux: Termux:Boot -> wake-lock + sshd + reverse SSH tunnel, which
///    is what makes OVH 127.0.0.1:22106 (phone sshd) and OVH
///    127.0.0.1:38473 (forwarded to the Companion bridge) exist at all.
/// The direct relay needs neither port; the tunnel ports need both paths.
class BootReadiness {
  const BootReadiness({
    required this.batteryExempt,
    required this.notificationGranted,
    required this.lastBootResult,
    required this.lastBootAction,
    required this.keepAliveStartedAt,
  });

  factory BootReadiness.fromStatus(Map<String, Object?> status) {
    return BootReadiness(
      batteryExempt: status['batteryOptimizationExempt'] == true,
      notificationGranted: status['notificationGranted'] == true,
      lastBootResult: status['bootLastResult']?.toString(),
      lastBootAction: status['bootLastAction']?.toString(),
      keepAliveStartedAt: status['keepAliveStartedAt'] is num
          ? (status['keepAliveStartedAt'] as num).toInt()
          : null,
    );
  }

  final bool batteryExempt;
  final bool notificationGranted;
  final String? lastBootResult;
  final String? lastBootAction;
  final int? keepAliveStartedAt;

  /// Last recorded autostart attempt was accepted by Android.
  bool get lastStartAccepted => lastBootResult == 'started';

  /// Last recorded attempt was denied (usually OEM battery policy).
  bool get lastStartDenied =>
      lastBootResult != null && lastBootResult!.startsWith('failed:');

  /// No attempt has ever been recorded: either this build predates boot
  /// state, the app was never launched after install, it is force-stopped,
  /// or the phone has not rebooted/unlocked since install.
  bool get noAttemptRecorded => lastBootResult == null;

  /// Everything Companion can check about itself is green. Termux:Boot and
  /// Samsung never-sleeping membership cannot be read from inside the app,
  /// so this is necessary, not sufficient, for the tunnel ports.
  bool get companionSideReady =>
      batteryExempt && notificationGranted && !lastStartDenied;

  String get summary {
    if (lastStartDenied) {
      return 'Last autostart was denied ($lastBootResult). '
          'Set Battery to Unrestricted and add Companion to Never sleeping apps.';
    }
    if (!batteryExempt) {
      return 'Battery is not Unrestricted yet. Samsung can kill the bridge '
          'and block its restart after reboot.';
    }
    if (!notificationGranted) {
      return 'Notifications are off, so the always-on bridge is invisible '
          'and a failed restart cannot warn you.';
    }
    if (noAttemptRecorded) {
      return 'No boot attempt recorded yet. Reboot, unlock once, and this '
          'should show the boot start.';
    }
    return 'Companion autostart looks ready. Termux:Boot and the Samsung '
        'never-sleeping list still decide the tunnel ports.';
  }
}
