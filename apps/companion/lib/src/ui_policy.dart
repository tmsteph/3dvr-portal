/// Phone UI safety policy: denylist always wins over any allowlist.
///
/// Mirrored in native-spec/android/CompanionUiPolicy.kt. Keep both in sync;
/// test/ui_policy_test.dart seeds a bad allowlist to prove denylist wins.
library;

const uiRelayCapabilities = <String>{
  'ui.snapshot',
  'ui.screenshot',
  'ui.perform_known',
};

/// Packages where a known action may run. Snapshot/screenshot may run on any
/// non-denied package; perform_known is allowlist-only.
const uiActionAllowlist = <String>{
  'tech.threedvr.companion',
  'com.openai.chatgpt',
  'com.google.android.apps.maps',
  'com.google.android.gm',
  'com.android.chrome',
  'com.google.android.calendar',
  'com.samsung.android.calendar',
  'com.sec.android.app.camera',
  'com.google.android.GoogleCamera',
  'com.google.android.apps.messaging',
  'com.samsung.android.messaging',
  'com.android.mms',
  'com.whatsapp',
  'com.whatsapp.w4b',
};

const _deniedExact = <String>{
  'com.android.settings',
  'com.samsung.android.settings',
  'com.android.packageinstaller',
  'com.google.android.packageinstaller',
  'com.samsung.android.packageinstaller',
  'com.android.permissioncontroller',
  'com.google.android.permissioncontroller',
  'com.x8bit.bitwarden',
  'com.agilebits.onepassword',
  'com.stripe.android',
  'com.schwab.mobile',
  'com.capitalone.mobile',
};

/// Substring tokens matched against the lowercased package name. Broad on
/// purpose: a false block is recoverable, a banking tap is not.
const _deniedTokens = <String>[
  'stripe',
  'schwab',
  'capitalone',
  'merrick',
  'bitwarden',
  'onepassword',
  '1password',
  'bank',
  'banking',
  'creditunion',
  'authenticator',
  'passwordmanager',
  'credentialmanager',
  'packageinstaller',
  'settings',
  'wallet',
  'venmo',
  'cashapp',
  'paypal',
  'coinbase',
  'fidelity',
  'vanguard',
  'chase',
  'wellsfargo',
  'bankofamerica',
  'americanexpress',
  'discovercard',
];

bool isDeniedPackage(String? packageName) {
  final pkg = (packageName ?? '').trim().toLowerCase();
  if (pkg.isEmpty) return true; // unknown foreground: fail closed
  if (_deniedExact.contains(pkg)) return true;
  final squashed = pkg.replaceAll(RegExp(r'[^a-z0-9]'), '');
  for (final token in _deniedTokens) {
    final t = token.trim().replaceAll(RegExp(r'[^a-z0-9]'), '');
    if (t.isNotEmpty && squashed.contains(t)) return true;
  }
  return false;
}

bool canObservePackage(String? packageName) => !isDeniedPackage(packageName);

bool canPerformOnPackage(
  String? packageName, {
  Set<String> allowlist = uiActionAllowlist,
}) {
  final pkg = (packageName ?? '').trim();
  if (isDeniedPackage(pkg)) return false; // denylist wins, even if seeded
  return allowlist.contains(pkg);
}

const knownUiActions = <String>{
  'back',
  'home',
  'scroll_forward',
  'scroll_backward',
  'click_label',
  'long_click_label',
  'focus_label',
  'set_text',
};

final _sensitiveLabel = RegExp(
  r'password|passcode|\bpin\b|one[- ]?time|otp|verification code|cvv|cvc|'
  r'card number|account number|routing|social security|\bssn\b|secret|token',
  caseSensitive: false,
);

bool isSensitiveField({
  required bool isPassword,
  String? text,
  String? contentDescription,
  String? viewId,
}) {
  if (isPassword) return true;
  final hay = '${contentDescription ?? ''} ${viewId ?? ''}';
  return _sensitiveLabel.hasMatch(hay);
}

final _longDigits = RegExp(r'\d[\d -]{11,}\d');

/// Redact one snapshot node map in place-copy. Password/sensitive nodes lose
/// text and description; long digit runs (card/account shaped) are masked.
Map<String, Object?> redactSnapshotNode(Map<String, Object?> node) {
  final out = Map<String, Object?>.from(node);
  final sensitive = isSensitiveField(
    isPassword: node['isPassword'] == true,
    text: node['text']?.toString(),
    contentDescription: node['contentDescription']?.toString(),
    viewId: node['viewId']?.toString(),
  );
  if (sensitive) {
    out['text'] = '[redacted]';
    out['contentDescription'] = '[redacted]';
    out['redacted'] = true;
    return out;
  }
  for (final key in ['text', 'contentDescription']) {
    final value = out[key];
    if (value is String) {
      var v = value.replaceAll(_longDigits, '[redacted-number]');
      if (v.length > 160) v = '${v.substring(0, 160)}…';
      out[key] = v;
    }
  }
  return out;
}

List<Map<String, Object?>> redactSnapshotNodes(
  Iterable<Map<String, Object?>> nodes,
) => nodes.map(redactSnapshotNode).toList(growable: false);

/// Bounds of password/sensitive nodes, for blacking out a screenshot.
List<Map<String, Object?>> sensitiveBounds(
  Iterable<Map<String, Object?>> nodes,
) {
  final result = <Map<String, Object?>>[];
  for (final node in nodes) {
    if (!isSensitiveField(
      isPassword: node['isPassword'] == true,
      contentDescription: node['contentDescription']?.toString(),
      viewId: node['viewId']?.toString(),
    )) {
      continue;
    }
    final bounds = node['bounds'];
    if (bounds is Map) {
      result.add(Map<String, Object?>.from(bounds.cast<String, Object?>()));
    }
  }
  return result;
}
