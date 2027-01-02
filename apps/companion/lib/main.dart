import 'dart:io' show Platform;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'src/boot_readiness.dart';
import 'src/connection_readiness.dart';
import 'src/local_bridge_server.dart';
import 'src/platform_bridge.dart';
import 'src/protocol.dart';

void main() => runApp(const CompanionApp());

class CompanionApp extends StatelessWidget {
  const CompanionApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: '3DVR Companion',
      theme: ThemeData(useMaterial3: true),
      home: const CompanionHome(),
    );
  }
}

class CompanionHome extends StatefulWidget {
  const CompanionHome({super.key});

  @override
  State<CompanionHome> createState() => _CompanionHomeState();
}

class _CompanionHomeState extends State<CompanionHome>
    with WidgetsBindingObserver {
  final CompanionPlatformBridge bridge = const CompanionPlatformBridge();
  late final LocalCompanionServer localServer = LocalCompanionServer(bridge: bridge);
  static final Uri androidNativeEndpoint = Uri.parse('http://127.0.0.1:38473');

  Map<String, Object?> status = const {};
  Map<String, Object?> permissionState = const {};
  Map<String, Object?> assistantState = const {};
  Map<String, Object?> voiceAuthorizationState = const {};
  Map<String, Object?> voiceReceipt = const {};
  Map<String, Object?> presenceAudioState = const {};
  Map<String, Object?> overlayState = const {};
  bool loading = true;
  bool preparingVoice = false;
  int refreshGeneration = 0;
  Future<void>? bridgeStartInFlight;
  LocalBridgeHealth localHealth = LocalBridgeHealth.checking;
  DateTime? lastReadinessCheck;
  String? bridgeError;
  String? persistentToken;
  Uri? desktopEndpoint;

  CompanionPlatform get currentPlatform {
    if (Platform.isAndroid) return CompanionPlatform.android;
    if (Platform.isIOS) return CompanionPlatform.ios;
    if (Platform.isMacOS) return CompanionPlatform.macos;
    if (Platform.isWindows) return CompanionPlatform.windows;
    return CompanionPlatform.linux;
  }

  Uri? get activeEndpoint => Platform.isAndroid ? androidNativeEndpoint : desktopEndpoint;
  // Never substitute the desktop server's unrelated token on Android.
  String? get activeToken => Platform.isAndroid ? persistentToken : localServer.token;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    if (!Platform.isAndroid) localServer.stop();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) refresh();
  }

  Future<void> _startLocalBridge() async {
    try {
      if (Platform.isAndroid) {
        persistentToken = await bridge.getBridgeToken();
        if (persistentToken == null || persistentToken!.trim().isEmpty) {
          throw StateError('Persistent Android bridge token unavailable');
        }
        if (mounted) setState(() => bridgeError = null);
        return;
      }
      await localServer.start();
      if (!mounted) {
        await localServer.stop();
        return;
      }
      desktopEndpoint = localServer.endpoint;
      if (mounted) setState(() => bridgeError = null);
    } catch (_) {
      if (Platform.isAndroid) persistentToken = null;
      if (!Platform.isAndroid) desktopEndpoint = null;
      if (mounted) setState(() => bridgeError = 'Local bridge unavailable');
    }
  }

  Future<void> _ensureLocalBridge() async {
    final existing = bridgeStartInFlight;
    if (existing != null) {
      await existing;
      return;
    }
    final pending = _startLocalBridge();
    bridgeStartInFlight = pending;
    try {
      await pending;
    } finally {
      if (identical(pending, bridgeStartInFlight)) bridgeStartInFlight = null;
    }
  }

  Future<void> refresh() async {
    if (!mounted) return;
    final generation = ++refreshGeneration;
    setState(() {
      loading = true;
      localHealth = LocalBridgeHealth.checking;
    });
    await _ensureLocalBridge();
    if (!mounted || generation != refreshGeneration) return;
    final health = await probeLocalBridge(endpoint: activeEndpoint, token: activeToken);
    if (!mounted || generation != refreshGeneration) return;
    try {
      final values = await Future.wait([
        bridge.getDeviceStatus(),
        bridge.getCapabilityStatus(),
        if (Platform.isAndroid) bridge.getAssistantStatus() else Future.value(<String, Object?>{}),
        if (Platform.isAndroid) bridge.getVoiceReceipt() else Future.value(<String, Object?>{}),
        if (Platform.isAndroid) bridge.getPresenceAudioStatus() else Future.value(<String, Object?>{}),
        if (Platform.isAndroid) bridge.getOverlayStatus() else Future.value(<String, Object?>{}),
      ]);
      if (!mounted || generation != refreshGeneration) return;
      setState(() {
        localHealth = health;
        lastReadinessCheck = DateTime.now();
        status = values[0];
        permissionState = values[1];
        assistantState = values[2];
        voiceReceipt = values[3];
        presenceAudioState = values[4];
        overlayState = values[5];
        loading = false;
      });
    } catch (_) {
      if (!mounted || generation != refreshGeneration) return;
      setState(() {
        localHealth = health;
        lastReadinessCheck = DateTime.now();
        status = const {'error': 'Native status unavailable'};
        loading = false;
      });
    }
  }

  Future<void> _copyPairingCommand() async {
    final endpoint = activeEndpoint;
    final token = activeToken;
    if (localHealth != LocalBridgeHealth.ready || endpoint == null ||
        token == null || !RegExp(r'^[A-Za-z0-9_-]{32,128}$').hasMatch(token)) {
      return;
    }
    final command = "pair-companion '$token' '${endpoint.toString()}'";
    await Clipboard.setData(ClipboardData(text: command));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Secret command copied for local Termux only. Do not share it.')),
    );
  }

  Future<void> _copyConnectionDiagnostics() async {
    final report = connectionDiagnostics(
      localHealth: localHealth,
      status: status,
      checkedAt: lastReadinessCheck,
    );
    await Clipboard.setData(ClipboardData(text: report));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Connection diagnostics copied (no credentials)')),
    );
  }

  Future<void> _requestAssistantRole() async {
    final opened = await bridge.requestAssistantRole();
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(opened
            ? 'Choose 3DVR Companion as your assistant, then return here.'
            : 'Android assistant role is unavailable on this device.'),
      ),
    );
  }

  Future<void> _requestMicrophonePermission() async {
    final opened = await bridge.requestMicrophonePermission();
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(opened
            ? 'Allow microphone access in the Android prompt.'
            : 'Microphone permission could not be requested.'),
      ),
    );
  }

  Future<void> _requestPresencePermissions() async {
    await bridge.requestPresencePermissions();
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Allow microphone and notification access, then return here.')),
    );
  }

  Future<void> _togglePresenceAudio() async {
    final recording = presenceAudioState['recording'] == true;
    final result = recording
        ? await bridge.stopPresenceAudio()
        : await bridge.startPresenceAudio();
    if (!mounted) return;
    await refresh();
    final ok = result['ok'] == true;
    if (!ok) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('${result['error'] ?? 'Shared Presence could not start.'}')),
      );
    }
  }

  Future<void> _copyPresenceLink() async {
    final value = presenceAudioState['viewUrl']?.toString() ?? '';
    if (value.isEmpty) return;
    await Clipboard.setData(ClipboardData(text: value));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Private listener link copied')),
    );
  }

  Future<void> _prepareVoiceSession() async {
    setState(() => preparingVoice = true);
    try {
      final result = await bridge.beginVoiceAuthorization();
      if (!mounted) return;
      setState(() {
        voiceAuthorizationState = result;
        preparingVoice = false;
      });
      final ok = result['ok'] == true;
      final expiresAt = result['expiresAt'];
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(ok
              ? 'Voice authorization ready${expiresAt == null ? '' : ' until $expiresAt'}.'
              : 'Voice authorization unavailable: ${result['error'] ?? 'unknown error'}'),
        ),
      );
    } catch (error) {
      if (!mounted) return;
      setState(() {
        voiceAuthorizationState = {'ok': false, 'error': error.toString()};
        preparingVoice = false;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Voice authorization failed: $error')),
      );
    }
  }

  Future<void> _toggleBubble() async {
    final showing = overlayState['bubbleShowing'] == true;
    if (showing) {
      await bridge.stopOverlayBubble();
    } else if (overlayState['overlayGranted'] != true) {
      await bridge.requestOverlayPermission();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Allow display over other apps, then return and start the bubble.'),
        ),
      );
    } else {
      await bridge.startOverlayBubble();
    }
    if (mounted) await refresh();
  }

  Future<void> _setUiKilled(bool killed) async {
    await bridge.setUiKilled(killed);
    if (mounted) await refresh();
  }

  @override
  Widget build(BuildContext context) {
    final capabilities = companionCapabilities
        .where((capability) => capability.platforms.contains(currentPlatform))
        .toList(growable: false);
    final endpoint = activeEndpoint;
    final assistantHeld = assistantState['roleHeld'] == true;
    final assistantAvailable = assistantState['roleAvailable'] == true;
    final assistantActive = assistantState['voiceServiceActive'] == true;
    final assistantServiceReady = assistantState['serviceReady'] == true;
    final relayConnected = !loading &&
        hasFreshRelayPoll(status, lastReadinessCheck ?? DateTime.now());
    final bridgeReady = localHealth == LocalBridgeHealth.ready;
    final accessibilityEnabled = permissionState['accessibilityEnabled'] == true;
    final notificationAccessEnabled = permissionState['notificationAccessEnabled'] == true;
    final microphoneGranted = permissionState['microphoneGranted'] == true;
    final voiceAuthorizationReady = voiceAuthorizationState['ok'] == true;
    final presencePaired = presenceAudioState['paired'] == true;
    final presenceRecording = presenceAudioState['recording'] == true;
    final presenceMicGranted = presenceAudioState['microphoneGranted'] == true;
    final presenceNotificationGranted = presenceAudioState['notificationGranted'] == true;
    final presenceReady = presencePaired && accessibilityEnabled && presenceMicGranted && presenceNotificationGranted;
    final bootReadiness = BootReadiness.fromStatus(status);

    return Scaffold(
      appBar: AppBar(
        title: const Text('3DVR Companion'),
        actions: [
          IconButton(onPressed: refresh, icon: const Icon(Icons.refresh)),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            'Permissioned device assistant',
            style: Theme.of(context).textTheme.headlineSmall,
          ),
          const SizedBox(height: 8),
          Text(
            Platform.isAndroid
                ? 'Android control runs in an always-on native foreground service. This screen is your readiness dashboard.'
                : 'Companion exposes explicit device capabilities to 3DVR Life Ops.',
          ),
          const SizedBox(height: 20),
          if (Platform.isAndroid) ...[
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(relayConnected && assistantHeld ? Icons.auto_awesome : Icons.checklist),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'Daily-driver readiness',
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    const Text('Get the core path green here instead of hunting through setup screens.'),
                    const SizedBox(height: 12),
                    _readinessRow('Local bridge', bridgeReady),
                    _readinessRow('Fresh direct relay poll', relayConnected),
                    const Text('Separate agent authorization and remote command success are not verified by this screen.'),
                    Text(localHealth.summary),
                    if (!relayConnected && !loading)
                      const Text('Direct relay polling is not confirmed. Recheck here; do not share a bridge token to work around this.'),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 8,
                      children: [
                        FilledButton.tonal(
                          onPressed: loading ? null : refresh,
                          child: const Text('Check connection'),
                        ),
                        FilledButton.tonal(
                          onPressed: loading ? null : _copyConnectionDiagnostics,
                          child: const Text('Copy safe diagnostics'),
                        ),
                      ],
                    ),
                    _readinessRow('Android assistant', assistantHeld),
                    _readinessRow('Microphone access', microphoneGranted),
                    _readinessRow('Voice service', assistantActive),
                    _readinessRow('Session service', assistantServiceReady),
                    _readinessRow('Accessibility control', accessibilityEnabled),
                    _readinessRow('Notification access', notificationAccessEnabled),
                    if (!accessibilityEnabled)
                      TextButton(
                        onPressed: bridge.openAccessibilitySettings,
                        child: const Text('Open Accessibility settings'),
                      ),
                    if (!notificationAccessEnabled)
                      TextButton(
                        onPressed: bridge.openNotificationAccessSettings,
                        child: const Text('Open notification access settings'),
                      ),
                    _readinessRow('One-time voice authorization', voiceAuthorizationReady),
                    if (!microphoneGranted) ...[
                      const SizedBox(height: 12),
                      FilledButton.tonalIcon(
                        onPressed: _requestMicrophonePermission,
                        icon: const Icon(Icons.mic_none),
                        label: const Text('Allow microphone'),
                      ),
                    ],
                    const SizedBox(height: 12),
                    FilledButton.icon(
                      onPressed: relayConnected && assistantHeld && microphoneGranted && !preparingVoice
                          ? _prepareVoiceSession
                          : null,
                      icon: preparingVoice
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.mic),
                      label: Text(preparingVoice ? 'Preparing…' : 'Prepare Realtime voice'),
                    ),
                    if (!relayConnected || !assistantHeld || !microphoneGranted) ...[
                      const SizedBox(height: 8),
                      Text(
                        !relayConnected
                            ? 'Connect the direct relay before preparing a Realtime voice session.'
                            : !assistantHeld
                                ? 'Select 3DVR Companion as the Android assistant before preparing voice.'
                                : 'Allow microphone access before preparing voice.',
                      ),
                    ],
                  ],
                ),
              ),
            ),
            const SizedBox(height: 12),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(bootReadiness.companionSideReady
                            ? Icons.restart_alt
                            : Icons.power_settings_new),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'Always-on after reboot',
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Text(bootReadiness.summary),
                    const SizedBox(height: 12),
                    _readinessRow('Battery unrestricted', bootReadiness.batteryExempt),
                    _readinessRow('Bridge notification', bootReadiness.notificationGranted),
                    _readinessRow('Last autostart accepted', bootReadiness.lastStartAccepted),
                    if (bootReadiness.lastBootAction != null)
                      Text('Last autostart: ${bootReadiness.lastBootAction} '
                          '(${bootReadiness.lastBootResult ?? 'unknown'})'),
                    if (!bootReadiness.batteryExempt) ...[
                      const SizedBox(height: 12),
                      FilledButton.icon(
                        onPressed: () async {
                          await bridge.requestBatteryExemption();
                          await refresh();
                        },
                        icon: const Icon(Icons.battery_charging_full),
                        label: const Text('Allow unrestricted battery'),
                      ),
                    ],
                    const SizedBox(height: 12),
                    const Text(
                      'Samsung, one time: Settings > Battery > Background '
                      'usage limits > Never sleeping apps > add 3DVR '
                      'Companion, Termux, Termux:Boot, and Tailscale. '
                      'Then Settings > Connections > More connection '
                      'settings > VPN > Tailscale gear > Always-on VPN on '
                      '(leave Block connections without VPN off). '
                      'Open Termux:Boot once after installing it. '
                      'After every reboot, unlock the phone once: Android '
                      'does not start Companion or Termux before that.',
                    ),
                    const SizedBox(height: 8),
                    FilledButton.tonal(
                      onPressed: bridge.openAppSettings,
                      child: const Text('Open Companion app settings'),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 12),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(presenceRecording ? Icons.graphic_eq : Icons.hearing),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text('Shared Presence', style: Theme.of(context).textTheme.titleMedium),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    const Text('Visible, consent-based ambient audio sharing. The local recording continues if the network drops.'),
                    const SizedBox(height: 10),
                    _readinessRow('Paired to private listener', presencePaired),
                    _readinessRow('Accessibility capture', accessibilityEnabled),
                    _readinessRow('Microphone permission', presenceMicGranted),
                    _readinessRow('Visible notification', presenceNotificationGranted),
                    const SizedBox(height: 12),
                    if (!presenceMicGranted || !presenceNotificationGranted)
                      FilledButton.tonalIcon(
                        onPressed: _requestPresencePermissions,
                        icon: const Icon(Icons.shield_outlined),
                        label: const Text('Allow recording permissions'),
                      ),
                    if (!accessibilityEnabled) ...[
                      const SizedBox(height: 8),
                      FilledButton.tonal(
                        onPressed: bridge.openAccessibilitySettings,
                        child: const Text('Enable Accessibility capture'),
                      ),
                    ],
                    if (presencePaired && (presenceReady || presenceRecording)) ...[
                      const SizedBox(height: 8),
                      FilledButton.icon(
                        onPressed: _togglePresenceAudio,
                        icon: Icon(presenceRecording ? Icons.stop_circle_outlined : Icons.fiber_manual_record),
                        label: Text(presenceRecording ? 'Stop sharing' : 'Start sharing'),
                      ),
                      const SizedBox(height: 8),
                      Text('Upload: ${presenceAudioState['uploadState'] ?? 'idle'}'),
                      if ((presenceAudioState['viewUrl']?.toString() ?? '').isNotEmpty)
                        TextButton.icon(
                          onPressed: _copyPresenceLink,
                          icon: const Icon(Icons.link),
                          label: const Text('Copy private partner link'),
                        ),
                    ] else if (!presencePaired) ...[
                      const SizedBox(height: 8),
                      const Text('Open the one-time pairing link on this phone to connect Shared Presence.'),
                    ],
                  ],
                ),
              ),
            ),
            const SizedBox(height: 12),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        const Icon(Icons.bubble_chart_outlined),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text('Assistant bubble + phone UI control',
                              style: Theme.of(context).textTheme.titleMedium),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'Floating bubble: tap for the assistant session, long-press to kill phone UI control. '
                      'Relay ui.snapshot / ui.screenshot / ui.perform_known are signed and expiring; '
                      'banking, credentials, Settings, and installers are always blocked, password fields are redacted, '
                      'and set_text never touches password fields.',
                    ),
                    const SizedBox(height: 10),
                    _readinessRow('Display over other apps',
                        overlayState['overlayGranted'] == true),
                    _readinessRow('Bubble showing',
                        overlayState['bubbleShowing'] == true),
                    _readinessRow('UI control enabled',
                        overlayState['uiKilled'] != true),
                    const SizedBox(height: 12),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        FilledButton.tonalIcon(
                          onPressed: _toggleBubble,
                          icon: Icon(overlayState['bubbleShowing'] == true
                              ? Icons.visibility_off_outlined
                              : Icons.bubble_chart_outlined),
                          label: Text(overlayState['bubbleShowing'] == true
                              ? 'Hide bubble'
                              : overlayState['overlayGranted'] == true
                                  ? 'Show bubble'
                                  : 'Allow overlay'),
                        ),
                        if (overlayState['uiKilled'] == true)
                          FilledButton.tonalIcon(
                            onPressed: () => _setUiKilled(false),
                            icon: const Icon(Icons.lock_open_outlined),
                            label: const Text('Re-enable UI control'),
                          )
                        else
                          FilledButton.tonalIcon(
                            onPressed: () => _setUiKilled(true),
                            icon: const Icon(Icons.block_outlined),
                            label: const Text('Kill UI control'),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 12),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        const Icon(Icons.record_voice_over),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'Voice round trip',
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'Invoke 3DVR as the Android Assistant and say “Open Maps”. The first release path only admits known app launches.',
                    ),
                    const SizedBox(height: 12),
                    if (!assistantHeld)
                      const Text('First make 3DVR Companion your Android assistant.')
                    else if (!microphoneGranted)
                      const Text('First allow microphone access above.')
                    else
                      const Text('Ready to test. Invoke your Android Assistant gesture or button and speak a supported command.'),
                    if (voiceReceipt.isNotEmpty) ...[
                      const Divider(height: 28),
                      Text('Last voice receipt', style: Theme.of(context).textTheme.titleSmall),
                      const SizedBox(height: 6),
                      Text('Heard: ${voiceReceipt['transcript'] ?? ''}'),
                      Text('Capability: ${voiceReceipt['capability'] ?? ''}'),
                      Text('Target: ${voiceReceipt['target'] ?? ''}'),
                      Text('Result: ${voiceReceipt['ok'] == true ? 'success' : 'blocked/failed'}'),
                      Text('Code: ${voiceReceipt['code'] ?? ''}'),
                      if (voiceReceipt['timestamp'] is num)
                        Text(
                          'At: ${DateTime.fromMillisecondsSinceEpoch((voiceReceipt['timestamp'] as num).toInt()).toLocal()}',
                        ),
                    ],
                  ],
                ),
              ),
            ),
            const SizedBox(height: 12),
          ],
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: loading
                  ? const Center(child: CircularProgressIndicator())
                  : Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Device', style: Theme.of(context).textTheme.titleMedium),
                        const SizedBox(height: 8),
                        Text('Platform: ${currentPlatform.name}'),
                        ...status.entries.map((entry) => Text('${entry.key}: ${entry.value}')),
                      ],
                    ),
            ),
          ),
          if (Platform.isAndroid) ...[
            const SizedBox(height: 12),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(assistantActive ? Icons.record_voice_over : Icons.mic_none),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            '3DVR Android assistant',
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Text(assistantHeld
                        ? '3DVR Companion is selected as the Android assistant.'
                        : 'Make 3DVR the system assistant so Android can keep the voice interaction service available for hands-free use.'),
                    const SizedBox(height: 12),
                    if (assistantAvailable && !assistantHeld)
                      FilledButton.icon(
                        onPressed: _requestAssistantRole,
                        icon: const Icon(Icons.assistant),
                        label: const Text('Make 3DVR my assistant'),
                      )
                    else if (assistantHeld)
                      const Row(
                        children: [
                          Icon(Icons.check_circle_outline),
                          SizedBox(width: 8),
                          Text('Assistant role enabled'),
                        ],
                      )
                    else
                      FilledButton.tonal(
                        onPressed: bridge.openVoiceInputSettings,
                        child: const Text('Open voice input settings'),
                      ),
                    const SizedBox(height: 8),
                    Text('Voice service active: $assistantActive'),
                    Text('Session service ready: $assistantServiceReady'),
                  ],
                ),
              ),
            ),
          ],
          const SizedBox(height: 12),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Local bridge and connection checks', style: Theme.of(context).textTheme.titleMedium),
                  const SizedBox(height: 8),
                  Text(localHealth.summary),
                  if (lastReadinessCheck != null)
                    Text('Checked: ${lastReadinessCheck!.toLocal()}'),
                  const Text('Local health is not proof of remote agent access. The server must separately verify its authorization and device.status.'),
                  const SizedBox(height: 8),
                  FilledButton.tonalIcon(
                    onPressed: loading ? null : refresh,
                    icon: const Icon(Icons.refresh),
                    label: const Text('Check connection'),
                  ),
                  FilledButton.tonalIcon(
                    onPressed: loading ? null : _copyConnectionDiagnostics,
                    icon: const Icon(Icons.copy_all),
                    label: const Text('Copy safe connection diagnostics'),
                  ),
                  const SizedBox(height: 8),
                  if (bridgeError != null)
                    Text('Unavailable: $bridgeError')
                  else if (endpoint == null)
                    const Text('Starting…')
                  else ...[
                    Text('Endpoint: $endpoint'),
                    Text(Platform.isAndroid ? 'Mode: always-on native service' : 'Mode: app-local'),
                    const SizedBox(height: 8),
                    const Text('Recovery fallback only: this local Termux command contains a secret. Never send it in chat or enter it on another device.'),
                    FilledButton.tonalIcon(
                      onPressed: bridgeReady ? _copyPairingCommand : null,
                      icon: const Icon(Icons.copy),
                      label: const Text('Copy local Termux recovery command'),
                    ),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),
          Text('Capabilities', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          for (final capability in capabilities)
            Card(
              child: ListTile(
                leading: Icon(_riskIcon(capability.risk)),
                title: Text(capability.name),
                subtitle: Text(capability.description),
                trailing: Text(capability.risk.name.toUpperCase()),
              ),
            ),
          if (Platform.isAndroid) ...[
            const SizedBox(height: 16),
            FilledButton.tonal(
              onPressed: bridge.openAccessibilitySettings,
              child: const Text('Accessibility settings'),
            ),
            const SizedBox(height: 8),
            FilledButton.tonal(
              onPressed: bridge.openNotificationAccessSettings,
              child: const Text('Notification access settings'),
            ),
          ],
          const SizedBox(height: 16),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('Local permission state'),
                  const SizedBox(height: 8),
                  if (permissionState.isEmpty)
                    const Text('No native permission adapter connected yet.')
                  else
                    ...permissionState.entries
                        .map((entry) => Text('${entry.key}: ${entry.value}')),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

Widget _readinessRow(String label, bool ready) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        children: [
          Icon(
            ready ? Icons.check_circle : Icons.radio_button_unchecked,
            size: 20,
          ),
          const SizedBox(width: 8),
          Expanded(child: Text(label)),
          Text(ready ? 'Ready' : 'Needs setup'),
        ],
      ),
    );

IconData _riskIcon(CompanionRisk risk) => switch (risk) {
      CompanionRisk.green => Icons.check_circle_outline,
      CompanionRisk.yellow => Icons.shield_outlined,
      CompanionRisk.red => Icons.lock_outline,
    };
