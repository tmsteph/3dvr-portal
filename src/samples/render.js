// Renderer for one-click sample sites. Pure: a stored sample record goes
// in, one complete self-contained HTML page comes out. The page carries no
// external assets, so the exact file a visitor sees is the file the
// "Take it anywhere" download hands them — host it free on GitHub Pages or
// Vercel, or keep it here. Styling follows the delivered free-site template
// (free-sites/_template.html) and the free-page demo sites.

export const MEMBER_PLAN_URL = 'https://buy.stripe.com/3cIbJ15XEg4zcJh3c0c7u0v';
export const BUILDER_PLAN_URL = 'https://buy.stripe.com/6oUfZh71IdWraB95k8c7u0w';
export const FREE_PAGE_URL = 'https://portal.3dvr.tech/free-page/';

function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

const STYLES = `
:root {
  color-scheme: dark;
  --bg: #07111d;
  --card: rgba(255, 255, 255, 0.08);
  --line: rgba(255, 255, 255, 0.16);
  --text: #f7fbff;
  --muted: #b9c6d4;
  --accent: #69f0d2;
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; overflow-x: clip; }
body {
  margin: 0;
  min-height: 100vh;
  overflow-x: clip;
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: var(--text);
  background:
    radial-gradient(circle at 15% 15%, rgba(48, 190, 170, 0.22), transparent 35%),
    radial-gradient(circle at 85% 80%, rgba(74, 112, 255, 0.2), transparent 40%),
    var(--bg);
}
a { color: inherit; }
h1, h2, p, li { overflow-wrap: anywhere; }
.sample-bar {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem 1rem;
  padding: 0.7rem max(1rem, calc((100% - 920px) / 2));
  border-bottom: 1px solid var(--line);
  background: rgba(7, 17, 29, 0.92);
  backdrop-filter: blur(10px);
  font-size: 0.9rem;
}
.sample-bar p { margin: 0; color: var(--muted); line-height: 1.5; }
.sample-bar p strong { color: var(--text); }
.sample-actions { display: flex; flex-wrap: wrap; gap: 0.45rem; }
.sample-actions a {
  flex-shrink: 0;
  padding: 0.45rem 0.9rem;
  border: 1px solid var(--line);
  border-radius: 999px;
  color: var(--text);
  font-weight: 800;
  text-decoration: none;
}
.sample-actions a.primary { border-color: transparent; background: var(--accent); color: #04110e; }
main { width: min(100% - 2rem, 920px); margin: 0 auto; padding: 3.5rem 0 3rem; }
.eyebrow {
  margin: 0 0 1rem;
  color: var(--accent);
  font-size: 0.82rem;
  font-weight: 800;
  letter-spacing: 0.16em;
  text-transform: uppercase;
}
h1 { max-width: 13ch; margin: 0; font-size: clamp(3rem, 10vw, 6.5rem); line-height: 0.95; letter-spacing: -0.055em; }
.lede { max-width: 680px; margin: 1.5rem 0 0; color: var(--muted); font-size: clamp(1.1rem, 2.5vw, 1.35rem); line-height: 1.65; }
.actions { display: flex; flex-wrap: wrap; gap: 0.8rem; margin-top: 2rem; }
.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 48px;
  padding: 0.8rem 1.15rem;
  border: 1px solid var(--line);
  border-radius: 999px;
  text-decoration: none;
  font-weight: 800;
}
.button.primary { border-color: transparent; background: var(--accent); color: #04110e; }
.panel {
  margin-top: 3.5rem;
  padding: clamp(1.4rem, 4vw, 2.2rem);
  border: 1px solid var(--line);
  border-radius: 28px;
  background: var(--card);
  backdrop-filter: blur(14px);
}
.panel h2 { margin: 0 0 0.8rem; font-size: clamp(1.8rem, 4vw, 2.5rem); letter-spacing: -0.03em; }
.panel > p { margin: 0; color: var(--muted); line-height: 1.75; }
.services { display: grid; gap: 0; margin: 0.5rem 0 0; padding: 0; list-style: none; }
.services li { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem; padding: 0.85rem 0; border-bottom: 1px solid var(--line); }
.services li:last-child { border-bottom: 0; padding-bottom: 0; }
.services .item strong { display: block; font-size: 1.05rem; }
.services .item span { color: var(--muted); font-size: 0.92rem; line-height: 1.5; }
.services .price { flex-shrink: 0; color: var(--accent); font-weight: 800; white-space: nowrap; }
.hours { display: grid; margin-top: 0.5rem; }
.hours .row { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem; padding: 0.7rem 0; border-bottom: 1px solid var(--line); }
.hours .row:last-child { border-bottom: 0; padding-bottom: 0; }
.hours .row strong { flex-shrink: 0; }
.hours .row span { color: var(--muted); text-align: right; line-height: 1.5; }
.panel .note { margin-top: 1.1rem; color: var(--muted); line-height: 1.7; }
.cta-panel { border-color: rgba(105, 240, 210, 0.45); }
.plans { display: grid; gap: 0.8rem; margin-top: 1.4rem; }
.plan {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem 1rem;
  padding: 1rem 1.1rem;
  border: 1px solid var(--line);
  border-radius: 18px;
}
.plan strong { display: block; font-size: 1.05rem; }
.plan span { color: var(--muted); font-size: 0.92rem; line-height: 1.5; }
.freedom { margin-top: 1.4rem; color: var(--muted); line-height: 1.7; }
footer {
  width: min(100% - 2rem, 920px);
  margin: 0 auto;
  padding: 1rem 0 3rem;
  color: var(--muted);
  font-size: 0.9rem;
  line-height: 1.6;
}
footer a { color: var(--accent); }
@media (max-width: 480px) {
  main { padding-top: 2.5rem; }
  .services li, .hours .row { flex-direction: column; gap: 0.25rem; }
  .hours .row span { text-align: left; }
  .actions .button { width: 100%; }
}
`;

export function briefUrlForSample(sample = {}) {
  const offer = String(sample.briefOffer || '').trim();
  return offer
    ? `${FREE_PAGE_URL}?offer=${encodeURIComponent(offer)}#brief`
    : `${FREE_PAGE_URL}#brief`;
}

export function renderSampleSite(sample = {}) {
  const businessName = escapeHtml(sample.businessName || 'Your business');
  const briefUrl = escapeHtml(briefUrlForSample(sample));
  const madeForLine = sample.madeFor
    ? `Made for <strong>${escapeHtml(sample.madeFor)}</strong> in one click.`
    : 'Made in one click.';
  const services = (Array.isArray(sample.services) ? sample.services : []).map(item => `
        <li>
          <div class="item"><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.blurb)}</span></div>
          <span class="price">${escapeHtml(item.price)}</span>
        </li>`).join('');
  const hours = (Array.isArray(sample.hours) ? sample.hours : []).map(row => `
        <div class="row"><strong>${escapeHtml(row.day)}</strong><span>${escapeHtml(row.detail)}</span></div>`).join('');
  const phoneDigits = String(sample.phone || '').replace(/[^0-9]/g, '');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${businessName} — Sample website | 3DVR</title>
<meta name="robots" content="noindex,nofollow">
<meta name="description" content="A sample one-page website ${sample.madeFor ? `made for ${escapeHtml(sample.madeFor)} ` : ''}by 3DVR in one click, in the free one-page style.">
<style>${STYLES}</style>
</head>
<body>
  <div class="sample-bar">
    <p><strong>Your sample site is live.</strong> ${madeForLine} The details are placeholders — the shape is real, and it is yours to work on.</p>
    <div class="sample-actions">
      <a class="primary" href="${briefUrl}">Work on it</a>
      <a href="#plans">Upgrade this site</a>
      <a href="?download=1">Take it anywhere</a>
    </div>
  </div>

  <main>
    <p class="eyebrow">${escapeHtml(sample.eyebrow || '')}</p>
    <h1>${businessName}</h1>
    <p class="lede">${escapeHtml(sample.tagline || '')}</p>
    <div class="actions">
      <a class="button primary" href="tel:+1${phoneDigits}">Call ${escapeHtml(sample.phone || '')}</a>
      <a class="button" href="mailto:hello@example.com">Email us</a>
    </div>

    <section class="panel">
      <h2>What we offer</h2>
      <ul class="services">${services}
      </ul>
      <p class="note">${escapeHtml(sample.note || '')}</p>
    </section>

    <section class="panel">
      <h2>Hours &amp; where to find us</h2>
      <div class="hours">${hours}
      </div>
    </section>

    <section class="panel cta-panel" id="plans">
      <h2>Like it? Make it yours.</h2>
      <p>This sample took one click. Working on it is the next one: send the one-minute brief and 3DVR turns this shape into your real site, with your words, your prices, and your contact details. Or claim your own name and a plan, and keep building from here.</p>
      <div class="actions">
        <a class="button primary" href="${briefUrl}">Work on it</a>
      </div>
      <div class="plans">
        <div class="plan">
          <div><strong>Member — $5/mo</strong><span>Your own 3DVR name, a mailbox, and this site pointed at your name.</span></div>
          <a class="button" href="${MEMBER_PLAN_URL}">Upgrade this site</a>
        </div>
        <div class="plan">
          <div><strong>Builder — $20/mo</strong><span>Up to five names and your own domain, bought through 3DVR at cost.</span></div>
          <a class="button" href="${BUILDER_PLAN_URL}">Upgrade this site</a>
        </div>
      </div>
      <p class="freedom">No lock-in, ever: this page is one file. <a href="?download=1">Download it</a> and host it free on GitHub Pages or Vercel, or keep it here. Spreading the love is the point.</p>
    </section>
  </main>

  <footer>
    Free site hosted by <a href="https://3dvr.tech/">3DVR</a>. The owner can upgrade, move, or expand it anytime.<br>
    ${businessName} is a sample business created in one click. Names, prices, hours, and contact details are placeholders shown so you can see the shape — claim yours and make them real.
  </footer>
</body>
</html>
`;
}
