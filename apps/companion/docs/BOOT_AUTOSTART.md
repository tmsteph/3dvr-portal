# Companion boot autostart: diagnosis and reboot test

## Why the restart did not bring ports 22106 / 38473 back

Those two ports are **not** Companion ports and **not** relay ports. They are
loopback listeners on OVH created by a reverse SSH tunnel from Termux on the
phone:

- OVH `127.0.0.1:22106` -> phone Termux `sshd` on 8022
- OVH `127.0.0.1:38473` -> phone Companion bridge on phone-local
  `127.0.0.1:38473`

So both ports returning requires **two independent autostart paths** to work
after reboot + first unlock:

1. **Companion path:** `BOOT_COMPLETED` -> `CompanionStartupReceiver` ->
   `CompanionKeepAliveService` (specialUse FGS) -> local bridge on
   phone-local 38473 + direct relay client. The direct relay needs neither
   tunnel port; if the relay is connected but 22106/38473 are dead, Companion
   restarted fine and the Termux half is the broken one.
2. **Termux path:** Termux:Boot app -> `~/.termux/boot/3dvr-phone-control.sh`
   -> wake-lock + `sshd` + reverse tunnel loop. Companion does not start
   Termux, sshd, or this tunnel.

What was actually wrong, from the Dec 2026 records and code audit:

- The Termux:Boot install was **never confirmed on the phone**. It was built
  server-side Dec 22 with the remaining steps explicitly listed as Thomas
  taps (open Termux:Boot once, paste install script, battery Unrestricted,
  reboot test), and the watchdog has reported the tunnel down since
  Dec 23 05:10 UTC. A restart cannot revive a boot script that was never
  installed, in an app (Termux:Boot) that may never have been opened once —
  Android keeps a never-launched app in stopped state and delivers it no
  boot broadcast. Same for a force-stopped Companion.
- The old install paste **only wrote the boot file** and echoed "installed";
  it never started the tunnel. Even a successful paste left the ports down
  until the next reboot.
- The old boot script blocked Termux:Boot forever in its reconnect loop, had
  no single-instance lock (duplicate loops fight over
  `ExitOnForwardFailure`), no `BatchMode` (ssh could hang on a prompt), and
  no log. The `3dvr-desktop` boot path supervises `mesh-tunnel-*` scripts
  that forward only 22106, so that path alone never restores 38473.
- Companion's receiver swallowed every failure (`runCatching {}`): no log,
  no persisted state, no notification. Its manifest entry omitted actions
  the code claimed to handle, and the code claimed `LOCKED_BOOT_COMPLETED`,
  which cannot work before first unlock because credential-encrypted storage
  (bridge token, relay secrets) is unavailable then.
- No battery-exemption surface existed: no
  `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, no `isIgnoringBatteryOptimizations`
  check, no dashboard guidance. On Samsung, a non-exempt app can be put to
  sleep, killed, and denied background FGS restart — silently, per above.
- The FGS promoted with the untyped `startForeground(id, notification)`
  overload and started bridge/relay/update checks unguarded in `onCreate`,
  so one subsystem throwing at boot could kill the whole service.

## What changed

- `CompanionStartupReceiver`: handles `BOOT_COMPLETED`,
  `MY_PACKAGE_REPLACED`, `USER_PRESENT` (unlock self-heal), legacy
  `QUICKBOOT_POWERON`, and a custom restart action; every attempt is logged
  and persisted (`CompanionBootState`), and a denied start posts a
  tap-to-restart notification. `LOCKED_BOOT_COMPLETED` is deliberately not
  handled (see above); first unlock is the one irreducible human step.
- `CompanionKeepAliveService`: promotes first with the explicit `specialUse`
  type on API 34+, re-promotes on every start, starts bridge/relay/update
  checks independently so one failure cannot kill the FGS, and schedules a
  restart attempt on task removal (Samsung swipe-away).
- `scaffold.sh` manifest: adds `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` and the
  full receiver intent-filter. Receiver stays `exported=false` — these are
  protected system broadcasts delivered by the system uid, and
  `exported=false` stops other apps spoofing the custom restart action.
- Dashboard: "Always-on after reboot" card driven by real native state
  (battery exemption, notification grant, last autostart result), an
  "Allow unrestricted battery" button, and the Samsung never-sleeping /
  Tailscale Always-on steps. `deviceStatus` now carries the same fields.
- `termux/termux-boot-3dvr.sh` + `termux/install-on-phone.sh`: canonical
  in-repo Termux half. Detaches, single-locks, `BatchMode=yes`, logs to
  `~/.3dvr/phone-control.log`, and the installer starts it immediately and
  prints process/log evidence.

Guard test (no Flutter/Android SDK needed):
`python3 apps/companion/tool/check_boot_autostart.py`
Dart unit tests: `flutter test test/boot_readiness_test.dart` (plus the rest
of `flutter test`).

## Thomas taps (one sitting, then reboot test)

1. Install the new Companion build, open it once. On the dashboard card
   "Always-on after reboot", tap **Allow unrestricted battery** and allow it.
   Allow notifications if asked.
2. Samsung never-sleeping: Settings > Battery > Background usage limits >
   Never sleeping apps > **+** add **3DVR Companion, Termux, Termux:Boot,
   Tailscale**.
3. Battery Unrestricted for the other three: Settings > Apps > Termux >
   Battery > Unrestricted. Same for Termux:Boot and Tailscale.
4. Tailscale Always-on: Settings > Connections > More connection settings >
   VPN > gear next to Tailscale > **Always-on VPN on**. Leave **Block
   connections without VPN off**.
5. Open the **Termux:Boot** app once (just open it; nothing to tap inside).
6. In Termux, run the installer once:
   `sh apps/companion/termux/install-on-phone.sh` from a checkout, or paste
   that file's contents. It should print the boot file, an `sshd` process, an
   `ssh -R 22106` process, and fresh log lines.
7. **Reboot test:** reboot the phone, unlock it once, then touch nothing.
   Within a few minutes agents verify from OVH that 22106 and 38473 are
   listening again and the Companion dashboard shows
   `Last autostart: ... (started)` (BOOT_COMPLETED, or USER_PRESENT if the
   unlock self-heal won the race).
   If it fails, the dashboard card + `~/.3dvr/phone-control.log` now say
   which half failed instead of silence.

Note: Android does not start Companion, Termux, or Termux:Boot before the
first unlock after a reboot. That unlock is required every reboot; everything
after it should be automatic.
