import 'dart:convert';
import 'dart:io';

import 'package:companion/src/connection_readiness.dart';
import 'package:flutter_test/flutter_test.dart';

const testToken = 'synthetic-token-not-used-on-a-device';

Future<LocalBridgeHealth> withFakeBridge(
  Future<void> Function(HttpRequest) handler, {
  String? token = testToken,
}) async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  server.listen(handler);
  try {
    return await probeLocalBridge(
      endpoint: Uri.parse('http://127.0.0.1:${server.port}'),
      token: token,
    );
  } finally {
    await server.close(force: true);
  }
}

void main() {
  test('authenticated local health checks exact capability and transport', () async {
    var requested = false;
    final result = await withFakeBridge((request) async {
      requested = true;
      expect(request.method, 'GET');
      expect(request.uri.path, '/v1/health');
      expect(request.headers.value(HttpHeaders.authorizationHeader),
          'Bearer $testToken');
      request.response.write(jsonEncode({
        'ok': true,
        'transport': 'native-loopback',
        'capabilities': ['device.status'],
      }));
      await request.response.close();
    });
    expect(requested, isTrue);
    expect(result, LocalBridgeHealth.ready);
  });

  test('401 is transport reachable but not authenticated', () async {
    final result = await withFakeBridge((request) async {
      request.response.statusCode = HttpStatus.unauthorized;
      await request.response.close();
    });
    expect(result, LocalBridgeHealth.unauthorized);
  });

  test('missing token never makes a request', () async {
    var requested = false;
    final result = await withFakeBridge((request) async {
      requested = true;
      await request.response.close();
    }, token: null);
    expect(result, LocalBridgeHealth.credentialMissing);
    expect(requested, isFalse);
  });

  test('does not follow redirect even to another local service', () async {
    var followed = false;
    final result = await withFakeBridge((request) async {
      if (request.uri.path != '/v1/health') followed = true;
      request.response.statusCode = HttpStatus.found;
      request.response.headers.set(HttpHeaders.locationHeader, '/unexpected');
      await request.response.close();
    });
    expect(result, LocalBridgeHealth.unexpectedResponse);
    expect(followed, isFalse);
  });

  test('rejects nonlocal endpoint without sending credential', () async {
    final result = await probeLocalBridge(
      endpoint: Uri.parse('https://example.invalid:443'),
      token: testToken,
    );
    expect(result, LocalBridgeHealth.unexpectedResponse);
  });

  test('HTTP OK without a real health receipt is not ready', () async {
    final result = await withFakeBridge((request) async {
      request.response.write('{"ok":true,"transport":"native-loopback"}');
      await request.response.close();
    });
    expect(result, LocalBridgeHealth.unexpectedResponse);
  });

  test('error responses never appear in diagnostic summaries', () async {
    final result = await withFakeBridge((request) async {
      request.response.statusCode = HttpStatus.internalServerError;
      request.response.write(testToken);
      await request.response.close();
    });
    expect(result, LocalBridgeHealth.unexpectedResponse);
    expect(result.summary, isNot(contains(testToken)));
  });

  test('safe diagnostic copy only contains allowlisted fields', () {
    final now = DateTime.utc(2026, 12, 30);
    final report = connectionDiagnostics(
      localHealth: LocalBridgeHealth.unauthorized,
      status: {
        'relayStatus': 'connected',
        'relayLastSuccessAt': now.millisecondsSinceEpoch,
        'relayDeviceId': 'private-id',
        'deviceToken': testToken,
        'error': 'private-error',
        'endpoint': 'private-address',
      },
      checkedAt: now,
    );
    expect(report.split('\n'), [
      'local_health=unauthorized',
      'direct_relay_poll=fresh',
      'external_agent_authorization=not_checked',
      'checked_at=2026-12-30T00:00:00.000Z',
    ]);
    expect(report, isNot(contains(testToken)));
    expect(report, isNot(contains('private-')));
  });

  test('relay connected without a successful fresh poll is not ready', () {
    final now = DateTime.utc(2026, 12, 30);
    expect(hasFreshRelayPoll({'relayStatus': 'connected'}, now), isFalse);
    expect(hasFreshRelayPoll({
      'relayStatus': 'connected',
      'relayLastSuccessAt': now.subtract(const Duration(seconds: 31)).millisecondsSinceEpoch,
    }, now), isFalse);
    expect(hasFreshRelayPoll({
      'relayStatus': 'backing-off',
      'relayLastSuccessAt': now.millisecondsSinceEpoch,
    }, now), isFalse);
    expect(hasFreshRelayPoll({
      'relayStatus': 'connected',
      'relayLastSuccessAt': now.add(const Duration(seconds: 1)).millisecondsSinceEpoch,
    }, now), isFalse);
    expect(hasFreshRelayPoll({
      'relayStatus': 'connected',
      'relayLastSuccessAt': now.millisecondsSinceEpoch,
    }, now), isTrue);
  });
}
