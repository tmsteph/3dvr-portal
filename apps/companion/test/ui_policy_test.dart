import 'package:companion/src/ui_command.dart';
import 'package:companion/src/ui_policy.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('denylist wins over a seeded bad allowlist', () {
    const badAllowlist = {
      'com.stripe.android',
      'com.schwab.mobile',
      'com.capitalone.mobile',
      'com.merrickbank.mobile',
      'com.x8bit.bitwarden',
      'com.agilebits.onepassword',
      'com.android.settings',
      'com.android.packageinstaller',
      'com.example.bankapp',
      'com.android.chrome',
    };
    test('every sensitive package is denied even when allowlisted', () {
      for (final pkg in badAllowlist.where((p) => p != 'com.android.chrome')) {
        expect(isDeniedPackage(pkg), isTrue, reason: pkg);
        expect(canObservePackage(pkg), isFalse, reason: pkg);
        expect(canPerformOnPackage(pkg, allowlist: badAllowlist), isFalse,
            reason: pkg);
      }
    });
    test('allowlisted safe package can perform; unlisted cannot', () {
      expect(canPerformOnPackage('com.android.chrome', allowlist: badAllowlist),
          isTrue);
      expect(canPerformOnPackage('com.whatsapp'), isTrue);
      expect(canPerformOnPackage('com.example.unknown'), isFalse);
      expect(canObservePackage('com.example.unknown'), isTrue);
      expect(canObservePackage(null), isFalse);
      expect(canObservePackage(''), isFalse);
    });
  });

  group('redaction', () {
    test('password node text and description are redacted', () {
      final node = redactSnapshotNode({
        'text': 'hunter2',
        'contentDescription': 'Password field',
        'isPassword': true,
        'viewId': 'app:id/password',
      });
      expect(node['text'], '[redacted]');
      expect(node['contentDescription'], '[redacted]');
      expect(node['redacted'], isTrue);
    });
    test('sensitive label redacts even without isPassword', () {
      final node = redactSnapshotNode({
        'text': '123456',
        'contentDescription': 'One-time verification code',
        'isPassword': false,
      });
      expect(node['text'], '[redacted]');
    });
    test('card-shaped digit runs masked, normal text kept', () {
      final node = redactSnapshotNode({
        'text': 'Card 4111 1111 1111 1111 expires soon, hello',
        'isPassword': false,
      });
      expect(node['text'], contains('[redacted-number]'));
      expect(node['text'], contains('hello'));
      expect(node['text'], isNot(contains('4111')));
    });
    test('sensitive bounds collected for screenshot blackout', () {
      final bounds = sensitiveBounds([
        {'isPassword': true, 'bounds': {'left': 1, 'top': 2, 'right': 3, 'bottom': 4}},
        {'isPassword': false, 'contentDescription': 'Search', 'bounds': {'left': 0}},
      ]);
      expect(bounds, hasLength(1));
      expect(bounds.single['right'], 3);
    });
  });

  group('signed envelope', () {
    final now = DateTime.utc(2026, 12, 25, 22);
    Map<String, Object?> signed({
      String capability = 'ui.perform_known',
      Map<String, Object?> args = const {'action': 'click_label', 'label': 'Send'},
      DateTime? expires,
      String token = 'device-token-0123456789abcdef',
    }) {
      final exp = expires ?? now.add(const Duration(seconds: 60));
      final canonical =
          'v1\nreq-0123456789abcdef\n$capability\n${exp.millisecondsSinceEpoch}\n${canonicalJson(args)}';
      return {
        'requestId': 'req-0123456789abcdef',
        'capabilityId': capability,
        'expiresAt': exp.millisecondsSinceEpoch,
        'arguments': args,
        'signature': hmacSha256Hex(token, canonical),
      };
    }

    test('hmac matches the published test vector', () {
      expect(
        hmacSha256Hex('key', 'The quick brown fox jumps over the lazy dog'),
        'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
      );
    });
    test('valid signed perform_known verifies and is fresh', () {
      final env = UiCommandEnvelope.fromJson(signed());
      expect(env.verifySignature('device-token-0123456789abcdef'), isTrue);
      expect(env.verifySignature('wrong-token'), isFalse);
      env.checkFresh(now);
    });
    test('tampered arguments fail signature', () {
      final json = signed();
      json['arguments'] = {'action': 'click_label', 'label': 'Pay now'};
      final env = UiCommandEnvelope.fromJson(json);
      expect(env.verifySignature('device-token-0123456789abcdef'), isFalse);
    });
    test('expired and far-future envelopes rejected', () {
      expect(
        () => UiCommandEnvelope.fromJson(
                signed(expires: now.subtract(const Duration(seconds: 1))))
            .checkFresh(now),
        throwsFormatException,
      );
      expect(
        () => UiCommandEnvelope.fromJson(
                signed(expires: now.add(const Duration(hours: 1))))
            .checkFresh(now),
        throwsFormatException,
      );
    });
    test('coordinates, viewId, unknown actions, unsigned rejected', () {
      expect(
          () => UiCommandEnvelope.fromJson(
              signed(args: {'action': 'click_label', 'label': 'x', 'x': 10})),
          throwsFormatException);
      expect(
          () => UiCommandEnvelope.fromJson(
              signed(args: {'action': 'tap', 'label': 'x'})),
          throwsFormatException);
      final unsigned = signed()..remove('signature');
      expect(() => UiCommandEnvelope.fromJson(unsigned), throwsFormatException);
      expect(
          () => UiCommandEnvelope.fromJson(signed(capability: 'ui.perform')),
          throwsFormatException);
    });
    test('idempotency guard claims once', () {
      final guard = UiIdempotencyGuard(capacity: 2);
      expect(guard.claim('a'), isTrue);
      expect(guard.claim('a'), isFalse);
      expect(guard.claim('b'), isTrue);
    });
    test('audit record carries no values', () {
      final record = uiAuditRecord(
        requestId: 'req-0123456789abcdef',
        capability: 'ui.perform_known',
        packageName: 'com.whatsapp',
        action: 'set_text',
        result: 'ok',
        at: now,
      );
      expect(record.keys,
          containsAll(['requestId', 'capability', 'packageName', 'result']));
      expect(record.toString(), isNot(contains('value')));
    });
  });
}
