const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { ImapFlow } = require('imapflow');
const { getOAuthAccessToken } = require('./oauth-connection');
const { appendContactFooter, buildContactFooter } = require('./contact-footer');
const { appendOutreachLog, readOutreachLog } = require('./outreach-log');
const { buildPersonalizedPreviewUrl } = require('./outreach-draft-queue');
const { acquireEmailSend, markEmailSent, markEmailUncertain } = require('./email-idempotency');
const { assertOpenAiSpendAllowed } = require('./openai-spend-guard');
const {
  claimLease,
  isHandled,
  markHandled,
  releaseLease,
  writeHeartbeat: writeAgentOpsHeartbeat,
} = require('./agent-ops');

const ROOT = path.join(__dirname, '..');
const STATE_DIR = process.env.THREEDVR_AUTOPILOT_STATE_DIR || path.join(ROOT, 'state');
const STATE_FILE = process.env.THREEDVR_INBOX_STATE_FILE || path.join(STATE_DIR, 'inbox-monitor-state.json');
const LEADS_FILE = process.env.THREEDVR_LEADS_FILE || path.join(ROOT, 'leads.csv');
const DEFAULT_TOKEN_FILE = process.env.THREEDVR_AUTOPILOT_EMAIL_TOKEN_FILE || path.join(os.homedir(), '.3dvr-agent-operator-email-token');
const DEFAULT_NOTIFY_EMAIL = normalizeEmail(
  process.env.THREEDVR_AUTOPILOT_NOTIFY_EMAIL
  || process.env.GMAIL_USER
  || '3dvr.tech@gmail.com'
);
const DEFAULT_PORTAL_EMAIL_ENDPOINT = normalizeText(
  process.env.THREEDVR_AUTOPILOT_EMAIL_ENDPOINT
  || process.env.THREEDVR_OUTREACH_EMAIL_ENDPOINT
  || 'https://portal.3dvr.tech/api/calendar/reminder-email'
);
const DEFAULT_PORTAL_EMAIL_TOKEN = normalizeText(
  process.env.THREEDVR_AUTOPILOT_EMAIL_TOKEN
  || process.env.THREEDVR_OUTREACH_EMAIL_TOKEN
  || process.env.AGENT_OPERATOR_EMAIL_TOKEN
  || readOptionalFile(DEFAULT_TOKEN_FILE)
);
const DEFAULT_IMAP_HOST = normalizeText(process.env.THREEDVR_INBOX_IMAP_HOST || 'imap.gmail.com');
const DEFAULT_IMAP_PORT = parseInteger(process.env.THREEDVR_INBOX_IMAP_PORT, 993);
const DEFAULT_IMAP_TLS = !/^(0|false|no|off)$/i.test(String(process.env.THREEDVR_INBOX_IMAP_TLS || 'true').trim());
const DEFAULT_MAILBOX = normalizeText(process.env.THREEDVR_INBOX_MAILBOX || 'INBOX');
const DEFAULT_POLL_LIMIT = parseInteger(process.env.THREEDVR_INBOX_LIMIT, 10);
const DEFAULT_AUTO_REPLY = /^(1|true|yes|on)$/i.test(String(process.env.THREEDVR_INBOX_AUTO_REPLY || '').trim());
const DEFAULT_AUTO_REPLY_CAMPAIGN_ID = normalizeText(process.env.THREEDVR_INBOX_AUTO_REPLY_CAMPAIGN_ID);
const DEFAULT_BUSINESS_SITES_PAYMENT_URL = normalizeText(process.env.THREEDVR_BUSINESS_SITES_PAYMENT_URL);
const DEFAULT_BUSINESS_UPGRADE_PAYMENT_URL = normalizeText(process.env.THREEDVR_BUSINESS_UPGRADE_PAYMENT_URL);
const DEFAULT_AUTO_REPLY_LIMIT = parseInteger(process.env.THREEDVR_INBOX_AUTO_REPLY_LIMIT, 1);
const DEFAULT_AUTO_REPLY_MIN_DELAY_MINUTES = parseInteger(process.env.THREEDVR_INBOX_AUTO_REPLY_MIN_DELAY_MINUTES, 0);
const DEFAULT_AUTO_REPLY_MAX_DELAY_MINUTES = parseInteger(process.env.THREEDVR_INBOX_AUTO_REPLY_MAX_DELAY_MINUTES, 0);
const DEFAULT_AUTO_REPLY_MIN_GAP_MINUTES = parseInteger(process.env.THREEDVR_INBOX_AUTO_REPLY_MIN_GAP_MINUTES, 0);
const DEFAULT_AUTO_REPLY_DELAY_MODE = normalizeText(process.env.THREEDVR_INBOX_AUTO_REPLY_DELAY_MODE || 'adaptive').toLowerCase();
const DEFAULT_PUBLIC_AUTO_REPLY = /^(1|true|yes|on)$/i.test(String(process.env.THREEDVR_INBOX_PUBLIC_AUTO_REPLY || '').trim());
const DEFAULT_PUBLIC_AUTO_REPLY_SUBJECT_TOKEN = normalizeText(process.env.THREEDVR_INBOX_PUBLIC_AUTO_REPLY_SUBJECT || '3dvr-agent').toLowerCase();
const DEFAULT_PUBLIC_AUTO_REPLY_LIMIT = parseInteger(process.env.THREEDVR_INBOX_PUBLIC_AUTO_REPLY_LIMIT, DEFAULT_AUTO_REPLY_LIMIT);
const DEFAULT_FREE_DESIGN_AUTO_REPLY = /^(1|true|yes|on)$/i.test(String(process.env.THREEDVR_INBOX_FREE_DESIGN_AUTO_REPLY || '').trim());
const DEFAULT_FREE_DESIGN_SUBJECT_TOKEN = normalizeText(process.env.THREEDVR_INBOX_FREE_DESIGN_SUBJECT || 'free web design').toLowerCase();
const DEFAULT_FREE_DESIGN_AUTO_REPLY_LIMIT = parseInteger(process.env.THREEDVR_INBOX_FREE_DESIGN_AUTO_REPLY_LIMIT, 1);
const DEFAULT_REPLY_SENDER_NAME = normalizeText(process.env.THREEDVR_INBOX_AUTO_REPLY_SENDER_NAME || 'Thomas at 3dvr.tech');
const DEFAULT_REPLY_SENDER_EMAIL = normalizeEmail(
  process.env.THREEDVR_INBOX_AUTO_REPLY_SENDER_EMAIL
  || process.env.GMAIL_USER
  || '3dvr.tech@gmail.com'
);
const DEFAULT_GMAIL_USER = normalizeEmail(process.env.GMAIL_USER) || '3dvr.tech@gmail.com';
const DEFAULT_REPLY_MODE = normalizeText(process.env.THREEDVR_INBOX_REPLY_MODE || 'local').toLowerCase();
const DEFAULT_LOCAL_MODEL = normalizeText(
  process.env.THREEDVR_INBOX_LOCAL_MODEL
  || path.join(os.homedir(), '.cache/huggingface/hub/models--Qwen--Qwen2.5-Coder-1.5B-Instruct-GGUF/snapshots/f86cb2c1fa58255f8052cc32aeede1b7482d4361/qwen2.5-coder-1.5b-instruct-q4_k_m.gguf')
);
const DEFAULT_LLAMA_CLI = normalizeText(
  process.env.THREEDVR_INBOX_LLAMA_CLI
  || process.env.LLAMA_CLI
  || path.join(os.homedir(), 'llama.cpp/build/bin/llama-cli')
);
const DEFAULT_LLM_MODEL = normalizeText(process.env.THREEDVR_INBOX_LLM_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini');
const DEFAULT_LLM_TEMPERATURE = parseNumber(process.env.THREEDVR_INBOX_LLM_TEMPERATURE, 0.95);
const DEFAULT_LOCAL_LLM_TEMPERATURE = parseNumber(process.env.THREEDVR_INBOX_LOCAL_TEMPERATURE, 0.35);
const DEFAULT_LLM_MAX_TOKENS = parseInteger(process.env.THREEDVR_INBOX_LLM_MAX_TOKENS, 220);
const DEFAULT_LOCAL_LLM_TOKENS = parseInteger(process.env.THREEDVR_INBOX_LOCAL_TOKENS, 160);
const DEFAULT_LOCAL_LLM_CONTEXT = parseInteger(process.env.THREEDVR_INBOX_LOCAL_CONTEXT, 2048);
const DEFAULT_LOCAL_LLM_TIMEOUT_MS = parseInteger(process.env.THREEDVR_INBOX_LOCAL_TIMEOUT_MS, 120000);
const DEFAULT_AGENT_OPS_REPLY_LEASE_TTL_MS = parseInteger(process.env.THREEDVR_AGENT_OPS_REPLY_LEASE_TTL_MS, 120000);
const DEFAULT_PORTAL_EMAIL_TIMEOUT_MS = parseInteger(process.env.THREEDVR_PORTAL_EMAIL_TIMEOUT_MS, 15000);

function normalizeText(value) {
  return String(value || '').trim();
}

function normalizeEmail(value) {
  const email = normalizeText(value).toLowerCase();
  if (!email) return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function parseInteger(value, fallback) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseNumber(value, fallback) {
  const parsed = Number.parseFloat(String(value || ''));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readOptionalFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return '';
    return normalizeText(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return '';
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_PORTAL_EMAIL_TIMEOUT_MS) {
  if (typeof AbortController === 'undefined') {
    return fetch(url, options);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    return await fetch(url, {
      ...options,
      signal: options.signal || controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`portal email request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function loadState(filePath = STATE_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return {
      version: 2,
      seen: {},
      messages: {},
      lastAlertAt: '',
      lastAutoReplyAt: '',
    };
  }

  // Fail closed before polling or replying: silently resetting an existing
  // corrupt snapshot can erase deduplication history and resend replies.
  const parsed = JSON.parse(raw);
  const isMap = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!isMap(parsed) || !isMap(parsed.seen) || !isMap(parsed.messages)) {
    throw new Error('Invalid inbox monitor state');
  }
  return {
    version: 2,
    seen: parsed.seen,
    messages: parsed.messages,
    lastAlertAt: normalizeText(parsed.lastAlertAt),
    lastAutoReplyAt: normalizeText(parsed.lastAutoReplyAt),
  };
}

function saveState(state, filePath = STATE_FILE) {
  const payload = `${JSON.stringify(state, null, 2)}\n`;
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  let mode = 0o600;
  try {
    const existing = fs.lstatSync(filePath);
    if (!existing.isFile()) throw new Error('Inbox snapshot target must be a regular file');
    mode = existing.mode & 0o777;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const temporary = path.join(dir, `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`);
  let fd;
  let created = false;
  try {
    fd = fs.openSync(temporary, 'wx', mode);
    created = true;
    fs.fchmodSync(fd, mode);
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    // Same-directory rename publishes a complete snapshot to readers.
    fs.renameSync(temporary, filePath);
    created = false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (created) fs.unlinkSync(temporary);
  }
}

function usage() {
  console.log(`Usage:
  ask-inbox [--dry-run] [--limit 10] [--reply-preview]

Environment:
  3dvr connect                                  recommended Gmail OAuth setup
  THREEDVR_GMAIL_AUTH                           oauth to force saved Google OAuth
  GMAIL_USER / GMAIL_APP_PASSWORD               legacy fallback for Gmail IMAP access
  THREEDVR_INBOX_IMAP_HOST                      default imap.gmail.com
  THREEDVR_INBOX_IMAP_PORT                      default 993
  THREEDVR_INBOX_IMAP_TLS                       default true
  THREEDVR_INBOX_MAILBOX                        default INBOX
  THREEDVR_INBOX_LIMIT                          default 10
  THREEDVR_AUTOPILOT_NOTIFY_EMAIL               operator alert recipient
  THREEDVR_AUTOPILOT_EMAIL_ENDPOINT             portal email relay endpoint
  THREEDVR_AUTOPILOT_EMAIL_TOKEN                portal email relay token
  THREEDVR_AUTOPILOT_EMAIL_TOKEN_FILE           optional token file path
  THREEDVR_INBOX_AUTO_REPLY                     true to auto-reply to matched contacted leads
  THREEDVR_INBOX_AUTO_REPLY_CAMPAIGN_ID         when set, only auto-reply to this outreach campaign
  THREEDVR_BUSINESS_SITES_PAYMENT_URL           hosted checkout used after positive proof-campaign replies
  THREEDVR_INBOX_AUTO_REPLY_LIMIT               max automated replies per run
  THREEDVR_INBOX_AUTO_REPLY_MIN_DELAY_MINUTES   lower bound before auto-reply
  THREEDVR_INBOX_AUTO_REPLY_MAX_DELAY_MINUTES   upper bound before auto-reply
  THREEDVR_INBOX_AUTO_REPLY_MIN_GAP_MINUTES     minimum gap between automated replies
  THREEDVR_INBOX_AUTO_REPLY_DELAY_MODE          adaptive | random
  THREEDVR_INBOX_PUBLIC_AUTO_REPLY              true to reply to public subject-gated requests
  THREEDVR_INBOX_PUBLIC_AUTO_REPLY_SUBJECT      required subject token, default 3dvr-agent
  THREEDVR_INBOX_PUBLIC_AUTO_REPLY_LIMIT        max public automated replies per run
  THREEDVR_INBOX_FREE_DESIGN_AUTO_REPLY         true to reply to free web design requests
  THREEDVR_INBOX_FREE_DESIGN_SUBJECT            required subject token, default free web design
  THREEDVR_INBOX_FREE_DESIGN_AUTO_REPLY_LIMIT   max free-design replies per run, default 1
  THREEDVR_INBOX_AUTO_REPLY_SENDER_NAME         default Thomas at 3dvr.tech
  THREEDVR_INBOX_AUTO_REPLY_SENDER_EMAIL        default 3dvr.tech@gmail.com
  THREEDVR_INBOX_REPLY_MODE                     local | openai | llm | template, default local
  THREEDVR_INBOX_LLAMA_CLI                      local llama-cli path
  THREEDVR_INBOX_LOCAL_MODEL                    local GGUF model path
  OPENAI_API_KEY                                used for OpenAI fallback
  THREEDVR_INBOX_LLM_MODEL                      default gpt-4o-mini
  THREEDVR_INBOX_LLM_TEMPERATURE                default 0.95
  THREEDVR_INBOX_LLM_MAX_TOKENS                 default 220`);
}

function parseArgs(argv) {
  const options = {
    dryRun: false,
    limit: DEFAULT_POLL_LIMIT,
    replyPreview: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--limit') {
      options.limit = parseInteger(argv[++index], DEFAULT_POLL_LIMIT);
    } else if (arg === '--reply-preview') {
      options.replyPreview = true;
    } else if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  options.limit = Math.max(1, options.limit || DEFAULT_POLL_LIMIT);
  return options;
}

function formatAddress(address) {
  if (!address) return '';
  const name = normalizeText(address.name);
  const email = normalizeEmail(address.address);
  if (name && email) return `${name} <${email}>`;
  return email || name;
}

function formatSubject(subject) {
  const value = normalizeText(subject);
  return value || '(no subject)';
}

function parseAddressEmail(value) {
  const normalized = normalizeText(value);
  const match = normalized.match(/<([^>]+)>$/);
  return normalizeEmail(match ? match[1] : normalized);
}

function parseSourceHeaders(source) {
  const headerBlock = String(source || '').split(/\r?\n\r?\n/, 1)[0] || '';
  const headers = {};
  let currentName = '';

  for (const line of headerBlock.split(/\r?\n/)) {
    if (!line) continue;
    if (/^\s/.test(line) && currentName) {
      headers[currentName] = `${headers[currentName]} ${normalizeText(line)}`.trim();
      continue;
    }

    const separator = line.indexOf(':');
    if (separator === -1) continue;
    currentName = line.slice(0, separator).trim().toLowerCase();
    headers[currentName] = line.slice(separator + 1).trim();
  }

  return headers;
}

function snippet(text) {
  const value = normalizeText(String(text || ''));
  if (!value) return '';
  if (
    /content-transfer-encoding:/i.test(value)
    || /content-type:/i.test(value)
    || /--[a-z0-9]{8,}/i.test(value)
  ) {
    return '';
  }
  return value.replace(/\s+/g, ' ').slice(0, 220);
}

function summarizeMessage(message) {
  const envelope = message.envelope || {};
  const from = Array.isArray(envelope.from) && envelope.from.length ? formatAddress(envelope.from[0]) : 'unknown sender';
  const replyTo = Array.isArray(envelope.replyTo) && envelope.replyTo.length ? formatAddress(envelope.replyTo[0]) : '';
  const subject = formatSubject(envelope.subject);
  const date = envelope.date instanceof Date && !Number.isNaN(envelope.date.getTime())
    ? envelope.date.toISOString()
    : '';
  const sourceHeaders = parseSourceHeaders(message.sourceText || '');
  const replyMessageId = normalizeText(sourceHeaders['message-id'] || envelope.messageId || `uid-${message.uid}`);
  const references = normalizeText(sourceHeaders.references);
  const preview = snippet(message.bodyText || '');

  return {
    uid: message.uid,
    messageId: replyMessageId,
    from,
    fromEmail: parseAddressEmail(from),
    replyTo,
    replyToEmail: parseAddressEmail(replyTo),
    subject,
    date,
    preview,
    inReplyTo: normalizeText(sourceHeaders['in-reply-to']),
    references,
  };
}

async function loadUnreadMessages(limit, { readOnly = false } = {}) {
  const authMode = normalizeText(process.env.THREEDVR_GMAIL_AUTH).toLowerCase();
  const configuredUser = DEFAULT_GMAIL_USER;
  const pass = normalizeText(process.env.GMAIL_APP_PASSWORD);
  let user = configuredUser;
  let auth;

  if (authMode === 'oauth' || !pass) {
    const connection = await getOAuthAccessToken('google');
    user = connection.email || configuredUser;
    if (!(user && connection.accessToken)) {
      throw new Error('Google OAuth connection is missing an email or access token.');
    }
    auth = {
      user,
      accessToken: connection.accessToken,
    };
  } else {
    if (!pass) {
      throw new Error('GMAIL_APP_PASSWORD or a Google OAuth connection are required for inbox monitoring.');
    }
    auth = {
      user,
      pass,
    };
  }

  const client = new ImapFlow({
    host: DEFAULT_IMAP_HOST,
    port: DEFAULT_IMAP_PORT,
    secure: DEFAULT_IMAP_TLS,
    auth,
    logger: false,
  });

  const rows = [];

  try {
    await client.connect();
    await client.mailboxOpen(DEFAULT_MAILBOX, { readOnly });

    const sequence = await client.search({ seen: false });
    const unreadUids = sequence.slice(-limit).reverse();
    if (!unreadUids.length) {
      return [];
    }

    for await (const message of client.fetch(unreadUids, {
      uid: true,
      envelope: true,
      source: true,
    })) {
      let sourceText = '';
      let bodyText = '';
      try {
        sourceText = message.source ? message.source.toString('utf8') : '';
        bodyText = sourceText.split(/\r?\n\r?\n/, 2)[1] || '';
      } catch {
        sourceText = '';
        bodyText = '';
      }

      rows.push({
        uid: message.uid,
        envelope: message.envelope,
        sourceText,
        bodyText,
      });
    }
  } finally {
    await client.logout().catch(() => {});
  }

  return rows
    .map(summarizeMessage)
    .filter((row) => row.fromEmail && row.fromEmail !== user);
}

function parseCsvRow(line) {
  const [name = '', link = '', contact = '', status = '', date = '', variant = ''] = String(line || '').split(',');
  return { name, link, contact, status, date, variant };
}

function readLeads(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .slice(1)
    .filter(Boolean)
    .map(parseCsvRow);
}

function extractLeadEmail(row) {
  const contact = normalizeText(row?.contact);
  if (!contact) return '';
  if (/^mailto:/i.test(contact)) {
    return normalizeEmail(contact.replace(/^mailto:/i, '').split('?')[0]);
  }
  return normalizeEmail(contact);
}

function loadContactedLeadMap() {
  const rows = readLeads(LEADS_FILE);
  const map = new Map();
  rows.forEach((row) => {
    if (normalizeText(row.status).toLowerCase() !== 'contacted') return;
    const email = extractLeadEmail(row);
    if (!email) return;
    map.set(email, row);
  });
  return map;
}

function loadLeadMap() {
  const rows = readLeads(LEADS_FILE);
  const map = new Map();
  rows.forEach((row) => {
    const email = extractLeadEmail(row);
    if (!email) return;
    map.set(email, row);
  });
  return map;
}

function updateLeadStatusByEmail(filePath, email, status) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || !fs.existsSync(filePath)) return false;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  if (lines.length < 2) return false;

  const updated = [lines[0]];
  let changed = false;

  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;
    const [name = '', link = '', contact = '', currentStatus = '', date = '', variant = ''] = line.split(',');
    const rowEmail = extractLeadEmail({ contact });
    if (rowEmail && rowEmail === normalizedEmail) {
      updated.push([name, link, contact, status, date, variant].join(','));
      changed = true;
    } else {
      updated.push(line);
    }
  }

  if (changed) {
    fs.writeFileSync(filePath, `${updated.join('\n')}\n`);
  }

  return changed;
}

function latestOutboundForLead(entries, lead, email) {
  const normalizedEmail = normalizeEmail(email);
  const leadName = normalizeText(lead?.name).toLowerCase();
  return entries.slice().reverse().find((entry) => {
    const status = normalizeText(entry.status).toLowerCase();
    if (!['sent', 'submitted'].includes(status)) return false;
    const entryEmail = extractLeadEmail({ contact: entry.contact });
    if (normalizedEmail && entryEmail === normalizedEmail) return true;
    return leadName && normalizeText(entry.name).toLowerCase() === leadName;
  }) || null;
}

function recordLeadReplyFeedback(message, lead, state, options = {}) {
  if (!(message && lead && state)) return { recorded: false, reason: 'missing reply context' };
  if (looksLikeBounce(message) || state.messages[message.messageId]?.deliveryNotice) return { recorded: false, reason: 'delivery notice is not a reply' };
  const messageId = normalizeText(message.messageId);
  if (!messageId) return { recorded: false, reason: 'message id missing' };
  const meta = state.messages[messageId] || {};
  if (meta.feedbackRecordedAt) return { recorded: false, reason: 'already recorded' };

  const email = normalizeEmail(message.replyToEmail || message.fromEmail || extractLeadEmail(lead));
  if (!email) return { recorded: false, reason: 'reply email missing' };
  const entries = options.entries || readOutreachLog(options.logOptions);
  const outbound = latestOutboundForLead(entries, lead, email);
  const updated = updateLeadStatusByEmail(options.leadsFile || LEADS_FILE, email, 'replied');
  const feedback = appendOutreachLog({
    kind: 'email',
    status: 'replied',
    source: 'inbox-monitor',
    name: lead.name,
    site: lead.link,
    contact: lead.contact || `mailto:${email}`,
    route: 'email',
    subject: message.subject,
    experiment: outbound?.experiment || outbound?.experimentId || '',
    campaignId: outbound?.campaignId || outbound?.experiment || outbound?.experimentId || '',
    variant: outbound?.variant || lead.variant || '',
    note: `Inbound reply ${messageId}`,
  }, options.logOptions);

  meta.feedbackRecordedAt = feedback.timestamp;
  meta.feedbackExperiment = feedback.experiment;
  meta.feedbackCampaignId = feedback.campaignId || outbound?.campaignId || feedback.experiment || '';
  meta.feedbackVariant = feedback.variant;
  state.messages[messageId] = meta;
  return { recorded: true, updated, feedback };
}

function looksLikeBounce(message) {
  const from = normalizeText(message.from || message.fromEmail).toLowerCase();
  const subject = normalizeText(message.subject).toLowerCase();
  const preview = normalizeText(message.preview).toLowerCase();
  return (
    /mailer-daemon|postmaster|no-reply|noreply/.test(from)
    || /delivery status notification|undeliverable|mail delivery subsystem|returned mail|delivery failed|message blocked|recipient address rejected|address not found/.test(subject)
    || /delivery status notification|undeliverable|mail delivery subsystem|returned to sender|recipient address rejected|address not found|user unknown|mailbox unavailable/.test(preview)
  );
}

function extractBounceEmails(message) {
  const chunks = [
    message.subject,
    message.preview,
  ].filter(Boolean);
  const text = chunks.join('\n');
  const emails = new Set();

  for (const match of text.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) {
    const email = normalizeEmail(match[0]);
    if (email) emails.add(email);
  }

  return [...emails];
}

// Only explicit permanent-failure recipient evidence may change lead status.
// Generic automated notices and ambiguous/truncated previews remain non-actionable.
function extractPermanentBounceEmails(message) {
  const from = normalizeText(message.from || message.fromEmail).toLowerCase();
  const subject = normalizeText(message.subject).toLowerCase();
  const preview = normalizeText(message.preview).toLowerCase();
  if (!/mailer-daemon|postmaster|mail delivery subsystem/.test(from)) return [];
  if (/\b(?:delay(?:ed)?|temporary|temporarily|retry|will try again|still trying|warning)\b/.test(subject + ' ' + preview)) return [];
  const emails = new Set();
  const pattern = /(?:failed permanently|recipient address rejected|address not found|user unknown|delivery to the following recipient failed)\s*:\s*<?([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})>?/gi;
  for (const match of preview.matchAll(pattern)) {
    const email = normalizeEmail(match[1]);
    if (email) emails.add(email);
  }
  return [...emails];
}

function computeDelayBounds() {
  const minMinutes = Math.max(0, DEFAULT_AUTO_REPLY_MIN_DELAY_MINUTES);
  const maxMinutes = Math.max(minMinutes, DEFAULT_AUTO_REPLY_MAX_DELAY_MINUTES);
  return { minMinutes, maxMinutes };
}

function randomDelayMinutes() {
  const { minMinutes, maxMinutes } = computeDelayBounds();
  if (minMinutes === maxMinutes) return minMinutes;
  const spread = maxMinutes - minMinutes + 1;
  return minMinutes + Math.floor(Math.random() * spread);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function adaptiveDelayMinutes(message, lead) {
  const { minMinutes, maxMinutes } = computeDelayBounds();
  if (minMinutes === maxMinutes) return minMinutes;

  const text = `${normalizeText(message.subject)} ${normalizeText(message.preview)}`.toLowerCase();
  let score = 0.5;

  if (/\?/.test(message.subject) || /\b(can you|could you|when|what|how|interested|ready|available)\b/.test(text)) {
    score -= 0.22;
  }
  if (/\b(thanks|thank you|sounds good|great|awesome|perfect)\b/.test(text)) {
    score -= 0.08;
  }
  if (/\b(later|next week|sometime|not urgent|no rush)\b/.test(text)) {
    score += 0.2;
  }
  if (normalizeText(message.preview).length < 60) {
    score += 0.08;
  }
  if (lead?.variant && /email/i.test(lead.variant)) {
    score -= 0.05;
  }

  score = clamp(score, 0, 1);
  const exact = minMinutes + (maxMinutes - minMinutes) * score;
  return Math.round(exact);
}

function chooseDelayMinutes(message, lead) {
  if (DEFAULT_AUTO_REPLY_DELAY_MODE === 'random') {
    return randomDelayMinutes();
  }
  return adaptiveDelayMinutes(message, lead);
}

// Suppression is contact-wide, not just the message that carried the opt-out.
function optedOutContacts(state) {
  const contacts = new Set();
  for (const meta of Object.values(state.messages || {})) {
    if (meta?.optOut !== true) continue;
    for (const value of [meta.fromEmail, meta.replyToEmail]) {
      const email = normalizeEmail(value);
      if (email) contacts.add(email);
    }
  }
  return contacts;
}

function isSuppressedContact(message, contacts) {
  return [message.fromEmail, message.replyToEmail]
    .some(value => contacts.has(normalizeEmail(value)));
}

function upsertMessageState(state, message, lead, options = {}) {
  const existing = state.messages[message.messageId] || {};
  if (!existing.firstSeenAt) {
    existing.firstSeenAt = new Date().toISOString();
  }
  // Preserve an explicit opt-out without storing the message body. Keep it sticky
  // if a subsequent poll no longer includes a readable preview.
  if (looksLikeBounce(message)) existing.deliveryNotice = true;
  if (existing.deliveryNotice) {
    const recipients = extractPermanentBounceEmails(message);
    if (recipients.length) existing.bounceEmails = [...new Set([...(existing.bounceEmails || []), ...recipients])];
  }
  const optOutText = `${message.subject || ''} ${message.preview || ''}`.toLowerCase();
  if (!existing.deliveryNotice && (/\bunsubscribe\b|\bremove me\b|\bdo not contact\b|\bdon['’]?t contact\b|^\s*stop[.!\s]*$/i.test(optOutText) || /^\s*stop[.!\s]*$/i.test(message.preview || ''))) existing.optOut = true;
  if (existing.optOut && normalizeEmail(message.replyToEmail)) existing.replyToEmail = normalizeEmail(message.replyToEmail);
  const shouldScheduleReply = !existing.deliveryNotice && !existing.optOut && !isSuppressedContact(message, optedOutContacts(state)) && (lead
    ? DEFAULT_AUTO_REPLY
    : Boolean(
      (options.publicAgent && DEFAULT_PUBLIC_AUTO_REPLY)
      || (options.freeDesign && DEFAULT_FREE_DESIGN_AUTO_REPLY)
    ));
  if (!existing.dueAt && shouldScheduleReply) {
    const delayMinutes = chooseDelayMinutes(message, lead);
    const dueAt = new Date(Date.now() + delayMinutes * 60 * 1000);
    existing.dueAt = dueAt.toISOString();
    existing.delayMinutes = delayMinutes;
  }
  existing.subject = message.subject;
  existing.fromEmail = message.fromEmail;
  existing.leadName = lead?.name || existing.leadName || '';
  if (options.publicAgent) {
    existing.publicAgent = true;
  }
  if (options.freeDesign) {
    existing.freeDesign = true;
  }
  state.messages[message.messageId] = existing;
  return existing;
}

function backfillPendingAutoReplies(state, leadMap) {
  if (!DEFAULT_AUTO_REPLY) return;

  const suppressed = optedOutContacts(state);
  for (const meta of Object.values(state.messages || {})) {
    if (!meta || meta.deliveryNotice || looksLikeBounce(meta) || meta.optOut || meta.autoRepliedAt || meta.dueAt || isSuppressedContact(meta, suppressed)) continue;
    const fromEmail = normalizeEmail(meta.fromEmail);
    if (!fromEmail) continue;
    const lead = leadMap.get(fromEmail);
    if (!lead) continue;

    const syntheticMessage = {
      subject: meta.subject || '',
      preview: '',
      fromEmail,
    };
    const delayMinutes = chooseDelayMinutes(syntheticMessage, lead);
    meta.dueAt = new Date(Date.now() + delayMinutes * 60 * 1000).toISOString();
    meta.delayMinutes = delayMinutes;
    meta.leadName = lead.name || meta.leadName || '';
  }
}

function pickInboxAlertCandidates(messages, leadMap, state) {
  const triage = classifyInboxMessages(messages, leadMap);
  // Other unread mail remains visible in triage; it is not a prospect reply.
  // Delivery failures use the separate lead-matched bounce alert below.
  return [
    ...triage.replyCandidates.map(({ message }) => message),
    ...triage.publicAgentCandidates,
    ...triage.freeDesignCandidates,
  ].filter((message) => !state.seen[message.messageId]);
}

function buildAlert(messages) {
  const newest = messages[0];
  const summary = messages.length === 1
    ? `Unread inbox reply from ${newest.from}: ${newest.subject}`
    : `${messages.length} unread inbox messages need review`;
  const actionItems = messages.slice(0, 5).map((message) => {
    const date = message.date ? ` (${message.date})` : '';
    return `${message.from}: ${message.subject}${date}`;
  });
  const lines = [
    summary,
    '',
    ...messages.map((message) => {
      const preview = message.preview ? `\nPreview: ${message.preview}` : '';
      const replyTo = message.replyTo ? `\nReply-To: ${message.replyTo}` : '';
      const date = message.date ? `\nDate: ${message.date}` : '';
      return `From: ${message.from}\nSubject: ${message.subject}${date}${replyTo}${preview}`;
    }),
    '',
    'Useful commands:',
    '- ask-inbox',
    '- ask-next',
  ];

  return {
    subject: `[3dvr-agent] inbox attention: ${summary}`,
    summary,
    actionItems,
    text: lines.join('\n'),
  };
}

function buildBounceAlert(message, matchedEmails) {
  const summary = matchedEmails.length === 1
    ? `Delivery failure for ${matchedEmails[0]}`
    : `Delivery failure for ${matchedEmails.length} addresses`;
  const lines = [
    summary,
    '',
    `From: ${message.from}`,
    `Subject: ${message.subject}`,
    message.replyTo ? `Reply-To: ${message.replyTo}` : '',
    message.preview ? `Preview: ${message.preview}` : '',
    '',
    'Matched lead addresses:',
    ...matchedEmails.map((email) => `- ${email}`),
    '',
    'Useful commands:',
    '- ask-inbox',
    '- ask-track view',
  ].filter(Boolean);

  return {
    subject: `[3dvr-agent] delivery failure: ${summary}`,
    summary,
    actionItems: matchedEmails.map((email) => `Failed lead address: ${email}`),
    text: lines.join('\n'),
  };
}

function buildReplySubject(subject) {
  const normalized = formatSubject(subject);
  return /^re:/i.test(normalized) ? normalized : `Re: ${normalized}`;
}

function subjectMatchesPublicAgentGate(message, token = DEFAULT_PUBLIC_AUTO_REPLY_SUBJECT_TOKEN) {
  const needle = normalizeText(token).toLowerCase();
  if (!needle) return false;
  return normalizeText(message?.subject).toLowerCase().includes(needle);
}

function looksLikeAutomatedSender(message) {
  const from = `${normalizeText(message?.from)} ${normalizeText(message?.fromEmail)}`.toLowerCase();
  return /mailer-daemon|postmaster|no-reply|noreply|notification|notifications|bounce/.test(from);
}

function isPublicAgentMessage(message) {
  if (!subjectMatchesPublicAgentGate(message)) return false;
  if (looksLikeBounce(message)) return false;
  if (looksLikeAutomatedSender(message)) return false;
  return Boolean(normalizeEmail(message?.replyToEmail) || normalizeEmail(message?.fromEmail));
}

function subjectMatchesFreeDesignGate(message, token = DEFAULT_FREE_DESIGN_SUBJECT_TOKEN) {
  const needle = normalizeText(token).toLowerCase();
  if (!needle) return false;
  return normalizeText(message?.subject).toLowerCase().includes(needle);
}

function isFreeDesignMessage(message) {
  if (!subjectMatchesFreeDesignGate(message)) return false;
  if (looksLikeBounce(message)) return false;
  if (looksLikeAutomatedSender(message)) return false;
  return Boolean(normalizeEmail(message?.replyToEmail) || normalizeEmail(message?.fromEmail));
}

function cleanRequestedWebsite(value) {
  let candidate = normalizeText(value).replace(/[),.;!?]+$/g, '');
  if (!candidate) return '';
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  try {
    const url = new URL(candidate);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    const hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    if (!hostname.includes('.') || hostname === '3dvr.tech' || hostname.endsWith('.3dvr.tech')) return '';
    if (/^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.)/.test(hostname)) return '';
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

function extractRequestedWebsite(message) {
  const text = `${normalizeText(message?.subject)} ${normalizeText(message?.preview)}`
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ' ');
  const matches = [
    ...(text.match(/https?:\/\/[^\s<>"']+/gi) || []),
    ...(text.match(/\bwww\.[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s<>"']*)?/gi) || []),
    ...(text.match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"']*)?/gi) || []),
  ];
  for (const match of matches) {
    const website = cleanRequestedWebsite(match);
    if (website) return website;
  }
  return '';
}

function cleanRequestedConcept(value) {
  const concept = normalizeText(value)
    .split(/\r?\n(?:On .+ wrote:|From:|Sent from my|>)/i, 1)[0]
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(?:a website|a site|a page)\s+(?:about|for)\s+/i, '')
    .replace(/(?:\s+(?:please|thanks|thank you))+[.!?]*$/i, '')
    .replace(/[.!?,;:]+$/g, '')
    .trim()
    .slice(0, 120);
  if (!concept || concept.length < 2) return '';
  if (/^(?:a |an |the )?(?:business|my business|our business|company|my company|our company|website|web ?site|site|page|me|us|something|anything)$/i.test(concept)) return '';
  if (/https?:\/\/|www\.|@/i.test(concept)) return '';
  return concept;
}

function extractRequestedConcept(message) {
  const text = normalizeText(message?.preview)
    .replace(/\r/g, '')
    .split(/\n(?:On .+ wrote:|From:|Sent from my|>)/i, 1)[0]
    .trim();
  if (!text) return '';
  const patterns = [
    /\b(?:make|build|design|create)\s+(?:(?:me|us)\s+)?(?:(?:a|an|the)\s+)?(?:(?:free|simple|clean|one[- ]page)\s+)*(?:web\s*site|website|site|landing\s+page|page)\s+(?:about|for)\s+(.+)/i,
    /\b(?:web\s*site|website|site|landing\s+page|page)\s+(?:about|for)\s+(.+)/i,
  ];
  for (const pattern of patterns) {
    const concept = cleanRequestedConcept(text.match(pattern)?.[1]);
    if (concept) return concept;
  }
  return '';
}

function freeDesignRecipientId(message, state) {
  const messageId = normalizeText(message.messageId) || `${message.fromEmail}|${message.subject}`;
  const meta = state.messages?.[messageId] || {};
  if (!meta.freeDesignRecipientId) {
    meta.freeDesignRecipientId = `inbound-${crypto.randomBytes(12).toString('hex')}`;
  }
  if (state.messages && messageId) state.messages[messageId] = meta;
  return meta.freeDesignRecipientId;
}

function conceptDisplayName(concept) {
  const name = normalizeText(concept).replace(/^(?:a|an|the)\s+/i, '');
  return name.replace(/\b\w/g, character => character.toUpperCase()).slice(0, 80) || 'New Website';
}

function businessNameFromWebsite(website) {
  if (!website) return 'your business';
  try {
    const hostname = new URL(website).hostname.toLowerCase().replace(/^www\./, '');
    const label = hostname.split('.')[0].replace(/[-_]+/g, ' ').trim();
    return label ? label.replace(/\b\w/g, character => character.toUpperCase()).slice(0, 80) : 'your business';
  } catch {
    return 'your business';
  }
}

function buildFreeDesignReplyDraft(message, state = { messages: {} }) {
  const greeting = firstName(message.from, message.fromEmail);
  const website = extractRequestedWebsite(message);
  const concept = website ? '' : extractRequestedConcept(message);
  if (concept) {
    const name = conceptDisplayName(concept);
    const previewUrl = buildPersonalizedPreviewUrl({
      recipientId: freeDesignRecipientId(message, state),
      name,
      focus: `A bold, clear one-page website about ${concept}.`,
      action: `Email about ${name}`.slice(0, 40),
      contactEmail: message.fromEmail,
    });
    return {
      headline: `Your free ${name} web design is ready.`,
      text: ensureReplyContactFooter([
        `Hi ${greeting},`,
        '',
        `I turned your idea for a website about ${concept} into a free one-page design direction:`,
        previewUrl,
        '',
        'There is no charge and no obligation to use it. Reply with what you like, what you would change, and the main action you want visitors to take.',
      ].join('\n')),
      source: 'free-design-concept',
      website: '',
      concept,
      previewUrl,
    };
  }
  if (!website) {
    return {
      headline: 'Send the website you want redesigned.',
      text: ensureReplyContactFooter([
        `Hi ${greeting},`,
        '',
        'I can make a free one-page web design for you.',
        'Reply with your current website URL (or the business name if you do not have a site yet) and the main action you want visitors to take.',
      ].join('\n')),
      source: 'free-design-intake',
      website: '',
      concept: '',
      previewUrl: '',
    };
  }

  const businessName = businessNameFromWebsite(website);
  const previewUrl = buildPersonalizedPreviewUrl({
    recipientId: freeDesignRecipientId(message, state),
    name: businessName,
    focus: `A clearer one-page direction based on ${new URL(website).hostname}.`,
    action: `Email ${businessName}`.slice(0, 40),
    contactEmail: message.fromEmail,
  });

  return {
    headline: `Your free ${businessName} web design is ready.`,
    text: ensureReplyContactFooter([
      `Hi ${greeting},`,
      '',
      `I put together a free one-page web design direction for ${businessName}:`,
      previewUrl,
      '',
      'There is no charge and no obligation to use it. If you want it turned into a finished page, reply with what you like, what you would change, and the best way customers should contact you.',
    ].join('\n')),
    source: 'free-design-preview',
    website,
    concept: '',
    previewUrl,
  };
}

function firstName(name, email) {
  const raw = normalizeText(name || '').split(/\s+/)[0];
  if (raw) return raw;
  const fallback = normalizeText(email).split('@')[0];
  if (!fallback) return 'there';
  return fallback.replace(/[._-]+/g, ' ').split(/\s+/)[0];
}

function replyContactFooter() {
  return buildContactFooter({
    website: process.env.THREEDVR_INBOX_AUTO_REPLY_WEBSITE || process.env.THREEDVR_CONTACT_WEBSITE || 'https://3dvr.tech',
    email: process.env.GMAIL_USER || DEFAULT_REPLY_SENDER_EMAIL || '3dvr.tech@gmail.com',
    phone: process.env.THREEDVR_OUTREACH_PHONE || '',
  });
}

function ensureReplyContactFooter(text) {
  return appendContactFooter(text, {
    website: process.env.THREEDVR_INBOX_AUTO_REPLY_WEBSITE || process.env.THREEDVR_CONTACT_WEBSITE || 'https://3dvr.tech',
    email: process.env.GMAIL_USER || DEFAULT_REPLY_SENDER_EMAIL || '3dvr.tech@gmail.com',
    phone: process.env.THREEDVR_OUTREACH_PHONE || '',
  });
}

function normalizeThreadSubject(subject) {
  return formatSubject(subject).replace(/^(re|fwd?):\s*/i, '').toLowerCase();
}

function countThreadAutoReplies(state, message) {
  const subject = normalizeThreadSubject(message.subject);
  const fromEmail = normalizeEmail(message.fromEmail);
  if (!(subject && fromEmail)) return 0;

  return Object.values(state.messages || {}).filter((meta) => (
    meta
    && meta.autoRepliedAt
    && normalizeEmail(meta.fromEmail) === fromEmail
    && normalizeThreadSubject(meta.subject) === subject
  )).length;
}

function compactMessageText(message) {
  return `${normalizeText(message.subject)} ${normalizeText(message.preview)}`
    .replace(/\s+/g, ' ')
    .trim();
}

function stableVariantIndex(message, repeatCount, length) {
  if (length <= 1) return 0;
  const seed = `${message.messageId || ''}|${message.subject || ''}|${message.fromEmail || ''}|${repeatCount}`;
  let hash = 0;
  for (const char of seed) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash % length;
}

function detectReplyIntent(message) {
  const text = compactMessageText(message).toLowerCase();
  const preview = normalizeText(message.preview).replace(/\s+/g, ' ');

  if (/^test\b/i.test(preview) || /\b(automation test|inbox test|copy test)\b/i.test(message.subject)) {
    return 'test';
  }
  if (/\b(no thanks|not interested|unsubscribe|stop|remove me|don'?t contact)\b/.test(text)) {
    return 'decline';
  }
  if (/\b(price|pricing|cost|quote|estimate|budget|how much)\b/.test(text)) {
    return 'pricing';
  }
  if (/\b(call|meeting|meet|schedule|calendar|available|availability|tomorrow|next week)\b/.test(text)) {
    return 'schedule';
  }
  if (/\b(website|site|page|landing page|redesign|booking|seo|portfolio|store)\b/.test(text)) {
    return 'website';
  }
  if (/\b(yes|interested|sounds good|tell me more|send|sure|okay|ok|great|let'?s|lets)\b/.test(text)) {
    return 'interested';
  }
  if (/\?/.test(text) || /\b(what|how|when|where|why|can you|could you)\b/.test(text)) {
    return 'question';
  }
  return 'general';
}

function leadLabel(lead) {
  return normalizeText(lead?.name) || 'your business';
}

function pickReplyVariant(message, repeatCount, variants) {
  return variants[stableVariantIndex(message, repeatCount, variants.length)];
}

function chooseReplyLines(message, lead, repeatCount) {
  const intent = detectReplyIntent(message);
  const name = leadLabel(lead);

  if (intent === 'test') {
    const first = [
      ['Test received. The inbox monitor caught this reply and kept the thread intact.'],
      ['Got this test reply. Auto-reply routing is working on this thread.'],
      ['Received this test. The reply loop is live and using the portal email relay.'],
    ];
    const followups = [
      ['Got this follow-up test too. The thread matching is still working.'],
      ['Second test received. This reply stayed on the same conversation.'],
      ['This test came through as another reply, not a new lead.'],
    ];
    return pickReplyVariant(message, repeatCount, repeatCount > 0 ? followups : first);
  }

  if (intent === 'decline') {
    return [
      'Understood. I will not keep nudging this thread.',
      'If something changes later, send over the site or project you want to revisit.',
    ];
  }

  if (repeatCount > 0) {
    const followups = [
      ['Saw your follow-up too.', 'Send the main detail you want handled first and I will keep the next step simple.'],
      ['Got your follow-up.', 'The fastest path is to pick one target: website, booking flow, or lead follow-up.'],
      ['I am tracking this thread.', `For ${name}, the next useful detail is the page or offer you want improved first.`],
    ];
    return pickReplyVariant(message, repeatCount, followups);
  }

  if (intent === 'pricing') {
    return [
      'Quick answer: it depends on how much of the site or funnel you want handled.',
      'Send the page you care about most and the outcome you want from it. I can suggest the smallest useful scope from there.',
    ];
  }

  if (intent === 'schedule') {
    return [
      'A quick call can work.',
      'Send two times that are good for you and the best email to use. I will keep the agenda focused on the fastest next step.',
    ];
  }

  if (intent === 'website') {
    return [
      `For ${name}, I would start with the page that either gets traffic or should be converting better.`,
      'Send the URL you want looked at first and I will suggest the simplest improvement path.',
    ];
  }

  if (intent === 'interested') {
    return [
      'That works.',
      'Send me the site or page you want handled first, and I will map the simplest next step.',
    ];
  }

  if (intent === 'question') {
    return [
      'Good question.',
      'Send the site or offer you are thinking about and I will answer with the most practical next step.',
    ];
  }

  const general = [
    ['Got your note.', 'What is the main thing you want help with first?'],
    ['I saw your reply.', 'Send the site, page, or offer you want to improve and I will keep the next step practical.'],
    [`For ${name}, the cleanest next step is to pick one priority.`, 'Website, booking flow, or follow-up system are usually the best starting points.'],
  ];
  return pickReplyVariant(message, repeatCount, general);
}

function buildReplyHeadline(message, state) {
  const repeatCount = countThreadAutoReplies(state, message);
  const intent = detectReplyIntent(message);
  if (intent === 'test') {
    return repeatCount > 0 ? 'Test follow-up received.' : 'Test reply received.';
  }
  if (intent === 'decline') return 'Understood.';
  if (intent === 'pricing') return 'A simple scope is the best place to start.';
  if (intent === 'schedule') return 'A quick call can work.';
  if (intent === 'website') return 'Start with the highest-impact page.';
  if (intent === 'interested') return 'Good next step.';
  if (intent === 'question') return 'Good question.';
  return repeatCount > 0 ? 'Got your follow-up.' : 'Got your note.';
}

function isBusinessSitesProofReply(message, state) {
  if (!DEFAULT_AUTO_REPLY_CAMPAIGN_ID) return false;
  const meta = state?.messages?.[message?.messageId] || {};
  const campaignId = normalizeText(meta.feedbackCampaignId || meta.feedbackExperiment);
  return campaignId === DEFAULT_AUTO_REPLY_CAMPAIGN_ID;
}

function buildBusinessSitesProofReplyDraft(lead, message, state) {
  const greeting = firstName(message.from, message.fromEmail);
  const intent = detectReplyIntent(message);
  const checkout = DEFAULT_BUSINESS_SITES_PAYMENT_URL;
  const upgradeCheckout = DEFAULT_BUSINESS_UPGRADE_PAYMENT_URL;
  let lines;
  if (intent === 'pricing') {
    lines = [
      `Hi ${greeting},`,
      '',
      'If you already have a site: $99 one-time upgrade, and you keep your current hosting.',
      'If you do not have a site: $99 setup + $19/month for a simple first site.',
      'Once payment is in and I have the five launch basics, I launch within 3 business days. If 3DVR misses that window, I refund the setup fee.',
      ...(upgradeCheckout ? ['', `Existing-site upgrade: ${upgradeCheckout}`] : []),
      ...(checkout ? [`First-site launch: ${checkout}`] : []),
    ];
  } else {
    lines = [
      `Hi ${greeting},`,
      '',
      'Great. Here are the five launch basics:',
      '1. Business name exactly as you want it shown',
      '2. Main service or offer',
      '3. Main action: call, book, or request a quote',
      '4. Best public phone/email/address',
      '5. Logo, colors, or photos you want used (optional)',
      '',
      'If you already have a site, the upgrade is $99 one time and you keep your hosting.',
      'If you need a first site, it is $99 setup + $19/month; the 3-business-day launch window starts once payment and those basics are complete.',
      ...(upgradeCheckout ? [`Existing-site upgrade: ${upgradeCheckout}`] : []),
      ...(checkout ? [`First-site launch: ${checkout}`] : []),
    ];
  }
  return {
    headline: intent === 'pricing' ? 'Fixed price, simple launch.' : 'Here is the launch checklist.',
    text: ensureReplyContactFooter(lines.join('\n')),
    source: 'business-sites-proof',
  };
}

function buildReplyText(lead, message, state) {
  const greeting = firstName(message.from, message.fromEmail);
  const repeatCount = countThreadAutoReplies(state, message);
  return ensureReplyContactFooter([
    `Hi ${greeting},`,
    '',
    ...chooseReplyLines(message, lead, repeatCount),
  ].join('\n'));
}

function buildPublicAgentReplyText(message, state = { messages: {} }) {
  const greeting = firstName(message.from, message.fromEmail);
  const repeatCount = countThreadAutoReplies(state, message);
  const lines = repeatCount > 0
    ? [
      `Hi ${greeting},`,
      '',
      'Got your follow-up.',
      'Send the repo, website, file path, or exact task you want handled, plus the outcome you want. I will use that to route the next agent step.',
    ]
    : [
      `Hi ${greeting},`,
      '',
      'I received your 3dvr-agent request.',
      'Send the repo, website, file path, or exact task you want handled, plus the outcome you want. I will use that to route the next agent step.',
    ];
  return ensureReplyContactFooter(lines.join('\n'));
}

function buildPublicAgentReplyDraft(message, state = { messages: {} }) {
  return {
    headline: countThreadAutoReplies(state, message) > 0
      ? '3DVR agent follow-up received.'
      : '3DVR agent request received.',
    text: buildPublicAgentReplyText(message, state),
    source: 'public-template',
  };
}

function sanitizeLlmReplyText(value) {
  const lines = String(value || '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trimEnd());
  const trimmed = lines.join('\n').trim();
  return trimmed
    .replace(/\b(api[_ -]?key|token|password|secret)\b\s*[:=]\s*\S+/gi, '[redacted]')
    .slice(0, 1200);
}

function parseLlmJson(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  try {
    return JSON.parse(candidate);
  } catch (_err) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) return null;
    try {
      return JSON.parse(candidate.slice(start, end + 1));
    } catch (_innerErr) {
      return null;
    }
  }
}

function buildReplyPrompt(lead, message, state) {
  const repeatCount = countThreadAutoReplies(state, message);
  const senderFirstName = firstName(message.from, message.fromEmail);
  const intent = detectReplyIntent(message);
  const leadName = leadLabel(lead);
  return {
    system: [
      'You write short, natural Gmail replies for Thomas at 3dvr.tech.',
      'Use the voice of a real founder: direct, practical, warm, not corporate.',
      'The recipient already replied to outreach, so answer like a human continuing the thread.',
      'Be more adaptive than a template. Use the sender message and inferred intent.',
      '3dvr.tech helps with practical website/product work: reviewing pages, clarifying offers, improving CTAs, building small fixes, and operating outreach. If more context is needed, ask for the URL, goal, or page that matters most.',
      'Do not mention AI, automation, prompts, systems, or internal tools unless the user is explicitly testing automation.',
      'Do not invent prices, guarantees, meetings already booked, integrations, or platform features not stated here.',
      'Do not include signatures; the portal adds sender identity separately.',
      'Return only JSON: {"headline":"...","text":"..."}',
    ].join('\n'),
    user: JSON.stringify({
      business: '3dvr.tech',
      senderName: senderFirstName,
      senderEmail: message.fromEmail,
      leadName,
      leadContact: lead?.contact || '',
      leadSite: lead?.link || '',
      subject: message.subject,
      preview: message.preview,
      intent,
      repeatCount,
      threadHint: repeatCount > 0 ? 'This thread already received an automated reply. Do not repeat the earlier opener.' : 'First automated reply in this thread.',
      desiredShape: '2 to 5 short lines. Ask for one concrete next detail or answer the obvious question.',
    }),
  };
}

function buildLocalPrompt(lead, message, state) {
  const repeatCount = countThreadAutoReplies(state, message);
  const senderFirstName = firstName(message.from, message.fromEmail);
  const intent = detectReplyIntent(message);
  const leadName = leadLabel(lead);
  return [
    'Write one short Gmail reply for Thomas at 3dvr.tech.',
    'Return only JSON: {"headline":"...","text":"..."}',
    'Voice: direct, practical, warm, not corporate.',
    'Facts: 3dvr.tech helps with website/product work: review pages, clarify offers, improve CTAs, build small fixes, and run outreach.',
    'Do not invent prices, guarantees, integrations, platform features, or meetings.',
    'Do not include a signature.',
    `Sender: ${senderFirstName || message.fromEmail || 'there'}`,
    `Lead: ${leadName}`,
    `Lead site: ${lead?.link || ''}`,
    `Subject: ${message.subject || ''}`,
    `Message: ${message.preview || ''}`,
    `Intent: ${intent}`,
    `Previous auto replies in this thread: ${repeatCount}`,
    'Reply shape: 2 to 4 short lines. Ask for one concrete next detail if needed.',
  ].join('\n');
}

function commandExists(filePath) {
  try {
    return Boolean(filePath && fs.existsSync(filePath) && fs.statSync(filePath).mode & 0o111);
  } catch {
    return false;
  }
}

function runCommand(command, args, { input = '', timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Local model timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `Local model exited with code ${code}.`));
        return;
      }
      resolve(stdout);
    });

    if (input) {
      child.stdin.write(input);
    }
    child.stdin.end();
  });
}

async function callLocalLlama(prompt, {
  runCommandImpl = runCommand,
  commandExistsImpl = commandExists,
  fileExistsImpl = fs.existsSync,
} = {}) {
  if (!commandExistsImpl(DEFAULT_LLAMA_CLI)) {
    throw new Error(`llama-cli not found at ${DEFAULT_LLAMA_CLI}`);
  }
  if (!DEFAULT_LOCAL_MODEL || !fileExistsImpl(DEFAULT_LOCAL_MODEL)) {
    throw new Error(`local model not found at ${DEFAULT_LOCAL_MODEL}`);
  }

  return runCommandImpl(DEFAULT_LLAMA_CLI, [
    '-m', DEFAULT_LOCAL_MODEL,
    '-p', prompt,
    '-n', String(DEFAULT_LOCAL_LLM_TOKENS),
    '--ctx-size', String(DEFAULT_LOCAL_LLM_CONTEXT),
    '--temp', String(DEFAULT_LOCAL_LLM_TEMPERATURE),
    '--single-turn',
    '--simple-io',
    '--no-display-prompt',
    '--no-show-timings',
    '--no-warmup',
  ], { timeoutMs: DEFAULT_LOCAL_LLM_TIMEOUT_MS });
}

async function buildLocalReplyDraft(lead, message, state, options = {}) {
  const raw = await callLocalLlama(buildLocalPrompt(lead, message, state), options);
  const parsed = parseLlmJson(raw);
  if (!parsed) {
    throw new Error('Local model returned invalid JSON.');
  }
  const headline = normalizeText(parsed.headline) || buildReplyHeadline(message, state);
  const text = ensureReplyContactFooter(sanitizeLlmReplyText(parsed.text));
  if (!text) {
    throw new Error('Local model returned an empty reply.');
  }
  return { headline, text, source: 'local' };
}

async function callOpenAIChatCompletion(messages, { fetchImpl = fetch } = {}) {
  const apiKey = normalizeText(process.env.OPENAI_API_KEY);
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is not set.');
  }
  await assertOpenAiSpendAllowed({ env: process.env, fetchImpl });
  const response = await fetchImpl('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: DEFAULT_LLM_MODEL,
      temperature: DEFAULT_LLM_TEMPERATURE,
      max_tokens: DEFAULT_LLM_MAX_TOKENS,
      response_format: { type: 'json_object' },
      messages,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload?.error?.message || `OpenAI reply generation failed: ${response.status}`);
  }
  const content = normalizeText(payload?.choices?.[0]?.message?.content);
  if (!content) {
    throw new Error('OpenAI reply generation returned no content.');
  }
  return content;
}

async function buildLlmReplyDraft(lead, message, state, options = {}) {
  const prompt = buildReplyPrompt(lead, message, state);
  const raw = await callOpenAIChatCompletion([
    { role: 'system', content: prompt.system },
    { role: 'user', content: prompt.user },
  ], options);
  const parsed = parseLlmJson(raw);
  if (!parsed) {
    throw new Error('OpenAI reply generation returned invalid JSON.');
  }
  const headline = normalizeText(parsed.headline) || buildReplyHeadline(message, state);
  const text = ensureReplyContactFooter(sanitizeLlmReplyText(parsed.text));
  if (!text) {
    throw new Error('OpenAI reply generation returned an empty reply.');
  }
  return { headline, text, source: 'openai' };
}

async function buildReplyDraft(lead, message, state, options = {}) {
  const proofIntent = detectReplyIntent(message);
  if (isBusinessSitesProofReply(message, state) && ['pricing', 'interested'].includes(proofIntent)) {
    return buildBusinessSitesProofReplyDraft(lead, message, state);
  }
  const allowTemplateFallback = options.templateOnly || !DEFAULT_REPLY_MODE.endsWith('-strict');
  const normalizedMode = DEFAULT_REPLY_MODE.replace(/-strict$/, '');
  const attempts = options.templateOnly || normalizedMode === 'template'
    ? []
    : normalizedMode === 'openai' || normalizedMode === 'llm'
      ? [['openai', buildLlmReplyDraft]]
      : normalizedMode === 'local' && !DEFAULT_REPLY_MODE.endsWith('-strict')
        ? [['local', buildLocalReplyDraft], ['openai', buildLlmReplyDraft]]
        : normalizedMode === 'local'
          ? [['local', buildLocalReplyDraft]]
        : [['local', buildLocalReplyDraft], ['openai', buildLlmReplyDraft]];

  for (const [source, builder] of attempts) {
    try {
      return await builder(lead, message, state, options);
    } catch (error) {
      if (!allowTemplateFallback && source === attempts[attempts.length - 1]?.[0]) {
        throw error;
      }
      console.warn(`${source} reply fallback: ${error.message || error}`);
    }
  }

  return {
    headline: buildReplyHeadline(message, state),
    text: ensureReplyContactFooter(buildReplyText(lead, message, state)),
    source: 'template',
  };
}

function buildReferences(message) {
  const parts = [];
  if (message.references) {
    parts.push(message.references);
  }
  if (message.messageId && !parts.join(' ').includes(message.messageId)) {
    parts.push(message.messageId);
  }
  return normalizeText(parts.join(' '));
}

async function sendPortalAlert(alert) {
  if (!DEFAULT_PORTAL_EMAIL_ENDPOINT) {
    return { ok: false, reason: 'portal email endpoint not configured' };
  }
  if (!DEFAULT_PORTAL_EMAIL_TOKEN) {
    return { ok: false, reason: 'portal email token not configured' };
  }
  if (!DEFAULT_NOTIFY_EMAIL) {
    return { ok: false, reason: 'notify email not configured' };
  }

  let response;
  try {
    response = await fetchWithTimeout(DEFAULT_PORTAL_EMAIL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${DEFAULT_PORTAL_EMAIL_TOKEN}`,
      },
      body: JSON.stringify({
        mode: 'operator-alert',
        to: [DEFAULT_NOTIFY_EMAIL],
        subject: alert.subject,
        summary: alert.summary,
        text: alert.text,
        actionItems: alert.actionItems,
        commands: ['ask-inbox', 'ask-next'],
        metadata: {
          mailbox: DEFAULT_MAILBOX,
          unreadMessages: String(alert.actionItems.length),
        },
      }),
    });
  } catch (error) {
    return { ok: false, reason: error.message || String(error) };
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    return {
      ok: false,
      reason: payload?.error || `portal email request failed: ${response.status}`,
      status: response.status,
    };
  }

  return {
    ok: true,
    status: response.status,
    to: DEFAULT_NOTIFY_EMAIL,
  };
}

async function sendLeadReply(message, lead, state, idempotencyKey = '') {
  if (!DEFAULT_PORTAL_EMAIL_ENDPOINT) {
    return { ok: false, reason: 'portal email endpoint not configured' };
  }
  if (!DEFAULT_PORTAL_EMAIL_TOKEN) {
    return { ok: false, reason: 'portal email token not configured' };
  }
  const draft = await buildReplyDraft(lead, message, state);

  let response;
  try {
    response = await fetchWithTimeout(DEFAULT_PORTAL_EMAIL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${DEFAULT_PORTAL_EMAIL_TOKEN}`,
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({
        mode: 'lead-outreach',
        ...(idempotencyKey ? { idempotencyKey } : {}),
        to: [message.replyToEmail || message.fromEmail],
        subject: buildReplySubject(message.subject),
        headline: draft.headline,
        text: draft.text,
        senderName: DEFAULT_REPLY_SENDER_NAME,
        senderEmail: DEFAULT_REPLY_SENDER_EMAIL,
        inReplyTo: message.messageId,
        references: buildReferences(message),
        metadata: {
          replySource: draft.source,
          replyMode: DEFAULT_REPLY_MODE,
        },
      }),
    });
  } catch (error) {
    return { ok: false, reason: error.message || String(error) };
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    return {
      ok: false,
      reason: payload?.error || `portal lead reply failed: ${response.status}`,
      status: response.status,
    };
  }

  return {
    ok: true,
    status: response.status,
    to: message.replyToEmail || message.fromEmail,
    subject: buildReplySubject(message.subject),
    replySource: draft.source,
  };
}

async function sendPublicAgentReply(message, state, idempotencyKey = '') {
  if (!DEFAULT_PORTAL_EMAIL_ENDPOINT) {
    return { ok: false, reason: 'portal email endpoint not configured' };
  }
  if (!DEFAULT_PORTAL_EMAIL_TOKEN) {
    return { ok: false, reason: 'portal email token not configured' };
  }
  const draft = buildPublicAgentReplyDraft(message, state);

  let response;
  try {
    response = await fetchWithTimeout(DEFAULT_PORTAL_EMAIL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${DEFAULT_PORTAL_EMAIL_TOKEN}`,
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({
        mode: 'lead-outreach',
        ...(idempotencyKey ? { idempotencyKey } : {}),
        to: [message.replyToEmail || message.fromEmail],
        subject: buildReplySubject(message.subject),
        headline: draft.headline,
        text: draft.text,
        senderName: DEFAULT_REPLY_SENDER_NAME,
        senderEmail: DEFAULT_REPLY_SENDER_EMAIL,
        inReplyTo: message.messageId,
        references: buildReferences(message),
        metadata: {
          replySource: draft.source,
          replyMode: 'public-agent',
          publicAgentSubjectToken: DEFAULT_PUBLIC_AUTO_REPLY_SUBJECT_TOKEN,
        },
      }),
    });
  } catch (error) {
    return { ok: false, reason: error.message || String(error) };
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    return {
      ok: false,
      reason: payload?.error || `portal public agent reply failed: ${response.status}`,
      status: response.status,
    };
  }

  return {
    ok: true,
    status: response.status,
    to: message.replyToEmail || message.fromEmail,
    subject: buildReplySubject(message.subject),
    replySource: draft.source,
  };
}

async function sendFreeDesignReply(message, state, idempotencyKey = '') {
  if (!DEFAULT_PORTAL_EMAIL_ENDPOINT) return { ok: false, reason: 'portal email endpoint not configured' };
  if (!DEFAULT_PORTAL_EMAIL_TOKEN) return { ok: false, reason: 'portal email token not configured' };
  const draft = buildFreeDesignReplyDraft(message, state);

  let response;
  try {
    response = await fetchWithTimeout(DEFAULT_PORTAL_EMAIL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${DEFAULT_PORTAL_EMAIL_TOKEN}`,
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({
        mode: 'lead-outreach',
        ...(idempotencyKey ? { idempotencyKey } : {}),
        to: [message.replyToEmail || message.fromEmail],
        subject: buildReplySubject(message.subject),
        headline: draft.headline,
        text: draft.text,
        senderName: DEFAULT_REPLY_SENDER_NAME,
        senderEmail: DEFAULT_REPLY_SENDER_EMAIL,
        inReplyTo: message.messageId,
        references: buildReferences(message),
        metadata: {
          replySource: draft.source,
          replyMode: 'free-design',
          requestedWebsite: draft.website,
          requestedConcept: draft.concept,
          previewUrl: draft.previewUrl,
        },
      }),
    });
  } catch (error) {
    return { ok: false, reason: error.message || String(error) };
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    return { ok: false, reason: payload?.error || `portal free-design reply failed: ${response.status}`, status: response.status };
  }
  return {
    ok: true,
    status: response.status,
    to: message.replyToEmail || message.fromEmail,
    subject: buildReplySubject(message.subject),
    replySource: draft.source,
  };
}

function actionIdForMessage(kind, message) {
  return [
    kind,
    message.messageId || '',
    message.fromEmail || '',
    message.subject || '',
  ].filter(Boolean).join('|');
}

async function sendCoordinatedReply(kind, message, sendImpl) {
  const actionId = actionIdForMessage(kind, message);
  let handled;
  try {
    handled = await isHandled(kind, actionId);
  } catch (error) {
    return {
      ok: false,
      skipped: true,
      reason: `coordination unavailable: ${error.message || error}`,
    };
  }

  if (handled.handled) {
    return {
      ok: false,
      skipped: true,
      reason: 'already handled by another agent',
      handledKey: handled.key,
    };
  }

  let lease;
  try {
    lease = await claimLease(`reply:${actionId}`, {
      ttlMs: DEFAULT_AGENT_OPS_REPLY_LEASE_TTL_MS,
    });
  } catch (error) {
    return {
      ok: false,
      skipped: true,
      reason: `coordination unavailable: ${error.message || error}`,
    };
  }

  if (!lease.acquired) {
    return {
      ok: false,
      skipped: true,
      reason: `reply lease held by ${lease.ownerDeviceId || 'another agent'}`,
      lease,
    };
  }

  const recipient = normalizeEmail(message.replyToEmail || message.fromEmail);
  const subject = buildReplySubject(message.subject);
  const reservation = acquireEmailSend({
    from: DEFAULT_REPLY_SENDER_EMAIL,
    to: recipient,
    subject,
    text: `coordinated-reply:${actionId}`,
  });

  if (!reservation.ok) {
    await releaseLease(`reply:${actionId}`, lease.lease?.token).catch(() => {});
    return {
      ok: false,
      skipped: true,
      reason: `duplicate reply blocked: ${reservation.reason}`,
      idempotencyKey: reservation.key,
    };
  }

  try {
    let result;
    try {
      result = await sendImpl(reservation.key);
    } catch (error) {
      markEmailUncertain(reservation, error);
      throw error;
    }

    if (result?.ok) {
      markEmailSent(reservation, { kind, actionId });
      await markHandled(kind, actionId, {
        to: result.to || '',
        subject: result.subject || subject,
        replySource: result.replySource || '',
        idempotencyKey: reservation.key,
      }).catch((error) => {
        console.warn(`Unable to mark coordinated reply handled: ${error.message || error}`);
      });
    } else {
      markEmailUncertain(reservation, new Error(result?.reason || 'reply send outcome was not confirmed'));
    }
    return result;
  } finally {
    await releaseLease(`reply:${actionId}`, lease.lease?.token).catch((error) => {
      console.warn(`Unable to release coordinated reply lease: ${error.message || error}`);
    });
  }
}

async function handleBounceMessages(messages, state) {
  const leadMap = loadLeadMap();
  const bounceMessages = messages.filter(looksLikeBounce);
  const failures = [];

  for (const message of bounceMessages) {
    const matchedEmails = extractPermanentBounceEmails(message)
      .map((email) => email.toLowerCase())
      .filter((email) => leadMap.has(email));
    if (!matchedEmails.length) continue;

    for (const email of matchedEmails) {
      if (updateLeadStatusByEmail(LEADS_FILE, email, 'failed')) {
        failures.push(email);
      }
    }
  }

  if (!failures.length) {
    return null;
  }

  const alert = buildBounceAlert(bounceMessages[0], failures);
  return sendPortalAlert(alert);
}

function canSendAutoReply(state) {
  const gapMs = Math.max(0, DEFAULT_AUTO_REPLY_MIN_GAP_MINUTES) * 60 * 1000;
  if (!gapMs) return true;
  const lastSent = normalizeText(state.lastAutoReplyAt);
  if (!lastSent) return true;
  const elapsed = Date.now() - new Date(lastSent).getTime();
  return Number.isFinite(elapsed) && elapsed >= gapMs;
}

function pickAutoReplyCandidates(messages, leadMap, state) {
  if (!DEFAULT_AUTO_REPLY) return [];

  const suppressed = optedOutContacts(state);
  return messages
    .map((message) => {
      if (looksLikeBounce(message) || state.messages[message.messageId]?.deliveryNotice || isSuppressedContact(message, suppressed)) return null;
      const lead = leadMap.get(message.replyToEmail) || leadMap.get(message.fromEmail);
      if (!lead) return null;
      const meta = state.messages[message.messageId];
      if (!meta || meta.optOut || !meta.dueAt || meta.autoRepliedAt) return null;
      if (DEFAULT_AUTO_REPLY_CAMPAIGN_ID) {
        const campaignId = normalizeText(meta.feedbackCampaignId || meta.feedbackExperiment);
        if (campaignId !== DEFAULT_AUTO_REPLY_CAMPAIGN_ID) return null;
      }
      const dueAt = new Date(meta.dueAt).getTime();
      if (!Number.isFinite(dueAt) || dueAt > Date.now()) return null;
      return { message, lead, meta };
    })
    .filter(Boolean)
    .slice(0, Math.max(0, DEFAULT_AUTO_REPLY_LIMIT));
}

function pickPublicAgentAutoReplyCandidates(messages, leadMap, state) {
  if (!DEFAULT_PUBLIC_AUTO_REPLY) return [];

  const suppressed = optedOutContacts(state);
  return messages
    .map((message) => {
      if (looksLikeBounce(message) || state.messages[message.messageId]?.deliveryNotice || isSuppressedContact(message, suppressed)) return null;
      const existingLead = leadMap.get(message.replyToEmail) || leadMap.get(message.fromEmail);
      if (existingLead) return null;
      if (!isPublicAgentMessage(message)) return null;
      const meta = state.messages[message.messageId];
      if (!meta || meta.optOut || !meta.dueAt || meta.autoRepliedAt) return null;
      const dueAt = new Date(meta.dueAt).getTime();
      if (!Number.isFinite(dueAt) || dueAt > Date.now()) return null;
      return { message, meta };
    })
    .filter(Boolean)
    .slice(0, Math.max(0, DEFAULT_PUBLIC_AUTO_REPLY_LIMIT));
}

function pickFreeDesignAutoReplyCandidates(messages, leadMap, state) {
  if (!DEFAULT_FREE_DESIGN_AUTO_REPLY) return [];
  const suppressed = optedOutContacts(state);
  return messages
    .map((message) => {
      if (looksLikeBounce(message) || state.messages[message.messageId]?.deliveryNotice || isSuppressedContact(message, suppressed)) return null;
      const existingLead = leadMap.get(message.replyToEmail) || leadMap.get(message.fromEmail);
      if (existingLead || !isFreeDesignMessage(message)) return null;
      const meta = state.messages[message.messageId];
      if (!meta || meta.optOut || !meta.dueAt || meta.autoRepliedAt) return null;
      const dueAt = new Date(meta.dueAt).getTime();
      if (!Number.isFinite(dueAt) || dueAt > Date.now()) return null;
      return { message, meta };
    })
    .filter(Boolean)
    .slice(0, Math.max(0, DEFAULT_FREE_DESIGN_AUTO_REPLY_LIMIT));
}

function pickReplyPreviewCandidates(messages, leadMap) {
  return messages
    .filter((message) => !looksLikeBounce(message))
    .map((message) => {
      const lead = leadMap.get(message.replyToEmail) || leadMap.get(message.fromEmail);
      if (!lead) return null;
      return { message, lead };
    })
    .filter(Boolean);
}

function classifyInboxMessages(messages, leadMap) {
  const replyCandidates = pickReplyPreviewCandidates(messages, leadMap);
  const replyIds = new Set(replyCandidates.map(({ message }) => message.messageId));
  const freeDesignCandidates = messages
    .filter((message) => !replyIds.has(message.messageId) && !looksLikeBounce(message))
    .filter((message) => isFreeDesignMessage(message));
  const freeDesignIds = new Set(freeDesignCandidates.map((message) => message.messageId));
  const publicAgentCandidates = messages
    .filter((message) => !replyIds.has(message.messageId) && !freeDesignIds.has(message.messageId) && !looksLikeBounce(message))
    .filter((message) => isPublicAgentMessage(message));
  const publicAgentIds = new Set(publicAgentCandidates.map((message) => message.messageId));
  const bounceCandidates = messages
    .filter((message) => looksLikeBounce(message))
    .filter((message) => !replyIds.has(message.messageId) && !publicAgentIds.has(message.messageId));
  const bounceIds = new Set(bounceCandidates.map((message) => message.messageId));
  const otherUnread = messages.filter((message) => (
    !replyIds.has(message.messageId)
    && !freeDesignIds.has(message.messageId)
    && !publicAgentIds.has(message.messageId)
    && !bounceIds.has(message.messageId)
  ));

  return {
    replyCandidates,
    freeDesignCandidates,
    publicAgentCandidates,
    bounceCandidates,
    otherUnread,
  };
}

function buildInboxTriage(messages, leadMap) {
  const { replyCandidates, freeDesignCandidates, publicAgentCandidates, bounceCandidates, otherUnread } = classifyInboxMessages(messages, leadMap);
  return {
    summary: {
      total: messages.length,
      replies: replyCandidates.length,
      freeDesign: freeDesignCandidates.length,
      publicAgent: publicAgentCandidates.length,
      bounces: bounceCandidates.length,
      other: otherUnread.length,
    },
    replyCandidates,
    freeDesignCandidates,
    publicAgentCandidates,
    bounceCandidates,
    otherUnread,
  };
}

function printInboxTriage(messages, leadMap) {
  const triage = buildInboxTriage(messages, leadMap);
  console.log('\nInbox triage:');
  console.log(`- contacted replies: ${triage.summary.replies}`);
  console.log(`- free web design requests: ${triage.summary.freeDesign}`);
  console.log(`- public 3dvr-agent requests: ${triage.summary.publicAgent}`);
  console.log(`- delivery failures: ${triage.summary.bounces}`);
  console.log(`- other unread: ${triage.summary.other}`);

  if (triage.replyCandidates.length) {
    console.log('\nContacted-lead replies:');
    for (const { message, lead } of triage.replyCandidates.slice(0, 5)) {
      console.log(`- ${lead.name || message.from} | ${message.subject}`);
      if (message.preview) {
        console.log(`  ${message.preview}`);
      }
    }
  }

  if (triage.publicAgentCandidates.length) {
    console.log('\nPublic 3dvr-agent requests:');
    for (const message of triage.publicAgentCandidates.slice(0, 5)) {
      console.log(`- ${message.from} | ${message.subject}`);
      if (message.preview) {
        console.log(`  ${message.preview}`);
      }
    }
  }

  if (triage.freeDesignCandidates.length) {
    console.log('\nFree web design requests:');
    for (const message of triage.freeDesignCandidates.slice(0, 5)) {
      console.log(`- ${message.from} | ${message.subject}`);
      if (message.preview) console.log(`  ${message.preview}`);
    }
  }

  if (triage.bounceCandidates.length) {
    console.log('\nDelivery noise:');
    for (const message of triage.bounceCandidates.slice(0, 5)) {
      console.log(`- ${message.from} | ${message.subject}`);
      if (message.preview) {
        console.log(`  ${message.preview}`);
      }
    }
  }

  if (triage.otherUnread.length) {
    console.log('\nOther unread:');
    for (const message of triage.otherUnread.slice(0, 5)) {
      console.log(`- ${message.from} | ${message.subject}`);
      if (message.preview) {
        console.log(`  ${message.preview}`);
      }
    }
  }

  return triage;
}

async function printReplyPreviews(messages, leadMap, state, options = {}) {
  const candidates = pickReplyPreviewCandidates(messages, leadMap);
  if (!candidates.length) {
    console.log('No contacted-lead replies to preview.');
    return;
  }

  for (const { message, lead } of candidates) {
    const draft = await buildReplyDraft(lead, message, state, options);
    console.log('\nReply preview:\n');
    console.log(`Lead: ${lead.name || message.from}`);
    console.log(`To: ${message.replyToEmail || message.fromEmail}`);
    console.log(`Subject: ${buildReplySubject(message.subject)}`);
    console.log(`Reply source: ${draft.source}`);
    console.log(`Headline: ${draft.headline}`);
    console.log(draft.text);
  }
}

function pruneObjectEntries(value, limit = 300) {
  return Object.fromEntries(
    Object.entries(value || {})
      .sort((left, right) => String(right[1]?.firstSeenAt || right[1] || '').localeCompare(String(left[1]?.firstSeenAt || left[1] || '')))
      .slice(0, limit)
  );
}

// Never age explicit opt-outs out of the inbox history. Only ordinary
// message metadata is subject to the rolling cap.
function pruneMessageState(messages, limit = 500) {
  const entries = Object.entries(messages || {});
  return {
    ...Object.fromEntries(entries.filter(([, meta]) => meta?.optOut === true)),
    ...pruneObjectEntries(Object.fromEntries(entries.filter(([, meta]) => meta?.optOut !== true)), limit),
  };
}

async function main(argv = process.argv.slice(2), readers = {}) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error.message || error);
    usage();
    process.exit(1);
  }

  if (options.help) {
    usage();
    return;
  }

  // Preview is intentionally separate from the mutating poll path. Never
  // publish state/heartbeats, send alerts, schedule replies or call paid models.
  if (options.dryRun) {
    const state = (readers.loadState || loadState)();
    const unread = await (readers.loadUnreadMessages || loadUnreadMessages)(options.limit, { readOnly: true });
    const leadMap = (readers.loadContactedLeadMap || loadContactedLeadMap)();
    printInboxTriage(unread, leadMap);
    const fresh = pickInboxAlertCandidates(unread, leadMap, state);
    if (fresh.length) console.log(buildAlert(fresh).text);
    if (options.replyPreview) await printReplyPreviews(unread, leadMap, state, { templateOnly: true });
    console.log('Dry run: no inbox state, CRM, heartbeat, or delivery changes.');
    return;
  }

  const state = loadState();
  await writeAgentOpsHeartbeat('inbox-monitor', {
    status: 'running',
    metadata: {
      mailbox: DEFAULT_MAILBOX,
      publicAutoReply: DEFAULT_PUBLIC_AUTO_REPLY,
      freeDesignAutoReply: DEFAULT_FREE_DESIGN_AUTO_REPLY,
      leadAutoReply: DEFAULT_AUTO_REPLY,
    },
  }).catch((error) => {
    console.warn(`Agent ops heartbeat skipped: ${error.message || error}`);
  });
  const unread = await loadUnreadMessages(options.limit);
  const contactedLeadMap = loadContactedLeadMap();

  unread.forEach((message) => {
    const lead = contactedLeadMap.get(message.replyToEmail) || contactedLeadMap.get(message.fromEmail);
    const freeDesign = !lead && isFreeDesignMessage(message);
    upsertMessageState(state, message, lead, {
      freeDesign,
      publicAgent: !lead && !freeDesign && isPublicAgentMessage(message),
    });
    if (lead && !options.dryRun) {
      const feedback = recordLeadReplyFeedback(message, lead, state);
      if (feedback.recorded) {
        console.log(`Recorded campaign reply feedback for ${lead.name || message.from}.`);
      }
    }
  });
  backfillPendingAutoReplies(state, contactedLeadMap);

  if (!unread.length) {
    console.log('No unread inbox messages.');
    state.messages = pruneMessageState(state.messages, 500);
    saveState(state);
    return;
  }

  console.log(`Unread inbox messages: ${unread.length}`);
  unread.forEach((message) => {
    console.log(`- ${message.from} | ${message.subject}`);
  });

  printInboxTriage(unread, contactedLeadMap);

  const fresh = pickInboxAlertCandidates(unread, contactedLeadMap, state);
  if (fresh.length) {
    const alert = buildAlert(fresh);
    if (options.dryRun) {
      console.log('\nDry run alert preview:\n');
      console.log(alert.text);
    } else {
      const alertResult = await sendPortalAlert(alert);
      if (!alertResult.ok) {
        throw new Error(alertResult.reason || 'Unable to send inbox alert.');
      }
      state.lastAlertAt = new Date().toISOString();
      console.log(`Alerted ${alertResult.to} about ${fresh.length} inbox message(s).`);
      fresh.forEach((message) => {
        state.seen[message.messageId] = message.date || new Date().toISOString();
      });
    }
  } else {
    console.log('No newly surfaced unread messages.');
  }

  if (options.replyPreview) {
    await printReplyPreviews(unread, contactedLeadMap, state);
  }

  const autoReplyCandidates = pickAutoReplyCandidates(unread, contactedLeadMap, state);
  if (DEFAULT_AUTO_REPLY && autoReplyCandidates.length) {
    if (!canSendAutoReply(state)) {
      console.log('Auto-reply waiting for the minimum gap window.');
    } else if (options.dryRun) {
      for (const { message, lead, meta } of autoReplyCandidates) {
        const draft = await buildReplyDraft(lead, message, state);
        console.log('\nDry run auto-reply preview:\n');
        console.log(`Lead: ${lead.name}`);
        console.log(`Due at: ${meta.dueAt}`);
        console.log(`To: ${message.replyToEmail || message.fromEmail}`);
        console.log(`Subject: ${buildReplySubject(message.subject)}`);
        console.log(`Reply source: ${draft.source}`);
        console.log(`Headline: ${draft.headline}`);
        console.log(draft.text);
      }
    } else {
      for (const { message, lead, meta } of autoReplyCandidates) {
        if (!canSendAutoReply(state)) break;
        const result = await sendCoordinatedReply('inbox-lead-reply', message, (idempotencyKey) => sendLeadReply(message, lead, state, idempotencyKey));
        if (result.skipped) {
          console.log(`Skipped auto-reply to ${lead.name || message.from}: ${result.reason}`);
          continue;
        }
        if (!result.ok) {
          console.warn(result.reason || `Unable to auto-reply to ${lead.name || message.from}`);
          continue;
        }
        meta.autoRepliedAt = new Date().toISOString();
        state.lastAutoReplyAt = meta.autoRepliedAt;
        console.log(`Auto-replied to ${lead.name || message.from} -> ${result.to} (${result.replySource})`);
      }
    }
  }

  const publicAgentAutoReplyCandidates = pickPublicAgentAutoReplyCandidates(unread, contactedLeadMap, state);
  if (DEFAULT_PUBLIC_AUTO_REPLY && publicAgentAutoReplyCandidates.length) {
    if (!canSendAutoReply(state)) {
      console.log('Public 3dvr-agent auto-reply waiting for the minimum gap window.');
    } else if (options.dryRun) {
      for (const { message, meta } of publicAgentAutoReplyCandidates) {
        const draft = buildPublicAgentReplyDraft(message, state);
        console.log('\nDry run public 3dvr-agent auto-reply preview:\n');
        console.log(`Due at: ${meta.dueAt}`);
        console.log(`To: ${message.replyToEmail || message.fromEmail}`);
        console.log(`Subject: ${buildReplySubject(message.subject)}`);
        console.log(`Reply source: ${draft.source}`);
        console.log(`Headline: ${draft.headline}`);
        console.log(draft.text);
      }
    } else {
      for (const { message, meta } of publicAgentAutoReplyCandidates) {
        if (!canSendAutoReply(state)) break;
        const result = await sendCoordinatedReply('inbox-public-agent-reply', message, (idempotencyKey) => sendPublicAgentReply(message, state, idempotencyKey));
        if (result.skipped) {
          console.log(`Skipped public 3dvr-agent auto-reply from ${message.fromEmail}: ${result.reason}`);
          continue;
        }
        if (!result.ok) {
          console.warn(result.reason || `Unable to auto-reply to ${message.from}`);
          continue;
        }
        meta.autoRepliedAt = new Date().toISOString();
        state.lastAutoReplyAt = meta.autoRepliedAt;
        console.log(`Auto-replied to public 3dvr-agent request from ${message.fromEmail} -> ${result.to} (${result.replySource})`);
      }
    }
  }

  const freeDesignAutoReplyCandidates = pickFreeDesignAutoReplyCandidates(unread, contactedLeadMap, state);
  if (DEFAULT_FREE_DESIGN_AUTO_REPLY && freeDesignAutoReplyCandidates.length) {
    if (!canSendAutoReply(state)) {
      console.log('Free-design auto-reply waiting for the minimum gap window.');
    } else if (options.dryRun) {
      for (const { message, meta } of freeDesignAutoReplyCandidates) {
        const draft = buildFreeDesignReplyDraft(message, state);
        console.log('\nDry run free-design auto-reply preview:\n');
        console.log(`Due at: ${meta.dueAt}`);
        console.log(`To: ${message.replyToEmail || message.fromEmail}`);
        console.log(`Subject: ${buildReplySubject(message.subject)}`);
        console.log(`Headline: ${draft.headline}`);
        console.log(draft.text);
      }
    } else {
      for (const { message, meta } of freeDesignAutoReplyCandidates) {
        if (!canSendAutoReply(state)) break;
        const result = await sendCoordinatedReply('inbox-free-design-reply', message, (idempotencyKey) => sendFreeDesignReply(message, state, idempotencyKey));
        if (result.skipped) {
          console.log(`Skipped free-design auto-reply from ${message.fromEmail}: ${result.reason}`);
          continue;
        }
        if (!result.ok) {
          console.warn(result.reason || `Unable to reply to free-design request from ${message.from}`);
          continue;
        }
        meta.autoRepliedAt = new Date().toISOString();
        state.lastAutoReplyAt = meta.autoRepliedAt;
        console.log(`Sent free-design reply to ${message.fromEmail} -> ${result.to} (${result.replySource})`);
      }
    }
  }

  const bounceResult = await handleBounceMessages(unread, state);
  if (bounceResult?.ok) {
    console.log(`Alerted ${bounceResult.to} about delivery failure(s).`);
  } else if (bounceResult) {
    console.warn(`Delivery failure alert skipped: ${bounceResult.reason || 'unknown error'}`);
  }

  state.seen = pruneObjectEntries(state.seen, 500);
  state.messages = pruneMessageState(state.messages, 500);
  saveState(state);
}

module.exports = {
  main,
  loadState,
  saveState,
  upsertMessageState,
  pruneMessageState,
  backfillPendingAutoReplies,
  pickAutoReplyCandidates,
  buildReplyHeadline,
  buildBounceAlert,
  buildReplySubject,
  buildReplyText,
  buildPublicAgentReplyDraft,
  buildPublicAgentReplyText,
  buildFreeDesignReplyDraft,
  actionIdForMessage,
  replyContactFooter,
  ensureReplyContactFooter,
  buildLocalReplyDraft,
  buildLlmReplyDraft,
  buildReplyDraft,
  chooseReplyLines,
  classifyInboxMessages,
  pickInboxAlertCandidates,
  buildInboxTriage,
  printInboxTriage,
  detectReplyIntent,
  isPublicAgentMessage,
  isFreeDesignMessage,
  looksLikeAutomatedSender,
  subjectMatchesPublicAgentGate,
  subjectMatchesFreeDesignGate,
  extractRequestedWebsite,
  extractRequestedConcept,
  extractBounceEmails,
  extractPermanentBounceEmails,
  looksLikeBounce,
  pickPublicAgentAutoReplyCandidates,
  pickFreeDesignAutoReplyCandidates,
  pickReplyPreviewCandidates,
  printReplyPreviews,
  sendCoordinatedReply,
  updateLeadStatusByEmail,
  latestOutboundForLead,
  recordLeadReplyFeedback,
};

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(error.message || error);
      process.exit(1);
    });
}
