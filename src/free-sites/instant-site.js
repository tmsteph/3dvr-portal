import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const RESERVED = new Set(['coindeskcc','admin','api','www','portal','billing','login','free-page','sites','3dvr','support','help','remove','verify']);
const HOLD_PATTERNS = [
  /\b(phishing|credential harvest|verify your password|account suspended|wire transfer urgently|gift card payment)\b/i,
  /\b(counterfeit|fake (id|passport|documents)|hacked accounts?|stolen (accounts?|cards?|data)|credit card dumps?)\b/i,
  /\b(cocaine|methamphetamine|heroin|fentanyl|illegal firearms?|unregistered guns?)\b/i,
  /\b(paypal|apple id|microsoft account|bank of america|chase bank|wells fargo|coindesk|coinbase|binance)\b.*\b(login|verify|password|sign in|support|wallet|recover)\b/i,
  /\b(bc1|[13])[a-zA-HJ-NP-Z0-9]{25,39}\b/, /\b0x[a-fA-F0-9]{40}\b/,
  /\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl)\//i,
];
const BRAND_WORDS = /\b(coindesk|google|apple|microsoft|amazon|facebook|instagram|paypal|netflix|disney|nike|adidas|tesla|openai|chatgpt)\b/i;

export function slugifySiteName(name) {
  const base = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return base.length >= 3 ? base : (base ? `${base}-site` : 'my-site');
}
export function escapeSiteHtml(v = '') {
  return String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
export function screenFreeSite({ name, offer }) {
  const text = `${name}\n${offer}`;
  for (const p of HOLD_PATTERNS) if (p.test(text)) return { held: true, reason: 'safety-keyword' };
  if ((text.match(/https?:\/\//gi) || []).length > 3) return { held: true, reason: 'link-spam' };
  return { held: false };
}
function cleanText(v, max) { return String(v || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }

// Dynamic render from stored fields only. User input is data, never markup.
export function renderFreeSite(record) {
  const title = escapeSiteHtml(record.name);
  const body = escapeSiteHtml(record.offer);
  const brand = BRAND_WORDS.test(record.name) || /\.(com|net|org|io|cc)\b/i.test(record.name);
  const disclaimer = brand ? `<p class="disclaimer">Independent page. Not affiliated with any similarly named company or brand.</p>` : '';
  const noindex = record.verified ? '' : '<meta name="robots" content="noindex,nofollow">';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">${noindex}<title>${title}</title>
<meta name="description" content="${body.slice(0, 180)}">
<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f6f3ec;color:#1d1a14}main{max-width:680px;margin:0 auto;padding:48px 20px}h1{font-size:clamp(2rem,8vw,3.2rem);line-height:1.05;margin:0 0 18px;overflow-wrap:anywhere}p{font-size:1.12rem;line-height:1.6;overflow-wrap:anywhere}.card{background:#fff;border:1px solid #e3dccb;border-radius:18px;padding:26px}.disclaimer{font-size:.92rem;color:#6b6252}footer{margin-top:34px;font-size:.9rem;color:#6b6252}footer a{color:inherit}</style></head>
<body><main><div class="card"><h1>${title}</h1>${disclaimer}<p>${body}</p></div>
<footer>Free one-page site by <a href="https://portal.3dvr.tech/free-page/">3DVR</a>. Want your own subdomain? That comes with the $5/mo membership. <a href="mailto:3dvr.tech@gmail.com?subject=Report%20site%20${escapeSiteHtml(record.slug)}">Report this page</a></footer></main></body></html>`;
}
export function freeSitesDir(config = process.env) {
  return config.FREE_SITES_DATA_DIR || '/opt/3dvr-portal-production/state/free-sites';
}
function hash(v) { return createHash('sha256').update(String(v)).digest('hex'); }

export function publishFreeSite({ name, offer, email }, options = {}) {
  const config = options.config || process.env;
  if (config.FREE_SITES_INTAKE === 'off') throw Object.assign(new Error('intake-off'), { code: 'intake-off' });
  const dir = options.dir || freeSitesDir(config);
  mkdirSync(dir, { recursive: true });
  // Idempotent: same email+name returns existing site (double-tap = magic).
  const idemKey = hash(`${email.toLowerCase()}|${slugifySiteName(name)}`);
  const idemPath = join(dir, `idem-${idemKey}.json`);
  if (existsSync(idemPath)) {
    try {
      const existing = JSON.parse(readFileSync(idemPath, 'utf8'));
      const rec = readFreeSite(existing.slug, { dir });
      if (rec && rec.status === 'live') return { slug: rec.slug, url: `https://portal.3dvr.tech/sites/${rec.slug}/`, existing: true, manageToken: null };
    } catch {}
  }
  const base = slugifySiteName(name);
  const manageToken = randomBytes(18).toString('hex');
  const record = {
    slug: base, name: cleanText(name,120), offer: cleanText(offer,1600),
    ownerEmail: email, status: 'live', verified: false,
    manageTokenHash: hash(manageToken), emailStatus: 'pending',
    createdAt: new Date().toISOString()
  };
  // Atomic create-if-absent slug allocation.
  let slug = base;
  for (let i = 0; ; i++) {
    if (RESERVED.has(slug) || existsSync(join(process.cwd(), 'sites', slug))) {
      slug = `${base}-${i + 2}`; continue;
    }
    record.slug = slug;
    try { writeFileSync(join(dir, `${slug}.json`), JSON.stringify(record), { flag: 'wx' }); break; }
    catch (e) {
      if (e.code !== 'EEXIST' || i > 20) throw e;
      slug = i < 4 ? `${base}-${i + 2}` : `${base}-${randomBytes(2).toString('hex')}`;
    }
  }
  try { writeFileSync(idemPath, JSON.stringify({ slug }), { flag: 'wx' }); } catch {}
  return { slug, url: `https://portal.3dvr.tech/sites/${slug}/`, manageToken };
}
export function readFreeSite(slug, options = {}) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug || '')) return null;
  try { return JSON.parse(readFileSync(join(options.dir || freeSitesDir(options.config), `${slug}.json`), 'utf8')); }
  catch { return null; }
}
export function updateFreeSite(slug, patch, options = {}) {
  const dir = options.dir || freeSitesDir(options.config);
  const rec = readFreeSite(slug, { dir });
  if (!rec) return null;
  const next = { ...rec, ...patch, updatedAt: new Date().toISOString() };
  writeFileSync(join(dir, `${slug}.json`), JSON.stringify(next));
  return next;
}
export function checkManageToken(record, token) {
  if (!record?.manageTokenHash || !token) return false;
  const a = Buffer.from(record.manageTokenHash), b = Buffer.from(hash(token));
  return a.length === b.length && timingSafeEqual(a, b);
}
