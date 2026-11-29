// Host routing decisions for member names, as a pure function so tests can
// exercise every branch without a server.
//
// The self-host server asks: "this request arrived on <host> and the
// registry holds <record> for its label — what should happen?" Known
// first-party hosts always pass through to the normal portal routing, even
// though they can never be claimed (they are all reserved names too).

import { nameFromHost, normalizeName } from './validation.js';

export const FIRST_PARTY_LABELS = new Set([
  // Named in the Names v1 spec.
  'portal', 'operator', 'helm', 'ladies', 'calendar', 'meet', 'mail',
  'apefrequency', 'esai', 'www',
  // Hosts the self-host server already rewrites to first-party apps.
  'crm', 'purpose', 'growth', 'danny', 'thomas-av', 'thomas-cs', 'wenzo',
  'selfhost'
]);

// decision: { type: 'passthrough' }
//         | { type: 'redirect', name, location }
//         | { type: 'space', name, record }
//         | { type: 'sample', name, record }
//         | { type: 'available', name }
export function decideNameHostRoute({ hostname = '', record = null } = {}) {
  const label = nameFromHost(hostname);
  if (!label) return { type: 'passthrough' };
  if (FIRST_PARTY_LABELS.has(label)) return { type: 'passthrough' };
  if (record && normalizeName(record.name) === label) {
    if (record.targetType === 'redirect' && record.targetUrl) {
      return { type: 'redirect', name: label, location: record.targetUrl };
    }
    if (record.targetType === 'sample') {
      return { type: 'sample', name: label, record };
    }
    return { type: 'space', name: label, record };
  }
  return { type: 'available', name: label };
}

function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function pageShell({ title, heading, body }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #08111b; color: #f8fbff; font: 17px/1.6 system-ui, sans-serif; padding: 24px; box-sizing: border-box; }
  main { max-width: 34rem; text-align: center; }
  h1 { font-size: clamp(1.8rem, 6vw, 2.6rem); line-height: 1.15; margin: 0 0 12px; }
  p { color: #a8bacb; margin: 0 0 14px; }
  a { color: #80efd2; }
  .cta { display: inline-block; margin-top: 10px; padding: 12px 20px; border: 1px solid #26394d; border-radius: 999px; background: #0f1c2a; color: #f8fbff; text-decoration: none; }
  .cta:hover { border-color: #80efd2; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(heading)}</h1>
${body}
</main>
</body>
</html>
`;
}

export function renderNameSpacePage(record = {}) {
  const fqdn = escapeHtml(record.fqdn || `${normalizeName(record.name)}.3dvr.tech`);
  return pageShell({
    title: fqdn,
    heading: fqdn,
    body: `<p>This corner of the web belongs to a 3DVR member.</p>
<p>Their space is still taking shape. Come back soon, or start your own.</p>
<p><a class="cta" href="https://portal.3dvr.tech/names/">Claim your own name</a></p>
<p><a href="https://portal.3dvr.tech">Visit the 3DVR Portal</a></p>`
  });
}

export function renderNameAvailablePage(name = '') {
  const label = normalizeName(name);
  const fqdn = escapeHtml(`${label}.3dvr.tech`);
  return pageShell({
    title: `${fqdn} is open`,
    heading: `${fqdn} is still open`,
    body: `<p>Nobody has claimed this name yet. It could be yours: one name, one owner, yours for as long as you want it.</p>
<p><a class="cta" href="https://portal.3dvr.tech/names/?claim=${encodeURIComponent(label)}">Claim ${fqdn}</a></p>
<p><a href="https://portal.3dvr.tech">Visit the 3DVR Portal</a></p>`
  });
}
