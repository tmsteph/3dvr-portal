import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import nodemailer from 'nodemailer';
import {
  buildOAuthFallbackAlias,
  normalizeOAuthEmail,
  normalizeOAuthText,
} from './shared.js';

export const PORTAL_OAUTH_FLOW_COOKIE = 'portalOauthFlow';

const FLOW_MAX_AGE_SECONDS = 15 * 60;
const DEFAULT_RETURN_PATH = '/sign-in.html';
const GOOGLE_CONTACTS_FIELDS = [
  'names',
  'emailAddresses',
  'phoneNumbers',
  'organizations',
  'biographies',
].join(',');


function gmailHeader(headers = [], name = '') {
  const target = String(name || '').toLowerCase();
  const match = (Array.isArray(headers) ? headers : []).find(item => String(item?.name || '').toLowerCase() === target);
  return normalizeOAuthText(match?.value);
}

function decodeGmailData(value = '') {
  if (!value) return '';
  try {
    return fromBase64Url(value).toString('utf8');
  } catch (_err) {
    return '';
  }
}

function stripHtml(value = '') {
  return String(value || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function gmailPayloadText(payload = {}) {
  const chunks = [];
  function visit(part) {
    if (!part || typeof part !== 'object') return;
    const mimeType = String(part.mimeType || '').toLowerCase();
    const data = part.body?.data;
    if (data && (mimeType === 'text/plain' || mimeType === 'text/html' || !mimeType)) {
      const decoded = decodeGmailData(data);
      if (decoded) chunks.push(mimeType === 'text/html' ? stripHtml(decoded) : decoded.trim());
    }
    (Array.isArray(part.parts) ? part.parts : []).forEach(visit);
  }
  visit(payload);
  return chunks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 8000);
}

function safeMailHeader(value = '', max = 300) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
}

function isEmailAddress(value = '') {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(value || '').trim());
}

function encodeMailSubject(value = '') {
  const clean = safeMailHeader(value, 240);
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function toBase64Url(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(value = '') {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 ? '='.repeat(4 - (normalized.length % 4)) : '';
  return Buffer.from(`${normalized}${padding}`, 'base64');
}

function randomBase64Url(bytes = 32) {
  return toBase64Url(crypto.randomBytes(bytes));
}

function sha256Base64Url(value = '') {
  return toBase64Url(crypto.createHash('sha256').update(String(value || '')).digest());
}

function parseJsonSafely(value, fallback = null) {
  try {
    return JSON.parse(value);
  } catch (_err) {
    return fallback;
  }
}

function parseJwtPayload(token = '') {
  const raw = String(token || '').trim();
  const segments = raw.split('.');
  if (segments.length < 2) {
    return {};
  }
  try {
    return parseJsonSafely(fromBase64Url(segments[1]).toString('utf8'), {}) || {};
  } catch (_err) {
    return {};
  }
}

async function verifyGoogleIdToken(token = '', config = process.env, fetchImpl = fetch) {
  const raw = normalizeOAuthText(token);
  const segments = raw.split('.');
  if (segments.length !== 3) return null;

  let header;
  let claims;
  try {
    header = parseJsonSafely(fromBase64Url(segments[0]).toString('utf8'), {}) || {};
    claims = parseJsonSafely(fromBase64Url(segments[1]).toString('utf8'), {}) || {};
  } catch (_error) {
    return null;
  }

  if (header.alg !== 'RS256' || !header.kid) return null;
  const expectedAudience = normalizeOAuthText(config?.GOOGLE_OAUTH_CLIENT_ID);
  const audiences = Array.isArray(claims.aud) ? claims.aud.map(String) : [String(claims.aud || '')];
  if (expectedAudience && !audiences.includes(expectedAudience)) return null;
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(String(claims.iss || ''))) return null;
  if (Number(claims.exp || 0) <= Math.floor(Date.now() / 1000)) return null;
  const emailVerified = claims.email_verified === true || String(claims.email_verified).toLowerCase() === 'true';
  const email = normalizeOAuthEmail(claims.email);
  if (!emailVerified || !email) return null;

  try {
    const response = await fetchImpl('https://www.googleapis.com/oauth2/v3/certs');
    const payload = await response.json().catch(() => ({}));
    const jwk = Array.isArray(payload.keys) ? payload.keys.find(key => key?.kid === header.kid) : null;
    if (!response.ok || !jwk) return null;
    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const verified = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${segments[0]}.${segments[1]}`),
      publicKey,
      fromBase64Url(segments[2]),
    );
    if (!verified) return null;
    return {
      email,
      displayName: normalizeOAuthText(claims.name),
      providerAccountId: normalizeOAuthText(claims.sub),
    };
  } catch (_error) {
    return null;
  }
}

function parseCookieHeader(header = '') {
  return String(header || '')
    .split(';')
    .reduce((acc, part) => {
      const separator = part.indexOf('=');
      if (separator === -1) return acc;
      const key = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      if (key) {
        acc[key] = value;
      }
      return acc;
    }, {});
}

function setCookie(res, name, value, options = {}) {
  const parts = [`${name}=${value}`];
  if (options.path) parts.push(`Path=${options.path}`);
  if (typeof options.maxAge === 'number') parts.push(`Max-Age=${Math.max(0, Math.round(options.maxAge))}`);
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.sameSite) parts.push(`SameSite=${options.sameSite}`);
  if (options.secure) parts.push('Secure');
  if (options.domain) parts.push(`Domain=${options.domain}`);
  const next = parts.join('; ');
  const current = res.headers?.['Set-Cookie'] || res.headers?.['set-cookie'];
  if (!current) {
    res.setHeader('Set-Cookie', next);
    return;
  }
  const values = Array.isArray(current) ? current.concat(next) : [current, next];
  res.setHeader('Set-Cookie', values);
}

function clearCookie(res, name, options = {}) {
  setCookie(res, name, '', {
    path: '/',
    maxAge: 0,
    httpOnly: true,
    sameSite: 'Lax',
    secure: true,
    domain: options.domain || '',
  });
}

function resolveSharedCookieDomain(hostname = '') {
  const normalized = normalizeOAuthText(hostname).toLowerCase();
  if (normalized === '3dvr.tech' || normalized.endsWith('.3dvr.tech')) return '.3dvr.tech';
  return '';
}

function requestHostname(req) {
  const raw = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').trim();
  return raw.split(':')[0].toLowerCase();
}

function getRequestOrigin(req) {
  const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '').trim().toLowerCase();
  const forwardedHost = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').trim();
  const hostname = forwardedHost.split(':')[0].toLowerCase();
  const is3dvrHost = hostname === '3dvr.tech' || hostname.endsWith('.3dvr.tech');
  const isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1';

  if (is3dvrHost) {
    return `https://${forwardedHost}`;
  }
  if (isLocalHost) {
    return `${forwardedProto || 'http'}://${forwardedHost}`;
  }
  return 'https://portal.3dvr.tech';
}

function sanitizeReturnOrigin(rawValue = '', requestOrigin = '') {
  const candidate = normalizeOAuthText(rawValue);
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    const hostname = parsed.hostname.toLowerCase();
    const is3dvr = parsed.protocol === 'https:' && (hostname === '3dvr.tech' || hostname.endsWith('.3dvr.tech'));
    const request = requestOrigin ? new URL(requestOrigin) : null;
    const isLocalRequest = request && ['localhost', '127.0.0.1'].includes(request.hostname);
    const isMatchingLocal = isLocalRequest && parsed.origin === request.origin;
    return is3dvr || isMatchingLocal ? parsed.origin : '';
  } catch (_err) {
    return '';
  }
}

function sanitizeReturnPath(rawValue = '') {
  const candidate = normalizeOAuthText(rawValue);
  if (!candidate) {
    return DEFAULT_RETURN_PATH;
  }
  if (candidate.startsWith('/') && !candidate.startsWith('//')) {
    return candidate;
  }
  try {
    const parsed = new URL(candidate);
    return parsed.pathname && parsed.pathname.startsWith('/')
      ? `${parsed.pathname}${parsed.search}${parsed.hash}`
      : DEFAULT_RETURN_PATH;
  } catch (_err) {
    return DEFAULT_RETURN_PATH;
  }
}

function normalizeScopeKey(value = '') {
  const normalized = normalizeOAuthText(value).toLowerCase();
  return normalized || 'identity';
}

function normalizeIntent(value = '') {
  const normalized = normalizeOAuthText(value).toLowerCase();
  return normalized || 'signin';
}

function normalizeAliasHint(value = '') {
  const normalized = normalizeOAuthEmail(value);
  return normalized || '';
}

function normalizeProvider(req) {
  const raw = Array.isArray(req?.query?.provider) ? req.query.provider[0] : req?.query?.provider;
  return normalizeOAuthText(raw).toLowerCase();
}

function readAction(req, body = {}) {
  const queryValue = Array.isArray(req?.query?.action) ? req.query.action[0] : req?.query?.action;
  const bodyValue = body && typeof body.action === 'string' ? body.action : '';
  return normalizeOAuthText(queryValue || bodyValue).toLowerCase();
}

async function readBody(req) {
  if (req?.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req?.body === 'string') {
    const asString = req.body;
    const contentType = String(req?.headers?.['content-type'] || '').toLowerCase();
    if (contentType.includes('application/json')) {
      return parseJsonSafely(asString, {}) || {};
    }
    if (contentType.includes('application/x-www-form-urlencoded')) {
      return Object.fromEntries(new URLSearchParams(asString));
    }
  }
  if (!req || typeof req.on !== 'function') {
    return {};
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  if (!chunks.length) {
    return {};
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  const contentType = String(req?.headers?.['content-type'] || '').toLowerCase();
  if (contentType.includes('application/json')) {
    return parseJsonSafely(raw, {}) || {};
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  return {};
}

function buildFlowCookieValue(flow = {}) {
  return toBase64Url(JSON.stringify(flow));
}

function parseFlowCookie(req) {
  const cookies = parseCookieHeader(req?.headers?.cookie || '');
  const raw = cookies[PORTAL_OAUTH_FLOW_COOKIE];
  if (!raw) {
    return null;
  }
  try {
    return parseJsonSafely(fromBase64Url(raw).toString('utf8'), null);
  } catch (_err) {
    return null;
  }
}

function buildCallbackResultPage(result = {}, returnPath = DEFAULT_RETURN_PATH, returnOrigin = '') {
  const safePath = sanitizeReturnPath(returnPath);
  const safeOrigin = sanitizeReturnOrigin(returnOrigin);
  const absoluteTarget = safeOrigin ? new URL(safePath, `${safeOrigin}/`).toString() : safePath;
  const payload = {
    ...result,
    returnTo: safePath,
    returnOrigin: safeOrigin,
    updatedAt: Date.now(),
  };
  const serialized = JSON.stringify(payload).replace(/</g, '\\u003c');
  const redirectTarget = JSON.stringify(absoluteTarget);
  const postMessageOrigin = JSON.stringify(safeOrigin);
  const isCli = normalizeIntent(payload.intent) === 'cli';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>3DVR OAuth</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: #08111f;
      color: #f8fbff;
      font-family: "Segoe UI", sans-serif;
    }
    .card {
      width: min(100%, ${isCli ? '720px' : '420px'});
      padding: 24px;
      border-radius: 20px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(9, 20, 38, 0.92);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
    }
    a {
      color: #9bd0ff;
    }
    textarea {
      box-sizing: border-box;
      width: 100%;
      min-height: 220px;
      margin: 12px 0;
      padding: 12px;
      border: 1px solid rgba(255, 255, 255, 0.18);
      border-radius: 12px;
      background: rgba(0, 0, 0, 0.28);
      color: #f8fbff;
      font: 0.85rem ui-monospace, "SFMono-Regular", Consolas, monospace;
    }
    code {
      color: #d7ecff;
    }
  </style>
</head>
<body>
  <div class="card">
    <h1 style="margin:0 0 12px;font-size:1.25rem;">${isCli ? '3DVR CLI OAuth Ready' : 'Returning to 3DVR Portal...'}</h1>
    ${isCli
      ? '<p style="margin:0 0 12px;line-height:1.6;">Copy this result, then run <code>3dvr auth import</code> in your terminal and paste it when prompted.</p><textarea id="oauth-result" readonly></textarea><p style="margin:0;"><a href=' + redirectTarget + '>Open portal</a></p>'
      : '<p style="margin:0 0 12px;line-height:1.6;">Your OAuth result is being stored in this browser and you will be redirected automatically.</p><p style="margin:0;"><a href=' + redirectTarget + '>Continue manually</a></p>'}
  </div>
  <script>
    const oauthResult = ${serialized};
    try {
      localStorage.setItem('portal.oauth.result', JSON.stringify(oauthResult));
      const textarea = document.getElementById('oauth-result');
      if (textarea) {
        textarea.value = JSON.stringify(oauthResult, null, 2);
        textarea.focus();
        textarea.select();
      }
    } catch (_err) {}
    if (${JSON.stringify(!isCli)}) {
      const returnOrigin = ${postMessageOrigin};
      let handedOff = false;
      if (returnOrigin && window.opener && !window.opener.closed) {
        try {
          window.opener.postMessage({ type: '3dvr-oauth-result', result: oauthResult }, returnOrigin);
          handedOff = true;
          window.close();
        } catch (_err) {}
      }
      if (!handedOff && returnOrigin && returnOrigin !== window.location.origin) {
        try { window.name = '3dvr-oauth-result:' + JSON.stringify(oauthResult); } catch (_err) {}
      }
      if (!handedOff) {
        window.location.replace(${redirectTarget});
      }
    }
  </script>
</body>
</html>`;
}

function jsonError(res, status, error, extra = {}) {
  return res.status(status).json({
    error,
    ...extra,
  });
}

function sendHtml(res, status, html) {
  res.status(status);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.end(html);
}

function createGoogleProvider(config = process.env) {
  return {
    label: 'Google',
    configured: Boolean(normalizeOAuthText(config.GOOGLE_OAUTH_CLIENT_ID) && normalizeOAuthText(config.GOOGLE_OAUTH_CLIENT_SECRET)),
    supports: {
      signin: true,
      contacts: true,
      calendar: true,
      mail: true,
      drive: true,
    },
    buildAuthorizationUrl({ state, verifier, scopeKey, redirectUri, aliasHint }) {
      const scopes = new Set(['openid', 'email', 'profile']);
      if (scopeKey === 'contacts' || scopeKey === 'contacts-calendar') {
        scopes.add('https://www.googleapis.com/auth/contacts.readonly');
      }
      if (scopeKey === 'calendar' || scopeKey === 'contacts-calendar' || scopeKey === 'calendar-gmail-send') {
        scopes.add('https://www.googleapis.com/auth/calendar.events');
      }
      if (scopeKey === 'mail' || scopeKey === 'gmail') {
        scopes.add('https://www.googleapis.com/auth/gmail.readonly');
        scopes.add('https://www.googleapis.com/auth/gmail.send');
      }
      if (scopeKey === 'gmail-send' || scopeKey === 'calendar-gmail-send') {
        scopes.add('https://www.googleapis.com/auth/gmail.send');
      }
      if (scopeKey === 'control' || scopeKey === 'google-control') {
        scopes.add('https://www.googleapis.com/auth/gmail.modify');
        scopes.add('https://www.googleapis.com/auth/gmail.settings.basic');
        scopes.add('https://www.googleapis.com/auth/calendar');
        scopes.add('https://www.googleapis.com/auth/contacts');
        scopes.add('https://www.googleapis.com/auth/drive');
      }
      const params = new URLSearchParams({
        client_id: config.GOOGLE_OAUTH_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        access_type: 'offline',
        include_granted_scopes: (scopeKey === 'gmail-send' || scopeKey === 'calendar-gmail-send') ? 'false' : 'true',
        code_challenge: sha256Base64Url(verifier),
        code_challenge_method: 'S256',
        state,
        scope: Array.from(scopes).join(' '),
      });
      if (aliasHint) {
        params.set('login_hint', aliasHint);
      }
      if (scopeKey !== 'identity') {
        params.set('prompt', 'consent select_account');
      } else {
        params.set('prompt', 'select_account');
      }
      return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    },
    async exchangeCode({ code, verifier, redirectUri, fetchImpl }) {
      const response = await fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: config.GOOGLE_OAUTH_CLIENT_ID,
          client_secret: config.GOOGLE_OAUTH_CLIENT_SECRET,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: verifier,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error_description || payload.error || 'Unable to exchange Google OAuth code.');
      }
      return payload;
    },
    async refreshAccessToken({ refreshToken, fetchImpl }) {
      const response = await fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.GOOGLE_OAUTH_CLIENT_ID,
          client_secret: config.GOOGLE_OAUTH_CLIENT_SECRET,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error_description || payload.error || 'Unable to refresh Google OAuth token.');
      }
      return payload;
    },
    async fetchIdentity(tokens, fetchImpl) {
      const response = await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
        },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error_description || payload.error || 'Unable to load Google identity.');
      }
      return {
        provider: 'google',
        providerAccountId: normalizeOAuthText(payload.sub),
        email: normalizeOAuthEmail(payload.email),
        emailVerified: Boolean(payload.email_verified),
        displayName: normalizeOAuthText(payload.name),
        givenName: normalizeOAuthText(payload.given_name),
        familyName: normalizeOAuthText(payload.family_name),
      };
    },
    async listContacts(accessToken, fetchImpl, { limit = 200 } = {}) {
      const params = new URLSearchParams({
        personFields: GOOGLE_CONTACTS_FIELDS,
        pageSize: String(Math.min(Math.max(Number(limit) || 1, 1), 500)),
      });
      const response = await fetchImpl(
        `https://people.googleapis.com/v1/people/me/connections?${params.toString()}`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        }
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error?.message || 'Unable to load Google contacts.');
      }
      return {
        contacts: (Array.isArray(payload.connections) ? payload.connections : []).map(person => {
          const email = Array.isArray(person.emailAddresses) && person.emailAddresses[0]
            ? normalizeOAuthEmail(person.emailAddresses[0].value)
            : '';
          const phone = Array.isArray(person.phoneNumbers) && person.phoneNumbers[0]
            ? normalizeOAuthText(person.phoneNumbers[0].value)
            : '';
          const organization = Array.isArray(person.organizations) && person.organizations[0]
            ? person.organizations[0]
            : {};
          const notes = Array.isArray(person.biographies) && person.biographies[0]
            ? normalizeOAuthText(person.biographies[0].value)
            : '';
          return {
            id: normalizeOAuthText(person.resourceName || person.etag || email || phone),
            name: Array.isArray(person.names) && person.names[0]
              ? normalizeOAuthText(person.names[0].displayName)
              : '',
            email,
            phone,
            company: normalizeOAuthText(organization.name),
            role: normalizeOAuthText(organization.title),
            notes,
            tags: 'source/google-oauth',
            source: 'Google OAuth',
          };
        }),
        nextPageToken: normalizeOAuthText(payload.nextPageToken),
      };
    },

    async listMail(accessToken, fetchImpl, { query = '', limit = 20 } = {}) {
      const params = new URLSearchParams({
        maxResults: String(Math.min(Math.max(Number(limit) || 1, 1), 25)),
      });
      const normalizedQuery = normalizeOAuthText(query);
      if (normalizedQuery) params.set('q', normalizedQuery.slice(0, 1000));
      const listResponse = await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const listPayload = await listResponse.json().catch(() => ({}));
      if (!listResponse.ok) {
        throw new Error(listPayload.error?.message || 'Unable to search Gmail.');
      }
      const summaries = Array.isArray(listPayload.messages) ? listPayload.messages.slice(0, 25) : [];
      const messages = await Promise.all(summaries.map(async summary => {
        const response = await fetchImpl(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(summary.id)}?format=full`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        const item = await response.json().catch(() => ({}));
        if (!response.ok) return null;
        const headers = item.payload?.headers || [];
        return {
          id: normalizeOAuthText(item.id),
          threadId: normalizeOAuthText(item.threadId),
          internalDate: normalizeOAuthText(item.internalDate),
          from: gmailHeader(headers, 'From'),
          to: gmailHeader(headers, 'To'),
          subject: gmailHeader(headers, 'Subject'),
          date: gmailHeader(headers, 'Date'),
          messageId: gmailHeader(headers, 'Message-ID'),
          references: gmailHeader(headers, 'References'),
          snippet: normalizeOAuthText(item.snippet).slice(0, 1000),
          text: gmailPayloadText(item.payload),
        };
      }));
      return { messages: messages.filter(Boolean), nextPageToken: normalizeOAuthText(listPayload.nextPageToken) };
    },
    async sendMail(accessToken, fetchImpl, { to, subject, text, threadId = '', inReplyTo = '', references = '', attachment = null } = {}) {
      const recipient = normalizeOAuthEmail(to);
      if (!isEmailAddress(recipient)) throw new Error('A valid recipient email is required.');
      const cleanSubject = safeMailHeader(subject || '(no subject)', 240);
      const cleanReplyId = safeMailHeader(inReplyTo, 300);
      const cleanReferences = safeMailHeader(references, 600);
      const messageText = String(text || '').slice(0, 20000);
      const attachmentContent = attachment && typeof attachment === 'object' ? String(attachment.content || '').slice(0, 60000) : '';
      const attachmentFilename = safeMailHeader(attachment?.filename || 'resume.txt', 120).replace(/[^A-Za-z0-9._ -]/g, '_') || 'resume.txt';
      const attachmentType = safeMailHeader(attachment?.contentType || 'text/plain; charset=UTF-8', 120);
      const lines = [
        `To: ${recipient}`,
        `Subject: ${encodeMailSubject(cleanSubject)}`,
        'MIME-Version: 1.0',
      ];
      if (cleanReplyId) lines.push(`In-Reply-To: ${cleanReplyId}`);
      if (cleanReferences) lines.push(`References: ${cleanReferences}`);
      if (attachmentContent) {
        const boundary = `3dvr_${randomBase64Url(12)}`;
        lines.push(
          `Content-Type: multipart/mixed; boundary="${boundary}"`,
          '',
          `--${boundary}`,
          'Content-Type: text/plain; charset=UTF-8',
          'Content-Transfer-Encoding: 8bit',
          '',
          messageText,
          `--${boundary}`,
          `Content-Type: ${attachmentType}; name="${attachmentFilename}"`,
          `Content-Disposition: attachment; filename="${attachmentFilename}"`,
          'Content-Transfer-Encoding: base64',
          '',
          Buffer.from(attachmentContent, 'utf8').toString('base64'),
          `--${boundary}--`,
        );
      } else {
        lines.push('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 8bit', '', messageText);
      }
      const body = { raw: toBase64Url(lines.join('\r\n')) };
      const normalizedThreadId = normalizeOAuthText(threadId);
      if (normalizedThreadId) body.threadId = normalizedThreadId;
      const response = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(payload.error?.message || 'Unable to send Gmail message.');
        error.statusCode = response.status;
        error.providerCode = normalizeOAuthText(payload.error?.status || payload.error?.code);
        throw error;
      }
      return {
        ok: true,
        id: normalizeOAuthText(payload.id),
        threadId: normalizeOAuthText(payload.threadId || normalizedThreadId),
      };
    },
  };
}

function createMicrosoftProvider(config = process.env) {
  const tenant = normalizeOAuthText(config.MICROSOFT_OAUTH_TENANT || 'common') || 'common';
  const base = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;
  return {
    label: 'Microsoft',
    configured: Boolean(normalizeOAuthText(config.MICROSOFT_OAUTH_CLIENT_ID) && normalizeOAuthText(config.MICROSOFT_OAUTH_CLIENT_SECRET)),
    supports: {
      signin: true,
      contacts: true,
      calendar: true,
      mail: true,
    },
    buildAuthorizationUrl({ state, verifier, scopeKey, redirectUri }) {
      const scopes = new Set(['openid', 'profile', 'email', 'offline_access', 'User.Read']);
      if (scopeKey === 'contacts' || scopeKey === 'contacts-calendar') {
        scopes.add('Contacts.Read');
      }
      if (scopeKey === 'calendar' || scopeKey === 'contacts-calendar' || scopeKey === 'calendar-gmail-send') {
        scopes.add('Calendars.ReadWrite');
      }
      if (scopeKey === 'mail' || scopeKey === 'outlook') {
        scopes.add('Mail.ReadWrite');
        scopes.add('Mail.Send');
      }
      const params = new URLSearchParams({
        client_id: config.MICROSOFT_OAUTH_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        response_mode: 'query',
        code_challenge: sha256Base64Url(verifier),
        code_challenge_method: 'S256',
        prompt: 'select_account',
        state,
        scope: Array.from(scopes).join(' '),
      });
      return `${base}/authorize?${params.toString()}`;
    },
    async exchangeCode({ code, verifier, redirectUri, fetchImpl }) {
      const response = await fetchImpl(`${base}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.MICROSOFT_OAUTH_CLIENT_ID,
          client_secret: config.MICROSOFT_OAUTH_CLIENT_SECRET,
          code,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: verifier,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error_description || payload.error || 'Unable to exchange Microsoft OAuth code.');
      }
      return payload;
    },
    async refreshAccessToken({ refreshToken, fetchImpl }) {
      const response = await fetchImpl(`${base}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.MICROSOFT_OAUTH_CLIENT_ID,
          client_secret: config.MICROSOFT_OAUTH_CLIENT_SECRET,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error_description || payload.error?.message || payload.error || 'Unable to refresh Microsoft OAuth token.');
      }
      return payload;
    },
    async fetchIdentity(tokens, fetchImpl) {
      const response = await fetchImpl('https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName', {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
        },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error?.message || 'Unable to load Microsoft identity.');
      }
      return {
        provider: 'microsoft',
        providerAccountId: normalizeOAuthText(payload.id),
        email: normalizeOAuthEmail(payload.mail || payload.userPrincipalName),
        emailVerified: true,
        displayName: normalizeOAuthText(payload.displayName),
        givenName: '',
        familyName: '',
      };
    },
    async listContacts(accessToken, fetchImpl, { limit = 200 } = {}) {
      const params = new URLSearchParams({
        $top: String(Math.min(Math.max(Number(limit) || 1, 1), 500)),
        $select: 'id,displayName,givenName,surname,emailAddresses,businessPhones,mobilePhone,companyName,jobTitle,categories',
      });
      const response = await fetchImpl(`https://graph.microsoft.com/v1.0/me/contacts?${params.toString()}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error?.message || 'Unable to load Microsoft contacts.');
      }
      return {
        contacts: (Array.isArray(payload.value) ? payload.value : []).map(person => ({
          id: normalizeOAuthText(person.id),
          name: normalizeOAuthText(person.displayName || [person.givenName, person.surname].filter(Boolean).join(' ')),
          email: Array.isArray(person.emailAddresses) && person.emailAddresses[0]
            ? normalizeOAuthEmail(person.emailAddresses[0].address)
            : '',
          phone: normalizeOAuthText(person.mobilePhone || (Array.isArray(person.businessPhones) ? person.businessPhones[0] : '')),
          company: normalizeOAuthText(person.companyName),
          role: normalizeOAuthText(person.jobTitle),
          notes: '',
          tags: normalizeOAuthText(Array.isArray(person.categories) ? person.categories.join(', ') : '') || 'source/microsoft-oauth',
          source: 'Microsoft OAuth',
        })),
        nextPageToken: normalizeOAuthText(payload['@odata.nextLink']),
      };
    },
  };
}

function createAppleClientSecret(config = process.env) {
  const teamId = normalizeOAuthText(config.APPLE_OAUTH_TEAM_ID);
  const clientId = normalizeOAuthText(config.APPLE_OAUTH_CLIENT_ID);
  const keyId = normalizeOAuthText(config.APPLE_OAUTH_KEY_ID);
  const privateKey = String(config.APPLE_OAUTH_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  if (!(teamId && clientId && keyId && privateKey)) {
    throw new Error('Apple OAuth is not fully configured.');
  }

  const issuedAt = Math.floor(Date.now() / 1000);
  const header = toBase64Url(JSON.stringify({
    alg: 'ES256',
    kid: keyId,
    typ: 'JWT',
  }));
  const payload = toBase64Url(JSON.stringify({
    iss: teamId,
    iat: issuedAt,
    exp: issuedAt + 300,
    aud: 'https://appleid.apple.com',
    sub: clientId,
  }));
  const message = `${header}.${payload}`;
  const signature = crypto.sign('sha256', Buffer.from(message), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${message}.${toBase64Url(signature)}`;
}

function createAppleProvider(config = process.env) {
  return {
    label: 'Apple',
    configured: Boolean(
      normalizeOAuthText(config.APPLE_OAUTH_CLIENT_ID)
      && normalizeOAuthText(config.APPLE_OAUTH_TEAM_ID)
      && normalizeOAuthText(config.APPLE_OAUTH_KEY_ID)
      && normalizeOAuthText(String(config.APPLE_OAUTH_PRIVATE_KEY || '').replace(/\\n/g, '\n'))
    ),
    supports: {
      signin: true,
      contacts: false,
      calendar: false,
      mail: false,
    },
    buildAuthorizationUrl({ state, nonce, redirectUri }) {
      const params = new URLSearchParams({
        client_id: config.APPLE_OAUTH_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code id_token',
        response_mode: 'form_post',
        scope: 'name email',
        state,
        nonce,
      });
      return `https://appleid.apple.com/auth/authorize?${params.toString()}`;
    },
    async exchangeCode({ code, redirectUri, fetchImpl }) {
      const clientSecret = createAppleClientSecret(config);
      const response = await fetchImpl('https://appleid.apple.com/auth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.APPLE_OAUTH_CLIENT_ID,
          client_secret: clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error_description || payload.error || 'Unable to exchange Apple authorization code.');
      }
      return payload;
    },
    async fetchIdentity(tokens, _fetchImpl, { callbackBody = {} } = {}) {
      const claims = parseJwtPayload(tokens.id_token || '');
      const postedUser = parseJsonSafely(callbackBody.user || '{}', {}) || {};
      const postedName = postedUser && typeof postedUser.name === 'object'
        ? [postedUser.name.firstName, postedUser.name.lastName].filter(Boolean).join(' ')
        : '';
      return {
        provider: 'apple',
        providerAccountId: normalizeOAuthText(claims.sub),
        email: normalizeOAuthEmail(claims.email || postedUser.email),
        emailVerified: String(claims.email_verified || '').toLowerCase() === 'true' || claims.email_verified === true,
        displayName: normalizeOAuthText(postedName),
        givenName: normalizeOAuthText(postedUser?.name?.firstName),
        familyName: normalizeOAuthText(postedUser?.name?.lastName),
      };
    },
    async listContacts() {
      throw new Error('Apple OAuth does not provide direct contacts import in this portal yet.');
    },
  };
}

function createProviders(config = process.env) {
  return {
    google: createGoogleProvider(config),
    microsoft: createMicrosoftProvider(config),
    apple: createAppleProvider(config),
  };
}

function buildPublicProviderConfig(providerName, provider) {
  return {
    provider: providerName,
    label: provider.label,
    configured: provider.configured,
    supports: { ...provider.supports },
  };
}

function isScopeSupported(provider, scopeKey = 'identity') {
  const normalized = normalizeScopeKey(scopeKey);
  if (normalized === 'identity') return Boolean(provider.supports.signin);
  if (normalized === 'contacts') return Boolean(provider.supports.contacts);
  if (normalized === 'calendar') return Boolean(provider.supports.calendar);
  if (normalized === 'contacts-calendar') return Boolean(provider.supports.contacts && provider.supports.calendar);
  if (normalized === 'gmail-send') return Boolean(provider.supports.mail);
  if (normalized === 'calendar-gmail-send') return Boolean(provider.supports.calendar && provider.supports.mail);
  if (normalized === 'control' || normalized === 'google-control') {
    return Boolean(provider.supports.contacts && provider.supports.calendar && provider.supports.mail && provider.supports.drive);
  }
  if (normalized === 'mail' || normalized === 'gmail' || normalized === 'outlook') return Boolean(provider.supports.mail);
  return false;
}

function buildConnectionRecord(providerName, tokens = {}, identity = {}, scopeKey = 'identity') {
  const accessToken = normalizeOAuthText(tokens.access_token);
  if (!accessToken) {
    return null;
  }
  const expiresIn = Math.max(0, Number(tokens.expires_in) || 0);
  return {
    provider: providerName,
    accessToken,
    refreshToken: normalizeOAuthText(tokens.refresh_token),
    idToken: normalizeOAuthText(tokens.id_token),
    scope: normalizeOAuthText(tokens.scope),
    scopeKey: normalizeScopeKey(scopeKey),
    expiresAt: expiresIn ? Date.now() + (expiresIn * 1000) : 0,
    linkedAt: Date.now(),
    email: normalizeOAuthEmail(identity.email),
    displayName: normalizeOAuthText(identity.displayName),
    source: 'oauth',
  };
}

async function handleConfig(req, res, providerName, provider) {
  return res.status(200).json(buildPublicProviderConfig(providerName, provider));
}

async function handleMailDiagnostics(res, providerName, config) {
  if (providerName !== 'google') {
    return jsonError(res, 400, 'Mail diagnostics are only available for Google.');
  }
  const user = normalizeOAuthEmail(config?.GMAIL_USER);
  const pass = normalizeOAuthText(config?.GMAIL_APP_PASSWORD);
  if (!user || !pass) {
    return res.status(200).json({
      ok: false,
      smtpConfigured: false,
      smtpVerified: false,
      reason: 'gmail_smtp_not_configured',
    });
  }
  const transport = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass },
  });
  try {
    await transport.verify();
    if (typeof transport.close === 'function') transport.close();
    return res.status(200).json({
      ok: true,
      smtpConfigured: true,
      smtpVerified: true,
    });
  } catch (error) {
    if (typeof transport.close === 'function') transport.close();
    return res.status(200).json({
      ok: false,
      smtpConfigured: true,
      smtpVerified: false,
      reason: normalizeOAuthText(error?.code || error?.responseCode || 'smtp_verify_failed'),
    });
  }
}


// Server-side Gmail deposit (2026-12-22): when intent=server-deposit and the
// consented Google identity exactly matches a known server account, store the
// refresh-token payload in OpenBao through the secrets broker and strip all
// tokens from the browser result page. Fail closed: no token reaches browser.
const SERVER_DEPOSIT_ACCOUNTS = {
  'tmsteph1290@gmail.com': { alias: 'google.oauth.tmsteph', key: 'GOOGLE_OAUTH_TMSTEPH' },
  '3dvrtech@gmail.com': { alias: 'google.oauth.3dvr', key: 'GOOGLE_OAUTH_3DVR' },
};

function brokerStore(config, payload) {
  return new Promise((resolve, reject) => {
    const socketPath = normalizeOAuthText(config?.THREEDVR_SECRETS_BROKER_SOCKET) || '/run/3dvr-secrets-broker/broker.sock';
    const tokenFile = normalizeOAuthText(config?.THREEDVR_SECRETS_BROKER_TOKEN_FILE) || '/etc/3dvr/secrets-broker/portal.token';
    let token = '';
    try { token = fs.readFileSync(tokenFile, 'utf8').trim(); } catch {}
    if (!token) return reject(new Error('broker credential unavailable'));
    const body = JSON.stringify(payload);
    const req = http.request({
      socketPath, path: '/v1/store', method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        if (res.statusCode >= 200 && res.statusCode < 300 && parsed.ok) resolve(parsed);
        else reject(new Error(`broker store denied (${normalizeOAuthText(parsed.reason) || res.statusCode})`));
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error('broker store timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

export async function depositServerGoogleConnection(connection, identity, config = process.env, storeImpl = brokerStore) {
  const email = normalizeOAuthEmail(identity?.email || connection?.email);
  const target = SERVER_DEPOSIT_ACCOUNTS[email];
  if (!target) throw new Error('consented account is not a server Gmail account');
  if (!normalizeOAuthText(connection?.refreshToken)) throw new Error('Google did not return a refresh token; revoke prior access and retry');
  const value = JSON.stringify({
    provider: 'google',
    alias: email,
    email,
    displayName: normalizeOAuthText(identity?.displayName || connection?.displayName),
    refreshToken: connection.refreshToken,
    scope: normalizeOAuthText(connection.scope),
    scopeKey: normalizeOAuthText(connection.scopeKey) || 'control',
    linkedAt: Date.now(),
  });
  await storeImpl(config, {
    secret: target.alias,
    capability: 'secret.write',
    scope: 'secrets:3dvr-agent',
    purpose: 'gmail-server-oauth-deposit',
    key: target.key,
    value,
  });
  return { alias: target.alias, email };
}

async function handleStart(req, res, providerName, provider) {
  const returnPath = sanitizeReturnPath(Array.isArray(req?.query?.returnTo) ? req.query.returnTo[0] : req?.query?.returnTo);
  const intent = normalizeIntent(Array.isArray(req?.query?.intent) ? req.query.intent[0] : req?.query?.intent);
  const scopeKey = normalizeScopeKey(Array.isArray(req?.query?.scopeKey) ? req.query.scopeKey[0] : req?.query?.scopeKey);
  const aliasHint = normalizeAliasHint(Array.isArray(req?.query?.aliasHint) ? req.query.aliasHint[0] : req?.query?.aliasHint);
  const origin = getRequestOrigin(req);
  const returnOrigin = sanitizeReturnOrigin(
    Array.isArray(req?.query?.returnOrigin) ? req.query.returnOrigin[0] : req?.query?.returnOrigin,
    origin,
  );
  const redirectUri = `${origin}/api/oauth/${encodeURIComponent(providerName)}`;

  if (!provider.configured) {
    const html = buildCallbackResultPage({
      ok: false,
      provider: providerName,
      intent,
      scopeKey,
      error: `${provider.label} OAuth is not configured on this deployment yet.`,
    }, returnPath, returnOrigin);
    return sendHtml(res, 200, html);
  }

  if (!isScopeSupported(provider, scopeKey)) {
    const html = buildCallbackResultPage({
      ok: false,
      provider: providerName,
      intent,
      scopeKey,
      error: `${provider.label} OAuth is currently limited to account verification in this portal.`,
    }, returnPath, returnOrigin);
    return sendHtml(res, 200, html);
  }

  const state = randomBase64Url(24);
  const verifier = randomBase64Url(48);
  const nonce = randomBase64Url(24);
  const flow = {
    provider: providerName,
    state,
    verifier,
    nonce,
    intent,
    scopeKey,
    aliasHint,
    returnPath,
    returnOrigin,
    createdAt: Date.now(),
  };
  setCookie(res, PORTAL_OAUTH_FLOW_COOKIE, buildFlowCookieValue(flow), {
    path: '/',
    maxAge: FLOW_MAX_AGE_SECONDS,
    httpOnly: true,
    sameSite: 'Lax',
    secure: true,
    domain: resolveSharedCookieDomain(requestHostname(req)),
  });

  const url = provider.buildAuthorizationUrl({
    state,
    verifier,
    nonce,
    scopeKey,
    redirectUri,
    aliasHint,
  });
  res.statusCode = 302;
  res.setHeader('Location', url);
  return res.end();
}

async function handleCallback(req, res, providerName, provider, body, fetchImpl, config = process.env) {
  const flow = parseFlowCookie(req);
  clearCookie(res, PORTAL_OAUTH_FLOW_COOKIE);
  const sharedCookieDomain = resolveSharedCookieDomain(requestHostname(req));
  if (sharedCookieDomain) clearCookie(res, PORTAL_OAUTH_FLOW_COOKIE, { domain: sharedCookieDomain });

  const query = req?.query && typeof req.query === 'object' ? req.query : {};
  const state = normalizeOAuthText(body.state || query.state);
  const code = normalizeOAuthText(body.code || query.code);
  const error = normalizeOAuthText(body.error || query.error);
  const returnPath = sanitizeReturnPath(flow?.returnPath);
  const returnOrigin = sanitizeReturnOrigin(flow?.returnOrigin);
  const intent = normalizeIntent(flow?.intent);
  const scopeKey = normalizeScopeKey(flow?.scopeKey);

  if (!flow || flow.provider !== providerName) {
    const html = buildCallbackResultPage({
      ok: false,
      provider: providerName,
      intent,
      scopeKey,
      error: 'OAuth session expired. Start the connection again.',
    }, returnPath, returnOrigin);
    return sendHtml(res, 200, html);
  }

  if (!state || state !== flow.state) {
    const html = buildCallbackResultPage({
      ok: false,
      provider: providerName,
      intent,
      scopeKey,
      error: 'OAuth state did not match the session in this browser.',
    }, returnPath, returnOrigin);
    return sendHtml(res, 200, html);
  }

  if (error) {
    const html = buildCallbackResultPage({
      ok: false,
      provider: providerName,
      intent,
      scopeKey,
      error: `${provider.label} returned: ${error}`,
    }, returnPath, returnOrigin);
    return sendHtml(res, 200, html);
  }

  if (!code) {
    const html = buildCallbackResultPage({
      ok: false,
      provider: providerName,
      intent,
      scopeKey,
      error: `Missing ${provider.label} authorization code.`,
    }, returnPath, returnOrigin);
    return sendHtml(res, 200, html);
  }

  try {
    const redirectUri = `${getRequestOrigin(req)}/api/oauth/${encodeURIComponent(providerName)}`;
    const tokens = await provider.exchangeCode({
      code,
      verifier: flow.verifier,
      redirectUri,
      fetchImpl,
    });
    const identity = await provider.fetchIdentity(tokens, fetchImpl, {
      callbackBody: body,
    });
    const connection = buildConnectionRecord(providerName, tokens, identity, scopeKey);
    const alias = normalizeOAuthEmail(identity.email) || flow.aliasHint || buildOAuthFallbackAlias(providerName, identity.providerAccountId);
    let deposited = null;
    if (intent === 'server-deposit') {
      if (providerName !== 'google') throw new Error('server deposit is Google only');
      if (flow.aliasHint && normalizeOAuthEmail(identity.email) !== flow.aliasHint) {
        throw new Error('consented account does not match the requested account');
      }
      deposited = await depositServerGoogleConnection(connection, identity, config);
    }
    const browserConnection = deposited
      ? { ...connection, accessToken: '', refreshToken: '', idToken: '', deposited: true, depositAlias: deposited.alias }
      : connection;

    const html = buildCallbackResultPage({
      ok: true,
      provider: providerName,
      intent,
      scopeKey,
      aliasHint: flow.aliasHint,
      identity: {
        ...identity,
        alias,
      },
      connection: browserConnection,
    }, returnPath, returnOrigin);
    return sendHtml(res, 200, html);
  } catch (err) {
    const html = buildCallbackResultPage({
      ok: false,
      provider: providerName,
      intent,
      scopeKey,
      error: err?.message || `Unable to finish ${provider.label} OAuth.`,
    }, returnPath, returnOrigin);
    return sendHtml(res, 200, html);
  }
}

async function handleRefreshToken(res, providerName, provider, body, fetchImpl) {
  if (!provider.configured) {
    return jsonError(res, 503, `${provider.label} OAuth is not configured on this deployment yet.`);
  }
  if (typeof provider.refreshAccessToken !== 'function') {
    return jsonError(res, 400, `${provider.label} OAuth cannot refresh tokens in this portal yet.`);
  }

  const refreshToken = normalizeOAuthText(body.refreshToken || body.refresh_token);
  const scopeKey = normalizeScopeKey(body.scopeKey || body.scope_key || 'identity');
  if (!refreshToken) {
    return jsonError(res, 400, 'Refresh token is required.');
  }
  if (!isScopeSupported(provider, scopeKey)) {
    return jsonError(res, 400, `${provider.label} OAuth does not support ${scopeKey} scope in this portal yet.`);
  }

  try {
    const tokens = await provider.refreshAccessToken({ refreshToken, fetchImpl });
    const accessToken = normalizeOAuthText(tokens.access_token);
    if (!accessToken) {
      return jsonError(res, 502, `${provider.label} did not return an access token.`);
    }
    const expiresIn = Math.max(0, Number(tokens.expires_in) || 0);
    return res.status(200).json({
      ok: true,
      provider: providerName,
      accessToken,
      refreshToken: normalizeOAuthText(tokens.refresh_token) || refreshToken,
      idToken: normalizeOAuthText(tokens.id_token),
      scope: normalizeOAuthText(tokens.scope),
      scopeKey,
      expiresAt: expiresIn ? Date.now() + (expiresIn * 1000) : 0,
      refreshedAt: Date.now(),
      source: 'oauth-refresh',
    });
  } catch (err) {
    return jsonError(res, 502, err?.message || `Unable to refresh ${provider.label} OAuth token.`);
  }
}

async function handleListContacts(res, providerName, provider, body, fetchImpl) {
  if (!provider.supports.contacts) {
    return jsonError(res, 400, `${provider.label} does not expose contacts import in this portal yet.`);
  }

  const accessToken = normalizeOAuthText(body.accessToken);
  if (!accessToken) {
    return jsonError(res, 400, 'Access token is required.');
  }

  try {
    const payload = await provider.listContacts(accessToken, fetchImpl, {
      limit: body.limit,
      pageToken: body.pageToken,
    });
    return res.status(200).json(payload);
  } catch (err) {
    return jsonError(res, 500, err?.message || `Unable to load ${provider.label} contacts.`);
  }
}


async function handleListMail(res, providerName, provider, body, fetchImpl) {
  if (!provider.supports.mail || typeof provider.listMail !== 'function') {
    return jsonError(res, 400, `${provider.label} mail reading is not available in this portal yet.`);
  }
  const accessToken = normalizeOAuthText(body.accessToken);
  if (!accessToken) return jsonError(res, 400, 'Access token is required.');
  try {
    const payload = await provider.listMail(accessToken, fetchImpl, {
      query: body.query,
      limit: body.limit,
    });
    return res.status(200).json(payload);
  } catch (err) {
    return jsonError(res, 502, err?.message || `Unable to read ${provider.label} mail.`);
  }
}

async function tryConfiguredGmailFallback({
  providerName,
  provider,
  accessToken,
  body,
  config,
  fetchImpl,
  mailTransport,
} = {}) {
  if (providerName !== 'google') return null;
  const user = normalizeOAuthEmail(config?.GMAIL_USER);
  const pass = normalizeOAuthText(config?.GMAIL_APP_PASSWORD);
  if (!user || !pass) return null;

  // Only the Google account that owns the configured SMTP mailbox may use this
  // fallback. A random Portal user with a valid Google token must never become
  // an unauthenticated relay client.
  let identity = null;
  const idToken = normalizeOAuthText(body?.idToken);
  if (idToken) {
    identity = await verifyGoogleIdToken(idToken, config, fetchImpl);
  }
  if (!identity?.email && idToken) {
    try {
      const response = await fetchImpl(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
      );
      const payload = await response.json().catch(() => ({}));
      const audience = normalizeOAuthText(payload.aud);
      const expectedAudience = normalizeOAuthText(config?.GOOGLE_OAUTH_CLIENT_ID);
      const verified = payload.email_verified === true || String(payload.email_verified).toLowerCase() === 'true';
      if (response.ok && verified && (!expectedAudience || audience === expectedAudience)) {
        identity = {
          email: normalizeOAuthEmail(payload.email),
          displayName: normalizeOAuthText(payload.name),
        };
      }
    } catch (_error) {}
  }
  if (!identity?.email) {
    try {
      identity = await provider.fetchIdentity({ access_token: accessToken }, fetchImpl);
    } catch (_error) {}
  }
  if (!identity?.email) {
    try {
      const response = await fetchImpl(
        `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
      );
      const payload = await response.json().catch(() => ({}));
      if (response.ok) {
        identity = {
          email: normalizeOAuthEmail(payload.email),
          displayName: normalizeOAuthText(payload.name),
        };
      }
    } catch (_error) {}
  }
  const identityEmail = normalizeOAuthEmail(identity?.email || body?.senderEmail);
  const allowedFallbackEmails = new Set([
    user,
    normalizeOAuthEmail(config?.THREEDVR_CAMPAIGNS_OWNER_EMAIL),
    'tmsteph1290@gmail.com',
  ].filter(Boolean));
  if (!identity?.email || !allowedFallbackEmails.has(identityEmail)) return null;

  const recipient = normalizeOAuthEmail(body?.to);
  if (!isEmailAddress(recipient)) throw new Error('A valid recipient email is required.');
  const subject = safeMailHeader(body?.subject || '(no subject)', 240);
  const text = String(body?.text || '').slice(0, 20000);
  const transport = mailTransport || nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass },
  });
  const info = await transport.sendMail({
    from: `"${safeMailHeader(identity?.displayName || '3DVR', 120)}" <${user}>`,
    to: recipient,
    subject,
    text,
    inReplyTo: safeMailHeader(body?.inReplyTo, 300) || undefined,
    references: safeMailHeader(body?.references, 600) || undefined,
  });
  return {
    ok: true,
    id: normalizeOAuthText(info?.messageId) || 'smtp-fallback',
    threadId: normalizeOAuthText(body?.threadId),
    transport: 'gmail-smtp-fallback',
    senderEmail: user,
    connectedEmail: identityEmail,
    sentFolderAccount: user,
  };
}

async function handleSendMail(res, providerName, provider, body, fetchImpl, config, mailTransport) {
  if (!provider.supports.mail || typeof provider.sendMail !== 'function') {
    return jsonError(res, 400, `${provider.label} mail sending is not available in this portal yet.`);
  }
  const accessToken = normalizeOAuthText(body.accessToken);
  if (!accessToken) return jsonError(res, 400, 'Access token is required.');

  // Prefer the connected account's Gmail API. Only use the configured SMTP
  // mailbox when Google rejects the API request (for example, while the Gmail
  // API is disabled for the OAuth project). This keeps the sender identity and
  // Gmail Sent folder aligned whenever the API is available.

  try {
    const payload = await provider.sendMail(accessToken, fetchImpl, {
      to: body.to,
      subject: body.subject,
      text: body.text,
      threadId: body.threadId,
      inReplyTo: body.inReplyTo,
      references: body.references,
      attachment: body.attachment,
    });
    return res.status(200).json(payload);
  } catch (err) {
    const status = Number(err?.statusCode);
    if (status === 403 && body.allowSmtpFallback !== false) {
      try {
        const fallback = await tryConfiguredGmailFallback({
          providerName,
          provider,
          accessToken,
          body,
          config,
          fetchImpl,
          mailTransport,
        });
        if (fallback) return res.status(200).json(fallback);
      } catch (fallbackError) {
        return jsonError(res, 502, fallbackError?.message || 'Unable to use configured Gmail fallback.');
      }
    }
    return jsonError(
      res,
      status >= 400 && status < 600 ? status : 502,
      err?.message || `Unable to send ${provider.label} mail.`
    );
  }
}

export function createOAuthProviderHandler({ config = process.env, fetchImpl = fetch, mailTransport = null } = {}) {
  const providers = createProviders(config);

  return async function handler(req, res) {
    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    const providerName = normalizeProvider(req);
    const provider = providers[providerName];
    if (!provider) {
      return jsonError(res, 404, 'Unknown OAuth provider.');
    }

    const body = await readBody(req);
    const action = readAction(req, body);
    const isCallbackAttempt = Boolean(
      normalizeOAuthText(body.code || body.error)
      || normalizeOAuthText(req?.query?.code || req?.query?.error)
    );

    if (req.method === 'GET' && action === 'config') {
      return handleConfig(req, res, providerName, provider);
    }

    if (req.method === 'GET' && action === 'maildiagnostics') {
      return handleMailDiagnostics(res, providerName, config);
    }

    if (req.method === 'GET' && action === 'start') {
      return handleStart(req, res, providerName, provider);
    }

    if ((req.method === 'GET' || req.method === 'POST') && isCallbackAttempt) {
      return handleCallback(req, res, providerName, provider, body, fetchImpl, config);
    }

    if (req.method === 'POST' && action === 'refresh') {
      return handleRefreshToken(res, providerName, provider, body, fetchImpl);
    }

    if (req.method === 'POST' && action === 'listcontacts') {
      return handleListContacts(res, providerName, provider, body, fetchImpl);
    }

    if (req.method === 'POST' && action === 'listmail') {
      return handleListMail(res, providerName, provider, body, fetchImpl);
    }

    if (req.method === 'POST' && action === 'sendmail') {
      return handleSendMail(res, providerName, provider, body, fetchImpl, config, mailTransport);
    }

    return jsonError(res, 405, 'Method Not Allowed.');
  };
}
