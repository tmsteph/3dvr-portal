import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

const html = await readFile(new URL('../free-page/index.html', import.meta.url), 'utf8');
const script = await readFile(new URL('../free-page/app.js', import.meta.url), 'utf8');
const previewHtml = await readFile(new URL('../free-page/preview/index.html', import.meta.url), 'utf8');
const previewScript = await readFile(new URL('../free-page/preview/app.js', import.meta.url), 'utf8');
const launchHtml = await readFile(new URL('../new-business-launch/index.html', import.meta.url), 'utf8');
const templateHtml = await readFile(new URL('../free-sites/_template.html', import.meta.url), 'utf8');
const styles = await readFile(new URL('../free-page/styles.css', import.meta.url), 'utf8');
const previewStyles = await readFile(new URL('../free-page/preview/styles.css', import.meta.url), 'utf8');
const demoStyles = await readFile(new URL('../free-page/demo/demo.css', import.meta.url), 'utf8');
const demoPages = {
  'food-truck': await readFile(new URL('../free-page/demo/food-truck.html', import.meta.url), 'utf8'),
  barber: await readFile(new URL('../free-page/demo/barber.html', import.meta.url), 'utf8'),
  cleaning: await readFile(new URL('../free-page/demo/cleaning.html', import.meta.url), 'utf8')
};

test('free page offer promises a real free live website', () => {
  assert.match(html, /Get a free one-page website, instantly/);
  assert.match(html, /No approval wait/);
  assert.match(html, /publishes it instantly on a free 3DVR directory address/);
  assert.match(html, /email you the live link/);
  assert.match(html, /Publish my free site instantly/);
  assert.match(html, /Keep the simple directory site at no charge/);
  assert.doesNotMatch(html, /Finish and publish the page for \$300/);
  assert.match(html, /3dvr\.tech@gmail\.com/);
  assert.match(html, /name="email" type="email"[^>]*required/);
  assert.match(html, /A tiny site can still do the important job/);
  assert.match(html, /googletagmanager\.com\/gtag\/js\?id=G-96XRKQ5L65/);
  assert.match(html, /gtag\('config', 'G-96XRKQ5L65'\)/);
  assert.match(html, /cdn\.jsdelivr\.net\/npm\/gun\/gun\.js/);
  assert.match(html, /\.\.\/gun-init\.js/);
});

test('personalized preview is noindex and agrees the simple hosted site is free', () => {
  assert.match(previewHtml, /noindex,nofollow/);
  assert.match(previewHtml, /publish the simple one-page version for free/i);
  assert.match(previewHtml, /simple 3DVR-hosted site is free to keep/i);
  assert.doesNotMatch(previewHtml, /publish this direction for \$300/i);
  assert.match(previewHtml, /Reply about my site/);
  assert.match(previewHtml, /class="brand" href="\.\.\/"[^>]*><span>3dvr<\/span><\/a>/);
  assert.match(previewHtml, /id="contactButton"/);
  assert.match(previewHtml, /data-business/);
  assert.match(previewScript, /textContent = business/);
  assert.match(previewScript, /track\('preview_view'\)/);
  assert.match(previewScript, /track\('claim_intent'\)/);
  assert.match(previewScript, /window\.location\.hash/);
  assert.match(previewScript, /mailto:\$\{contactEmail\}/);
  assert.doesNotMatch(previewScript, /searchParams\.get\('email'\)/);
  assert.doesNotMatch(previewScript, /innerHTML/);
  assert.match(previewHtml, /Free website offer from/);
});

test('new business launch keeps basic hosting free and sells support separately', () => {
  assert.match(launchHtml, /publish it on a 3DVR-hosted address.*live link for free/s);
  assert.match(launchHtml, /simple one-page 3DVR-hosted site stays free/i);
  assert.match(launchHtml, /Pay for help, not basic hosting/);
  assert.match(launchHtml, /Light support/);
  assert.doesNotMatch(launchHtml, /\$5\/mo<\/strong> keeps your page live/);
  assert.match(launchHtml, /"Free one-page website", "price": "0"/);
});

test('free site automation has a deterministic reusable template', () => {
  for (const placeholder of [
    '{{BUSINESS_NAME}}',
    '{{META_DESCRIPTION}}',
    '{{TAGLINE}}',
    '{{PRIMARY_URL}}',
    '{{PRIMARY_LABEL}}',
    '{{CONTACT_EMAIL}}',
    '{{SECTION_HEADING}}',
    '{{SECTION_BODY}}'
  ]) {
    assert.match(templateHtml, new RegExp(placeholder.replace(/[{}]/g, '\\$&')));
  }
  assert.match(templateHtml, /Free site hosted by/);
});

test('free page layouts contain folded-phone overflow guards', () => {
  for (const css of [styles, previewStyles]) {
    assert.match(css, /overflow-x:\s*clip/);
    assert.match(css, /@media \(max-width: 360px\)/);
    assert.match(css, /overflow-wrap:\s*anywhere/);
    assert.match(css, /min-width:\s*0/);
  }
});

test('free page brief submits directly for instant publishing with email fallback', () => {
  assert.match(script, /\/api\/calendar\/reminder-email/);
  assert.match(script, /mode: 'free-site-request'/);
  assert.match(script, /submitDirectRequest/);
  assert.match(script, /mailto:/);
  assert.match(script, /Free 3DVR website request/);
  assert.match(script, /3dvr\.tech@gmail\.com/);
  assert.match(script, /build the smallest useful version and email me the live URL/i);
  assert.match(script, /gtag\('event', 'generate_lead'/);
  assert.match(script, /method: 'free_live_site_direct'/);
  assert.match(script, /trackFirstPartyEvent\('page_view'\)/);
  assert.match(script, /trackFirstPartyEvent\('generate_lead'\)/);
  assert.match(script, /saveBriefToCrm/);
  assert.match(script, /3dvr-crm/);
  assert.match(script, /crm-touch-log/);
  assert.match(script, /Lead captured for automated build and email delivery/);
  assert.match(html, /Submit once\. Live right away\./);
  assert.match(html, /no approval wait/i);
  assert.match(html, /name="website"[^>]*hidden/);
});

test('free page offers one-click sample sites before the brief form', () => {
  assert.match(html, /id="demo"/);
  assert.match(html, /See one first/);
  assert.match(html, /Sample · Food truck/);
  assert.match(html, /Sample · Barber shop/);
  assert.match(html, /Sample · Home cleaning/);
  assert.match(html, /href="\.\/demo\/food-truck\.html"/);
  assert.match(html, /href="\.\/demo\/barber\.html"/);
  assert.match(html, /href="\.\/demo\/cleaning\.html"/);
  assert.ok(
    html.indexOf('id="demo"') < html.indexOf('id="brief"'),
    'demo section must come before the brief form in reading order'
  );
  assert.match(styles, /\.demo-open/);
});

test('sample demo sites are complete, noindex, clearly samples, and hand back to a prefilled brief', () => {
  const expectations = {
    'food-truck': { name: /Sol Taco Truck/, offer: /I run a food truck/ },
    barber: { name: /North Park Barber Co\./, offer: /I run a barber shop/ },
    cleaning: { name: /BrightNest Home Cleaning/, offer: /I run a home cleaning service/ }
  };
  for (const [slug, demoHtml] of Object.entries(demoPages)) {
    const expected = expectations[slug];
    assert.match(demoHtml, /noindex,nofollow/, `${slug} must be noindex`);
    assert.match(demoHtml, /Sample website/, `${slug} must be marked as a sample`);
    assert.match(demoHtml, /invented for demonstration/, `${slug} must say its details are invented`);
    assert.match(demoHtml, expected.name, `${slug} must show its sample business name`);
    assert.match(demoHtml, /Hours/, `${slug} must show hours`);
    assert.match(demoHtml, /href="tel:\+1/, `${slug} must have a working call action`);
    assert.match(demoHtml, /Get yours free/, `${slug} must offer the free-site call to action`);
    const cta = demoHtml.match(/href="\.\.\/\?offer=([^"#]+)#brief"/);
    assert.ok(cta, `${slug} must link back to the brief with an offer prefill`);
    assert.match(decodeURIComponent(cta[1]), expected.offer, `${slug} prefill must describe its business type`);
  }
  assert.match(demoStyles, /\.sample-bar/);
  assert.match(demoStyles, /overflow-x:\s*clip/);
  assert.match(script, /prefillOfferFromLink/);
  assert.match(script, /URLSearchParams\(window\.location\.search\)\.get\('offer'\)/);
});

test('free page leads with the samples and links them from inside the brief', () => {
  assert.match(html, /Get a free one-page website/);
  assert.match(html, /Tap a sample, see a finished site/);
  assert.match(html, /class="hero-samples"/);
  assert.ok(
    html.indexOf('id="demo"') < html.indexOf('id="how"'),
    'samples must sit in the hero, before the how-it-works section'
  );
  assert.match(html, /Not sure what to write\? Start from a sample/);
  assert.match(styles, /\.hero-samples/);
  assert.match(styles, /\.sample-strip/);
});

test("free page states the expanded free plan and the member lane honestly", () => {
  assert.match(html, /id="plans"/);
  assert.match(html, /Free forever\. Member when you want more\./);
  assert.match(html, /An instant free directory page: portal\.3dvr\.tech\/sites\/you\/, no approval wait/);
  assert.match(html, /Claim your name: <a href="\.\.\/names\/">you\.3dvr\.tech<\/a>/);
  assert.ok(
    html.indexOf('Member · $5/mo') < html.indexOf('Claim your name'),
    'the you.3dvr.tech name must be promised under Member, not Free'
  );
  assert.match(html, /Download your sample site and host it anywhere/);
  assert.match(html, /A Portal account with the basic apps/);
  assert.ok(html.includes('Member · $5/mo'));
  assert.match(html, /mailbox at yourname@3dvr\.tech, included with the plan and set up on request/);
  assert.match(html, /Point your name at your own hosting, set up with you on request/);
  assert.match(html, /no sample banner/);
});

test('free page replaces the brief form with an unmissable confirmation panel on success', () => {
  assert.match(html, /id="freePageConfirmation"[^>]*hidden/);
  assert.match(html, /confirm-heading">Your site is going live/);
  assert.match(html, /Instant means instant: no approval queue/);
  assert.match(html, /Check your email for the live link/);
  assert.match(script, /freePageConfirmation/);
  assert.match(script, /function showConfirmation\(email, liveUrl\)/);
  assert.match(script, /showConfirmation\(leadEmail, result\.url\);/);
  assert.match(styles, /\.confirm-card/);
  assert.match(styles, /\.confirm-card\[hidden\]/);
});

test('free page confirmation echoes the delivery email and offers a wrong-email path', () => {
  assert.match(html, /id="confirmationEmail"/);
  assert.match(html, /We’ll send your live link to/);
  assert.match(html, /id="confirmationReset"/);
  assert.match(html, /Wrong email\? Submit again/);
  assert.match(script, /confirmationReset/);
  assert.match(script, /showBriefFormAgain/);
  assert.match(script, /confirmationEmail\.textContent = liveUrl || email/);
  assert.match(styles, /\.confirm-email/);
});

test('free page warns on placeholder emails without hard-blocking the submit', () => {
  assert.match(html, /id="emailWarning"/);
  assert.match(script, /function looksLikePlaceholderEmail/);
  assert.match(script, /example\\\./);
  assert.match(script, /showPlaceholderEmailWarning/);
  assert.match(script, /tap submit again to send it anyway/);
  assert.match(script, /placeholderWarningEmail !== leadEmail/);
  assert.match(styles, /\.email-warning/);
});

test('free page signup stores tags as a comma-separated string, never an array', () => {
  // Gun rejects raw arrays in a put ("Invalid data: Array") and the CRM
  // reads tags as a comma-separated string. Same bug as crew-availability
  // (PR #4019); pin the format down so it cannot regress silently.
  assert.match(script, /tags: 'free-site, inbound, automated-build'/);
  assert.doesNotMatch(script, /tags: \[/);
});
