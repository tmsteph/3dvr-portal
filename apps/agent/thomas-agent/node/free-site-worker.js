const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const { getOAuthAccessToken } = require('./oauth-connection');

const ROOT = path.join(__dirname, '..');
const STATE_DIR = process.env.THREEDVR_AUTOPILOT_STATE_DIR || path.join(ROOT, 'state');
const STATE_FILE = process.env.THREEDVR_FREE_SITE_STATE_FILE || path.join(STATE_DIR, 'free-site-worker-state.json');
const GMAIL_USER = normalizeEmail(process.env.GMAIL_USER) || '3dvr.tech@gmail.com';
const IMAP_HOST = String(process.env.THREEDVR_INBOX_IMAP_HOST || 'imap.gmail.com').trim();
const IMAP_PORT = parseInteger(process.env.THREEDVR_INBOX_IMAP_PORT, 993);
const IMAP_TLS = !/^(0|false|no|off)$/i.test(String(process.env.THREEDVR_INBOX_IMAP_TLS || 'true').trim());
const MAILBOX = String(process.env.THREEDVR_INBOX_MAILBOX || 'INBOX').trim() || 'INBOX';
const WEB_REPO = process.env.THREEDVR_FREE_SITE_REPO || 'tmsteph/3dvr-web';
const PUBLIC_BASE = String(process.env.THREEDVR_FREE_SITE_PUBLIC_BASE || 'https://3dvr.tech/free-sites').replace(/\/+$/, '');
const WEBSITE_UPGRADE_URL = String(process.env.THREEDVR_WEBSITE_UPGRADE_URL || 'https://buy.stripe.com/aFa6oH85M4lRfVtcMAc7u0j').trim();
const GENERATOR_URL = process.env.THREEDVR_FREE_SITE_GENERATOR_URL || 'https://portal.3dvr.tech/api/openai-site';
const LOOKBACK_HOURS = Math.max(1, parseInteger(process.env.THREEDVR_FREE_SITE_LOOKBACK_HOURS, 24));
const MAX_PER_RUN = Math.max(1, parseInteger(process.env.THREEDVR_FREE_SITE_MAX_PER_RUN, 3));
const VERIFY_ATTEMPTS = Math.max(1, parseInteger(process.env.THREEDVR_FREE_SITE_VERIFY_ATTEMPTS, 36));
const VERIFY_DELAY_MS = Math.max(1000, parseInteger(process.env.THREEDVR_FREE_SITE_VERIFY_DELAY_MS, 5000));
const VERCEL_TOKEN = String(process.env.VERCEL_TOKEN || '').trim();
const VERCEL_ORG_ID = String(process.env.THREEDVR_FREE_SITE_VERCEL_ORG_ID || 'team_xxJGO7S7h1ZP4BHidYV0CX9Z').trim();
const VERCEL_PROJECT_ID = String(process.env.THREEDVR_FREE_SITE_VERCEL_PROJECT_ID || 'prj_zDwTJEFSq8X16qyXULAJLW4mCawr').trim();

function parseInteger(value, fallback) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeEmail(value) {
  const text = String(value || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? text : '';
}

function resolveRequestEmail(envelope = {}, mailboxUser = '') {
  const ownMailbox = normalizeEmail(mailboxUser);
  const envelopeFrom = normalizeEmail(envelope?.from?.[0]?.address);
  const replyTo = normalizeEmail(envelope?.replyTo?.[0]?.address);
  if (!envelopeFrom) return '';
  if (envelopeFrom === ownMailbox) return replyTo || '';
  return envelopeFrom;
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function shortHash(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex').slice(0, 7);
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanBody(source) {
  let body = String(source || '');
  const split = body.search(/\r?\n\r?\n/);
  if (split >= 0) body = body.slice(split).replace(/^\r?\n\r?\n/, '');
  return body
    .replace(/=\r?\n/g, '')
    .replace(/=20/g, ' ')
    .replace(/=3D/gi, '=')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^--[-A-Za-z0-9_=.]+.*$/gm, ' ')
    .replace(/^Content-(Type|Transfer-Encoding|Disposition):.*$/gim, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 3000);
}

function looksLikeRequest(subject, body) {
  const text = `${subject}\n${body}`.toLowerCase();
  return /\b(website|web site|free site|free website)\b/.test(text)
    && !/\b(unsubscribe|newsletter|receipt|invoice|mailer-daemon)\b/.test(text);
}

function cleanTopic(value) {
  return String(value || '')
    .replace(/[.!?].*$/, '')
    .replace(/\s+(?:a|an|the)?\s*(?:free\s+)?(?:web\s*site|website)\b.*$/i, '')
    .trim()
    .slice(0, 80);
}

function topicFromRequest(subject, body) {
  const trimmedSubject = String(subject || '').trim();
  const standard = trimmedSubject.match(/^free\s+3dvr\s+website\s+request\s*[—–:\-]\s*(.+)$/i);
  if (standard) return cleanTopic(standard[1]);

  const text = `${trimmedSubject}\n${body}`;
  const about = text.match(/\babout\s+([A-Za-z0-9][A-Za-z0-9 &'._-]{1,80})/i);
  if (about) return cleanTopic(about[1]);

  const named = String(body || '').match(/\b(?:name\/business|business|project)\s*:\s*([A-Za-z0-9][A-Za-z0-9 &'._-]{1,80})/i);
  if (named) return cleanTopic(named[1]);

  if (trimmedSubject && !/^(website|free website|make me a website|website request)$/i.test(trimmedSubject)) {
    return cleanTopic(trimmedSubject);
  }
  return '';
}

// Junk requests seen in the wild (2026-11-08 and 2026-11-10) share two
// signals at once: the name/business is one long random-looking token, and
// the description field carries no content beyond the requester's own
// email. Require both, so a real business with an unusual name or a terse
// description is never filtered on one signal alone.
function looksRandomToken(value) {
  const token = String(value || '').trim();
  if (!/^[A-Za-z]{16,}$/.test(token)) return false;
  const upper = (token.match(/[A-Z]/g) || []).length;
  const lower = (token.match(/[a-z]/g) || []).length;
  return upper >= 4 && lower >= 4;
}

function descriptionRemainder(request) {
  const from = normalizeEmail(request.from);
  let text = String(request.body || '');
  if (from) text = text.split(from).join(' ');
  text = text
    .replace(/i want a free live one-page website on a 3dvr-hosted address\.?/gi, ' ')
    .replace(/please build the smallest useful version and email me the live url\.?/gi, ' ')
    .replace(/name\/business:/gi, ' ')
    .replace(/best email for the live link:/gi, ' ')
    .replace(/what the website should explain:/gi, ' ')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, ' ');
  const topic = topicFromRequest(request.subject, request.body);
  if (topic) text = text.split(topic).join(' ');
  return text.replace(/[^A-Za-z0-9]+/g, ' ').trim();
}

function junkReason(request) {
  const topic = topicFromRequest(request.subject, request.body);
  if (!looksRandomToken(topic)) return '';
  if (descriptionRemainder(request).length >= 3) return '';
  return 'random-name-and-empty-description';
}

function requestFingerprint(request) {
  const topic = topicFromRequest(request.subject, request.body).toLowerCase();
  const body = String(request.body || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return `${normalizeEmail(request.from)}|${topic}|${shortHash(body)}`;
}

// Full, versioned digest; do not persist raw requester content in the claim index.
function requestDigest(request) {
  const topic = topicFromRequest(request.subject, request.body).toLowerCase();
  const body = String(request.body || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return crypto.createHash('sha256').update(JSON.stringify([normalizeEmail(request.from), topic, body])).digest('hex');
}

function requestClaims(state) {
  if (!Object.hasOwn(state, 'requestClaims')) return {};
  const claims = state.requestClaims;
  if (!claims || claims.version !== 1 || !claims.byDigest ||
      typeof claims.byDigest !== 'object' || Array.isArray(claims.byDigest) ||
      !Object.entries(claims.byDigest).every(([digest, owner]) =>
        /^[a-f0-9]{64}$/.test(digest) && typeof owner === 'string' && owner.length > 0)) {
    throw new Error('Invalid free-site request claims; manual reconciliation required.');
  }
  if (new Set(Object.values(claims.byDigest)).size !== Object.keys(claims.byDigest).length) {
    throw new Error('Conflicting free-site request claims; manual reconciliation required.');
  }
  return claims.byDigest;
}

// Called under the local ledger lock, before generation, GitHub or SMTP.
function reserveRequest({ state, request, persist = saveState }) {
  const key = request.messageId || `uid-${request.uid}`;
  const digest = requestDigest(request);
  const claims = requestClaims(state);
  if (Object.hasOwn(claims, digest) || Object.values(claims).includes(key)) return false;
  const previous = state.requestClaims;
  state.requestClaims = { version: 1, byDigest: { ...claims, [digest]: key } };
  try {
    persist(state);
  } catch (error) {
    if (previous === undefined) delete state.requestClaims;
    else state.requestClaims = previous;
    throw error; // Stop the run, not just this request.
  }
  return true;
}

function ensureState(stateFile = STATE_FILE) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  if (!fs.existsSync(stateFile)) {
    const state = { version: 1, bootstrapAt: new Date().toISOString(), messages: {} };
    fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx' });
    return state;
  }
  // Never silently discard fulfillment history: the next scan could publish
  // or email a request whose previous outcome is unknown.
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    throw new Error('Unreadable free-site fulfillment state; manual reconciliation required.');
  }
  if (!parsed || parsed.version !== 1 ||
      typeof parsed.bootstrapAt !== 'string' || !Number.isFinite(Date.parse(parsed.bootstrapAt)) ||
      !parsed.messages || typeof parsed.messages !== 'object' || Array.isArray(parsed.messages)) {
    throw new Error('Invalid free-site fulfillment state; manual reconciliation required.');
  }
  requestClaims(parsed);
  return parsed;
}

function saveState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  fs.renameSync(tmp, STATE_FILE);
}

async function resolveMailAuth() {
  const mode = String(process.env.THREEDVR_GMAIL_AUTH || '').trim().toLowerCase();
  const pass = String(process.env.GMAIL_APP_PASSWORD || '').trim();
  if (mode === 'oauth' || !pass) {
    const connection = await getOAuthAccessToken('google');
    const user = normalizeEmail(connection.email) || GMAIL_USER;
    if (!(user && connection.accessToken)) throw new Error('Google OAuth connection is incomplete.');
    return {
      user,
      imap: { user, accessToken: connection.accessToken },
      smtp: { type: 'OAuth2', user, accessToken: connection.accessToken },
    };
  }
  return {
    user: GMAIL_USER,
    imap: { user: GMAIL_USER, pass },
    smtp: { user: GMAIL_USER, pass },
  };
}

async function loadRecentRequests(mailAuth) {
  const client = new ImapFlow({
    host: IMAP_HOST,
    port: IMAP_PORT,
    secure: IMAP_TLS,
    auth: mailAuth.imap,
    logger: false,
  });
  await client.connect();
  const lock = await client.getMailboxLock(MAILBOX);
  const requests = [];
  try {
    const since = new Date(Date.now() - LOOKBACK_HOURS * 60 * 60 * 1000);
    const uids = await client.search({ since });
    for await (const message of client.fetch(uids.slice(-75), { uid: true, envelope: true, source: true, flags: true }, { uid: true })) {
      const from = resolveRequestEmail(message.envelope, mailAuth.user);
      const subject = String(message.envelope?.subject || '').trim();
      if (!from || /(^|[._-])(no-?reply|mailer-daemon)@/i.test(from)) continue;
      const body = cleanBody(message.source ? message.source.toString('utf8') : '');
      if (!looksLikeRequest(subject, body)) continue;
      const date = message.envelope?.date instanceof Date ? message.envelope.date.toISOString() : new Date().toISOString();
      const messageId = String(message.envelope?.messageId || `uid-${message.uid}`).trim();
      requests.push({
        uid: message.uid,
        messageId,
        from,
        subject: subject || 'Website request',
        body,
        date,
        seen: Boolean(message.flags?.has('\\Seen')),
      });
    }
  } finally {
    lock.release();
    await client.logout();
  }
  return requests.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    env: options.env || process.env,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || `${command} failed`).trim());
  }
  return String(result.stdout || '').trim();
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function mergePullRequest(prUrl, cwd) {
  for (let attempt = 1; attempt <= 15; attempt += 1) {
    const raw = run('gh', ['pr', 'view', prUrl, '--repo', WEB_REPO, '--json', 'mergeable,state'], { cwd });
    const status = JSON.parse(raw || '{}');
    if (String(status.state || '').toUpperCase() === 'MERGED') return;
    if (String(status.state || '').toUpperCase() === 'CLOSED') throw new Error(`Free-site PR closed before merge: ${prUrl}`);
    if (String(status.mergeable || '').toUpperCase() === 'MERGEABLE') {
      run('gh', ['pr', 'merge', prUrl, '--repo', WEB_REPO, '--squash', '--delete-branch=false'], { cwd });
      return;
    }
    if (String(status.mergeable || '').toUpperCase() === 'CONFLICTING') {
      throw new Error(`Free-site PR has merge conflicts: ${prUrl}`);
    }
    sleepSync(2000);
  }
  throw new Error(`Free-site PR did not become mergeable: ${prUrl}`);
}

function deployWebProduction(webDir) {
  if (!VERCEL_TOKEN) {
    run('gh', [
      'workflow', 'run', 'vercel-web-production.yml',
      '--repo', 'tmsteph/3dvr-portal',
      '--ref', 'main',
    ], { cwd: webDir });
    console.log('[free-site-worker] dispatched authenticated 3dvr-web production deploy fallback.');
    return { dispatched: true };
  }

  const env = {
    ...process.env,
    VERCEL_ORG_ID,
    VERCEL_PROJECT_ID,
  };
  const vercel = ['--yes', 'vercel@latest'];

  run('npx', [...vercel, 'pull', '--yes', '--environment=production', '--token', VERCEL_TOKEN], { cwd: webDir, env });
  run('npx', [...vercel, 'build', '--prod', '--token', VERCEL_TOKEN], { cwd: webDir, env });
  const deploymentUrl = run(
    'npx',
    [...vercel, 'deploy', '--prebuilt', '--prod', '--yes', '--token', VERCEL_TOKEN],
    { cwd: webDir, env }
  );
  console.log(`[free-site-worker] deployed 3dvr-web production: ${deploymentUrl}`);
  return { deployed: true, deploymentUrl };
}

function buildFallbackHtml({ title, body, contactEmail }) {
  const safeTitle = escapeHtml(title || 'Your Website');
  const safeBody = escapeHtml(body || 'A simple website built by 3DVR.');
  const safeEmail = escapeHtml(contactEmail);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle}</title>
  <meta name="description" content="${escapeHtml(String(body || title || '').slice(0, 150))}">
  <style>
    *{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#0b1220;color:#f7f9fc;line-height:1.6}main,footer{width:min(100% - 2rem,820px);margin:auto}main{padding:5rem 0 3rem}h1{font-size:clamp(3rem,10vw,6rem);line-height:1;margin:0 0 1.5rem}p{font-size:1.15rem;color:#ccd5e2}.card{margin-top:2.5rem;padding:1.5rem;border:1px solid #354257;border-radius:20px;background:#131d2e}a{color:#8ee7d2}footer{padding:1rem 0 3rem;color:#9eabba}
  </style>
</head>
<body>
  <main>
    <h1>${safeTitle}</h1>
    <div class="card"><p>${safeBody}</p></div>
    <p><a href="mailto:${safeEmail}">Contact by email</a></p>
  </main>
  <footer>Free site hosted by <a href="https://3dvr.tech/">3DVR</a>.</footer>
</body>
</html>\n`;
}

async function generateSite(request) {
  const topic = topicFromRequest(request.subject, request.body);
  const prompt = [
    'Build a polished, simple, mobile-friendly one-page website for a genuine inbound free 3DVR website request.',
    'Use only facts supplied by the requester or safe general knowledge for a generic topic.',
    'Do not invent reviews, credentials, addresses, prices, guarantees, or personal claims.',
    'No external scripts, trackers, analytics, or forms.',
    'Include a small footer that says Free site hosted by 3DVR and links to https://3dvr.tech/.',
    request.from ? `Use ${request.from} as the contact email when a contact CTA makes sense.` : '',
    topic ? `Topic/title hint: ${topic}` : '',
    `Requester subject: ${request.subject}`,
    `Requester message: ${request.body}`,
  ].filter(Boolean).join('\n');

  try {
    const response = await fetch(GENERATOR_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, model: 'gpt-4.1-mini' }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload?.html) throw new Error(payload?.error || `generator returned ${response.status}`);
    return {
      title: String(payload.title || topic || 'Free Website').trim(),
      html: String(payload.html),
      generator: 'portal-openai-site',
    };
  } catch (error) {
    const title = topic || 'Free Website';
    console.error(`[free-site-worker] generator fallback: ${error.message || error}`);
    return {
      title,
      html: buildFallbackHtml({ title, body: request.body, contactEmail: request.from }),
      generator: 'deterministic-fallback',
    };
  }
}

function cloneWebRepo() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-free-site-'));
  const webDir = path.join(tempRoot, 'web');
  run('gh', ['repo', 'clone', WEB_REPO, webDir, '--', '--depth=1']);
  return { tempRoot, webDir };
}

function siteExists(webDir, slug) {
  return fs.existsSync(path.join(webDir, 'free-sites', slug, 'index.html'));
}

function artifactDigest(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function canonicalPublicationUrl(siteUrl) {
  const url = new URL(siteUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid publication URL');
  }
  if (url.hostname === '3dvr.tech' && !url.port) url.hostname = 'www.3dvr.tech';
  return url.href;
}

const MAX_PUBLICATION_BYTES = 1024 * 1024;

function cancelPublicationBody(body) {
  if (body) void body.cancel().catch(() => {});
}

async function readPublicationDigest(response) {
  const body = response.body;
  if (!body) return null;
  if (!/^text\/html(?:\s*;|\s*$)/i.test(response.headers.get('content-type') || '')) {
    cancelPublicationBody(body);
    return null;
  }
  const reader = body.getReader();
  const hash = crypto.createHash('sha256');
  const prefix = Buffer.alloc(4096);
  let size = 0, prefixSize = 0, finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) { finished = true; break; }
      if (!(value instanceof Uint8Array) || value.byteLength > MAX_PUBLICATION_BYTES - size) return null;
      size += value.byteLength;
      hash.update(value);
      const take = Math.min(prefix.length - prefixSize, value.byteLength);
      prefix.set(value.subarray(0, take), prefixSize);
      prefixSize += take;
    }
    // This is a document envelope check, not a complete HTML parser.
    if (!/^\s*(?:<!doctype\s+html\s*>\s*)?<html(?:\s|>)/i.test(prefix.subarray(0, prefixSize).toString('utf8'))) return null;
    return hash.digest('hex');
  } finally {
    if (!finished) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function verifyLive(siteUrl, expectedDigest, {
  fetchImpl = fetch, attempts = VERIFY_ATTEMPTS, delay = VERIFY_DELAY_MS,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!/^[a-f0-9]{64}$/.test(expectedDigest || '')) return false;
  let canonical;
  try { canonical = canonicalPublicationUrl(siteUrl); } catch { return false; }
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      // Request the known canonical destination directly; no unrelated redirect
      // may be followed or accepted as a successful customer publication.
      const response = await fetchImpl(canonical, {
        redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(8000),
      });
      if (response.status !== 200 || response.url !== canonical) {
        cancelPublicationBody(response.body);
      } else if (await readPublicationDigest(response) === expectedDigest) {
        return true;
      }
    } catch {
      // Deployment may still be propagating.
    }
    if (attempt < attempts) await pause(delay);
  }
  return false;
}

async function sendLiveReply(mailAuth, request, siteUrl) {
  const transporter = nodemailer.createTransport({ service: 'gmail', auth: mailAuth.smtp });
  const text = [
    'Your free site is live:',
    siteUrl,
    '',
    'The simple site is free to keep on the 3DVR-hosted address. Reply with any factual corrections you want changed.',
    '',
    'Want us to turn this into your real business website? The 3DVR Website Upgrade is $99 one time:',
    WEBSITE_UPGRADE_URL,
    '',
    'It includes branding and layout polish, copy cleanup, a clear contact or booking action, and help connecting a domain you own.',
    '',
    'If you know someone else who needs a simple site, share https://3dvr.tech/free-sites/.'
  ].join('\n');
  await transporter.sendMail({
    from: `3DVR <${mailAuth.user}>`,
    to: request.from,
    subject: `Re: ${request.subject}`,
    text,
    inReplyTo: request.messageId || undefined,
    references: request.messageId ? [request.messageId] : undefined,
  });
}

async function markSeen(mailAuth, uid) {
  const client = new ImapFlow({
    host: IMAP_HOST,
    port: IMAP_PORT,
    secure: IMAP_TLS,
    auth: mailAuth.imap,
    logger: false,
  });
  await client.connect();
  const lock = await client.getMailboxLock(MAILBOX);
  try {
    await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
  } finally {
    lock.release();
    await client.logout();
  }
}

// Existing checkpoints from older workers may have already sent mail or
// published a site. Never infer delivery from IMAP Seen or a live URL.
function checkpointDisposition(state, key) {
  if (!Object.hasOwn(state.messages, key)) return 'new';
  return ['processed', 'junk', 'duplicate'].includes(state.messages[key]?.status)
    ? 'terminal' : 'reconcile';
}

async function sendReplyWithCheckpoint({ state, key, siteUrl, send, persist = saveState }) {
  state.messages[key] = {
    ...(state.messages[key] || {}),
    status: 'reply_pending',
    siteUrl,
    replyReservedAt: new Date().toISOString(),
  };
  // Persist before SMTP. An uncertain outcome is held, never blindly retried.
  persist(state);
  await send();
}

async function processRequest({ request, state, mailAuth }) {
  const key = request.messageId || `uid-${request.uid}`;
  const disposition = checkpointDisposition(state, key);
  if (disposition === 'terminal') return { skipped: true };
  if (disposition === 'reconcile') return { reconciliationRequired: true };
  const junk = junkReason(request);
  if (junk) {
    // No site, no reply, no upgrade pitch: record the reason so a human can
    // audit the filter, and clear the message so it is not retried.
    await markSeen(mailAuth, request.uid);
    state.messages[key] = { status: 'junk', reason: junk, handledAt: new Date().toISOString() };
    saveState(state);
    console.log(`[free-site-worker] junk skipped (${junk}): ${request.from}`);
    return { junk: true };
  }

  const generated = await generateSite(request);
  let slug = slugify(topicFromRequest(request.subject, request.body) || generated.title || request.from.split('@')[0]) || `site-${shortHash(key)}`;
  const { tempRoot, webDir } = cloneWebRepo();
  try {
    const bootstrapAt = Date.parse(state.bootstrapAt || '');
    const requestAt = Date.parse(request.date || '');
    if (siteExists(webDir, slug)) {
      if (Number.isFinite(bootstrapAt) && Number.isFinite(requestAt) && requestAt <= bootstrapAt) {
        state.messages[key] = {
          status: 'existing',
          siteUrl: `${PUBLIC_BASE}/${slug}/`,
          handledAt: new Date().toISOString(),
          reason: 'existing-slug-ownership-unverified',
        };
        saveState(state);
        // A matching legacy slug proves neither request ownership nor prior
        // delivery. Hold unread for reconciliation; never republish or reply.
        return { reconciliationRequired: true };
      }
      slug = `${slug}-${shortHash(`${request.from}:${key}`)}`;
    }

    const relativePath = path.join('free-sites', slug, 'index.html');
    const target = path.join(webDir, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, generated.html.endsWith('\n') ? generated.html : `${generated.html}\n`);
    const expectedDigest = artifactDigest(fs.readFileSync(target));

    const branch = `free-site/${slug}-${Date.now()}`;
    run('git', ['checkout', '-b', branch], { cwd: webDir });
    run('git', ['config', 'user.name', '3DVR Free Site Worker'], { cwd: webDir });
    run('git', ['config', 'user.email', mailAuth.user], { cwd: webDir });
    run('git', ['add', '--', relativePath], { cwd: webDir });
    run('git', ['commit', '-m', `Add free ${slug} site`], { cwd: webDir });
    run('git', ['push', '-u', 'origin', branch], { cwd: webDir });
    const prUrl = run('gh', [
      'pr', 'create', '--repo', WEB_REPO, '--base', 'main', '--head', branch,
      '--title', `Add free ${slug} site`,
      '--body', `Automated fulfillment of a genuine inbound free-site request. Generator: ${generated.generator}. No invented business claims.`,
    ], { cwd: webDir });

    const siteUrl = `${PUBLIC_BASE}/${slug}/`;
    state.messages[key] = {
      status: 'publishing',
      siteUrl,
      prUrl,
      slug,
      generator: generated.generator,
      expectedDigest,
      startedAt: new Date().toISOString(),
    };
    saveState(state);

    mergePullRequest(prUrl, webDir);
    deployWebProduction(webDir);

    if (!(await verifyLive(siteUrl, expectedDigest))) {
      console.log(`[free-site-worker] published pending: ${siteUrl}`);
      return { pending: true, siteUrl, prUrl };
    }

    await sendReplyWithCheckpoint({ state, key, siteUrl, send: () => sendLiveReply(mailAuth, request, siteUrl) });
    await markSeen(mailAuth, request.uid);
    state.messages[key] = { ...state.messages[key], status: 'processed', completedAt: new Date().toISOString() };
    saveState(state);
    console.log(`[free-site-worker] fulfilled ${siteUrl}`);
    return { processed: true, siteUrl, prUrl };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

// A single host can still have overlapping CLI/service invocations. Acquire
// the claim before reading the ledger or contacting external services.
// An abandoned lock is intentionally not stolen: a child deployment or SMTP
// side effect may outlive the process. Reconcile before removing it manually.
async function withFulfillmentLock(stateFile, work) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const lockDir = path.join(fs.realpathSync(path.dirname(stateFile)), path.basename(stateFile) + '.lock');
  try {
    fs.mkdirSync(lockDir);
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error('Free-site fulfillment lock held; active or abandoned worker requires reconciliation.');
    }
    throw error;
  }
  try {
    // A file alias can select a different lock name for the same ledger.
    // Atomic state replacement also makes symlink/hardlink semantics unsafe.
    // Parent-directory aliases are handled by the canonical lock directory.
    let info;
    try { info = fs.lstatSync(stateFile); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (info && (!info.isFile() || info.nlink !== 1)) {
      throw new Error('Unsupported fulfillment ledger alias or file type; manual reconciliation required.');
    }
    return await work();
  } finally {
    fs.rmdirSync(lockDir);
  }
}

async function runOnce() {
  return withFulfillmentLock(STATE_FILE, runLocked);
}

async function runLocked({
  loadState = ensureState, auth = resolveMailAuth, loadRequests = loadRecentRequests,
  process = processRequest, persist = saveState,
} = {}) {
  const state = loadState();
  const claimedKeys = new Set(Object.values(requestClaims(state)));
  // A checkpoint without a persisted claim may represent a request outside
  // the mailbox scan. Its identity cannot be inferred from a new message.
  // Keep all new requests unread until that historical state is reconciled.
  const hasUnclaimedHistory = Object.keys(state.messages).some(key => !claimedKeys.has(key));
  const mailAuth = await auth();
  const requests = await loadRequests(mailAuth);
  let acted = 0;
  let failed = 0;
  let reconciliationRequired = 0;
  // Legacy checkpoints have no trustworthy persisted fingerprint. If their
  // original message is visible in this scan, hold matching aliases even
  // when the alias sorts first. Never silently backfill a delivery claim.
  const observedLegacyDigests = new Set(requests.filter(request =>
    checkpointDisposition(state, request.messageId || `uid-${request.uid}`) !== 'new'
  ).map(requestDigest));
  for (const request of requests) {
    const key = request.messageId || `uid-${request.uid}`;
    const disposition = checkpointDisposition(state, key);
    if (disposition === 'terminal') continue;
    if (disposition === 'reconcile') {
      reconciliationRequired += 1;
      continue;
    }
    // Uncertain or repeated requests stay unread for reconciliation.
    // Reservation persistence failure aborts before any external side effect.
    if (hasUnclaimedHistory || observedLegacyDigests.has(requestDigest(request)) ||
        !reserveRequest({ state, request, persist })) {
      reconciliationRequired += 1;
      continue;
    }
    try {
      const result = await process({ request, state, mailAuth });
      if (result?.processed || result?.pending || result?.existing) acted += 1;
      if (result?.reconciliationRequired) reconciliationRequired += 1;
    } catch (error) {
      failed += 1;
      console.error(`[free-site-worker] ${request.from}: ${error.message || error}`);
      const previous = state.messages[key] || {};
      state.messages[key] = {
        ...previous,
        status: previous.status || 'failed',
        error: String(error.message || error).slice(0, 500),
        failedAt: new Date().toISOString(),
      };
      persist(state);
    }
    if (acted >= MAX_PER_RUN) break;
  }
  console.log(`[free-site-worker] requests=${requests.length} acted=${acted} failed=${failed} reconciliationRequired=${reconciliationRequired}`);
  return { requests: requests.length, acted, failed, reconciliationRequired };
}

module.exports = {
  withFulfillmentLock,
  artifactDigest,
  verifyLive,
  runLocked,
  requestDigest,
  reserveRequest,
  checkpointDisposition,
  ensureState,
  processRequest,
  sendReplyWithCheckpoint,
  buildFallbackHtml,
  cleanBody,
  junkReason,
  looksLikeRequest,
  looksRandomToken,
  requestFingerprint,
  resolveRequestEmail,
  runOnce,
  slugify,
  topicFromRequest,
};

if (require.main === module) {
  runOnce().then((result) => process.exit(result.failed > 0 ? 1 : 0)).catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}
