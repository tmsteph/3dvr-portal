#!/data/data/com.termux/files/usr/bin/sh
# One-time install in Termux: writes the Termux:Boot entry AND starts it
# now. Safe to re-run. Run from a checkout:
#   sh apps/companion/termux/install-on-phone.sh
# or paste this file's contents into Termux (it embeds the boot script).
#
# The Dec 2026 ops copy only wrote the boot file and echoed "installed";
# nothing started until the next reboot, so a paste looked successful
# while the tunnel stayed down. This version starts the loop immediately
# and prints the evidence to check.
set -eu

mkdir -p "$HOME/.termux/boot" "$HOME/.3dvr"
BOOT="$HOME/.termux/boot/3dvr-phone-control.sh"

# Prefer the sibling canonical script when run from a checkout.
SRC="$(dirname "$0")/termux-boot-3dvr.sh"
if [ -f "$SRC" ]; then
  cp "$SRC" "$BOOT"
else
  cat > "$BOOT" <<'BOOT_SCRIPT'
#!/data/data/com.termux/files/usr/bin/sh
# Embedded copy: keep in sync with apps/companion/termux/termux-boot-3dvr.sh
set -u
OVH_HOST=${THREEDVR_OVH_HOST:-40.160.137.41}
OVH_USER=${THREEDVR_OVH_USER:-debian}
STATE="$HOME/.3dvr"; LOG="$STATE/phone-control.log"; LOCK="$STATE/phone-control.lock"
mkdir -p "$STATE"
log() { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*" >>"$LOG"; }
if [ "${THREEDVR_PHONE_CONTROL_DETACHED:-}" != "1" ]; then
  THREEDVR_PHONE_CONTROL_DETACHED=1 nohup sh "$0" "$@" >>"$LOG" 2>&1 &
  log "boot script detached pid=$!"; exit 0
fi
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK"
  flock -n 9 || { log "another phone-control loop holds the lock; exiting"; exit 0; }
else
  mkdir "$LOCK.d" 2>/dev/null || { log "another phone-control loop holds the lock; exiting"; exit 0; }
  trap 'rmdir "$LOCK.d" 2>/dev/null' EXIT INT TERM
fi
termux-wake-lock >/dev/null 2>&1 || log "termux-wake-lock failed"
ensure_sshd() {
  pgrep -x sshd >/dev/null 2>&1 && return 0
  pkill -x sshd 2>/dev/null || true; sleep 1
  sshd >>"$LOG" 2>&1 && log "sshd started" || log "sshd failed to start"
}
log "phone-control loop starting (ovh=$OVH_USER@$OVH_HOST)"
while true; do
  ensure_sshd
  log "starting reverse tunnel 22106->8022 38473->38473"
  ssh -N -o BatchMode=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
    -o ExitOnForwardFailure=yes -o ConnectTimeout=15 \
    -o StrictHostKeyChecking=accept-new \
    -R 127.0.0.1:22106:localhost:8022 \
    -R 127.0.0.1:38473:localhost:38473 \
    "$OVH_USER@$OVH_HOST" >>"$LOG" 2>&1
  log "reverse tunnel exited rc=$?; retrying in 15s"; sleep 15
done
BOOT_SCRIPT
fi
chmod +x "$BOOT"
echo "installed: $BOOT"
ls -l "$BOOT"

# Start it now, not at next reboot. The script detaches and single-locks,
# so re-running this installer cannot stack duplicate tunnels.
"$BOOT"
sleep 3
echo "--- processes (want sshd + ssh -R 22106) ---"
pgrep -af 'sshd|22106' || echo "none yet; check $HOME/.3dvr/phone-control.log"
echo "--- last log lines ---"
tail -n 5 "$HOME/.3dvr/phone-control.log" 2>/dev/null || true
echo
echo "Still required, one time, by hand:"
echo "1. Open the Termux:Boot app once (Android requires it)."
echo "2. Settings > Apps > Termux > Battery > Unrestricted."
echo "   Same for Termux:Boot, 3DVR Companion, and Tailscale."
echo "3. Settings > Battery > Background usage limits > Never sleeping"
echo "   apps > add Termux, Termux:Boot, 3DVR Companion, Tailscale."
echo "4. Reboot test: reboot, unlock once, touch nothing else."
