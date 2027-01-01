import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import nodemailer from 'nodemailer';
import { createBookingRequestHandler } from '../../src/calendar/booking-request-email.js';
import { canonicalRecipient, createPublicRequestProtection, requestSource } from '../../src/security/public-request-protection.js';
import suppressionModule from '../../src/outreach/suppression.cjs';
import { publishFreeSite, screenFreeSite } from '../../src/free-sites/instant-site.js';

const { enforcementEnabled, recipientDecision, recordOutboundContact } = suppressionModule;

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Operator-Token, Idempotency-Key');
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeIdempotencyKey(value) {
  const key = normalizeText(value);
  return /^[A-Za-z0-9._:-]{16,160}$/.test(key) ? key : '';
}

function normalizeEmail(value) {
  const normalized = normalizeText(value).toLowerCase();
  if (!normalized) return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : '';
}

function normalizeAlias(value) {
  const raw = normalizeText(value);
  if (!raw) return '';

  if (raw.includes('@')) {
    const [localPart, domainPart = ''] = raw.split('@');
    const local = localPart.replace(/\s+/g, '').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!local) return '';

    const domain = domainPart.replace(/\s+/g, '');
    const domainLower = domain.toLowerCase();
    if (!domain || domainLower === '3dvr' || domainLower === '3dvr.tech') {
      return `${local}@3dvr`;
    }
    return '';
  }

  const local = raw.replace(/\s+/g, '').replace(/[^a-zA-Z0-9._-]/g, '');
  return local ? `${local}@3dvr` : '';
}

function escapeHtml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMessage(value = '') {
  const escaped = escapeHtml(normalizeText(value));
  return escaped.replace(/\n/g, '<br>');
}

function formatLeadOutreachMessage(value = '') {
  return normalizeText(value)
    .split('\n')
    .map((line) => {
      const escaped = escapeHtml(line);
      if (/^Postal address:/i.test(line.trim())) {
        return `<span style="font-size: 11px; line-height: 1.45; color: #667085;">${escaped}</span>`;
      }
      return escaped;
    })
    .join('<br>');
}

function normalizeRecipientList(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];

  const emails = list
    .map(entry => normalizeEmail(entry))
    .filter(Boolean);

  return Array.from(new Set(emails));
}

function normalizeAliasList(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];

  const aliases = list
    .map(entry => normalizeAlias(entry))
    .filter(Boolean);

  return Array.from(new Set(aliases));
}

// Operator alert tokens are used by unattended agents. Keep this channel for
// configured owner/team inboxes only; it must not be a second cold-outreach
// transport that bypasses lead-outreach's message-specific approval gate.
function operatorAlertAllowedRecipients(config = process.env) {
  const configured = [
    config.OPERATOR_EMAIL_TO,
    config.MONEY_PRINTER_OPERATOR_EMAIL_TO,
    config.MONEY_PRINTER_OWNER_EMAIL,
    config.AUTO_BUSINESS_OWNER_EMAIL,
    config.THREEDVR_AUTOPILOT_NOTIFY_EMAIL,
    config.STRIPE_LOG_EMAIL,
    config.GMAIL_USER
  ];
  return new Set(configured.flatMap(value => normalizeRecipientList(value)));
}

function parseEmailList(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];

  const emails = list
    .map(entry => normalizeEmail(entry))
    .filter(Boolean);

  return Array.from(new Set(emails));
}

function resolveTeamRecipients(config = process.env) {
  const configured = parseEmailList(config.ACCOUNT_RECOVERY_TEAM_EMAILS);
  if (configured.length) return configured;

  const fallback = normalizeEmail(config.GMAIL_USER);
  return fallback ? [fallback] : [];
}

// Canonical public origin for links sent to members (account recovery,
// sign-in). Production is self-hosted at portal.3dvr.tech; the old Vercel
// deployment hostname must never appear in member-facing email links, so a
// missing/invalid env value or any *.vercel.app value falls back here.
const DEFAULT_PORTAL_ORIGIN = 'https://portal.3dvr.tech';

function resolvePortalOrigin(config = process.env) {
  const configured = normalizeText(config.PORTAL_PUBLIC_ORIGIN || config.PORTAL_ORIGIN)
    .replace(/\/+$/, '');
  if (!configured) return DEFAULT_PORTAL_ORIGIN;
  try {
    const url = new URL(configured);
    if (url.hostname === 'vercel.app' || url.hostname.endsWith('.vercel.app')) {
      return DEFAULT_PORTAL_ORIGIN;
    }
    if (url.hostname === 'portal.3dvr.tech') return DEFAULT_PORTAL_ORIGIN;
    return url.origin;
  } catch (_error) {
    return DEFAULT_PORTAL_ORIGIN;
  }
}

function readOptionalTokenFile(filePath) {
  const target = normalizeText(filePath);
  if (!target) return '';
  try {
    return normalizeText(readFileSync(target, 'utf8'));
  } catch (_error) {
    return '';
  }
}

function resolveOperatorAlertTokens(config = process.env) {
  const operatorHome = normalizeText(config.THREEDVR_OPERATOR_HOME) || '/home/debian';
  const candidates = [
    normalizeText(config.AGENT_OPERATOR_EMAIL_TOKEN),
    normalizeText(config.THREEDVR_AUTOPILOT_EMAIL_TOKEN),
    readOptionalTokenFile(config.AGENT_OPERATOR_EMAIL_TOKEN_FILE),
    readOptionalTokenFile(config.THREEDVR_AUTOPILOT_EMAIL_TOKEN_FILE),
    readOptionalTokenFile(`${operatorHome}/.3dvr-agent-operator-email-token`)
  ].filter(Boolean);
  return Array.from(new Set(candidates));
}

function operatorAlertTokenMatches(providedToken, config = process.env) {
  const provided = normalizeText(providedToken);
  if (!provided) return false;
  return resolveOperatorAlertTokens(config).some(expected => safeEqualText(provided, expected));
}

function resolveRecoveryVerificationSecret(config = process.env) {
  return normalizeText(
    config.ACCOUNT_RECOVERY_VERIFICATION_SECRET
    || config.AGENT_OPERATOR_EMAIL_TOKEN
    || config.THREEDVR_AUTOPILOT_EMAIL_TOKEN
    || config.GMAIL_APP_PASSWORD
  );
}

function resolveMailCredentials(config = process.env) {
  const user = normalizeEmail(config.GMAIL_USER);
  const pass = normalizeText(config.GMAIL_APP_PASSWORD);

  return {
    user,
    pass,
    configured: Boolean(user && pass)
  };
}

function resolveAccountRecoveryDiagnostics(config = process.env) {
  const teamRecipients = resolveTeamRecipients(config);
  const mail = resolveMailCredentials(config);

  return {
    mailConfigured: mail.configured,
    teamRecipientsConfigured: teamRecipients.length > 0
  };
}

function createRecoveryUnavailableBody(config = process.env, code = 'email_transport_unavailable') {
  const diagnostics = resolveAccountRecoveryDiagnostics(config);

  if (code === 'team_recipients_unavailable') {
    return {
      error: 'Admin reset request email routing is not configured on this deployment.',
      code,
      ...diagnostics
    };
  }

  return {
    error: 'Recovery email is not configured on this deployment.',
    code,
    ...diagnostics
  };
}

function createTransport(config = process.env) {
  const mail = resolveMailCredentials(config);
  if (!mail.configured) {
    throw new Error('Recovery email is not configured on this deployment.');
  }

  return nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: mail.user,
      pass: mail.pass
    }
  });
}

function buildReminderEmailContent(event = {}) {
  const title = event.title || 'Upcoming event';
  const description = event.description || '';
  const reminderMessage = event.reminderMessage || '';
  const link = event.reminderLink || event.link || '';
  const timeZone = event.timeZone || 'UTC';

  const start = event.start ? new Date(event.start) : null;
  const end = event.end ? new Date(event.end) : null;

  const formatter = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone
  });

  const startLabel = start && !Number.isNaN(start.getTime()) ? formatter.format(start) : 'Start time not set';
  const endLabel = end && !Number.isNaN(end.getTime()) ? formatter.format(end) : null;

  return {
    subject: `Reminder: ${title}`,
    html: `
      <div style="font-family: Arial, sans-serif; line-height: 1.6;">
        <h2 style="margin: 0 0 12px;">${title}</h2>
        <p style="margin: 0 0 12px;">${startLabel}${endLabel ? ` – ${endLabel}` : ''}</p>
        ${description ? `<p style="margin: 0 0 12px;">${escapeHtml(description)}</p>` : ''}
        ${reminderMessage ? `<p style="margin: 0 0 12px;">${formatMessage(reminderMessage)}</p>` : ''}
        ${link ? `<p style="margin: 0 0 12px;"><a href="${link}" target="_blank" rel="noreferrer noopener">Join / view event</a></p>` : ''}
        <p style="margin: 0; color: #555;">This reminder was scheduled in the 3DVR Calendar Hub.</p>
      </div>
    `
  };
}

function buildLookupEmailHtml({ alias, aliases, signInUrl, resetUrl }) {
  const accountItems = aliases.length
    ? aliases.map(item => `<li><code>${escapeHtml(item)}</code></li>`).join('')
    : `<li><code>${escapeHtml(alias)}</code></li>`;

  return `
    <div style="font-family: Arial, sans-serif; line-height: 1.6;">
      <h2 style="margin-bottom: 12px;">Your 3DVR account details</h2>
      <p>We received an account lookup request for this email.</p>
      <p>Known account aliases:</p>
      <ul>${accountItems}</ul>
      <p>Sign in: <a href="${signInUrl}">${signInUrl}</a></p>
      <p>If you forgot your password, you can get back in yourself, no waiting: open
      <a href="${resetUrl}">${resetUrl}</a>, enter this email, and we will email you a code.
      Enter the code there, choose a username, and set a new password.</p>
    </div>
  `;
}

function buildAdminResetIssuedHtml({ alias, username, temporaryPassword, issuedBy, signInUrl }) {
  const issuer = escapeHtml(issuedBy || 'an admin');
  return `
    <div style="font-family: Arial, sans-serif; line-height: 1.6;">
      <h2 style="margin-bottom: 12px;">Temporary 3DVR credentials</h2>
      <p>${issuer} issued a temporary reset for your account.</p>
      <p><strong>Username:</strong> ${escapeHtml(username)}</p>
      <p><strong>Alias:</strong> ${escapeHtml(alias)}</p>
      <p><strong>Temporary password:</strong> ${escapeHtml(temporaryPassword)}</p>
      <p>Sign in now and rotate your password right away: <a href="${signInUrl}">${signInUrl}</a></p>
    </div>
  `;
}

function buildAdminResetRequestHtml({ email, alias, aliases, requestedUsername }) {
  const aliasText = aliases.length
    ? aliases.map(item => escapeHtml(item)).join(', ')
    : alias
      ? escapeHtml(alias)
      : 'none provided';

  return `
    <div style="font-family: Arial, sans-serif; line-height: 1.6;">
      <h2 style="margin-bottom: 12px;">Account recovery request</h2>
      <p><strong>Email:</strong> ${escapeHtml(email)}</p>
      <p><strong>Alias candidates:</strong> ${aliasText}</p>
      <p><strong>Preferred new username:</strong> ${escapeHtml(requestedUsername || 'not provided')}</p>
    </div>
  `;
}

function buildAdminResetRequestAckHtml({ resetUrl }) {
  return `
    <div style="font-family: Arial, sans-serif; line-height: 1.6;">
      <h2 style="margin-bottom: 12px;">Recovery request received</h2>
      <p>We sent your request to the admin team.</p>
      <p>You do not have to wait for us, though. You can get back in yourself right now:
      open <a href="${resetUrl}">${resetUrl}</a>, enter your email, and we will email you a code.
      Enter the code there, choose a username, and set a new password.</p>
    </div>
  `;
}

function buildRecoveryVerificationHtml({ code, expiresMinutes }) {
  return `
    <div style="font-family: Arial, sans-serif; line-height: 1.6;">
      <h2 style="margin-bottom: 12px;">Your 3DVR recovery code</h2>
      <p>Enter this code on the 3DVR recovery page (or the sign-in page, if you are creating
      an account) to prove this email is yours. Then you can set your password right away.</p>
      <p style="font-size: 28px; letter-spacing: 0.18em; font-weight: 700; margin: 18px 0;">${escapeHtml(code)}</p>
      <p>This code expires in ${escapeHtml(String(expiresMinutes))} minutes.</p>
      <p style="margin: 0; color: #555;">If you did not request this, you can ignore this email.</p>
    </div>
  `;
}

function signRecoveryVerificationPayload(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function safeEqualText(left = '', right = '') {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function parseRecoveryVerificationToken(verificationId = '', secret = '') {
  const [body = '', signature = ''] = String(verificationId || '').split('.');
  if (!body || !signature || !secret) {
    return null;
  }
  const expectedSignature = createHmac('sha256', secret).update(body).digest('base64url');
  if (!safeEqualText(signature, expectedSignature)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch (_error) {
    return null;
  }
}

function createRecoveryVerification({ email, config = process.env } = {}) {
  const normalizedEmail = normalizeEmail(email);
  const secret = resolveRecoveryVerificationSecret(config);
  if (!normalizedEmail || !secret) {
    return null;
  }

  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const nonce = randomBytes(12).toString('base64url');
  const codeHash = createHmac('sha256', secret)
    .update(`${normalizedEmail}:${code}:${expiresAt}:${nonce}`)
    .digest('base64url');

  return {
    code,
    expiresAt,
    expiresMinutes: 10,
    verificationId: signRecoveryVerificationPayload({
      email: normalizedEmail,
      codeHash,
      expiresAt,
      nonce
    }, secret)
  };
}

function confirmRecoveryVerification({ email, code, verificationId, config = process.env } = {}) {
  const normalizedEmail = normalizeEmail(email);
  const normalizedCode = normalizeText(code).replace(/\D/g, '');
  const secret = resolveRecoveryVerificationSecret(config);
  const payload = parseRecoveryVerificationToken(verificationId, secret);
  if (!normalizedEmail || normalizedCode.length !== 6 || !payload) {
    return false;
  }
  if (payload.email !== normalizedEmail || Number(payload.expiresAt || 0) < Date.now()) {
    return false;
  }
  const expectedHash = createHmac('sha256', secret)
    .update(`${normalizedEmail}:${normalizedCode}:${payload.expiresAt}:${payload.nonce}`)
    .digest('base64url');
  return safeEqualText(payload.codeHash, expectedHash);
}

function buildLeadOutreachHtml({ headline, message, senderName, senderEmail }) {
  const fromLabel = normalizeText(senderName) || 'Thomas at 3dvr.tech';
  const replyLabel = normalizeEmail(senderEmail);
  const includesSender = /\bThomas\b[\s\S]*\b3dvr(?:\.tech)?\b/i.test(message);

  return `
    <div style="font-family: Arial, sans-serif; line-height: 1.6;">
      <p>${formatMessage(headline || 'Quick note from 3dvr.tech')}</p>
      <p>${formatLeadOutreachMessage(message)}</p>
      ${includesSender ? '' : `<p style="margin-top: 20px;">${escapeHtml(fromLabel)}${replyLabel ? `<br><a href="mailto:${replyLabel}">${escapeHtml(replyLabel)}</a>` : ''}</p>`}
    </div>
  `;
}

function getRequestHeader(req, key) {
  const headers = req?.headers || {};
  const target = String(key || '').toLowerCase();
  for (const [headerKey, value] of Object.entries(headers)) {
    if (String(headerKey).toLowerCase() === target) {
      return typeof value === 'string' ? value : Array.isArray(value) ? value[0] : '';
    }
  }
  return '';
}

function parseOperatorAlertToken(req) {
  const authorization = normalizeText(getRequestHeader(req, 'authorization'));
  if (authorization) {
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (match) return normalizeText(match[1]);
  }
  return normalizeText(
    getRequestHeader(req, 'x-operator-token')
    || req.body?.token
  );
}

function normalizeStringList(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/\r?\n|,/)
      : [];

  return list
    .map(item => normalizeText(item))
    .filter(Boolean);
}

function buildOperatorAlertHtml({ summary, actionItems, commands, metadata }) {
  const summaryText = formatMessage(summary || 'No summary provided.');
  const actions = actionItems.length
    ? `<ul>${actionItems.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
    : '<p style="margin: 0 0 12px;">No action items.</p>';
  const commandList = commands.length
    ? `<ul>${commands.map(item => `<li><code>${escapeHtml(item)}</code></li>`).join('')}</ul>`
    : '';
  const metadataEntries = Object.entries(metadata || {})
    .filter(([, value]) => normalizeText(value))
    .map(([key, value]) => `<li><strong>${escapeHtml(key)}:</strong> ${escapeHtml(value)}</li>`)
    .join('');

  return `
    <div style="font-family: Arial, sans-serif; line-height: 1.6;">
      <h2 style="margin-bottom: 12px;">3DVR operator alert</h2>
      <p style="margin: 0 0 12px;">${summaryText}</p>
      <h3 style="margin: 20px 0 8px;">Action items</h3>
      ${actions}
      ${commandList ? `<h3 style="margin: 20px 0 8px;">Useful commands</h3>${commandList}` : ''}
      ${metadataEntries ? `<h3 style="margin: 20px 0 8px;">Run metadata</h3><ul>${metadataEntries}</ul>` : ''}
      <p style="margin: 20px 0 0; color: #555;">Triggered by 3dvr-agent through the portal mail relay.</p>
    </div>
  `;
}

export function createCalendarReminderEmailHandler(options = {}) {
  const {
    config = process.env,
    mailTransport
  } = options;

  function getTransport() {
    return mailTransport || createTransport(config);
  }

  return async function calendarReminderEmailHandler(req, res) {
    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const recipients = normalizeRecipientList(req.body?.recipients);
    const event = req.body?.event || {};

    if (!recipients.length) {
      return res.status(400).json({ error: 'At least one recipient is required.' });
    }

    let transport;
    try {
      transport = getTransport();
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Email transport is not configured.' });
    }

    const content = buildReminderEmailContent(event);

    try {
      await transport.sendMail({
        from: `"3DVR Calendar" <${config.GMAIL_USER}>`,
        to: recipients,
        subject: content.subject,
        html: content.html
      });

      return res.status(200).json({ success: true });
    } catch (err) {
      console.error('Failed to send reminder email', err);
      return res.status(500).json({ error: err.message || 'Unable to send reminder email.' });
    }
  };
}

// Recovery is public and sends mail, so every mode is rate limited per
// source and per recipient email. Limits are generous for a locked-out
// person retrying, and tight enough to stop mail-bombing an inbox or
// brute-forcing the 6-digit verification code (10 guesses per 10 minutes
// against a code that expires in 10 minutes).
const RECOVERY_RATE_LIMITS = {
  'recovery-verification': { perSource: 20, perEmail: 5, windowMs: 3_600_000 },
  'confirm-recovery-email': { perSource: 30, perEmail: 10, windowMs: 600_000 },
  lookup: { perSource: 10, perEmail: 5, windowMs: 3_600_000 },
  'admin-reset-request': { perSource: 10, perEmail: 5, windowMs: 3_600_000 },
  'admin-reset-issued': { perSource: 5, perEmail: 3, windowMs: 3_600_000 }
};

export function createAccountRecoveryEmailHandler(options = {}) {
  const {
    config = process.env,
    mailTransport,
    protection = createPublicRequestProtection(),
    sourceFor = requestSource
  } = options;

  function getTransport() {
    return mailTransport || createTransport(config);
  }

  // Returns true when the request was answered with 429/503 and must stop.
  function checkRecoveryRateLimit(req, res, mode, email) {
    const limits = RECOVERY_RATE_LIMITS[mode];
    if (!limits || !protection || typeof protection.consume !== 'function') {
      return false;
    }
    let retryAfter;
    try {
      const source = sourceFor(req);
      retryAfter = protection.consume([
        { key: `account-recovery:${mode}:ip:${source}`, limit: limits.perSource, windowMs: limits.windowMs },
        { key: `account-recovery:${mode}:email:${canonicalRecipient(email)}`, limit: limits.perEmail, windowMs: limits.windowMs }
      ]);
    } catch {
      res.status(503).json({
        error: 'Account recovery is temporarily unavailable. Please try again in a few minutes.',
        code: 'recovery_rate_limit_unavailable'
      });
      return true;
    }
    if (!retryAfter) return false;
    if (typeof res.setHeader === 'function') {
      res.setHeader('Retry-After', String(retryAfter));
    }
    res.status(429).json({
      error: 'Too many recovery attempts. Please wait a bit, then try again.',
      code: 'rate_limited',
      retryAfterSeconds: retryAfter
    });
    return true;
  }

  return async function accountRecoveryEmailHandler(req, res) {
    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    if (req.method === 'GET') {
      return res.status(200).json(resolveAccountRecoveryDiagnostics(config));
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const mode = normalizeText(req.body?.mode || 'lookup').toLowerCase();
    const email = normalizeEmail(req.body?.email);
    const alias = normalizeAlias(req.body?.alias);
    const aliases = normalizeAliasList(req.body?.aliases);
    const requestedUsername = normalizeText(req.body?.requestedUsername);
    const username = normalizeText(req.body?.username);
    const temporaryPassword = normalizeText(req.body?.temporaryPassword);
    const issuedBy = normalizeText(req.body?.issuedBy);
    const code = normalizeText(req.body?.code);
    const verificationId = normalizeText(req.body?.verificationId);

    if (
      mode !== 'lookup'
      && mode !== 'admin-reset-request'
      && mode !== 'admin-reset-issued'
      && mode !== 'recovery-verification'
      && mode !== 'confirm-recovery-email'
    ) {
      return res.status(400).json({
        error: 'Unsupported recovery mode. Use lookup, recovery-verification, confirm-recovery-email, admin-reset-request, or admin-reset-issued.'
      });
    }

    if (!email) {
      return res.status(400).json({ error: 'A valid recovery email is required.' });
    }

    if (mode === 'lookup' && !alias && !aliases.length) {
      return res.status(400).json({ error: 'Alias details are required for lookup emails.' });
    }

    if (mode === 'admin-reset-issued' && (!alias || !username || temporaryPassword.length < 6)) {
      return res.status(400).json({
        error: 'Alias, username, and a temporary password (6+ chars) are required.'
      });
    }

    if (checkRecoveryRateLimit(req, res, mode, email)) {
      return res;
    }

    if (mode === 'confirm-recovery-email') {
      const verified = confirmRecoveryVerification({
        email,
        code,
        verificationId,
        config
      });
      if (!verified) {
        return res.status(400).json({
          error: 'Recovery email verification failed or expired.'
        });
      }
      return res.status(200).json({
        success: true,
        mode,
        email
      });
    }

    if (!resolveMailCredentials(config).configured) {
      return res.status(503).json(createRecoveryUnavailableBody(config));
    }

    if (mode === 'admin-reset-request' && !resolveTeamRecipients(config).length) {
      return res.status(503).json(
        createRecoveryUnavailableBody(config, 'team_recipients_unavailable')
      );
    }

    let transport;
    try {
      transport = getTransport();
    } catch (error) {
      return res.status(503).json(createRecoveryUnavailableBody(config));
    }

    const portalOrigin = resolvePortalOrigin(config);
    const signInUrl = `${portalOrigin}/sign-in.html`;
    const resetUrl = `${portalOrigin}/password-reset.html`;

    const sender = resolveMailCredentials(config).user || 'no-reply@3dvr.tech';
    const from = `"3DVR Portal Accounts" <${sender}>`;

    try {
      if (mode === 'recovery-verification') {
        const verification = createRecoveryVerification({ email, config });
        if (!verification) {
          return res.status(503).json(createRecoveryUnavailableBody(config));
        }

        await transport.sendMail({
          from,
          to: email,
          subject: 'Verify your 3DVR recovery email',
          html: buildRecoveryVerificationHtml({
            code: verification.code,
            expiresMinutes: verification.expiresMinutes
          })
        });

        return res.status(200).json({
          success: true,
          mode,
          email,
          verificationId: verification.verificationId,
          expiresAt: verification.expiresAt
        });
      }

      if (mode === 'lookup') {
        await transport.sendMail({
          from,
          to: email,
          subject: 'Your 3DVR account sign-in details',
          html: buildLookupEmailHtml({
            alias,
            aliases,
            signInUrl,
            resetUrl
          })
        });

        return res.status(200).json({
          success: true,
          mode,
          alias: alias || aliases[0]
        });
      }

      if (mode === 'admin-reset-request') {
        const teamRecipients = resolveTeamRecipients(config);

        await transport.sendMail({
          from,
          to: teamRecipients,
          subject: '3DVR account recovery request',
          html: buildAdminResetRequestHtml({
            email,
            alias,
            aliases,
            requestedUsername
          })
        });

        await transport.sendMail({
          from,
          to: email,
          subject: '3DVR recovery request received',
          html: buildAdminResetRequestAckHtml({ resetUrl })
        });

        return res.status(200).json({
          success: true,
          mode
        });
      }

      if (mode === 'admin-reset-issued') {
        if (!alias || !username || temporaryPassword.length < 6) {
          return res.status(400).json({
            error: 'Alias, username, and a temporary password (6+ chars) are required.'
          });
        }

        await transport.sendMail({
          from,
          to: email,
          subject: 'Your temporary 3DVR credentials',
          html: buildAdminResetIssuedHtml({
            alias,
            username,
            temporaryPassword,
            issuedBy,
            signInUrl
          })
        });

        return res.status(200).json({
          success: true,
          mode,
          alias
        });
      }
    } catch (error) {
      return res.status(500).json({
        error: error.message || 'Unable to send recovery email.'
      });
    }
  };
}

export function createOperatorAlertEmailHandler(options = {}) {
  const {
    config = process.env,
    mailTransport
  } = options;

  function getTransport() {
    return mailTransport || createTransport(config);
  }

  return async function operatorAlertEmailHandler(req, res) {
    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const providedToken = parseOperatorAlertToken(req);
    if (!operatorAlertTokenMatches(providedToken, config)) {
      return res.status(401).json({ error: 'Unauthorized operator alert trigger.' });
    }

    const to = normalizeRecipientList(req.body?.to);
    const subject = normalizeText(req.body?.subject);
    const summary = normalizeText(req.body?.summary);
    const text = normalizeText(req.body?.text);
    const actionItems = normalizeStringList(req.body?.actionItems);
    const commands = normalizeStringList(req.body?.commands);
    const metadata = req.body?.metadata && typeof req.body.metadata === 'object'
      ? req.body.metadata
      : {};

    if (!to.length) {
      return res.status(400).json({ error: 'At least one operator alert recipient is required.' });
    }

    const allowedRecipients = operatorAlertAllowedRecipients(config);
    if (!allowedRecipients.size) {
      return res.status(503).json({
        code: 'operator_alert_recipients_unconfigured',
        error: 'Operator alert owner recipients are not configured.'
      });
    }
    if (to.some(recipient => !allowedRecipients.has(recipient))) {
      return res.status(403).json({
        code: 'operator_alert_recipient_not_allowed',
        error: 'Operator alerts can only be sent to configured owner inboxes.'
      });
    }

    if (!subject) {
      return res.status(400).json({ error: 'An operator alert subject is required.' });
    }

    if (!summary && !text) {
      return res.status(400).json({ error: 'A summary or text body is required.' });
    }

    let transport;
    try {
      transport = getTransport();
    } catch (error) {
      return res.status(503).json({
        error: error.message || 'Operator alert email is not configured on this deployment.'
      });
    }

    const sender = resolveMailCredentials(config).user || 'no-reply@3dvr.tech';
    const from = `"3DVR Operator" <${sender}>`;
    const plainText = text || [
      summary,
      '',
      actionItems.length ? `Action items:\n- ${actionItems.join('\n- ')}` : '',
      commands.length ? `Useful commands:\n- ${commands.join('\n- ')}` : '',
    ].filter(Boolean).join('\n');

    try {
      await transport.sendMail({
        from,
        to,
        subject,
        text: plainText,
        html: buildOperatorAlertHtml({
          summary: summary || text,
          actionItems,
          commands,
          metadata
        })
      });

      return res.status(200).json({ success: true, mode: 'operator-alert' });
    } catch (error) {
      return res.status(500).json({
        error: error.message || 'Unable to send operator alert email.'
      });
    }
  };
}

export function createLeadOutreachEmailHandler(options = {}) {
  const {
    config = process.env,
    mailTransport
  } = options;

  function getTransport() {
    return mailTransport || createTransport(config);
  }

  return async function leadOutreachEmailHandler(req, res) {
    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const providedToken = parseOperatorAlertToken(req);
    if (!operatorAlertTokenMatches(providedToken, config)) {
      return res.status(401).json({ error: 'Unauthorized lead outreach trigger.' });
    }

    // An Operator API bearer token authenticates a caller, not the human's approval
    // of this exact recipient, channel and message. No trusted, single-use receipt
    // verifier is wired to this HTTP transport yet; even a forged approved flag,
    // thread headers, or an arbitrary receipt supplied by the caller cannot send.
    // Keep the legacy delivery path unreachable until a reviewed receipt adapter
    // verifies a durable, expiry-bound, content-bound approval before sending.
    const approvalReceiptVerified = false;
    if (!approvalReceiptVerified) {
      return res.status(403).json({
        code: 'human_approval_receipt_required',
        error: 'This outreach transport requires verified, message-specific human approval before sending.'
      });
    }

    const to = normalizeRecipientList(req.body?.to);
    const subject = normalizeText(req.body?.subject);
    const text = normalizeText(req.body?.text);
    const headline = normalizeText(req.body?.headline);
    const senderName = normalizeText(req.body?.senderName || 'Thomas at 3dvr.tech');
    const senderEmail = normalizeEmail(req.body?.senderEmail || resolveMailCredentials(config).user);
    const inReplyTo = normalizeText(req.body?.inReplyTo);
    const references = normalizeText(req.body?.references);
    const idempotencyKey = normalizeIdempotencyKey(
      req.body?.idempotencyKey || req.headers?.['idempotency-key']
    );

    if (!to.length) {
      return res.status(400).json({ error: 'At least one outreach recipient is required.' });
    }

    if (!subject) {
      return res.status(400).json({ error: 'An outreach subject is required.' });
    }

    if (!text) {
      return res.status(400).json({ error: 'An outreach text body is required.' });
    }

    const threadContinuation = Boolean(inReplyTo || references);
    const suppressionEnabled = !threadContinuation && enforcementEnabled(config, false);
    if (suppressionEnabled) {
      try {
        for (const recipient of to) {
          const decision = recipientDecision(recipient, { config });
          if (!decision.allowed) {
            return res.status(409).json({
              error: `Cold outreach blocked: ${decision.reason}`,
              code: decision.code,
              recipient,
            });
          }
        }
      } catch (error) {
        return res.status(503).json({
          error: `Outreach suppression check unavailable: ${error.message || error}`,
          code: 'suppression_check_unavailable',
        });
      }
    }

    let transport;
    try {
      transport = getTransport();
    } catch (error) {
      return res.status(503).json({
        error: error.message || 'Lead outreach email is not configured on this deployment.'
      });
    }

    const sender = resolveMailCredentials(config).user || 'no-reply@3dvr.tech';
    const from = `"${senderName || 'Thomas at 3dvr.tech'}" <${sender}>`;
    const replyTo = senderEmail || undefined;

    if (suppressionEnabled) {
      try {
        for (const recipient of to) {
          recordOutboundContact(recipient, {
            config,
            source: '3dvr-tech-outbound-inflight',
            sourceAccount: sender,
            reason: 'Cold outreach send reserved; automatic retries are blocked until reconciled.',
            evidence: idempotencyKey ? `idempotency:${idempotencyKey}` : '',
          });
        }
      } catch (error) {
        return res.status(503).json({
          error: `Unable to reserve outreach recipient: ${error.message || error}`,
          code: 'suppression_reservation_failed',
        });
      }
    }

    try {
      await transport.sendMail({
        from,
        to,
        replyTo,
        inReplyTo: inReplyTo || undefined,
        references: references || undefined,
        subject,
        text,
        messageId: idempotencyKey ? `<3dvr-${idempotencyKey}@3dvr.tech>` : undefined,
        html: buildLeadOutreachHtml({
          headline,
          message: text,
          senderName,
          senderEmail
        })
      });

      if (suppressionEnabled) {
        for (const recipient of to) {
          recordOutboundContact(recipient, {
            config,
            source: '3dvr-tech-outbound',
            sourceAccount: sender,
            evidence: idempotencyKey ? `idempotency:${idempotencyKey}` : '',
          });
        }
      }

      return res.status(200).json({ success: true, mode: 'lead-outreach', idempotencyKey: idempotencyKey || undefined });
    } catch (error) {
      return res.status(500).json({
        error: error.message || 'Unable to send lead outreach email.'
      });
    }
  };
}

export function createFreeSiteRequestEmailHandler(options = {}) {
  const {
    config = process.env,
    mailTransport,
    protection = createPublicRequestProtection(),
    sourceFor = requestSource,
    audit,
    publishSite = publishFreeSite
  } = options;

  function getTransport() {
    return mailTransport || createTransport(config);
  }

  return async function freeSiteRequestEmailHandler(req, res) {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

    const honeypot = normalizeText(req.body?.website);
    if (honeypot) return res.status(200).json({ success: true, mode: 'free-site-request' });

    const source = sourceFor(req);
    function checkLimit(buckets) {
      try {
        const retryAfter = protection.consume(buckets);
        if (!retryAfter) return false;
        res.setHeader('Retry-After', String(retryAfter));
        res.status(429).json({ error: 'Too many free-site requests. Please try again later.' });
      } catch {
        res.status(503).json({ error: 'Free-site intake is temporarily unavailable.' });
      }
      return true;
    }

    if (checkLimit([{ key: `free-site:ip:${source}`, limit: 8, windowMs: 600_000 }])) return res;

    const rawName = normalizeText(req.body?.name);
    const name = rawName.replace(/\s+/g, ' ').slice(0, 120);
    const email = normalizeEmail(req.body?.email);
    const offer = normalizeText(req.body?.offer);

    if (!name || rawName.length > 120) {
      return res.status(400).json({ error: 'A business or project name is required.' });
    }
    if (!email || email.length > 254 || /[,;<>()[\]":\\]/.test(email)) {
      return res.status(400).json({ error: 'A valid delivery email is required.' });
    }
    if (!offer || offer.length > 1600) {
      return res.status(400).json({ error: 'Describe the website in 1 to 1600 characters.' });
    }

    const emailOnly = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(offer);
    if (emailOnly) {
      audit?.('email-only-description', protection.fingerprint(req, source));
      return res.status(400).json({ error: 'Describe what the website should explain.' });
    }

    const inbox = normalizeEmail(config.GMAIL_USER);
    if (!inbox) {
      return res.status(503).json({ error: 'Free-site intake email is not configured.' });
    }

    let transport;
    try {
      transport = getTransport();
    } catch (error) {
      return res.status(503).json({ error: error.message || 'Free-site intake email is unavailable.' });
    }

    if (checkLimit([
      { key: `free-site:recipient:${canonicalRecipient(email)}`, limit: 2, windowMs: 86_400_000 },
      { key: 'free-site:global', limit: 30, windowMs: 3_600_000 }
    ])) return res;

    // Instant publish: no approval step. Only safety screening can hold a
    // request (impersonation/illegal/spam patterns), never a human queue.
    const screen = screenFreeSite({ name, offer });
    let published = null;
    if (!screen.held) {
      try { published = publishSite({ name, offer, email }, { config }); }
      catch { audit?.('publish-failed', protection.fingerprint(req, source)); }
    }
    const liveUrl = published?.url || '';
    const text = [
      published ? `Instant free site published: ${liveUrl}` : `Free site request HELD for safety review (${screen.reason || 'publish-failed'}).`,
      '',
      `Name/business: ${name}`,
      `Best email for the live link: ${email}`,
      '',
      'What the website should explain:',
      offer
    ].join('\n');

    try {
      await transport.sendMail({
        from: `"3DVR Free Site" <${inbox}>`,
        to: [inbox],
        replyTo: email,
        subject: published ? `Instant free site live — ${name}` : `Free site held for safety review — ${name}`,
        text
      });

      const confirmationText = published ? [
        `Hi, your free one-page website is live here: ${liveUrl}`,
        '',
        'It is the smallest useful version, built from what you sent. Reply with any wording changes and we will update it.',
        '',
        `If you want ${published.slug}.3dvr.tech instead, that comes with the $5/mo membership.`,
        ...(published.manageToken ? ['', `Verify it is yours (makes it indexable): ${liveUrl}verify?token=${published.manageToken}`, `Remove it anytime: ${liveUrl}remove?token=${published.manageToken}`] : []),
        '',
        '- Peter, 3DVR'
      ].join('\n') : [
        `We got your request for ${name}.`,
        '',
        'It needs a quick safety review before it can go live. We will email you when it is ready.',
        '',
        '- Peter, 3DVR'
      ].join('\n');

      await transport.sendMail({
        from: `"3DVR Free Site" <${inbox}>`,
        to: email,
        replyTo: inbox,
        subject: published ? 'Your free 3DVR page is live' : `We got your 3DVR site request — ${name}`,
        text: confirmationText
      });

      audit?.(published ? 'published' : 'held', protection.fingerprint(req, source));
      return res.status(200).json({
        success: true,
        mode: 'free-site-request',
        confirmationSent: true,
        published: Boolean(published),
        ...(published ? { url: liveUrl, slug: published.slug } : { held: true })
      });
    } catch {
      audit?.('mail-failed', protection.fingerprint(req, source));
      if (published) return res.status(200).json({ success: true, mode: 'free-site-request', confirmationSent: false, published: true, url: liveUrl, slug: published.slug, emailQueued: true });
      return res.status(500).json({ error: 'Unable to queue the free-site request.' });
    }
  };
}


export function createMakeMoneyIntakeEmailHandler(options = {}) {
  const { config = process.env, mailTransport, protection = createPublicRequestProtection(), sourceFor = requestSource, audit } = options;
  function getTransport() { return mailTransport || createTransport(config); }
  return async function makeMoneyIntakeEmailHandler(req, res) {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });
    if (normalizeText(req.body?.website)) return res.status(200).json({ success: true, mode: 'make-money-intake' });
    const source = sourceFor(req);
    function checkLimit(buckets) {
      try {
        const retryAfter = protection.consume(buckets);
        if (!retryAfter) return false;
        res.setHeader('Retry-After', String(retryAfter));
        res.status(429).json({ error: 'Too many requests. Please try again later.' });
      } catch { res.status(503).json({ error: 'Intake is temporarily unavailable.' }); }
      return true;
    }
    if (checkLimit([{ key: `make-money:ip:${source}`, limit: 8, windowMs: 600_000 }])) return res;
    const clean = (v, max) => normalizeText(v).replace(/\s+/g, ' ').slice(0, max);
    const name = clean(req.body?.name, 120);
    const email = normalizeEmail(req.body?.email);
    const skill = clean(req.body?.skill, 200);
    const location = clean(req.body?.location, 120);
    const goal = clean(req.body?.goal, 200);
    const details = normalizeText(req.body?.details).slice(0, 1600);
    const identity = ['public','business','quiet'].includes(req.body?.identity) ? req.body.identity : '';
    const surveyAudience = clean(req.body?.survey_audience, 40);
    const surveyAudiences = ['crew','stagehands','small-biz','automation','free-site'];
    const painChoice = clean(req.body?.pain_choice, 120);
    const painText = clean(req.body?.pain_text, 300);
    const moneyGoalSurvey = clean(req.body?.money_goal_survey, 80);
    const willingnessPay = clean(req.body?.willingness_pay, 80);
    const workaround = clean(req.body?.workaround, 80);
    const surveyExtras = [clean(req.body?.extra_1, 300), clean(req.body?.extra_2, 300), clean(req.body?.extra_3, 300)];
    if (surveyAudience && !surveyAudiences.includes(surveyAudience)) return res.status(400).json({ error: 'Unknown survey audience.' });
    if (surveyAudience && (!painChoice || !moneyGoalSurvey || !willingnessPay || !workaround)) return res.status(400).json({ error: 'Please answer the survey questions.' });
    const hoursRaw = req.body?.hours === '' || req.body?.hours == null ? null : Number(req.body.hours);
    if (!name) return res.status(400).json({ error: 'Name or business is required.' });
    if (!email || email.length > 254 || /[,;<>()[\]":\\]/.test(email)) return res.status(400).json({ error: 'A valid email is required.' });
    if (!skill) return res.status(400).json({ error: 'Skill or business is required.' });
    if (!identity) return res.status(400).json({ error: 'Choose how connected to your name.' });
    if (req.body?.consent !== true) return res.status(400).json({ error: 'Consent to contact is required.' });
    if (hoursRaw !== null && (!Number.isFinite(hoursRaw) || hoursRaw < 0 || hoursRaw > 168)) return res.status(400).json({ error: 'Hours must be between 0 and 168.' });
    const inbox = normalizeEmail(config.GMAIL_USER);
    if (!inbox) return res.status(503).json({ error: 'Intake email is not configured.' });
    let transport;
    try { transport = getTransport(); } catch (error) { return res.status(503).json({ error: error.message || 'Intake email is unavailable.' }); }
    if (checkLimit([
      { key: `make-money:recipient:${canonicalRecipient(email)}`, limit: 2, windowMs: 86_400_000 },
      { key: 'make-money:global', limit: 30, windowMs: 3_600_000 }
    ])) return res;
    const text = [
      surveyAudience ? `Community survey response (${surveyAudience})` : 'Make-money intake request', '',
      ...(surveyAudience ? [
        `Survey audience: ${surveyAudience}`,
        `Pain: ${painChoice}`,
        `Pain detail: ${painText || '(not given)'}`,
        `Money goal (survey): ${moneyGoalSurvey}`,
        `Willingness to pay: ${willingnessPay}`,
        `Workaround today: ${workaround}`,
        `Extra 1: ${surveyExtras[0] || '(not given)'}`,
        `Extra 2: ${surveyExtras[1] || '(not given)'}`,
        `Extra 3: ${surveyExtras[2] || '(not given)'}`,
        'Campaign tag: survey-' + surveyAudience + '-2026-12', ''
      ] : []),
      `Name/business: ${name}`, `Best email: ${email}`, `Skill/business: ${skill}`,
      `Location/service area: ${location || '(not given)'}`,
      `Hours per week: ${hoursRaw === null ? '(not given)' : hoursRaw}`,
      `Money goal/timeframe: ${goal || '(not given)'}`,
      `Identity preference: ${identity}`, '', 'Details:', details || '(none)', '',
      'No income guarantee was promised. Reply with a practical first step.'
    ].join('\n');
    try {
      await transport.sendMail({ from: `"3DVR Make Money" <${inbox}>`, to: [inbox], replyTo: email, subject: surveyAudience ? `Survey (${surveyAudience}) — ${name}` : `Make-money request — ${name}`, text });
      await transport.sendMail({ from: `"3DVR Make Money" <${inbox}>`, to: email, replyTo: inbox, subject: surveyAudience ? 'We got your 3DVR survey answers' : 'We got your 3DVR make-money request', text: [surveyAudience ? `We got your survey answers, ${name}. Thank you.` : `We got your request, ${name}.`, '', surveyAudience ? 'We will share what we learn and follow up once, as agreed.' : 'We will reply with a practical first step. 3DVR does not guarantee income, bookings, leads, customers, or sales.', '', '— 3DVR'].join('\n') });
      audit?.('make-money-queued', protection.fingerprint(req, source));
      return res.status(200).json({ success: true, mode: 'make-money-intake', confirmationSent: true, ...(surveyAudience ? { survey_audience: surveyAudience } : {}) });
    } catch {
      audit?.('make-money-mail-failed', protection.fingerprint(req, source));
      return res.status(500).json({ error: 'Unable to queue the request.' });
    }
  };
}

// Private crew intake: a named member sends gig screenshots/notes with a
// personal access code. Only the SHA-256 hash of each code lives here;
// rotate a code by replacing its hash. Submissions email the 3DVR inbox
// with the screenshot attached and are never posted publicly.
const CREW_INTAKE_MEMBERS = {
  mark: { name: 'Mark New', codeHash: '8d02b017aa08d28f0dcf54c92ce8323b13b6db356e5d58a55bf28a02dd37b47f' }
};

export function createCrewIntakeEmailHandler(options = {}) {
  const { config = process.env, mailTransport, protection = createPublicRequestProtection(), sourceFor = requestSource, audit } = options;
  function getTransport() { return mailTransport || createTransport(config); }
  return async function crewIntakeEmailHandler(req, res) {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });
    if (normalizeText(req.body?.website)) return res.status(200).json({ success: true, mode: 'crew-intake' });
    const source = sourceFor(req);
    function checkLimit(buckets) {
      try {
        const retryAfter = protection.consume(buckets);
        if (!retryAfter) return false;
        res.setHeader('Retry-After', String(retryAfter));
        res.status(429).json({ error: 'Too many requests. Please try again later.' });
      } catch { res.status(503).json({ error: 'Intake is temporarily unavailable.' }); }
      return true;
    }
    if (checkLimit([{ key: `crew-intake:ip:${source}`, limit: 10, windowMs: 600_000 }])) return res;
    const member = CREW_INTAKE_MEMBERS[normalizeText(req.body?.member).toLowerCase()];
    const code = normalizeText(req.body?.code);
    const expected = member ? Buffer.from(member.codeHash, 'hex') : Buffer.alloc(32);
    const plainHash = createHash('sha256').update(code).digest();
    if (!member || !code || plainHash.length !== expected.length || !timingSafeEqual(plainHash, expected)) {
      audit?.('crew-intake-denied', protection.fingerprint(req, source));
      return res.status(403).json({ error: 'Access code not recognized.' });
    }
    const kind = ['offer', 'confirmed', 'availability', 'other'].includes(req.body?.kind) ? req.body.kind : 'other';
    const notes = normalizeText(req.body?.notes).slice(0, 2000);
    const imageRaw = typeof req.body?.image === 'string' ? req.body.image : '';
    let attachment = null;
    if (imageRaw) {
      const match = imageRaw.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
      if (!match) return res.status(400).json({ error: 'Screenshot must be a JPEG, PNG, or WebP image.' });
      const buffer = Buffer.from(match[2], 'base64');
      if (!buffer.length || buffer.length > 600_000) return res.status(400).json({ error: 'Screenshot is too large. Try again; it is resized automatically.' });
      const magicOk = match[1] === 'jpeg'
        ? buffer[0] === 0xff && buffer[1] === 0xd8
        : match[1] === 'png'
          ? buffer[0] === 0x89 && buffer[1] === 0x50
          : buffer.toString('ascii', 0, 4) === 'RIFF';
      if (!magicOk) return res.status(400).json({ error: 'Screenshot file did not look like an image.' });
      attachment = { filename: `gig-${kind}.${match[1] === 'jpeg' ? 'jpg' : match[1]}`, content: buffer, contentType: `image/${match[1]}` };
    }
    if (!attachment && !notes) return res.status(400).json({ error: 'Add a screenshot or a note.' });
    const inbox = normalizeEmail(config.GMAIL_USER);
    if (!inbox) return res.status(503).json({ error: 'Intake email is not configured.' });
    let transport;
    try { transport = getTransport(); } catch (error) { return res.status(503).json({ error: error.message || 'Intake email is unavailable.' }); }
    if (checkLimit([{ key: 'crew-intake:global', limit: 30, windowMs: 3_600_000 }])) return res;
    const text = [
      `Private crew intake from ${member.name}`, '',
      `Kind: ${kind}`,
      `Screenshot: ${attachment ? 'attached' : '(none)'}`,
      '', 'Notes:', notes || '(none)', '',
      'Track date, venue, role, rate, call time. Never accept or decline without the member saying yes.'
    ].join('\n');
    try {
      await transport.sendMail({
        from: `"3DVR Crew Intake" <${inbox}>`,
        to: [inbox],
        subject: `Crew intake — ${member.name} — ${kind}`,
        text,
        attachments: attachment ? [attachment] : []
      });
      audit?.('crew-intake-queued', protection.fingerprint(req, source));
      return res.status(200).json({ success: true, mode: 'crew-intake' });
    } catch {
      audit?.('crew-intake-mail-failed', protection.fingerprint(req, source));
      return res.status(500).json({ error: 'Unable to queue the intake.' });
    }
  };
}

export function createUnifiedEmailHandler(options = {}) {
  const {
    config = process.env,
    mailTransport
  } = options;

  const calendarHandler = createCalendarReminderEmailHandler({ config, mailTransport });
  const accountRecoveryHandler = createAccountRecoveryEmailHandler({ config, mailTransport, ...options.accountRecovery });
  const operatorAlertHandler = createOperatorAlertEmailHandler({ config, mailTransport });
  const leadOutreachHandler = createLeadOutreachEmailHandler({ config, mailTransport });
  const bookingRequestHandler = createBookingRequestHandler({ config, mailTransport });
  const freeSiteRequestHandler = createFreeSiteRequestEmailHandler({ config, mailTransport, ...options.freeSite });
  const makeMoneyIntakeHandler = createMakeMoneyIntakeEmailHandler({ config, mailTransport, ...options.makeMoney });
  const crewIntakeHandler = createCrewIntakeEmailHandler({ config, mailTransport, ...options.crewIntake });

  return async function unifiedEmailHandler(req, res) {
    setCorsHeaders(res);

    if (req.method === 'OPTIONS' || req.method === 'GET') {
      return accountRecoveryHandler(req, res);
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const mode = normalizeText(req.body?.mode).toLowerCase();
    if (mode === 'booking-request') {
      return bookingRequestHandler(req, res);
    }
    if (mode === 'free-site-request') {
      return freeSiteRequestHandler(req, res);
    }
    if (mode === 'make-money-intake') {
      return makeMoneyIntakeHandler(req, res);
    }
    if (mode === 'crew-intake') {
      return crewIntakeHandler(req, res);
    }
    if (
      mode === 'lookup'
      || mode === 'recovery-verification'
      || mode === 'confirm-recovery-email'
      || mode === 'admin-reset-request'
      || mode === 'admin-reset-issued'
    ) {
      return accountRecoveryHandler(req, res);
    }
    if (mode === 'operator-alert') {
      return operatorAlertHandler(req, res);
    }
    if (mode === 'lead-outreach') {
      return leadOutreachHandler(req, res);
    }

    return calendarHandler(req, res);
  };
}

const handler = createUnifiedEmailHandler();
export default handler;
