#!/usr/bin/env bash
set -euo pipefail

repo="${1:-}"
ref="${2:-main}"
sha="${3:-}"
port="${4:-4320}"

if [ -z "$repo" ] || [ ! -d "$repo/.git" ]; then
  echo 'Usage: deploy-self-host-portal.sh <repo-root> [ref] [sha] [port]' >&2
  exit 2
fi

# Keep privileged installation from making source Git metadata root-owned.
source_owner="$(stat -c %U "$repo")"
git_repo() {
  if [ "$(id -u)" = 0 ] && [ "$source_owner" != root ]; then
    runuser -u "$source_owner" -- /usr/bin/git -C "$repo" "$@"
  else
    /usr/bin/git -C "$repo" "$@"
  fi
}
if [ -z "$sha" ]; then sha="$(git_repo rev-parse "$ref")"; fi
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo 'Release requires a full commit SHA.' >&2; exit 2; }
git_repo fetch --force origin "$ref"
git_repo cat-file -e "$sha^{commit}"

if [ "$(id -u)" = 0 ]; then
  base="${THREEDVR_PORTAL_PRODUCTION_DIR:-/opt/3dvr-portal-production}"
else
  base="${THREEDVR_PORTAL_PRODUCTION_DIR:-$HOME/.3dvr/portal-production}"
fi
releases="$base/releases"
release="$releases/$sha"
current="$base/current"
state="$base/state"
config_dir="${THREEDVR_CONFIG_DIR:-$HOME/.3dvr/config}"
common_env="$config_dir/env"
portal_env="$config_dir/portal.env"
portal_secrets_env="$config_dir/portal-secrets.env"

mkdir -p "$releases" "$state" "$config_dir"
# Serialize workflow, control-plane, and manual releases on the host.
exec 9>"$state/deploy.lock"
flock -w 900 9 || { echo 'Another deployment owns the release lock.' >&2; exit 3; }
chmod 700 "$config_dir" 2>/dev/null || true

presence_audio_dir="$state/presence-audio"
mkdir -p "$presence_audio_dir"
chmod 700 "$presence_audio_dir" 2>/dev/null || true
touch "$portal_secrets_env"
chmod 600 "$portal_secrets_env" 2>/dev/null || true

ensure_presence_secret() {
  local key="$1" bytes="$2"
  grep -q "^${key}=" "$portal_secrets_env" 2>/dev/null && return 0
  printf '%s=%s\n' "$key" "$(openssl rand -hex "$bytes")" >> "$portal_secrets_env"
}
ensure_presence_secret PRESENCE_AUDIO_UPLOAD_TOKEN 32
ensure_presence_secret PRESENCE_AUDIO_VIEW_TOKEN 32
ensure_presence_secret PRESENCE_AUDIO_PAIR_TOKEN 24
if [ "$(id -u)" = 0 ] && [ "$HOME" = /home/debian ] && id debian >/dev/null 2>&1; then
  chown debian:debian "$config_dir" "$portal_secrets_env" 2>/dev/null || true
  chmod 600 "$portal_secrets_env" 2>/dev/null || true
  if [ -f "$common_env" ]; then
    chown debian:debian "$common_env" 2>/dev/null || true
    chmod 600 "$common_env" 2>/dev/null || true
  fi
fi

if [ ! -d "$release" ]; then
  tmp="$releases/.tmp-$sha-$$"
  rm -rf "$tmp"
  mkdir -p "$tmp"
  git_repo archive "$sha" | tar -x -C "$tmp"
  npm --prefix "$tmp" ci --omit=dev
  # operator-core ships TypeScript and the Gate 1 planner loads its compiled
  # dist at runtime. Build it into the release so a deployment never ships an
  # unbuilt planner; set -e aborts the deployment if the build fails.
  npm --prefix "$tmp/operator-core/operator-core" ci --no-audit --no-fund
  npm --prefix "$tmp/operator-core/operator-core" run build
  test -f "$tmp/operator-core/operator-core/dist/core.js"
  mv "$tmp" "$release"
fi

wait_for_release() {
  local base_url="$1"
  local expected_sha="$2"
  local health
  for _ in $(seq 1 30); do
    health="$(curl -fsS "$base_url/__3dvr-health" 2>/dev/null || true)"
    if printf '%s' "$health" | grep -Fq "\"sha\":\"$expected_sha\""; then
      return 0
    fi
    sleep 1
  done
  return 1
}

validate_candidate_free_site_storage() {
  local log="$1"
  [ -f "$log" ] || return 1
  if grep -Fxq '{"event":"free-site-storage","ready":false}' "$log"; then return 1; fi
  grep -Fxq '{"event":"free-site-storage","ready":true}' "$log"
}

validate_workboard() {
  local base_url="$1"
  local html feed
  html="$(curl -fsS --retry 3 --retry-delay 1 "$base_url/workboard/")" || return 1
  [[ "$html" == *'id="page-title"'* && "$html" == *'id="dispatch-form"'* ]] || return 1

  # The Workboard shell is release-critical; its external GitHub feed is not.
  # A temporary GitHub API outage or rate limit should degrade the feed rather
  # than roll back otherwise healthy portal releases.
  if feed="$(curl -fsS --retry 2 --retry-delay 1 "$base_url/api/workboard/github" 2>/dev/null)"; then
    if ! printf '%s' "$feed" | node -e 'let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s); if(!p.ok||!Array.isArray(p.items)) throw new Error("invalid Workboard GitHub feed");})' 2>/dev/null; then
      echo 'Workboard GitHub feed returned an invalid payload during deploy validation; continuing because the Workboard shell is healthy.' >&2
    fi
  else
    echo 'Workboard GitHub feed unavailable during deploy validation; continuing because the Workboard shell is healthy.' >&2
  fi
  return 0
}

validate_critical_routes() {
  local base_url="$1" html actual expected status
  html="$(curl -fsS --max-time 10 "$base_url/operator/")" || return 1
  [[ "$html" == *'Message your operator'* ]] || return 1
  actual="$(curl -fsS --max-time 10 "$base_url/" | sha256sum | awk '{print $1}')" || return 1
  expected="$(sha256sum "$release/index.html" | awk '{print $1}')"
  [ "$actual" = "$expected" ] || return 1
  if [ -f "$release/needle-edge/index.html" ]; then
    actual="$(curl -fsS --max-time 10 "$base_url/needle-edge/" | sha256sum | awk '{print $1}')" || return 1
    expected="$(sha256sum "$release/needle-edge/index.html" | awk '{print $1}')"
    [ "$actual" = "$expected" ] || return 1
  fi
  status="$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$base_url/package.json")" || return 1
  [ "$status" = 404 ]
}

atomic_current() {
  ln -s "$1" "$base/.current-$$" || return 1
  mv -Tf "$base/.current-$$" "$current"
}

prune_releases() {
  local path name count=0
  while IFS= read -r path; do
    name="$(basename "$path")"
    [[ "$name" =~ ^[0-9a-f]{40}$ ]] || continue
    count=$((count + 1))
    [ "$count" -le 6 ] && continue
    [ "$path" = "$release" ] && continue
    [ "$path" = "$previous_release" ] && continue
    # Only reproducible immutable SHA releases; never state/config or symlinks.
    rm -rf -- "$path"
  done < <(find "$releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' | sort -nr | cut -d' ' -f2-)
}

candidate_port="${THREEDVR_PORTAL_CANDIDATE_PORT:-$((port + 1000))}"
if ! [[ "$candidate_port" =~ ^[0-9]+$ ]] || [ "$candidate_port" -lt 1 ] || [ "$candidate_port" -gt 65535 ] || [ "$candidate_port" -eq "$port" ]; then
  echo "Invalid candidate port: $candidate_port" >&2
  exit 2
fi
candidate_log="$state/candidate-$sha.log"
candidate_pid=''

cleanup_candidate() {
  if [ -n "$candidate_pid" ]; then
    kill "$candidate_pid" 2>/dev/null || true
    wait "$candidate_pid" 2>/dev/null || true
    candidate_pid=''
  fi
}
trap cleanup_candidate EXIT

(
  set -a
  [ -f "$common_env" ] && . "$common_env"
  [ -f "$portal_env" ] && . "$portal_env"
  [ -f "$portal_secrets_env" ] && . "$portal_secrets_env"
  set +a
  export PORT="$candidate_port"
  export HOST=127.0.0.1
  export PORTAL_ROOT="$release"
  export PORTAL_RELEASE_REF="$ref"
  export PORTAL_RELEASE_SHA="$sha"
  export PRESENCE_AUDIO_DIR="$presence_audio_dir"
  cd "$release"
  exec node scripts/self-host-server.mjs 9>&-
) >"$candidate_log" 2>&1 &
candidate_pid=$!

candidate_url="http://127.0.0.1:$candidate_port"
if ! wait_for_release "$candidate_url" "$sha"; then
  echo 'Candidate 3DVR portal release did not become healthy.' >&2
  tail -n 100 "$candidate_log" >&2 2>/dev/null || true
  exit 4
fi
# Generic portal health deliberately remains available when intake storage fails.
# Require the fresh candidate startup receipt before changing the live release.
if ! validate_candidate_free_site_storage "$candidate_log"; then
  echo 'Candidate free-site storage readiness not established; production is untouched.' >&2
  exit 4
fi
if ! validate_workboard "$candidate_url"; then
  echo 'Candidate 3DVR portal release failed Workboard validation.' >&2
  tail -n 100 "$candidate_log" >&2 2>/dev/null || true
  exit 4
fi
if ! validate_critical_routes "$candidate_url"; then
  echo 'Candidate critical routes failed; production is untouched.' >&2
  exit 4
fi
cleanup_candidate
trap - EXIT

previous_release="$(readlink -f "$current" 2>/dev/null || true)"
previous_env="$state/portal.env.before-$sha-$$"
had_previous_env=false
if [ -f "$portal_env" ]; then
  cp "$portal_env" "$previous_env"
  chmod 600 "$previous_env"
  had_previous_env=true
fi

start_with_systemd() {
  [ "$(id -u)" = 0 ] || return 1
  command -v systemctl >/dev/null 2>&1 || return 1
  cat > /etc/systemd/system/3dvr-portal.service <<EOF || return 1
[Unit]
Description=3DVR self-hosted portal
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$current
EnvironmentFile=-$common_env
EnvironmentFile=$portal_env
EnvironmentFile=-$portal_secrets_env
EnvironmentFile=-/etc/3dvr/secrets-broker/portal.env
ExecStart=/usr/bin/env node $current/scripts/self-host-server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload || return 1
  systemctl enable --now 3dvr-portal.service || return 1
  systemctl restart 3dvr-portal.service
}

install_systemd_crons() {
  [ "$(id -u)" = 0 ] || return 0
  command -v systemctl >/dev/null 2>&1 || return 0

  cat > /etc/systemd/system/3dvr-growth-homepage-cron.service <<EOF
[Unit]
Description=3DVR homepage growth cron
After=3dvr-portal.service
Requires=3dvr-portal.service

[Service]
Type=oneshot
EnvironmentFile=-$common_env
EnvironmentFile=$portal_env
EnvironmentFile=-$portal_secrets_env
EnvironmentFile=-/etc/3dvr/secrets-broker/portal.env
ExecStart=/bin/sh -lc 'enabled="\$(echo "\${GROWTH_HOMEPAGE_CRON_ENABLED:-false}" | tr "[:upper:]" "[:lower:]")"; case "\$enabled" in 1|true|yes|on) ;; *) exit 0 ;; esac; token="\${CRON_SECRET:-\${GROWTH_HOMEPAGE_CRON_SECRET:-}}"; [ -n "\$token" ] || exit 0; exec /usr/bin/curl -fsS --max-time 180 -H "Authorization: Bearer \$token" "http://127.0.0.1:\${PORT:-4320}/api/growth/homepage-hero-cron"'
EOF

  cat > /etc/systemd/system/3dvr-growth-homepage-cron.timer <<'EOF'
[Unit]
Description=Run 3DVR homepage growth cron daily

[Timer]
OnCalendar=*-*-* 02:43:00 UTC
Persistent=true
RandomizedDelaySec=30

[Install]
WantedBy=timers.target
EOF

  cat > /etc/systemd/system/3dvr-money-autopilot-cron.service <<EOF
[Unit]
Description=3DVR money autopilot cron
After=3dvr-portal.service
Requires=3dvr-portal.service

[Service]
Type=oneshot
EnvironmentFile=-$common_env
EnvironmentFile=$portal_env
EnvironmentFile=-$portal_secrets_env
EnvironmentFile=-/etc/3dvr/secrets-broker/portal.env
ExecStart=/bin/sh -lc 'token="\${MONEY_AUTOPILOT_TOKEN:-}"; [ -n "\$token" ] || exit 0; exec /usr/bin/curl -fsS --max-time 900 -H "Authorization: Bearer \$token" "http://127.0.0.1:\${PORT:-4320}/api/money/autopilot-cron"'
EOF

  cat > /etc/systemd/system/3dvr-money-autopilot-cron.timer <<'EOF'
[Unit]
Description=Run 3DVR money autopilot cron on weekdays

[Timer]
OnCalendar=Mon..Fri *-*-* 16:17:00 UTC
Persistent=true
RandomizedDelaySec=30

[Install]
WantedBy=timers.target
EOF

  systemctl daemon-reload
  systemctl enable --now 3dvr-growth-homepage-cron.timer 3dvr-money-autopilot-cron.timer
}
start_with_tmux() {
  local session=3dvr-portal-production
  local log="$state/server.log"
  local current_q common_env_q portal_env_q portal_secrets_env_q log_q command
  command -v tmux >/dev/null 2>&1 || {
    echo 'Neither systemd nor tmux is available for the portal service.' >&2
    return 3
  }
  tmux kill-session -t "$session" 2>/dev/null || true
  printf -v current_q '%q' "$current"
  printf -v common_env_q '%q' "$common_env"
  printf -v portal_env_q '%q' "$portal_env"
  printf -v portal_secrets_env_q '%q' "$portal_secrets_env"
  printf -v log_q '%q' "$log"
  command="set -e; set -a; if [ -f $common_env_q ]; then . $common_env_q; fi; . $portal_env_q; if [ -f $portal_secrets_env_q ]; then . $portal_secrets_env_q; fi; set +a; cd $current_q; exec node scripts/self-host-server.mjs >>$log_q 2>&1"
  tmux new-session -d -s "$session" /bin/bash -c "$command"
}

live_backend=''

restart_live_service() {
  case "$live_backend" in
    systemd)
      # A failed restart does not prove systemd has stopped the service.
      # Keep rollback on the selected backend to avoid two active writers.
      systemctl restart 3dvr-portal.service
      ;;
    tmux)
      start_with_tmux
      ;;
    *)
      return 1
      ;;
  esac
}

rollback_live() {
  [ "$promoted" = true ] || return 0
  promoted=false
  echo 'Rolling back the failed 3DVR portal release.' >&2
  if [ -n "$previous_release" ] && [ -d "$previous_release" ]; then
    atomic_current "$previous_release" || return 1
    if [ "$had_previous_env" = true ]; then
      cp "$previous_env" "$portal_env" || return 1
      chmod 600 "$portal_env" || return 1
    else
      rm -f "$portal_env" || return 1
    fi
    restart_live_service || return 1
  else
    if [ "$(id -u)" = 0 ] && command -v systemctl >/dev/null 2>&1; then
      systemctl stop 3dvr-portal.service || return 1
    fi
    if command -v tmux >/dev/null 2>&1; then
      tmux kill-session -t 3dvr-portal-production 2>/dev/null || true
    fi
  fi
}

promoted=false
validated=false
finish_deploy() {
  local status=$?
  trap - EXIT INT TERM
  cleanup_candidate
  if [ "$promoted" = true ] && [ "$validated" != true ]; then
    if ! rollback_live; then
      echo 'Rollback failed; retaining recovery environment for manual recovery.' >&2
      exit 7
    fi
    [ "$status" != 0 ] || status=4
  fi
  rm -f "$previous_env" "$base/.current-$$"
  exit "$status"
}
trap finish_deploy EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [ "$(id -u)" = 0 ] && command -v systemctl >/dev/null 2>&1; then live_backend=systemd; fi

promoted=true
atomic_current "$release"

cat > "$portal_env.tmp" <<EOF
PORT=$port
HOST=127.0.0.1
PORTAL_ROOT=$current
PORTAL_RELEASE_REF=$ref
PORTAL_RELEASE_SHA=$sha
PRESENCE_AUDIO_DIR=$presence_audio_dir
THREEDVR_CONTROL_NODE=${THREEDVR_CONTROL_NODE:-}
LEGACY_API_ORIGIN=${LEGACY_API_ORIGIN:-https://3dvr-portal.vercel.app}
THREEDVR_OUTREACH_SUPPRESSION_ENFORCED=true
THREEDVR_OUTREACH_REQUIRE_PERSONAL_SENT_CHECK=true
THREEDVR_PERSONAL_SENT_CHECK_MAX_AGE_HOURS=24
EOF

# Preserve private runtime values already provisioned by an operator or workflow.
# Never overwrite them with empty values and never print them.
for key in OPENAI_API_KEY AI_GATEWAY_API_KEY THREEDVR_CLOUDFLARE_TUNNEL_TOKEN GOOGLE_OAUTH_CLIENT_ID GOOGLE_OAUTH_CLIENT_SECRET GMAIL_USER GMAIL_APP_PASSWORD; do
  value="${!key:-}"
  # The persistent private layer is the source of truth for provisioned secrets.
  # Prefer it over an older rendered portal.env so deploys cannot silently drop
  # credentials when the GitHub secret is intentionally absent.
  if [ -z "$value" ] && [ -f "$portal_secrets_env" ]; then
    value="$(sed -n "s/^${key}=//p" "$portal_secrets_env" | tail -n1)"
  fi
  if [ -z "$value" ] && [ "$had_previous_env" = true ]; then
    value="$(sed -n "s/^${key}=//p" "$previous_env" | tail -n1)"
  fi
  if [ -z "$value" ] && [ -f "$common_env" ]; then
    value="$(sed -n "s/^${key}=//p" "$common_env" | tail -n1)"
  fi
  if [ -n "$value" ]; then
    printf '%s=%s\n' "$key" "$value" >> "$portal_env.tmp"
  fi
done

# Candidate and live both load the rendered portal.env. Preserve the exact
# existing storage assignments (including quotes, ordering and explicit empty
# values) rather than deriving a new database or release root at promotion.
# The common and private env layers are left untouched. Do not print paths.
if [ "$had_previous_env" = true ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      PORTAL_FREE_SITE_INTAKE_DB=*|PORTAL_FREE_SITE_RELEASE_ROOT=*)
        printf '%s\n' "$line" >> "$portal_env.tmp" ;;
    esac
  done < "$previous_env"
fi
mv "$portal_env.tmp" "$portal_env"
chmod 600 "$portal_env"
if [ "$(id -u)" = 0 ] && [ "$HOME" = /home/debian ] && id debian >/dev/null 2>&1; then
  chown debian:debian "$portal_env" 2>/dev/null || true
fi

if [ "$(id -u)" = 0 ] && [ -f "$current/ops/secrets-broker/install.sh" ]; then
  bash "$current/ops/secrets-broker/install.sh"
  for required in policy.json agents.json bitwarden.env portal.env portal.token; do
    [ -f "/etc/3dvr/secrets-broker/$required" ] || { echo "Secrets broker provisioning did not create $required" >&2; exit 6; }
  done
fi

# Do not start a second backend after a partially successful systemd start.
# The EXIT trap handles failed promotion using the selected backend.
if [ "$live_backend" = systemd ]; then
  start_with_systemd || { echo "Systemd portal startup failed; rolling back." >&2; exit 4; }
else
  live_backend=tmux
  start_with_tmux || exit 4
fi
if [ "$live_backend" = systemd ]; then
  install_systemd_crons
fi

live_url="http://127.0.0.1:$port"
if ! wait_for_release "$live_url" "$sha"; then
  echo '3DVR portal service did not become healthy.' >&2
  systemctl status 3dvr-portal.service --no-pager 2>/dev/null || true
  [ -f "$state/server.log" ] && tail -n 100 "$state/server.log" >&2 || true
  exit 4
fi

if ! validate_workboard "$live_url"; then
  echo 'Live 3DVR portal release failed Workboard validation.' >&2
  exit 4
fi
if ! validate_critical_routes "$live_url"; then
  echo 'Live critical-route validation failed.' >&2
  exit 4
fi

cloudflared="$(command -v cloudflared || true)"
if [ -z "$cloudflared" ]; then
  if [ "$(id -u)" = 0 ]; then cloudflared=/usr/local/bin/cloudflared; else cloudflared="$base/bin/cloudflared"; fi
  mkdir -p "$(dirname "$cloudflared")"
  case "$(uname -m)" in
    x86_64|amd64) cf_arch=amd64 ;;
    aarch64|arm64) cf_arch=arm64 ;;
    *) echo "Unsupported cloudflared architecture: $(uname -m)" >&2; exit 5 ;;
  esac
  curl -fsSL --retry 3 --connect-timeout 10 "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$cf_arch" -o "$cloudflared.tmp"
  chmod +x "$cloudflared.tmp"
  mv "$cloudflared.tmp" "$cloudflared"
fi

set -a
[ -f "$common_env" ] && . "$common_env"
. "$portal_env"
set +a

public_portal_ready() {
  local url="$1"
  local health operator_html options private_status homepage_hash expected_homepage_hash
  health="$(curl -fsS --max-time 5 "$url/__3dvr-health" 2>/dev/null || true)"
  [ -n "$health" ] || return 1
  printf '%s' "$health" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const x=JSON.parse(s);if(!x.ok||x.sha!==process.argv[1]||x.operatorApi!=="native")process.exit(1)}catch{process.exit(1)}})' "$sha" || return 1

  # Health can be routed to self-host while the public root is still an older
  # Vercel/static release. Verify the actual homepage artifact, not just API health.
  homepage_hash="$(curl -fsS --max-time 5 "$url/" 2>/dev/null | sha256sum | awk '{print $1}' || true)"
  expected_homepage_hash="$(sha256sum "$current/index.html" | awk '{print $1}')"
  [ -n "$homepage_hash" ] && [ "$homepage_hash" = "$expected_homepage_hash" ] || return 1

  operator_html="$(curl -fsS --max-time 5 "$url/operator/" 2>/dev/null || true)"
  [[ "$operator_html" == *'Message your operator'* ]] || return 1
  options="$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' -X OPTIONS "$url/api/openai-site?provider=operator" 2>/dev/null || true)"
  [ "$options" = 200 ] || return 1
  private_status="$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url/package.json" 2>/dev/null || true)"
  [ "$private_status" = 404 ]
}

portal_url=''
canonical_portal_url="${THREEDVR_PORTAL_CANONICAL_URL:-https://portal.3dvr.tech}"
for _ in $(seq 1 6); do
  if public_portal_ready "$canonical_portal_url"; then
    portal_url="$canonical_portal_url"
    echo "Canonical Portal route already serves the deployed release: $portal_url"
    break
  fi
  sleep 2
done

if [ -n "$portal_url" ]; then
  :
elif [ -n "${THREEDVR_CLOUDFLARE_TUNNEL_TOKEN:-}" ] && [ "$(id -u)" = 0 ] && command -v systemctl >/dev/null 2>&1; then
  cat > /etc/systemd/system/3dvr-portal-tunnel.service <<EOF
[Unit]
Description=3DVR portal Cloudflare tunnel
After=3dvr-portal.service
Requires=3dvr-portal.service

[Service]
Type=simple
EnvironmentFile=$portal_env
ExecStart=/bin/sh -lc 'exec $cloudflared tunnel --no-autoupdate run --token "\$THREEDVR_CLOUDFLARE_TUNNEL_TOKEN"'
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now 3dvr-portal-tunnel.service
  systemctl restart 3dvr-portal-tunnel.service
  portal_url='named-cloudflare-tunnel'
else
  # Reuse one anonymous public tunnel across releases. Starting a new Quick
  # Tunnel on every deploy causes avoidable Cloudflare rate limits and makes a
  # healthy local release fail for transport reasons.
  tunnel_output="$(THREEDVR_PORTAL_PRODUCTION_DIR="$base" THREEDVR_PORTAL_PORT="$port" bash "$current/scripts/ops/ensure-portal-public-tunnel.sh")"
  printf '%s\n' "$tunnel_output"
  portal_url="$(printf '%s\n' "$tunnel_output" | sed -n 's/^PORTAL_SELF_HOST_URL=//p' | tail -n1)"
  [ -n "$portal_url" ] || { echo 'Persistent Portal public tunnel URL is unavailable.' >&2; exit 5; }
  if ! public_portal_ready "$portal_url"; then
    echo 'Persistent Portal public tunnel is not serving the deployed release.' >&2
    exit 5
  fi
fi

# A temporary tunnel does not prove canonical production is current.
if ! public_portal_ready "$canonical_portal_url" || ! validate_critical_routes "$canonical_portal_url"; then
  echo 'Canonical validation failed; restoring previous release.' >&2
  exit 5
fi
portal_url="$canonical_portal_url"
validated=true
if ! prune_releases; then echo "Release retention failed; verified production remains active." >&2; fi

printf 'PORTAL_SELF_HOST_SHA=%s\n' "$sha"
printf 'PORTAL_SELF_HOST_PORT=%s\n' "$port"
printf 'PORTAL_SELF_HOST_URL=%s\n' "$portal_url"
printf 'PORTAL_SELF_HOST_HEALTH=%s\n' "$(curl -fsS "http://127.0.0.1:$port/__3dvr-health")"