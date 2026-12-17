const path = require('path');
const { spawn } = require('child_process');
const { ImapFlow } = require('imapflow');
const { getOAuthAccessToken } = require('./oauth-connection');

const ROOT = path.join(__dirname, '..');
const RUNNER = path.join(ROOT, 'scripts', 'ask-inbox');
const FREE_SITE_WORKER = path.join(__dirname, 'free-site-worker.js');
const RECOVERY_OWNER = '3dvr.tech@gmail.com';
const DEFAULT_GMAIL_USER = String(process.env.GMAIL_USER || RECOVERY_OWNER).trim().toLowerCase();
const DEFAULT_IMAP_HOST = String(process.env.THREEDVR_INBOX_IMAP_HOST || 'imap.gmail.com').trim();
const DEFAULT_IMAP_PORT = Number.parseInt(process.env.THREEDVR_INBOX_IMAP_PORT || '993', 10);
const DEFAULT_IMAP_TLS = !/^(0|false|no|off)$/i.test(String(process.env.THREEDVR_INBOX_IMAP_TLS || 'true').trim());
const DEFAULT_MAILBOX = String(process.env.THREEDVR_INBOX_MAILBOX || 'INBOX').trim() || 'INBOX';
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 60 * 1000;
const EVENT_DEBOUNCE_MS = Number.parseInt(process.env.THREEDVR_INBOX_EVENT_DEBOUNCE_MS || '750', 10);
const MAX_IDLE_TIME_MS = Number.parseInt(process.env.THREEDVR_INBOX_MAX_IDLE_TIME_MS || String(4 * 60 * 1000), 10);
const LOCAL_FREE_SITE_ENABLED = !/^(0|false|no|off)$/i.test(String(process.env.THREEDVR_FREE_SITE_LOCAL_WORKER || 'true').trim());
const FREE_SITE_DISPATCH = !/^(0|false|no|off)$/i.test(String(process.env.THREEDVR_FREE_SITE_WORKFLOW_DISPATCH || 'true').trim());
const FREE_SITE_WORKFLOW = String(process.env.THREEDVR_FREE_SITE_WORKFLOW || 'free-site-fast-lane.yml').trim();
const FREE_SITE_REPO = String(process.env.THREEDVR_FREE_SITE_REPO || 'tmsteph/3dvr-portal').trim();

// Unset preserves the deployed behavior. A rollout must assert observe-only
// explicitly before starting a recovery canary; invalid explicit values fail closed.
const STARTUP_MODE = process.env.THREEDVR_INBOX_STARTUP_MODE ?? 'live';
if (STARTUP_MODE !== 'live' && STARTUP_MODE !== 'observe-only') {
  throw new Error('Invalid THREEDVR_INBOX_STARTUP_MODE; expected live or observe-only');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCommand(command, args, label) {
  if (STARTUP_MODE === 'observe-only') {
    return Promise.resolve({ ok: true, skipped: true });
  }
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      stdio: 'inherit',
      env: process.env,
    });
    child.on('exit', (code) => resolve({ ok: code === 0, code: code || 0 }));
    child.on('error', (error) => {
      console.error(`[inbox-monitor-loop] ${label} failed to start: ${error.message || error}`);
      resolve({ ok: false, code: 1, error });
    });
  });
}

async function runInboxCycle(reason) {
  console.log(`[inbox-monitor-loop] processing inbox (${reason})`);
  const result = await runCommand(RUNNER, [], 'ask-inbox');
  if (!result.ok) {
    console.error(`[inbox-monitor-loop] ask-inbox exited with code ${result.code}`);
  }
  return result;
}

async function runLocalFreeSiteWorker(reason) {
  if (!LOCAL_FREE_SITE_ENABLED) return { ok: true, skipped: true };
  console.log(`[inbox-monitor-loop] running local free-site worker (${reason})`);
  const result = await runCommand(process.execPath, [FREE_SITE_WORKER], 'local free-site worker');
  if (!result.ok) {
    console.error(`[inbox-monitor-loop] local free-site worker exited with code ${result.code}`);
  }
  return result;
}

async function dispatchFreeSiteFastLane(reason) {
  if (!FREE_SITE_DISPATCH) return { ok: true, skipped: true };
  console.log(`[inbox-monitor-loop] dispatching free-site fallback (${reason})`);
  const result = await runCommand(
    'gh',
    ['workflow', 'run', FREE_SITE_WORKFLOW, '--repo', FREE_SITE_REPO, '--ref', 'main'],
    'free-site workflow dispatch'
  );
  if (!result.ok) {
    console.error('[inbox-monitor-loop] free-site fallback dispatch failed; the scheduled GitHub fallback remains available');
  }
  return result;
}

async function resolveImapAuth() {
  // Recovery canary is restricted to the known portal mailbox, with an explicit
  // operator assertion. Never use a customer mailbox or custom IMAP endpoint.
  if (STARTUP_MODE === 'observe-only') {
    const assertedOwner = String(process.env.THREEDVR_INBOX_OBSERVE_OWNER || '').trim().toLowerCase();
    if (assertedOwner !== RECOVERY_OWNER || DEFAULT_GMAIL_USER !== RECOVERY_OWNER) {
      throw new Error('Observe-only requires the explicitly asserted portal inbox owner.');
    }
    if (DEFAULT_MAILBOX.toUpperCase() !== 'INBOX') {
      throw new Error('Observe-only requires the INBOX mailbox.');
    }
    if (DEFAULT_IMAP_HOST !== 'imap.gmail.com' || DEFAULT_IMAP_PORT !== 993 || !DEFAULT_IMAP_TLS) {
      throw new Error('Observe-only requires the standard TLS Gmail endpoint.');
    }
  }
  const authMode = String(process.env.THREEDVR_GMAIL_AUTH || '').trim().toLowerCase();
  const pass = String(process.env.GMAIL_APP_PASSWORD || '').trim();

  if (authMode === 'oauth' || !pass) {
    const connection = await getOAuthAccessToken('google');
    const reportedEmail = String(connection.email || '').trim().toLowerCase();
    if (STARTUP_MODE === 'observe-only' && reportedEmail !== RECOVERY_OWNER) {
      throw new Error('Observe-only OAuth identity does not match the asserted portal inbox owner.');
    }
    const user = String(connection.email || DEFAULT_GMAIL_USER).trim().toLowerCase();
    if (!(user && connection.accessToken)) {
      throw new Error('Google OAuth connection is missing an email or access token.');
    }
    return {
      user,
      auth: {
        user,
        accessToken: connection.accessToken,
      },
    };
  }

  return {
    user: DEFAULT_GMAIL_USER,
    auth: {
      user: DEFAULT_GMAIL_USER,
      pass,
    },
  };
}

function makeProcessor({
  runFreeSite = runLocalFreeSiteWorker,
  dispatch = dispatchFreeSiteFastLane,
  runInbox = runInboxCycle,
  schedule = setTimeout,
  cancel = clearTimeout,
} = {}) {
  let running = false;
  let pending = false;
  let pendingReason = 'event';
  let timer = null;

  const drain = async () => {
    // A debounce timer may fire after an in-flight drain already consumed it.
    if (running || !pending) return;
    if (STARTUP_MODE === 'observe-only') {
      pending = false;
      return;
    }
    running = true;
    try {
      do {
        pending = false;
        const reason = pendingReason;
        const freeSite = await runFreeSite(reason);
        if (!freeSite.ok) {
          await dispatch(reason);
        }
        await runInbox(reason);
      } while (pending);
    } finally {
      running = false;
    }
  };

  return (reason) => {
    pendingReason = reason || 'event';
    pending = true;
    if (timer !== null) cancel(timer);
    timer = schedule(() => {
      timer = null;
      drain().catch((error) => {
        console.error(`[inbox-monitor-loop] processor error: ${error.message || error}`);
      });
    }, Math.max(0, Number.isFinite(EVENT_DEBOUNCE_MS) ? EVENT_DEBOUNCE_MS : 750));
  };
}

// The launcher supplies a fresh private attempt directory, never a config value.
function makeStartupAcknowledgment(file) {
  if (!file) return () => {};
  if (!path.isAbsolute(file)) throw new Error('Startup acknowledgment path must be absolute');
  const fs = require('fs');
  let published = false;
  return () => {
    if (published) return;
    const temporary = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary, String(process.pid) + '\n', { flag: 'wx', mode: 0o600 });
    try {
      // A hard link publishes a complete record atomically without replacing stale evidence.
      fs.linkSync(temporary, file);
      published = true;
    } finally {
      fs.unlinkSync(temporary);
    }
  };
}

async function watchConnection(processInbox, onReady = () => {}) {
  const { user, auth } = await resolveImapAuth();
  const client = new ImapFlow({
    host: DEFAULT_IMAP_HOST,
    port: Number.isFinite(DEFAULT_IMAP_PORT) ? DEFAULT_IMAP_PORT : 993,
    secure: DEFAULT_IMAP_TLS,
    auth,
    logger: false,
    maxIdleTime: Number.isFinite(MAX_IDLE_TIME_MS) ? MAX_IDLE_TIME_MS : 4 * 60 * 1000,
  });

  let closed = false;
  let ready = false;
  let lastCount = 0;

  client.on('error', (error) => {
    console.error(`[inbox-monitor-loop] IMAP error: ${error.message || error}`);
  });

  client.on('close', () => {
    closed = true;
  });

  client.on('exists', (data) => {
    const count = Number(data?.count || 0);
    const prevCount = Number(data?.prevCount || lastCount || 0);
    lastCount = count;
    if (ready && !closed && client.usable && count > prevCount) {
      processInbox('new-message');
    }
  });

  let lock;
  try {
    await client.connect();
    lock = STARTUP_MODE === 'observe-only'
      ? await client.getMailboxLock(DEFAULT_MAILBOX, { readOnly: true })
      : await client.getMailboxLock(DEFAULT_MAILBOX);
    if (closed || !client.usable) {
      throw new Error('Inbox connection not ready after mailbox lock');
    }
    lastCount = Number(client.mailbox?.exists || 0);
    console.log(`[inbox-monitor-loop] watching ${user} ${DEFAULT_MAILBOX} with IMAP IDLE; messages=${lastCount}`);

    // Catch anything that arrived while the worker was stopped before waiting for
    // the next server notification.
    onReady();
    ready = true;
    processInbox('startup');

    while (!closed && client.usable) {
      // ImapFlow enters IDLE automatically while a mailbox is open and no command
      // is running. maxIdleTime periodically refreshes that IDLE session.
      await sleep(1000);
    }
  } finally {
    ready = false;
    try {
      if (lock) lock.release();
      if (lock && client.usable) {
        await client.logout().catch(() => {});
      }
    } finally {
      client.close();
    }
  }
}

async function main({ watch = watchConnection, wait = sleep, processInbox = makeProcessor(), onReady = () => {} } = {}) {
  // The single-flight processor belongs to the daemon, not an IMAP connection.
  // Reconnecting must not launch another copy while the old cycle is running.
  let backoffMs = RECONNECT_MIN_MS;
  while (true) {
    try {
      await watch(processInbox, onReady);
      backoffMs = RECONNECT_MIN_MS;
    } catch (error) {
      console.error(`[inbox-monitor-loop] connection failed: ${error.message || error}`);
    }

    console.error(`[inbox-monitor-loop] reconnecting in ${Math.round(backoffMs / 1000)}s`);
    await wait(backoffMs);
    backoffMs = Math.min(backoffMs * 2, RECONNECT_MAX_MS);
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--startup-ready-file' || !args[1])) {
    throw new Error('Invalid inbox monitor startup arguments');
  }
  main({ onReady: makeStartupAcknowledgment(args[1]) }).catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}

module.exports = { makeProcessor, main, makeStartupAcknowledgment };
