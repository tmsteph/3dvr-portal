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
// The offer text is parsed into structure (lede, service chips, contact card,
// link buttons) so a wall of pasted text becomes a readable page. Everything
// is escaped; only http/https/tel/mailto links are emitted, capped in count.
const URL_RE = /https?:\/\/[^\s<>"']+/gi;
const PHONE_RE = /(?:\+?\d[\d\s().-]{6,}\d)/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function linkLabel(url, before) {
  const label = String(before || '').match(/([A-Za-z][A-Za-z&-]{1,24}(?: [A-Za-z][A-Za-z&-]{1,24})?):\s*$/);
  if (label) return label[1].trim();
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean).pop();
    if (seg) return seg.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).slice(0, 32);
    return u.hostname.replace(/^www\./, '');
  } catch { return 'Website'; }
}

export function parseFreeSiteOffer(offer = '') {
  let text = String(offer || '').replace(/\s+/g, ' ').trim();
  const links = [];
  text = text.replace(URL_RE, (url, offset, whole) => {
    const clean = url.replace(/[.,;)\]]+$/, '');
    if (links.length < 6 && !links.some(l => l.url === clean)) {
      links.push({ url: clean, label: linkLabel(clean, whole.slice(Math.max(0, offset - 40), offset)) });
    }
    return ' ';
  });
  const emails = [...new Set(text.match(EMAIL_RE) || [])].slice(0, 2);
  for (const e of emails) text = text.split(e).join(' ');
  const phones = [];
  text = text.replace(PHONE_RE, (m) => {
    const digits = m.replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15 && phones.length < 3) {
      const display = m.trim().replace(/\s+/g, ' ');
      if (!phones.some(p => p.display === display)) phones.push({ display, href: `tel:${m.trim().startsWith('+') ? '+' : ''}${digits}` });
      return ' ';
    }
    return m;
  });
  text = text.replace(/\b(phone|mobile|tel|call|email|website)\s*:\s*/gi, ' ')
    .replace(/\s+([.,;])/g, '$1').replace(/([.,;])(\s*[.,;])+/g, '$1')
    .replace(/\s+/g, ' ').trim().replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, '');

  const sentences = (text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [])
    .map(s => s.trim().replace(/[.!?]+$/, '')).filter(s => s.length > 1);
  const LABEL_ONLY = /^(phone|mobile|tel|call|email|website|bookkeeping|vat|contact|address|hours)([ ,:/-]+(phone|mobile|tel|call|email|website|bookkeeping|vat|contact|address|hours))*$/i;
  const facts = [], paragraphs = [];
  let services = [], audience = '';
  const rest = [];
  for (const s of sentences) {
    if (LABEL_ONLY.test(s.replace(/:$/, '').trim())) continue;
    if (/\b(mon|tue|wed|thu|fri|sat|sun)\b.*(\d\s*(am|pm)|\d{1,2}:\d{2})/i.test(s) && s.length < 60) { facts.push({ k: 'Hours', v: s }); continue; }
    if (/^contact:/i.test(s)) { facts.push({ k: 'Contact', v: s.replace(/^contact:\s*/i, '') }); continue; }
    if (/\b\d+\+?\s*(years|employees|staff|clients|customers|reviews|stars)\b/i.test(s) && s.length < 60) { facts.push({ k: 'About', v: s }); continue; }
    if (/\b(suite|street|st|road|rd|avenue|ave|boulevard|blvd|drive|dr|lane|ln|estate|floor)\b/i.test(s)
        && /\d/.test(s) && s.length < 110) { facts.push({ k: 'Address', v: s }); continue; }
    rest.push(s);
  }
  // Long comma list in the first sentence becomes service chips.
  if (rest.length) {
    const first = rest[0];
    const m = first.match(/^(.*?)\b(?:speciali[sz]ing in|speciali[sz]es in|offering|offers|services include|including)\s+(.+)$/i);
    if (m) {
      const tail = m[2].split(/\s+for\s+/i);
      const items = tail[0].split(/,\s*|\s+and\s+/).map(x => x.trim()).filter(x => x.length > 1 && x.length < 42);
      if (items.length >= 3) {
        services = items.slice(0, 10).map(x => x.replace(/\b\w/g, c => c.toUpperCase()));
        audience = tail[1] ? `For ${tail[1].trim()}.` : '';
        rest[0] = `${m[1].trim()}${audience ? `, serving ${tail[1].trim()}` : ''}`.replace(/,\s*$/, '');
      }
    }
  }
  const lede = rest.slice(0, 2).join('. ') + (rest.length ? '.' : '');
  for (const s of rest.slice(2)) paragraphs.push(s + '.');
  return { lede, services, paragraphs, facts, links, phones, emails };
}

export function renderFreeSite(record) {
  const title = escapeSiteHtml(record.name);
  const p = parseFreeSiteOffer(record.offer);
  const brand = BRAND_WORDS.test(record.name) || /\.(com|net|org|io|cc)\b/i.test(record.name);
  const disclaimer = brand ? `<p class="disclaimer">Independent page. Not affiliated with any similarly named company or brand.</p>` : '';
  const noindex = record.verified ? '' : '<meta name="robots" content="noindex,nofollow">';
  const desc = escapeSiteHtml((p.lede || record.name).slice(0, 160).replace(/\s+\S*$/, ''));
  const ctas = [
    ...p.phones.slice(0, 1).map(ph => `<a class="btn primary" href="${escapeSiteHtml(ph.href)}">Call ${escapeSiteHtml(ph.display)}</a>`),
    ...p.links.slice(0, 2).map(l => `<a class="btn" href="${escapeSiteHtml(l.url)}" rel="noopener noreferrer">${escapeSiteHtml(l.label)}</a>`),
    ...p.emails.slice(0, 1).map(e => `<a class="btn" href="mailto:${escapeSiteHtml(e)}">Email</a>`),
  ].join('');
  const chips = p.services.length
    ? `<section><h2>Services</h2><ul class="chips">${p.services.map(s => `<li>${escapeSiteHtml(s)}</li>`).join('')}</ul></section>` : '';
  const paras = p.paragraphs.map(s => `<p>${escapeSiteHtml(s)}</p>`).join('');
  const factRows = [
    ...p.facts.map(f => `<div><dt>${escapeSiteHtml(f.k)}</dt><dd>${escapeSiteHtml(f.v)}</dd></div>`),
    ...p.phones.map(ph => `<div><dt>Phone</dt><dd><a href="${escapeSiteHtml(ph.href)}">${escapeSiteHtml(ph.display)}</a></dd></div>`),
    ...p.emails.map(e => `<div><dt>Email</dt><dd><a href="mailto:${escapeSiteHtml(e)}">${escapeSiteHtml(e)}</a></dd></div>`),
  ].join('');
  const contact = factRows ? `<section class="contact"><h2>Contact</h2><dl>${factRows}</dl></section>` : '';
  const moreLinks = p.links.length > 2
    ? `<section><h2>Links</h2><ul class="links">${p.links.slice(2).map(l => `<li><a href="${escapeSiteHtml(l.url)}" rel="noopener noreferrer">${escapeSiteHtml(l.label)}</a></li>`).join('')}</ul></section>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">${noindex}<title>${title}</title>
<meta name="description" content="${desc}">
<style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f6f3ec;color:#1d1a14}
main{max-width:720px;margin:0 auto;padding:28px 16px 40px}
.hero{background:linear-gradient(150deg,#173f35,#1f5c4d);color:#fff;border-radius:22px;padding:34px 26px}
h1{font-size:clamp(1.9rem,7vw,3rem);line-height:1.05;margin:0 0 14px;overflow-wrap:anywhere}
.lede{font-size:1.12rem;line-height:1.55;margin:0;color:#e8f0ec;overflow-wrap:anywhere}
.ctas{display:flex;flex-wrap:wrap;gap:10px;margin-top:22px}
.btn{display:inline-block;padding:13px 18px;border-radius:999px;background:#fff;color:#173f35;font-weight:650;text-decoration:none;font-size:1rem}
.btn.primary{background:#f2c14e;color:#241a02}
section{background:#fff;border:1px solid #e3dccb;border-radius:18px;padding:22px 26px;margin-top:16px}
h2{font-size:1.05rem;letter-spacing:.04em;text-transform:uppercase;color:#5c5546;margin:0 0 14px}
p{font-size:1.05rem;line-height:1.6;margin:0 0 12px;overflow-wrap:anywhere}
.chips{list-style:none;display:flex;flex-wrap:wrap;gap:8px;margin:0;padding:0}
.chips li{background:#eef4f1;border:1px solid #cfe0d8;color:#173f35;border-radius:999px;padding:8px 14px;font-size:.98rem}
dl{margin:0;display:grid;gap:14px}dt{font-size:.82rem;letter-spacing:.05em;text-transform:uppercase;color:#6b6252}
dd{margin:3px 0 0;font-size:1.05rem;line-height:1.45;overflow-wrap:anywhere}
dd a,.links a{color:#1f5c4d;font-weight:600}
.links{margin:0;padding-left:20px;line-height:1.9;font-size:1.05rem}
.disclaimer{font-size:.92rem;color:#d8e2dc;margin-top:14px}
footer{margin-top:26px;font-size:.92rem;line-height:1.6;color:#6b6252}footer a{color:#1f5c4d;font-weight:600}
</style></head>
<body><main>
<header class="hero"><h1>${title}</h1>${p.lede ? `<p class="lede">${escapeSiteHtml(p.lede)}</p>` : ''}${disclaimer}${ctas ? `<div class="ctas">${ctas}</div>` : ''}</header>
${chips}${paras ? `<section>${paras}</section>` : ''}${contact}${moreLinks}
<footer>Free one-page site by <a href="https://portal.3dvr.tech/free-page/">3DVR</a>. Want your own subdomain? That comes with the <a href="https://portal.3dvr.tech/free-page/">$5/mo membership</a>. <a href="mailto:3dvr.tech@gmail.com?subject=Report%20site%20${escapeSiteHtml(record.slug)}">Report this page</a></footer></main></body></html>`;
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
