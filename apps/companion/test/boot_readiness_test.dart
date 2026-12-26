import 'package:companion/src/boot_readiness.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('BootReadiness.fromStatus', () {
    test('all green after a recorded boot start', () {
      final readiness = BootReadiness.fromStatus(const {
        'batteryOptimizationExempt': true,
        'notificationGranted': true,
        'bootLastResult': 'started',
        'bootLastAction': 'android.intent.action.BOOT_COMPLETED',
        'keepAliveStartedAt': 1766700000000,
      });
      expect(readiness.lastStartAccepted, isTrue);
      expect(readiness.lastStartDenied, isFalse);
      expect(readiness.companionSideReady, isTrue);
      expect(readiness.summary, contains('looks ready'));
    });

    test('denied start is surfaced with the battery fix', () {
      final readiness = BootReadiness.fromStatus(const {
        'batteryOptimizationExempt': false,
        'notificationGranted': true,
        'bootLastResult': 'failed:ForegroundServiceStartNotAllowedException',
      });
      expect(readiness.lastStartDenied, isTrue);
      expect(readiness.companionSideReady, isFalse);
      expect(readiness.summary, contains('denied'));
      expect(readiness.summary, contains('Unrestricted'));
    });

    test('no attempt recorded is not claimed ready-to-prove', () {
      final readiness = BootReadiness.fromStatus(const {
        'batteryOptimizationExempt': true,
        'notificationGranted': true,
      });
      expect(readiness.noAttemptRecorded, isTrue);
      expect(readiness.summary, contains('No boot attempt recorded'));
    });

    test('missing battery exemption blocks companion-side ready', () {
      final readiness = BootReadiness.fromStatus(const {
        'batteryOptimizationExempt': false,
        'notificationGranted': true,
        'bootLastResult': 'started',
      });
      expect(readiness.companionSideReady, isFalse);
      expect(readiness.summary, contains('not Unrestricted'));
    });

    test('empty status defaults to not exempt, not granted', () {
      final readiness = BootReadiness.fromStatus(const {});
      expect(readiness.batteryExempt, isFalse);
      expect(readiness.notificationGranted, isFalse);
      expect(readiness.keepAliveStartedAt, isNull);
    });
  });
}
