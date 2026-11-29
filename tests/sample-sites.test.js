import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createNameRegistry } from '../src/names/registry.js';
import { decideNameHostRoute } from '../src/names/routing.js';
import { validateName } from '../src/names/validation.js';
import {
  buildSampleContent,
  generateSampleName,
  sanitizeDisplayName,
  tradeById
} from '../src/samples/content.js';
import { createSampleSitesHandler } from '../src/samples/handler.js';
import { briefUrlForSample, renderSampleSite } from '../src/samples/render.js';
import { createSampleStore } from '../src/samples/store.js';

async function tempStores() {
  const dir = await mkdtemp(join(tmpdir(), '3dvr-samples-test-'));
  return {
    registry: createNameRegistry({ path: join(dir, 'names-registry.json') }),
    store: createSampleStore({ path: join(dir, 'sample-sites.json') })
  };
}

function mockRes() {
  return {
    statusCode: 0,
    payload: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
    setHeader(name, value) { this.headers[name] = value; }
  };
}

// Deterministic random source that walks a fixed sequence of values.
function sequencedRandom(values) {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}

test('generated sample names are valid, readable portal names', () => {
  for (let i = 0; i < 40; i += 1) {
    const name = generateSampleName();
    assert.match(name, /^[a-z]+-[a-z]+-\d{4}$/);
    assert.equal(validateName(name).ok, true, name);
  }
  assert.equal(generateSampleName(sequencedRandom([0, 0, 0])), 'bright-fox-1000');
});

test('display names are sanitized for headlines', () => {
  assert.equal(sanitizeDisplayName('tmsteph'), 'Tmsteph');
  assert.equal(sanitizeDisplayName('member@3dvr'), 'Member');
  assert.equal(sanitizeDisplayName('rosa.garden_care'), 'Rosa Garden Care');
  assert.equal(sanitizeDisplayName('<script>alert(1)</script>'), 'Scriptalert1script');
  assert.equal(sanitizeDisplayName(''), '');
  assert.equal(sanitizeDisplayName('!!!'), '');
});

test('anonymous samples derive the business name from the subdomain words', () => {
  const content = buildSampleContent({ name: 'bright-fox-4821', trade: tradeById('food-truck') });
  assert.equal(content.businessName, 'Bright Fox Tacos');
  assert.equal(content.madeFor, '');
  const barber = buildSampleContent({ name: 'copper-wren-1000', trade: tradeById('barber') });
  assert.equal(barber.businessName, 'Copper Wren Barber Co.');
});

test('signed-in samples carry the visitor name as the business', () => {
  const content = buildSampleContent({ name: 'bright-fox-4821', trade: tradeById('cleaning'), displayName: 'tmsteph' });
  assert.equal(content.businessName, 'Tmsteph');
  assert.equal(content.madeFor, 'Tmsteph');
});

test('sample store round-trips a created sample', async () => {
  const { store } = await tempStores();
  const created = await store.create({ name: 'bright-fox-4821', businessName: 'Bright Fox Tacos', trade: 'food-truck' });
  assert.equal(created.fqdn, 'bright-fox-4821.3dvr.tech');
  assert.ok(created.createdAt);
  const fetched = await store.get('bright-fox-4821');
  assert.equal(fetched.businessName, 'Bright Fox Tacos');
  assert.equal(await store.get('nope-nope-0000'), null);
});

test('registry accepts sample claims and routing serves them as samples', async () => {
  const { registry } = await tempStores();
  const claimed = await registry.claim({
    name: 'bright-fox-4821',
    ownerPub: 'sample-anonymous',
    targetType: 'sample',
    dnsStatus: 'pending'
  });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.record.targetType, 'sample');

  const decision = decideNameHostRoute({ hostname: 'bright-fox-4821.3dvr.tech', record: claimed.record });
  assert.equal(decision.type, 'sample');

  const spaceDecision = decideNameHostRoute({
    hostname: 'alice.3dvr.tech',
    record: { name: 'alice', targetType: 'space' }
  });
  assert.equal(spaceDecision.type, 'space');
});

test('a member name can never be taken by a sample, and a sample blocks re-claims', async () => {
  const { registry, store } = await tempStores();
  await registry.claim({ name: 'sunny-owl-2049', ownerPub: 'member-pub', targetType: 'space' });
  const handler = createSampleSitesHandler({
    registry,
    store,
    addDns: async () => 'pending',
    // First candidate collides with the member name, second is free.
    // (The trade pick consumes the first value, then three per name.)
    random: sequencedRandom([0.95, 0.9, 0.15, 0.1166, 0, 0, 0])
  });
  const res = mockRes();
  await handler({ method: 'POST', query: { route: 'create' }, body: {} }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.payload.name, 'bright-fox-1000');
  const check = await registry.check('bright-fox-1000');
  assert.equal(check.status, 'claimed');
  assert.equal(check.record.targetType, 'sample');
});

test('create endpoint builds a personalized sample for a signed-in hint', async () => {
  const { registry, store } = await tempStores();
  const audits = [];
  const handler = createSampleSitesHandler({
    registry,
    store,
    addDns: async () => 'active',
    audit: entry => audits.push(entry),
    random: sequencedRandom([0, 0, 0])
  });
  const res = mockRes();
  await handler({
    method: 'POST',
    query: { route: 'create' },
    body: { pub: 'A'.repeat(43) + '.Bcd', alias: 'tmsteph' }
  }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.payload.url, 'https://bright-fox-1000.3dvr.tech/');
  assert.equal(res.payload.businessName, 'Tmsteph');
  assert.equal(res.payload.dnsStatus, 'active');
  const stored = await store.get('bright-fox-1000');
  assert.equal(stored.creatorAlias, 'Tmsteph');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].event, 'sample-site-create');
  assert.equal(audits[0].signedIn, true);
});

test('create endpoint enforces the rate limit', async () => {
  const { registry, store } = await tempStores();
  const handler = createSampleSitesHandler({
    registry,
    store,
    protection: { consume: () => 42 },
    sourceFor: () => '203.0.113.7',
    addDns: async () => 'pending'
  });
  const res = mockRes();
  await handler({ method: 'POST', query: { route: 'create' }, body: {} }, res);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers['Retry-After'], '42');
  assert.equal(await store.get('bright-fox-1000'), null);
});

test('rendered sample is a complete, honest, no-lock-in page', () => {
  const content = buildSampleContent({ name: 'bright-fox-4821', trade: tradeById('food-truck'), displayName: 'tmsteph' });
  const html = renderSampleSite({ ...content, name: 'bright-fox-4821' });
  assert.match(html, /<title>Tmsteph — Sample website \| 3DVR<\/title>/);
  assert.match(html, /noindex,nofollow/);
  assert.match(html, /Your sample site is live/);
  assert.match(html, /Work on it/);
  assert.match(html, /Upgrade this site/);
  assert.match(html, /Take it anywhere/);
  assert.match(html, /\?download=1/);
  assert.match(html, /buy\.stripe\.com\/3cIbJ15XEg4zcJh3c0c7u0v/);
  assert.match(html, /buy\.stripe\.com\/6oUfZh71IdWraB95k8c7u0w/);
  assert.match(html, /GitHub Pages or Vercel/);
  assert.match(html, /placeholders/);
  // One self-contained file: no external stylesheets or scripts.
  assert.doesNotMatch(html, /<link[^>]+stylesheet/);
  assert.doesNotMatch(html, /<script[^>]+src=/);
});

test('rendered sample escapes identity hints', () => {
  const content = buildSampleContent({ name: 'bright-fox-4821', trade: tradeById('barber'), displayName: 'x' });
  const html = renderSampleSite({ ...content, businessName: '<img src=x onerror=alert(1)>', madeFor: '<b>bold</b>' });
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x/);
  assert.doesNotMatch(html, /<b>bold<\/b>/);
});

test('brief link prefills the trade offer', () => {
  const url = briefUrlForSample({ briefOffer: 'I run a food truck.' });
  assert.match(url, /portal\.3dvr\.tech\/free-page\/\?offer=I%20run%20a%20food%20truck\.#brief/);
});
