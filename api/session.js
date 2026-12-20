import { verifySignedSeaPayload, resolveSeaAuthMaxAgeMs } from '../src/auth/sea.js';
import { chooseDeviceProfile, normalizeDeviceHints } from '../src/device/profile.js';
import { createCompanionCommandHandler } from '../src/device/companion-command-proxy.js';
import { buildTurnCredentialPayload } from '../src/webrtc/turn-credentials.js';
import { createWorkboardGithubHandler } from '../src/workboard/github-feed.js';
import { createAvFreelanceKitHandler } from '../src/av-freelance-kit.js';
import { createCrmCheckHandler } from '../src/crm-check-handler.js';
import { createKbNotesHandler } from '../kb-notes-handler.js';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function resolveSharedCookieDomain(hostname = '') {
  const normalized = normalizeText(hostname).toLowerCase();
  if (!normalized) return '';
  if (normalized === '3dvr.tech' || normalized.endsWith('.3dvr.tech')) return '.3dvr.tech';
  return '';
}

function parseCookieHeader(headerValue = '') {
  return String(headerValue || '').split(';').reduce((acc, entry) => {
    const separator = entry.indexOf('=');
    if (separator === -1) return acc;
    const key = entry.slice(0, separator).trim();
    const value = entry.slice(separator + 1).trim();
    if (key) acc[key] = value;
    return acc;
  }, {});
}

function readCookieObject(req, key) {
  const cookies = parseCookieHeader(req?.headers?.cookie || req?.headers?.Cookie || '');
  const raw = cookies[key];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(raw));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function readSessionIdentity(req) {
  const identity = readCookieObject(req, 'portalIdentity');
  if (!identity || identity.signedIn === false) return null;
  return {
    alias: normalizeText(identity.alias),
    username: normalizeText(identity.username),
    signedIn: true,
    updatedAt: Number.isFinite(Number(identity.updatedAt)) ? Math.round(Number(identity.updatedAt)) : Date.now(),
    authMethod: normalizeText(identity.authMethod),
    authProvider: normalizeText(identity.authProvider),
    verifiedEmail: normalizeText(identity.verifiedEmail)
  };
}

function readStoredDevice(req) {
  const device = readCookieObject(req, 'portalDevice');
  if (!device) return null;
  return {
    updatedAt: Number.isFinite(Number(device.updatedAt)) ? Math.round(Number(device.updatedAt)) : null,
    profile: normalizeText(device.profile),
    recommendation: device.recommendation && typeof device.recommendation === 'object' ? device.recommendation : null,
    hints: device.hints && typeof device.hints === 'object' ? normalizeDeviceHints(device.hints) : null,
    identity: device.identity && typeof device.identity === 'object'
      ? { alias: normalizeText(device.identity.alias), authMethod: normalizeText(device.identity.authMethod), authProvider: normalizeText(device.identity.authProvider) }
      : null
  };
}

function buildSharedIdentityCookie(identity, hostname = '') {
  const payload = {
    alias: identity.alias,
    username: identity.username || identity.alias.split('@')[0] || 'User',
    signedIn: true,
    updatedAt: Date.now(),
    authMethod: 'sea',
    authProvider: 'gun',
    verifiedEmail: ''
  };
  let cookie = `portalIdentity=${encodeURIComponent(JSON.stringify(payload))}; Path=/; Max-Age=2592000; SameSite=Lax; Secure`;
  const domain = resolveSharedCookieDomain(hostname);
  if (domain) cookie += `; Domain=${domain}`;
  return cookie;
}

function buildDeviceCookie(payload, hostname = '') {
  let cookie = `portalDevice=${encodeURIComponent(JSON.stringify(payload))}; Path=/; Max-Age=2592000; SameSite=Lax; Secure`;
  const domain = resolveSharedCookieDomain(hostname);
  if (domain) cookie += `; Domain=${domain}`;
  return cookie;
}

function getRequestOrigin(req) {
  const forwardedProto = normalizeText(req?.headers?.['x-forwarded-proto'] || req?.headers?.['X-Forwarded-Proto']);
  const forwardedHost = normalizeText(req?.headers?.['x-forwarded-host'] || req?.headers?.['X-Forwarded-Host']);
  const host = forwardedHost || normalizeText(req?.headers?.host || req?.headers?.Host);
  const protocol = forwardedProto || (host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https');
  return host ? `${protocol}://${host}` : '';
}

function getRequestUrl(req) {
  try { return new URL(req?.url || '/api/session', getRequestOrigin(req) || 'http://localhost'); }
  catch (_error) { return new URL('/api/session', 'http://localhost'); }
}

function isTurnCredentialRequest(req) {
  const requestUrl = getRequestUrl(req);
  const route = normalizeText(requestUrl.searchParams.get('route') || requestUrl.searchParams.get('mode') || requestUrl.searchParams.get('kind'));
  return route === 'turn-credentials';
}

function isWorkboardGithubRequest(req) {
  const requestUrl = getRequestUrl(req);
  const route = normalizeText(requestUrl.searchParams.get('route'));
  return route === 'workboard-github';
}

function isAvFreelanceKitRequest(req) {
  const requestUrl = getRequestUrl(req);
  const route = normalizeText(requestUrl.searchParams.get('route'));
  return route === 'av-freelance-kit';
}

function isCrmCheckRequest(req) {
  const requestUrl = getRequestUrl(req);
  const route = normalizeText(requestUrl.searchParams.get('route'));
  return route === 'crm-check';
}

function isKbNotesRequest(req) {
  const requestUrl = getRequestUrl(req);
  const route = normalizeText(requestUrl.searchParams.get('route'));
  return route === 'kb-notes';
}

// The kb-notes handler speaks raw writeHead/end (its self-host dispatch
// shape); session handlers speak res.status().json(). This adapter lets
// the same handler run under both without converting either side.
function adaptRawJsonRes(res) {
  let status = 200;
  const adapter = {
    setHeader(key, value) { try { res.setHeader(key, value); } catch (_e) { /* header already sent */ } },
    writeHead(nextStatus, headers = {}) {
      status = nextStatus;
      for (const [key, value] of Object.entries(headers || {})) adapter.setHeader(key, value);
      return adapter;
    },
    end(body = '') {
      let payload = null;
      try { payload = body ? JSON.parse(body) : null; } catch (_e) { payload = null; }
      return res.status(status).json(payload);
    }
  };
  return adapter;
}

function resolveDeviceHints(req, body = {}) {
  const source = body?.device && typeof body.device === 'object' ? body.device : {};
  return normalizeDeviceHints({
    userAgent: source.userAgent || req?.headers?.['user-agent'] || req?.headers?.['User-Agent'],
    platform: source.platform || '', network: source.network || source.effectiveType || '',
    effectiveType: source.effectiveType || source.network || '', downlink: source.downlink, rtt: source.rtt,
    cores: source.cores, memory: source.memory, touch: source.touch, saveData: source.saveData,
    screenWidth: source.screenWidth, screenHeight: source.screenHeight
  });
}

function resolveSessionAuth(req, body, config) {
  return verifySignedSeaPayload(body, {
    scope: 'portal-session',
    expectedOrigin: normalizeText(body.origin || getRequestOrigin(req) || config.PORTAL_ORIGIN),
    config,
    maxAgeMs: resolveSeaAuthMaxAgeMs(config),
    messages: {
      missing: 'Sign in again to open a portal session.', verifyError: 'Refresh your portal sign-in to open a session.',
      invalid: 'Refresh your portal sign-in to open a session.', wrongScope: 'Session proof had the wrong scope.',
      wrongPub: 'Session proof did not match this portal account.', missingTimestamp: 'Session proof was missing a timestamp.',
      expired: 'Session proof expired. Refresh your sign-in and try again.', wrongOrigin: 'Session proof was issued for a different portal origin.'
    }
  });
}

function resolveDeviceAuth(req, body, config) {
  const hasProof = Boolean(body?.authProof && body?.authPub);
  const session = readSessionIdentity(req);
  if (hasProof) {
    const proofResult = verifySignedSeaPayload(body, {
      scope: 'portal-device',
      expectedOrigin: normalizeText(body.origin || getRequestOrigin(req) || config.PORTAL_ORIGIN),
      config,
      maxAgeMs: resolveSeaAuthMaxAgeMs(config),
      messages: {
        missing: 'Sign in again to save device hints.', verifyError: 'Refresh your portal sign-in to save device hints.',
        invalid: 'Refresh your portal sign-in to save device hints.', wrongScope: 'Device proof had the wrong scope.',
        wrongPub: 'Device proof did not match this portal account.', missingTimestamp: 'Device proof was missing a timestamp.',
        expired: 'Device proof expired. Refresh your sign-in and try again.', wrongOrigin: 'Device proof was issued for a different portal origin.'
      }
    });
    if (proofResult.ok || !session?.signedIn) return proofResult;
  }
  if (session?.signedIn) {
    return { ok: true, identity: { pub: normalizeText(body?.portalPub || ''), alias: session.alias, origin: normalizeText(body?.origin || getRequestOrigin(req) || config.PORTAL_ORIGIN), action: 'device', issuedAt: session.updatedAt, scope: 'portal-session' } };
  }
  return { ok: false, reason: 'Sign in again to save device hints.' };
}

export function createSessionHandler(options = {}) {
  const { config = process.env, fetchImpl = globalThis.fetch, verifyCompanionAuth } = options;
  const companionCommand = createCompanionCommandHandler({ config, fetchImpl, verifyAuth: verifyCompanionAuth });
  const workboardGithub = createWorkboardGithubHandler({ config, fetchImpl });
  const avFreelanceKit = createAvFreelanceKitHandler({ config });
  const crmCheck = createCrmCheckHandler({ config });
  const kbNotes = createKbNotesHandler({ readIdentity: readSessionIdentity });

  return async function handler(req, res) {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method === 'GET' && isWorkboardGithubRequest(req)) return workboardGithub(req, res);
    if (req.method === 'GET' && isAvFreelanceKitRequest(req)) return avFreelanceKit(req, res);
    if (req.method === 'GET' && isCrmCheckRequest(req)) return crmCheck(req, res);
    if (req.method === 'GET' && isKbNotesRequest(req)) return kbNotes(req, adaptRawJsonRes(res));
    if (req.method === 'GET' && isTurnCredentialRequest(req)) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json(buildTurnCredentialPayload({ config }));
    }
    if (req.method === 'GET') {
      const identity = readSessionIdentity(req);
      const stored = readStoredDevice(req);
      const device = stored?.hints || resolveDeviceHints(req);
      const recommendation = chooseDeviceProfile(device || {});
      return res.status(200).json({ ok: true, health: true, authenticated: Boolean(identity?.signedIn), identity: identity || stored?.identity || null, origin: getRequestOrigin(req) || null, device, storedDevice: stored || null, recommendation, service: '3dvr-portal' });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

    const body = req.body || {};
    const mode = normalizeText(body.kind || body.mode || body.action || '');

    // Reuse this existing function so Companion control does not consume a 13th
    // Hobby-plan serverless-function slot. The nested command mode lives in
    // companionMode/commandMode and still receives its own exact SEA proof.
    if (mode === 'companion-command') return companionCommand(req, res);

    if (mode === 'companion-relay-v1') {
      const relayId = normalizeText(body.relayId);
      const envelope = typeof body.envelope === 'string' ? body.envelope.replace(/\s+/g, '') : '';
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(relayId)) return res.status(400).json({ ok: false, error: 'invalid_relay_id' });
      if (!/^[A-Za-z0-9+/=]+$/.test(envelope) || envelope.length < 32 || envelope.length > 60000) return res.status(400).json({ ok: false, error: 'invalid_envelope' });
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      console.log(`3DVR_COMPANION_RELAY_V1 ${relayId} ${envelope}`);
      return res.status(202).json({ ok: true, relayId, accepted: true, storage: 'runtime-ciphertext-log-only' });
    }

    const isDeviceRequest = mode === 'device' || (mode !== 'session' && Boolean(body.device && typeof body.device === 'object'));
    const auth = isDeviceRequest ? await resolveDeviceAuth(req, body, config) : await resolveSessionAuth(req, body, config);
    if (!auth.ok) return res.status(401).json({ error: auth.reason });

    if (isDeviceRequest) {
      const device = resolveDeviceHints(req, body);
      const recommendation = chooseDeviceProfile(device || {});
      const payload = { updatedAt: Date.now(), identity: { alias: auth.identity.alias, authMethod: 'sea', authProvider: 'gun' }, hints: device, profile: recommendation.profile, recommendation };
      res.setHeader('Set-Cookie', buildDeviceCookie(payload, req?.headers?.host || req?.headers?.Host || ''));
      return res.status(200).json({
        ok: true, authenticated: true, service: '3dvr-portal',
        session: { scope: auth.identity.scope || 'portal-device', issuedAt: auth.identity.issuedAt, origin: auth.identity.origin, action: auth.identity.action || normalizeText(body.action) || 'device' },
        identity: { pub: auth.identity.pub, alias: auth.identity.alias, origin: auth.identity.origin, action: auth.identity.action, issuedAt: auth.identity.issuedAt, scope: auth.identity.scope },
        device, recommendation, storedDevice: payload
      });
    }

    const device = resolveDeviceHints(req, body);
    res.setHeader('Set-Cookie', buildSharedIdentityCookie(auth.identity, req?.headers?.host || req?.headers?.Host || ''));
    return res.status(200).json({
      ok: true, authenticated: true, service: '3dvr-portal',
      session: { scope: auth.identity.scope || 'portal-session', issuedAt: auth.identity.issuedAt, origin: auth.identity.origin, action: auth.identity.action || normalizeText(body.action) || 'session' },
      identity: { pub: auth.identity.pub, alias: auth.identity.alias, origin: auth.identity.origin, action: auth.identity.action, issuedAt: auth.identity.issuedAt, scope: auth.identity.scope },
      device
    });
  };
}

const handler = createSessionHandler();
export default handler;
