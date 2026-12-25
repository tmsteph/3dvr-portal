import 'dart:convert';

import 'ui_policy.dart';

/// Signed, expiring, idempotent relay envelope for ui.* capabilities.
///
/// Signature: hex HMAC-SHA256, key = the device relay token (known only to
/// the relay server and this phone), over:
///   v1\n<requestId>\n<capability>\n<expiresAtEpochMs>\n<canonicalJson(args)>
/// The relay server must sign; unsigned ui.* commands fail closed.
/// Mirrored in CompanionUiPolicy.kt (verifyUiSignature).
class UiCommandEnvelope {
  const UiCommandEnvelope({
    required this.requestId,
    required this.capability,
    required this.expiresAt,
    required this.arguments,
    required this.signature,
  });

  final String requestId;
  final String capability;
  final DateTime expiresAt;
  final Map<String, Object?> arguments;
  final String signature;

  static const maxLifetime = Duration(seconds: 120);

  factory UiCommandEnvelope.fromJson(Map<String, Object?> json) {
    final requestId = json['requestId'];
    final capability = json['capabilityId'] ?? json['capability'];
    final expiresRaw = json['expiresAt'];
    final signature = json['signature'];
    final argsRaw = json['arguments'];
    if (requestId is! String || requestId.length < 16 || requestId.length > 86) {
      throw const FormatException('requestId length invalid');
    }
    if (capability is! String || !uiRelayCapabilities.contains(capability)) {
      throw const FormatException('unknown ui capability');
    }
    final expiresMs = expiresRaw is num
        ? expiresRaw.toInt()
        : DateTime.tryParse(expiresRaw?.toString() ?? '')
            ?.millisecondsSinceEpoch;
    if (expiresMs == null) throw const FormatException('expiresAt invalid');
    if (signature is! String ||
        !RegExp(r'^[0-9a-f]{64}$').hasMatch(signature)) {
      throw const FormatException('signature required');
    }
    final arguments = argsRaw is Map
        ? Map<String, Object?>.from(argsRaw.cast<String, Object?>())
        : <String, Object?>{};
    if (capability == 'ui.perform_known') {
      final action = arguments['action']?.toString() ?? '';
      if (!knownUiActions.contains(action)) {
        throw const FormatException('unknown known-action');
      }
      // No coordinates, selectors, or view ids over the relay. Ever.
      for (final banned in ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'viewId', 'selector']) {
        if (arguments.containsKey(banned)) {
          throw FormatException('argument $banned not allowed');
        }
      }
      final label = arguments['label']?.toString() ?? '';
      if (action.endsWith('_label') || action == 'set_text') {
        if (label.isEmpty || label.length > 80) {
          throw const FormatException('label required (<=80 chars)');
        }
      }
      if (action == 'set_text') {
        final value = arguments['value'];
        if (value is! String || value.length > 1000) {
          throw const FormatException('set_text value invalid');
        }
      }
    }
    return UiCommandEnvelope(
      requestId: requestId,
      capability: capability,
      expiresAt: DateTime.fromMillisecondsSinceEpoch(expiresMs, isUtc: true),
      arguments: arguments,
      signature: signature,
    );
  }

  String get canonical =>
      'v1\n$requestId\n$capability\n${expiresAt.millisecondsSinceEpoch}\n'
      '${canonicalJson(arguments)}';

  bool verifySignature(String deviceToken) =>
      constantTimeEquals(hmacSha256Hex(deviceToken, canonical), signature);

  void checkFresh(DateTime now) {
    final n = now.toUtc();
    if (!expiresAt.isAfter(n)) throw const FormatException('ui command expired');
    if (expiresAt.isAfter(n.add(maxLifetime))) {
      throw const FormatException('ui command expiry too far out');
    }
  }
}

String canonicalJson(Object? value) {
  if (value == null) return 'null';
  if (value is bool || value is num) return jsonEncode(value);
  if (value is String) return jsonEncode(value);
  if (value is List) return '[${value.map(canonicalJson).join(',')}]';
  if (value is Map) {
    final keys = value.keys.map((k) => k.toString()).toList()..sort();
    return '{${keys.map((k) => '${jsonEncode(k)}:${canonicalJson(value[k])}').join(',')}}';
  }
  return jsonEncode(value.toString());
}

bool constantTimeEquals(String a, String b) {
  if (a.length != b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.codeUnitAt(i) ^ b.codeUnitAt(i);
  }
  return diff == 0;
}

/// Idempotency: a requestId executes at most once (bounded memory).
class UiIdempotencyGuard {
  UiIdempotencyGuard({this.capacity = 256});
  final int capacity;
  final List<String> _order = [];
  final Set<String> _seen = {};

  bool claim(String requestId) {
    if (!_seen.add(requestId)) return false;
    _order.add(requestId);
    while (_order.length > capacity) {
      _seen.remove(_order.removeAt(0));
    }
    return true;
  }
}

/// Audit record: ids/capability/package/result only. Never label values,
/// set_text values, snapshot text, or screenshot bytes.
Map<String, Object?> uiAuditRecord({
  required String requestId,
  required String capability,
  required String? packageName,
  required String result,
  String? action,
  required DateTime at,
}) =>
    {
      'at': at.toUtc().toIso8601String(),
      'requestId': requestId,
      'capability': capability,
      'packageName': packageName,
      if (action != null) 'action': action,
      'result': result,
    };

String hmacSha256Hex(String key, String message) {
  List<int> keyBytes = utf8.encode(key);
  if (keyBytes.length > 64) keyBytes = sha256(keyBytes);
  final padded = List<int>.filled(64, 0)..setAll(0, keyBytes);
  final inner = sha256([
    ...padded.map((b) => b ^ 0x36),
    ...utf8.encode(message),
  ]);
  final outer = sha256([...padded.map((b) => b ^ 0x5c), ...inner]);
  return outer.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
}

const _k = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
];

List<int> sha256(List<int> input) {
  final h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  final data = List<int>.from(input);
  final bitLen = input.length * 8;
  data.add(0x80);
  while (data.length % 64 != 56) data.add(0);
  for (var i = 7; i >= 0; i--) data.add((bitLen >> (8 * i)) & 0xff);
  int rotr(int x, int n) => ((x >> n) | (x << (32 - n))) & 0xffffffff;
  for (var chunk = 0; chunk < data.length; chunk += 64) {
    final w = List<int>.filled(64, 0);
    for (var i = 0; i < 16; i++) {
      final j = chunk + i * 4;
      w[i] = (data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3];
    }
    for (var i = 16; i < 64; i++) {
      final s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
      final s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) & 0xffffffff;
    }
    var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (var i = 0; i < 64; i++) {
      final s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      final ch = (e & f) ^ ((~e & 0xffffffff) & g);
      final t1 = (hh + s1 + ch + _k[i] + w[i]) & 0xffffffff;
      final s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      final maj = (a & b) ^ (a & c) ^ (b & c);
      final t2 = (s0 + maj) & 0xffffffff;
      hh = g; g = f; f = e; e = (d + t1) & 0xffffffff;
      d = c; c = b; b = a; a = (t1 + t2) & 0xffffffff;
    }
    h[0] = (h[0] + a) & 0xffffffff; h[1] = (h[1] + b) & 0xffffffff;
    h[2] = (h[2] + c) & 0xffffffff; h[3] = (h[3] + d) & 0xffffffff;
    h[4] = (h[4] + e) & 0xffffffff; h[5] = (h[5] + f) & 0xffffffff;
    h[6] = (h[6] + g) & 0xffffffff; h[7] = (h[7] + hh) & 0xffffffff;
  }
  return [for (final v in h) ...[(v >> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]];
}
