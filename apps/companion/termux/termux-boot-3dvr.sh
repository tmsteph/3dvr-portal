#!/data/data/com.termux/files/usr/bin/sh
# 3DVR phone control: Termux:Boot autostart (canonical copy in repo).
# Install as ~/.termux/boot/3dvr-phone-control.sh via install-on-phone.sh.
#
# This is the Termux half of reboot recovery. It is independent of the
# Companion app: Companion's keep-alive FGS provides the phone-local bridge
# on 127.0.0.1:38473 and the direct relay client, while this script
# provides sshd plus the reverse SSH tunnel that creates, on OVH loopback
# only, 127.0.0.1:22106 -> phone sshd:8022 and
# 127.0.0.1:38473 -> Companion bridge:38473. If this script never runs,
# both OVH ports stay dead even when Companion itself restarted fine.
#
# Fixes vs the Dec 2026 ops copy:
# - Detaches with nohup and returns, so Termux:Boot is not blocked forever
#   by the reconnect loop and later boot scripts still run.
# - Single-instance lock, so a boot run plus a manual run cannot fight
#   over ExitOnForwardFailure.
# - BatchMode=yes, so ssh can never hang waiting on a password prompt.
# - Timestamped log at ~/.3dvr/phone-control.log instead of silence.
# No secrets in this file: ssh uses the phone key already authorized on OVH.
set -u

OVH_HOST=${THREEDVR_OVH_HOST:-40.160.137.41}
OVH_USER=${THREEDVR_OVH_USER:-debian}
STATE="$HOME/.3dvr"
LOG="$STATE/phone-control.log"
LOCK="$STATE/phone-control.lock"
mkdir -p "$STATE"

log() { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*" >>"$LOG"; }

# Re-exec detached exactly once. Termux:Boot runs boot scripts in the
# foreground; the reconnect loop must outlive that call.
if [ "${THREEDVR_PHONE_CONTROL_DETACHED:-}" != "1" ]; then
  THREEDVR_PHONE_CONTROL_DETACHED=1 nohup sh "$0" "$@" >>"$LOG" 2>&1 &
  log "boot script detached pid=$!"
  exit 0
fi

# Single instance: flock when available, mkdir lock otherwise.
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK"
  if ! flock -n 9; then
    log "another phone-control loop holds the lock; exiting"
    exit 0
  fi
else
  if ! mkdir "$LOCK.d" 2>/dev/null; then
    log "another phone-control loop holds the lock; exiting"
    exit 0
  fi
  trap 'rmdir "$LOCK.d" 2>/dev/null' EXIT INT TERM
fi

termux-wake-lock >/dev/null 2>&1 || log "termux-wake-lock failed (Termux:API missing?)"

ensure_sshd() {
  if pgrep -x sshd >/dev/null 2>&1; then
    return 0
  fi
  # Fresh sshd each boot: a stale sshd caused session corruption 2026-12-22.
  pkill -x sshd 2>/dev/null || true
  sleep 1
  if sshd >>"$LOG" 2>&1; then
    log "sshd started"
  else
    log "sshd failed to start"
  fi
}

log "phone-control loop starting (ovh=$OVH_USER@$OVH_HOST)"
while true; do
  ensure_sshd
  log "starting reverse tunnel 22106->8022 38473->38473"
  ssh -N \
    -o BatchMode=yes \
    -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
    -o ExitOnForwardFailure=yes -o ConnectTimeout=15 \
    -o StrictHostKeyChecking=accept-new \
    -R 127.0.0.1:22106:localhost:8022 \
    -R 127.0.0.1:38473:localhost:38473 \
    "$OVH_USER@$OVH_HOST" >>"$LOG" 2>&1
  log "reverse tunnel exited rc=$?; retrying in 15s"
  sleep 15
done
