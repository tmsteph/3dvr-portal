import 'dart:convert';
import 'dart:io';

/// This probe checks only an authenticated device-local bridge. It cannot
/// establish that an external agent can use the same bridge.
enum LocalBridgeHealth {
  checking,
  ready,
  credentialMissing,
  unauthorized,
  unreachable,
  unexpectedResponse,
}

extension LocalBridgeHealthText on LocalBridgeHealth {
  String get summary => switch (this) {
        LocalBridgeHealth.checking => 'Checking local bridge…',
        LocalBridgeHealth.ready => 'Authenticated local health passed.',
        LocalBridgeHealth.credentialMissing =>
          'Local credential unavailable. Reopen Companion and refresh.',
        LocalBridgeHealth.unauthorized =>
          'Local bridge answered but authentication failed. Reopen Companion and refresh.',
        LocalBridgeHealth.unreachable =>
          'Local bridge did not respond. Open Companion and refresh.',
        LocalBridgeHealth.unexpectedResponse =>
          'Local bridge response was not a valid Companion health receipt.',
      };
}

/// A fresh authenticated relay poll proves a connection between this device
/// and the relay, NOT independent agent authorization or command completion.
bool hasFreshRelayPoll(Map<String, Object?> status, DateTime now) {
  final last = status['relayLastSuccessAt'];
  if (status['relayStatus'] != 'connected' || last is! num ||
      !last.isFinite || last <= 0) {
    return false;
  }
  final age = now.millisecondsSinceEpoch - last.toInt();
  return age >= 0 && age <= const Duration(seconds: 30).inMilliseconds;
}

/// Only fixed fields and the check timestamp are shareable. Raw server state
/// (including device IDs, errors and credentials) is never serialized.
String connectionDiagnostics({
  required LocalBridgeHealth localHealth,
  required Map<String, Object?> status,
  required DateTime? checkedAt,
}) {
  final relay = checkedAt != null && hasFreshRelayPoll(status, checkedAt);
  return 'local_health=${localHealth.name}\n'
      'direct_relay_poll=${relay ? 'fresh' : 'not_verified'}\n'
      'external_agent_authorization=not_checked\n'
      'checked_at=${checkedAt?.toUtc().toIso8601String() ?? 'not_checked'}';
}

/// A small, local-only probe. Never follow redirects or use a proxy; a bearer
/// credential must never leave the device through this diagnostic. Return
/// fixed categories rather than raw exceptions, headers, or response bodies.
Future<LocalBridgeHealth> probeLocalBridge({
  required Uri? endpoint,
  required String? token,
  Duration timeout = const Duration(seconds: 3),
}) async {
  if (token == null || token.trim().isEmpty) {
    return LocalBridgeHealth.credentialMissing;
  }
  if (endpoint == null) return LocalBridgeHealth.unreachable;
  if (endpoint.scheme != 'http' ||
      endpoint.host != '127.0.0.1' ||
      !endpoint.hasPort ||
      endpoint.userInfo.isNotEmpty ||
      endpoint.hasQuery ||
      endpoint.hasFragment ||
      (endpoint.path.isNotEmpty && endpoint.path != '/')) {
    return LocalBridgeHealth.unexpectedResponse;
  }

  final client = HttpClient()
    ..connectionTimeout = timeout
    ..findProxy = (_) => 'DIRECT';
  try {
    return await (() async {
      final request = await client.getUrl(endpoint.replace(path: '/v1/health'));
      request.followRedirects = false;
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      final response = await request.close();
      if (response.statusCode == HttpStatus.unauthorized ||
          response.statusCode == HttpStatus.forbidden) {
        return LocalBridgeHealth.unauthorized;
      }
      if (response.statusCode != HttpStatus.ok) {
        return LocalBridgeHealth.unexpectedResponse;
      }
      final bytes = <int>[];
      await for (final chunk in response) {
        if (bytes.length + chunk.length > 8192) {
          return LocalBridgeHealth.unexpectedResponse;
        }
        bytes.addAll(chunk);
      }
      final decoded = jsonDecode(utf8.decode(bytes));
      if (decoded is! Map ||
          decoded['ok'] != true ||
          (decoded['transport'] != 'loopback' &&
              decoded['transport'] != 'native-loopback') ||
          decoded['capabilities'] is! List ||
          !(decoded['capabilities'] as List).contains('device.status')) {
        return LocalBridgeHealth.unexpectedResponse;
      }
      return LocalBridgeHealth.ready;
    })().timeout(timeout);
  } on FormatException {
    return LocalBridgeHealth.unexpectedResponse;
  } catch (_) {
    return LocalBridgeHealth.unreachable;
  } finally {
    client.close(force: true);
  }
}
