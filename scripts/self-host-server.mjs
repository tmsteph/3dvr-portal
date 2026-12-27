import { isPrivateStaticPath } from './self-host-static-policy.mjs';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import openAiSiteHandler from '../api/openai-site.js';
import calendarProviderHandler from '../api/calendar/[provider].js';
import { createUnifiedEmailHandler } from '../api/calendar/reminder-email.js';
import { createPublicRequestProtection, requestSource } from '../src/security/public-request-protection.js';
import githubPublishHandler from '../api/github-publish.js';
import growthHomepageHeroCronHandler from '../api/growth/homepage-hero-cron.js';
import moneyLoopHandler from '../api/money/loop.js';
import sessionHandler from '../api/session.js';
import kbNotesHandler from '../kb-notes-handler.js';
import hostedOperatorHandler from '../src/operator-runtime/hosted-operator-api.js';
import stripeDashboardHandler from '../api/stripe/[route].js';
import trialHandler from '../api/trial.js';
import { readFreeSite, renderFreeSite, updateFreeSite, checkManageToken } from '../src/free-sites/instant-site.js';
import scheduleShareHandler from '../src/schedule-share/handler.js';
import stripeWebhookHandler from '../api/webhooks/stripe.js';
import secretsBrokerHandler from '../src/secrets-broker/handler.js';
import secretHandoffHandler from '../src/secret-handoff/handler.js';
import workboardGithubHandler from '../src/workboard/github-feed.js';
import { createOAuthProviderHandler } from '../src/oauth/provider-api.js';
import { createOrganismBridgeHandler } from '../src/organism/bridge.js';
import { createPresenceAudioHandler } from '../src/presence-audio/handler.js';
import { createNamesHandler } from '../src/names/handler.js';
import { createFinanceHandler } from '../src/finance/handler.js';
import { createNameRegistry } from '../src/names/registry.js';
import { decideNameHostRoute, renderNameAvailablePage, renderNameSpacePage } from '../src/names/routing.js';
import { createSampleSitesHandler } from '../src/samples/handler.js';
import { renderSampleSite } from '../src/samples/render.js';
import { createSampleStore } from '../src/samples/store.js';

import { createOperatorDispatchHandler } from '../src/operator-runtime/dispatch.js';
const operatorDispatchHandler = createOperatorDispatchHandler();

import { createOpenClawHandler } from '../src/openclaw/handler.js';
const openClawHandler = createOpenClawHandler();

import { createFunnelHandler } from '../src/automation-funnel/handler.js';
const funnelHandler = createFunnelHandler();

import { createLeadLeakAuditHandler } from '../src/lead-leak-audit/handler.js';
const leadLeakAuditHandler = createLeadLeakAuditHandler();

const PORT = Number(process.env.PORT || 4320);
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = resolve(process.env.PORTAL_ROOT || process.cwd());
const RELEASE_SHA = String(process.env.PORTAL_RELEASE_SHA || '').trim();
const RELEASE_REF = String(process.env.PORTAL_RELEASE_REF || 'main').trim();
const publicRequestProtection = createPublicRequestProtection({
  path: process.env.PORTAL_RATE_LIMIT_DB
    || (RELEASE_SHA ? '/opt/3dvr-portal-production/state/public-request-protection/limits.sqlite' : ':memory:')
});
const sourceFor = req => requestSource(req, { behindCaddy: true });
const reminderEmailHandler = createUnifiedEmailHandler({
  freeSite: {
    protection: publicRequestProtection,
    sourceFor,
    audit: (decision, fingerprint) => console.info(JSON.stringify({ event: 'free-site-intake', decision, ...fingerprint }))
  }
});
const LEGACY_API_ORIGIN = String(process.env.LEGACY_API_ORIGIN || '').replace(/\/+$/, '');
const COMPANION_APK_PATH = resolve(process.env.COMPANION_APK_PATH || '/home/debian/.3dvr/downloads/3dvr-companion-0.4.100.apk');
const STANDBY_MODE = /^(1|true|yes|on)$/i.test(String(process.env.PORTAL_STANDBY || '').trim());
const oauthProviderHandler = createOAuthProviderHandler();
const nameRegistry = createNameRegistry();
const namesHandler = createNamesHandler({ registry: nameRegistry });
const financeHandler = createFinanceHandler();
const sampleStore = createSampleStore();
const sampleSitesHandler = createSampleSitesHandler({
  registry: nameRegistry,
  store: sampleStore,
  protection: publicRequestProtection,
  sourceFor,
  audit: entry => console.info(JSON.stringify(entry))
});
const organismBridgeHandler = createOrganismBridgeHandler();
const presenceAudioHandler = createPresenceAudioHandler();
const SECRETS_BROKER_ALLOWED_ORIGINS = new Set(String(
  process.env.THREEDVR_SECRETS_BROKER_ALLOWED_ORIGINS
    || 'https://portal.3dvr.tech,https://3dvr-portal.vercel.app'
).split(',').map(value => value.trim()).filter(Boolean));

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.pdf', 'application/pdf'],
  ['.zip', 'application/zip'],
  ['.txt', 'text/plain; charset=utf-8']
]);


function applyBaseHeaders(res, pathname = '') {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (pathname === '/human-handoff' || pathname.startsWith('/human-handoff/')
    || pathname === '/secret-handoff' || pathname.startsWith('/secret-handoff/')
    || pathname === '/api/secret-handoff') {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
  } else if (pathname.endsWith('service-worker.js') || pathname.endsWith('pwa-install.js')) {
    res.setHeader('Cache-Control', 'no-cache');
  } else if (/\.(png|jpg|jpeg|gif|svg|webp|woff2?)$/i.test(pathname)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  }
}

function json(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function handleSecretsBrokerCors(req, res, pathname) {
  if (pathname !== '/api/secrets-broker' && pathname !== '/api/secret-handoff') return false;
  const origin = String(req.headers?.origin || '').trim();
  const allowed = SECRETS_BROKER_ALLOWED_ORIGINS.has(origin);
  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  if (req.method !== 'OPTIONS') return false;
  if (!allowed) {
    json(res, 403, { ok: false, error: 'Origin not allowed.' });
    return true;
  }
  res.statusCode = 204;
  res.end();
  return true;
}

function safePath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname || '/');
  } catch {
    return null;
  }
  const clean = decoded.replace(/^\/+/, '').replace(/\.\.(\/|\\|$)/g, '');
  const candidate = normalize(join(ROOT, clean || 'index.html'));
  return candidate.startsWith(ROOT) ? candidate : null;
}

async function findFile(pathname) {
  const candidate = safePath(pathname === '/' ? '/index.html' : pathname);
  if (!candidate) return null;
  try {
    const fileStat = await stat(candidate);
    if (fileStat.isDirectory()) {
      const indexPath = join(candidate, 'index.html');
      await access(indexPath);
      return { path: indexPath, redirect: pathname.endsWith('/') ? null : `${pathname}/` };
    }
    return { path: candidate, redirect: null };
  } catch {
    const indexPath = join(candidate, 'index.html');
    try {
      await access(indexPath);
      return { path: indexPath, redirect: pathname.endsWith('/') ? null : `${pathname}/` };
    } catch {
      return null;
    }
  }
}

async function readRequestBody(req, maxBytes = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function prepareApiRequest(req, url) {
  const raw = await readRequestBody(req);
  if (!raw.length) req.body = {};
  else {
    try { req.body = JSON.parse(raw.toString('utf8')); }
    catch { throw Object.assign(new Error('Invalid JSON request body'), { statusCode: 400 }); }
  }
  req.query = Object.fromEntries(url.searchParams.entries());
}

function adaptResponse(res) {
  res.status = code => { res.statusCode = code; return res; };
  res.json = payload => {
    if (!res.headersSent) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(payload));
    return res;
  };
  res.send = payload => {
    if (Buffer.isBuffer(payload) || typeof payload === 'string') res.end(payload);
    else res.json(payload);
    return res;
  };
  return res;
}

async function runJsonApiHandler(handler, req, res, url, {
  query = {},
  errorMessage = 'API request failed'
} = {}) {
  try {
    if (req.method !== 'OPTIONS') await prepareApiRequest(req, url);
    else { req.body = {}; req.query = Object.fromEntries(url.searchParams.entries()); }
    req.query = { ...(req.query || {}), ...query };
    await handler(req, adaptResponse(res));
  } catch (error) {
    if (!res.headersSent) json(res, error?.statusCode || 500, { error: error?.message || errorMessage });
    else res.destroy(error);
  }
}

async function runRawApiHandler(handler, req, res, url, {
  query = {},
  errorMessage = 'API request failed'
} = {}) {
  try {
    req.query = { ...Object.fromEntries(url.searchParams.entries()), ...query };
    await handler(req, adaptResponse(res));
  } catch (error) {
    if (!res.headersSent) json(res, error?.statusCode || 500, { error: error?.message || errorMessage });
    else res.destroy(error);
  }
}

async function runOpenAiSite(req, res, url) {
  if (req.method === 'POST') {
    try {
      const retryAfter = publicRequestProtection.consume([
        { key: `openai-site:ip:${sourceFor(req)}`, limit: 60, windowMs: 600_000 },
        { key: 'openai-site:global', limit: 180, windowMs: 3_600_000 }
      ]);
      if (retryAfter) {
        res.setHeader('Retry-After', String(retryAfter));
        return json(res, 429, { error: 'Too many AI requests. Please try again later.' });
      }
    } catch {
      return json(res, 503, { error: 'AI requests are temporarily unavailable.' });
    }
  }
  try {
    if (req.method !== 'OPTIONS') await prepareApiRequest(req, url);
    else { req.body = {}; req.query = Object.fromEntries(url.searchParams.entries()); }
    await openAiSiteHandler(req, adaptResponse(res));
  } catch (error) {
    if (!res.headersSent) json(res, error?.statusCode || 500, { error: error?.message || 'API request failed' });
    else res.destroy(error);
  }
}

async function runReminderEmail(req, res, url) {
  try {
    if (req.method !== 'OPTIONS') await prepareApiRequest(req, url);
    else { req.body = {}; req.query = Object.fromEntries(url.searchParams.entries()); }
    await reminderEmailHandler(req, adaptResponse(res));
  } catch (error) {
    if (!res.headersSent) json(res, error?.statusCode || 500, { error: error?.message || 'Reminder email API request failed' });
    else res.destroy(error);
  }
}

async function runSecretsBroker(req, res, url) {
  try {
    await prepareApiRequest(req, url);
    await secretsBrokerHandler(req, adaptResponse(res));
  } catch (error) {
    if (!res.headersSent) json(res, error?.statusCode || 500, { ok: false, error: error?.message || 'Secrets broker request failed' });
    else res.destroy(error);
  }
}

async function runSecretHandoff(req, res, url) {
  try {
    await prepareApiRequest(req, url);
    await secretHandoffHandler(req, adaptResponse(res));
  } catch (error) {
    if (!res.headersSent) json(res, error?.statusCode || 500, { ok: false, error: error?.message || 'Secret handoff request failed' });
    else res.destroy(error);
  }
}

async function runOrganismRecall(req, res, url) {
  try {
    await prepareApiRequest(req, url);
    await organismBridgeHandler(req, adaptResponse(res));
  } catch (error) {
    if (!res.headersSent) json(res, error?.statusCode || 500, { ok: false, error: error?.message || 'Digital Organism request failed' });
    else res.destroy(error);
  }
}

async function runWorkboardGithub(req, res, url) {
  try {
    req.query = Object.fromEntries(url.searchParams.entries());
    await workboardGithubHandler(req, adaptResponse(res));
  } catch (error) {
    if (!res.headersSent) json(res, error?.statusCode || 500, { error: error?.message || 'Workboard GitHub feed failed' });
    else res.destroy(error);
  }
}

async function runOAuthProvider(req, res, url) {
  try {
    if (req.method !== 'OPTIONS') await prepareApiRequest(req, url);
    else { req.body = {}; req.query = Object.fromEntries(url.searchParams.entries()); }
    const parts = url.pathname.split('/').filter(Boolean);
    const provider = decodeURIComponent(parts[parts.length - 1] || '');
    req.query = { ...(req.query || {}), provider };
    await oauthProviderHandler(req, adaptResponse(res));
  } catch (error) {
    if (!res.headersSent) json(res, error?.statusCode || 500, { error: error?.message || 'OAuth request failed' });
    else res.destroy(error);
  }
}

async function proxyLegacyApi(req, res, url) {
  if (!LEGACY_API_ORIGIN) return json(res, 404, { error: 'API route is not enabled on this self-host yet.' });
  const target = new URL(url.pathname + url.search, `${LEGACY_API_ORIGIN}/`);
  const body = ['GET', 'HEAD'].includes(req.method || '') ? undefined : await readRequestBody(req);
  let upstream;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers: {
        'content-type': req.headers['content-type'] || 'application/json',
        'accept': req.headers.accept || '*/*'
      },
      body
    });
  } catch (error) {
    return json(res, 502, { error: 'Legacy API fallback unavailable', detail: error?.message || String(error) });
  }
  res.statusCode = upstream.status;
  for (const name of ['content-type', 'cache-control', 'location']) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  const buffer = Buffer.from(await upstream.arrayBuffer());
  res.end(buffer);
}

async function serveCompanionApk(req, res) {
  if (!['GET', 'HEAD'].includes(req.method || '')) {
    return json(res, 405, { error: 'Method Not Allowed' });
  }
  let info;
  try {
    info = await stat(COMPANION_APK_PATH);
  } catch {
    return json(res, 404, { error: 'Companion APK is not available.' });
  }
  const total = info.size;
  const range = String(req.headers.range || '').trim();
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', 'attachment; filename="3dvr-companion-0.4.100.apk"');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  if (!range) {
    res.statusCode = 200;
    res.setHeader('Content-Length', String(total));
    if (req.method === 'HEAD') return res.end();
    return createReadStream(COMPANION_APK_PATH).pipe(res);
  }
  const match = /^bytes=(\d+)-(\d*)$/.exec(range);
  if (!match) {
    res.statusCode = 416;
    res.setHeader('Content-Range', `bytes */${total}`);
    return res.end();
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
  if (start >= total || end < start) {
    res.statusCode = 416;
    res.setHeader('Content-Range', `bytes */${total}`);
    return res.end();
  }
  res.statusCode = 206;
  res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
  res.setHeader('Content-Length', String(end - start + 1));
  if (req.method === 'HEAD') return res.end();
  return createReadStream(COMPANION_APK_PATH, { start, end }).pipe(res);
}

function rewriteForHost(url, host) {
  const hostname = String(host || '').split(':')[0].toLowerCase();
  if (url.pathname === '/api/cache-reset') return '/cache-reset.html';
  if (url.pathname === '/' && hostname === 'crm.3dvr.tech') return '/crm/index.html';
  if (url.pathname === '/' && hostname === 'purpose.3dvr.tech') return '/purpose/index.html';
  if (url.pathname === '/' && hostname === 'growth.3dvr.tech') return '/growth-desk/index.html';
  if (url.pathname === '/' && hostname === 'danny.3dvr.tech') return '/public/danny/index.html';
  for (const [subdomain, prefix] of [['thomas-av.3dvr.tech','/thomas-av'], ['thomas-cs.3dvr.tech','/thomas-cs'], ['wenzo.3dvr.tech','/wenzo']]) {
    if (hostname === subdomain) return `${prefix}${url.pathname === '/' ? '/index.html' : url.pathname}`;
  }
  return url.pathname;
}

async function resolveNameHostRoute(host) {
  const hostname = String(host || '').split(':')[0].toLowerCase();
  if (!hostname.endsWith('.3dvr.tech')) return null;
  const label = hostname.slice(0, -'.3dvr.tech'.length);
  if (!label || label.includes('.')) return null;
  let record = null;
  try { record = await nameRegistry.get(label); } catch { record = null; }
  const decision = decideNameHostRoute({ hostname, record });
  return decision.type === 'passthrough' ? null : decision;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
  applyBaseHeaders(res, url.pathname);
  if (handleSecretsBrokerCors(req, res, url.pathname)) return;

  if (url.pathname === '/__3dvr-health') {
    return json(res, 200, {
      ok: true,
      host: 'self',
      sha: RELEASE_SHA,
      ref: RELEASE_REF,
      operatorApi: STANDBY_MODE ? 'standby' : 'native',
      organismRecall: STANDBY_MODE ? 'standby' : 'signed-owner',
      standby: STANDBY_MODE
    });
  }

  const freeSiteMatch = /^\/sites\/([a-z0-9][a-z0-9-]{0,63})(\/(remove|verify))?(\/?)$/.exec(url.pathname);
  if (freeSiteMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const record = process.env.FREE_SITES_DARK === '1' ? null : readFreeSite(freeSiteMatch[1]);
    if (record && record.status === 'live') {
      const action = freeSiteMatch[3];
      if (action) {
        const token = url.searchParams.get('token') || '';
        if (!checkManageToken(record, token)) return json(res, 403, { error: 'Invalid manage link.' });
        updateFreeSite(record.slug, action === 'remove' ? { status: 'removed' } : { verified: true });
        res.statusCode = 200; res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.end(action === 'remove' ? '<p>Your page has been removed.</p>' : '<p>Verified. Your page is live and indexable.</p>');
      }
      if (!freeSiteMatch[4]) { res.statusCode = 302; res.setHeader('Location', `/sites/${freeSiteMatch[1]}/`); return res.end(); }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      // Sandbox = opaque origin: page cannot touch portal cookies/localStorage.
      res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (!record.verified) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'public, max-age=60');
      return res.end(req.method === 'HEAD' ? undefined : renderFreeSite(record));
    }
    if (freeSiteMatch[1] && !existsSync(join(ROOT, 'sites', freeSiteMatch[1]))) {
      // fall through to static 404
    }
  }

  if (url.pathname === '/downloads/3dvr-companion.apk') {
    return serveCompanionApk(req, res);
  }

  if (url.pathname === '/health' || url.pathname === '/recall' || url.pathname === '/remember' || url.pathname === '/knowledge' || url.pathname === '/__3dvr-private-knowledge') {
    return runOrganismRecall(req, res, url);
  }

  if (STANDBY_MODE) {
    const standbyBlocked = new Set([
      '/api/openai-site',
      '/api/calendar/reminder-email',
      '/api/secrets-broker',
      '/api/secret-handoff',
      '/health',
      '/recall',
      '/remember',
      '/knowledge',
      '/__3dvr-private-knowledge'
    ]);
    if (standbyBlocked.has(url.pathname) || url.pathname.startsWith('/api/oauth/')) {
      return json(res, 503, {
        error: '3DVR standby is serving the portal shell while the primary backend recovers.',
        safeMode: true,
        standby: true
      });
    }
  }

  if (
    url.pathname.startsWith('/api/presence-audio/') ||
    url.pathname.startsWith('/3dvr-connect/presence/pair/') ||
    url.pathname.startsWith('/presence-audio/pair/')
  ) {
    return presenceAudioHandler(req, res, url);
  }

  if (url.pathname === '/api/operator-task') {
    if (STANDBY_MODE) return json(res, 503, { ok:false,error:'Primary task service unavailable.' });
    return runJsonApiHandler(operatorDispatchHandler, req, res, url, { errorMessage:'Task service failed' });
  }

  if (url.pathname === '/api/openclaw') {
    if (STANDBY_MODE) return json(res, 503, { error: 'Primary OpenClaw bridge is unavailable.' });
    return runJsonApiHandler(openClawHandler, req, res, url, { errorMessage: 'OpenClaw request failed' });
  }

  if (url.pathname === '/api/automation-funnel') {
    if (STANDBY_MODE) return json(res, 503, { error: 'Primary funnel is unavailable.' });
    return runJsonApiHandler(funnelHandler, req, res, url, { errorMessage: 'Funnel request failed' });
  }

  if (url.pathname === '/api/lead-leak-audit') {
    if (STANDBY_MODE) return json(res, 503, { error: 'Primary audit intake is unavailable.' });
    return runJsonApiHandler(leadLeakAuditHandler, req, res, url, { errorMessage: 'Audit request failed' });
  }

  if (url.pathname === '/api/openai-site') {
    return runOpenAiSite(req, res, url);
  }

  if (url.pathname === '/api/calendar/reminder-email' || url.pathname === '/api/account-recovery-email') {
    return runReminderEmail(req, res, url);
  }

  if (url.pathname === '/api/secrets-broker') {
    return runSecretsBroker(req, res, url);
  }

  if (url.pathname === '/api/secret-handoff') {
    return runSecretHandoff(req, res, url);
  }

  if (url.pathname === '/api/workboard/github') {
    return runWorkboardGithub(req, res, url);
  }

  if (url.pathname === '/api/hosted-operator') {
    if (STANDBY_MODE) return json(res, 503, { error: 'pilot_unavailable' });
    return runJsonApiHandler(hostedOperatorHandler, req, res, url, { errorMessage: 'Hosted pilot request failed' });
  }

  if (url.pathname === '/api/session') {
    return runJsonApiHandler(sessionHandler, req, res, url, { errorMessage: 'Session API request failed' });
  }

  if (url.pathname === '/api/kb-notes' || url.pathname.startsWith('/api/kb-notes/')) {
    return runJsonApiHandler(kbNotesHandler, req, res, url, { errorMessage: 'KB notes request failed' });
  }

  if (url.pathname === '/api/crm-check') {
    return runJsonApiHandler(sessionHandler, req, res, url, { query: { route: 'crm-check' }, errorMessage: 'CRM check failed' });
  }

  if (url.pathname === '/api/av-freelance-kit') {
    return runJsonApiHandler(sessionHandler, req, res, url, { query: { route: 'av-freelance-kit' }, errorMessage: 'AV freelance kit failed' });
  }

  if (url.pathname === '/api/trial') {
    return runJsonApiHandler(trialHandler, req, res, url, { errorMessage: 'Trial API request failed' });
  }

  if (url.pathname === '/api/github-publish') {
    return runJsonApiHandler(githubPublishHandler, req, res, url, { errorMessage: 'GitHub publish request failed' });
  }

  if (url.pathname === '/api/vercel-deploy') {
    return runJsonApiHandler(githubPublishHandler, req, res, url, { query: { provider: 'vercel' }, errorMessage: 'Vercel fallback deploy request failed' });
  }

  if (url.pathname === '/api/growth/homepage-hero-cron') {
    return runJsonApiHandler(growthHomepageHeroCronHandler, req, res, url, { errorMessage: 'Growth cron request failed' });
  }

  if (url.pathname === '/api/money/loop') {
    return runJsonApiHandler(moneyLoopHandler, req, res, url, { errorMessage: 'Money loop request failed' });
  }

  if (url.pathname === '/api/money/autopilot-cron') {
    return runJsonApiHandler(moneyLoopHandler, req, res, url, { query: { route: 'autopilot-cron' }, errorMessage: 'Money autopilot cron failed' });
  }

  if (url.pathname.startsWith('/api/calendar/')) {
    const provider = decodeURIComponent(url.pathname.split('/').filter(Boolean).at(-1) || '');
    return runJsonApiHandler(calendarProviderHandler, req, res, url, { query: { provider }, errorMessage: 'Calendar provider request failed' });
  }

  if (url.pathname.startsWith('/api/oauth/')) {
    return runOAuthProvider(req, res, url);
  }

  if (url.pathname.startsWith('/api/stripe/')) {
    const route = decodeURIComponent(url.pathname.split('/').filter(Boolean).at(-1) || '');
    return runJsonApiHandler(stripeDashboardHandler, req, res, url, { query: { route }, errorMessage: 'Stripe API request failed' });
  }

  if (url.pathname === '/api/webhooks/stripe' || url.pathname === '/webhooks/stripe') {
    return runRawApiHandler(stripeWebhookHandler, req, res, url, { errorMessage: 'Stripe webhook failed' });
  }

  if (url.pathname === '/api/samples/create') {
    if (STANDBY_MODE) return json(res, 503, { error: 'Primary sample builder is unavailable.' });
    return runJsonApiHandler(sampleSitesHandler, req, res, url, { query: { route: 'create' }, errorMessage: 'Sample site creation failed' });
  }

  if (url.pathname === '/api/names/check') {
    return runJsonApiHandler(namesHandler, req, res, url, { query: { route: 'check' }, errorMessage: 'Names check failed' });
  }

  if (url.pathname === '/api/names/tls-ask') {
    return runJsonApiHandler(namesHandler, req, res, url, { query: { route: 'tls-ask' }, errorMessage: 'Names TLS check failed' });
  }

  if (url.pathname === '/api/names/claim') {
    if (STANDBY_MODE) return json(res, 503, { error: 'Primary names service is unavailable.' });
    return runJsonApiHandler(namesHandler, req, res, url, { query: { route: 'claim' }, errorMessage: 'Names claim failed' });
  }

  if (url.pathname === '/api/names/release') {
    if (STANDBY_MODE) return json(res, 503, { error: 'Primary names service is unavailable.' });
    return runJsonApiHandler(namesHandler, req, res, url, { query: { route: 'release' }, errorMessage: 'Names release failed' });
  }

  if (url.pathname === '/api/names/mine') {
    return runJsonApiHandler(namesHandler, req, res, url, { query: { route: 'mine' }, errorMessage: 'Names list failed' });
  }

  if (url.pathname === '/api/schedule-share') {
    return runJsonApiHandler(scheduleShareHandler, req, res, url, { errorMessage: 'Schedule share failed' });
  }

  if (url.pathname === '/api/finance/snapshot') {
    return runJsonApiHandler(financeHandler, req, res, url, { errorMessage: 'Finance snapshot failed' });
  }

  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/webhooks/')) {
    return proxyLegacyApi(req, res, url);
  }

  if (!['GET', 'HEAD'].includes(req.method || '')) return json(res, 405, { error: 'Method Not Allowed' });

  const nameRoute = await resolveNameHostRoute(req.headers.host);
  if (nameRoute) {
    if (nameRoute.type === 'redirect') {
      res.statusCode = 302;
      res.setHeader('Location', nameRoute.location);
      return res.end();
    }
    if (nameRoute.type === 'sample') {
      const sample = await sampleStore.get(nameRoute.name).catch(() => null);
      if (sample) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        if (url.searchParams.get('download')) {
          res.setHeader('Content-Disposition', `attachment; filename="${nameRoute.name}.html"`);
        }
        return res.end(renderSampleSite(sample));
      }
      // A sample record without stored content should not happen; fall
      // through to the member space page rather than a dead end.
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(nameRoute.type === 'space' || nameRoute.type === 'sample'
      ? renderNameSpacePage(nameRoute.record)
      : renderNameAvailablePage(nameRoute.name));
  }

  const pathname = rewriteForHost(url, req.headers.host);
  if (isPrivateStaticPath(pathname)) return json(res, 404, { error: 'Not found' });

  const found = await findFile(pathname);
  if (!found) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('Not found');
  }

  if (found.redirect) {
    res.statusCode = 308;
    res.setHeader('Location', `${found.redirect}${url.search}`);
    return res.end();
  }

  try {
    const body = await readFile(found.path);
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME_TYPES.get(extname(found.path).toLowerCase()) || 'application/octet-stream');
    if (pathname.endsWith('service-worker.js')) res.setHeader('Service-Worker-Allowed', '/');
    if (pathname === '/schedule' || pathname.startsWith('/schedule/')) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (error) {
    json(res, 500, { error: error?.message || 'Failed to read file' });
  }
});

// Track sockets so the deadline also covers connections that HTTP close cannot drain.
const connections = new Set();
server.on('connection', socket => {
  connections.add(socket);
  socket.once('close', () => connections.delete(socket));
});

let shuttingDown = false;
let activeResponses = 0;
server.on('request', (req, res) => {
  activeResponses++;
  res.once('close', () => {
    activeResponses--;
    if (shuttingDown && activeResponses === 0) process.exit(0);
  });
});

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  // Stop accepting connections, but let active responses (including SSE) finish.
  const deadline = setTimeout(() => {
    for (const socket of connections) socket.destroy();
    process.exit(0);
  }, 20000);
  server.close(() => {
    clearTimeout(deadline);
    process.exit(0);
  });
  server.closeIdleConnections();
  if (activeResponses === 0) process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`3DVR self-host ${RELEASE_SHA || 'unknown'} listening on http://${HOST}:${PORT}`);
});
