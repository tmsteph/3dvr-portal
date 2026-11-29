import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import SEA from 'gun/sea.js';

import { createNamesHandler, NAMES_ACTIONS, NAMES_AUTH_SCOPE } from '../src/names/handler.js';
import { createNameRegistry } from '../src/names/registry.js';
import { decideNameHostRoute, FIRST_PARTY_LABELS } from '../src/names/routing.js';
import {
  isReservedName,
  nameFromHost,
  RESERVED_NAMES,
  validateName,
  validateRedirectUrl
} from '../src/names/validation.js';

const ORIGIN = 'https://portal.3dvr.tech';
const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

async function tempRegistry() {
  const dir = await mkdtemp(join(tmpdir(), '3dvr-names-test-'));
  return createNameRegistry({ path: join(dir, 'names-registry.json') });
}

function mockRes() {
  return {
    statusCode: 0,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; }
  };
}

async function signedBody(pair, action, extra = {}) {
  const payload = {
    scope: NAMES_AUTH_SCOPE,
    action,
    alias: 'member@3dvr',
    pub: pair.pub,
    origin: ORIGIN,
    iat: Date.now(),
    ...extra
  };
  return {
    authPub: pair.pub,
    authProof: await SEA.sign(payload, pair),
    origin: ORIGIN,
    ...extra
  };
}

function makeHandler(registry, pairOptions = {}) {
  return createNamesHandler({
    registry,
    config: { PORTAL_ORIGIN: ORIGIN },
    ...pairOptions
  });
}

test('name validation accepts plain member names and normalizes case', () => {
  assert.deepEqual(validateName('alice'), { ok: true, status: 'valid', name: 'alice', reason: '' });
  assert.equal(validateName('Alice').name, 'alice');
  assert.equal(validateName('  print-shop9 ').ok, true);
  assert.equal(validateName('a').ok, true);
  assert.equal(validateName('x'.repeat(30)).ok, true);
});

test('name validation rejects malformed names', () => {
  assert.equal(validateName('').status, 'invalid');
  assert.equal(validateName('x'.repeat(31)).status, 'invalid');
  assert.equal(validateName('-alice').status, 'invalid');
  assert.equal(validateName('alice-').status, 'invalid');
  assert.equal(validateName('al ice').status, 'invalid');
  assert.equal(validateName('al_ice').status, 'invalid');
  assert.equal(validateName('alice.3dvr').status, 'invalid');
});

test('reserved names are refused as reserved, never invalid or available', () => {
  for (const reserved of ['portal', 'mail', 'names', 'operator', 'gun', 'postmaster', 'selfhost', 'apefrequency']) {
    assert.equal(validateName(reserved).status, 'reserved', reserved);
    assert.equal(isReservedName(reserved), true, reserved);
  }
  assert.equal(isReservedName('alice'), false);
});

test('every first-party host label is reserved, unclaimable, and passes through', async () => {
  const registry = await tempRegistry();
  for (const label of FIRST_PARTY_LABELS) {
    assert.equal(RESERVED_NAMES.has(label), true, label);
    assert.equal(isReservedName(label), true, label);
    assert.equal(validateName(label).status, 'reserved', label);
    assert.equal((await registry.check(label)).status, 'reserved', label);
    const claim = await registry.claim({ name: label, ownerPub: 'pub-a', targetType: 'space' });
    assert.equal(claim.ok, false, label);
    assert.equal(claim.status, 'reserved', label);
    assert.equal(
      decideNameHostRoute({ hostname: `${label}.3dvr.tech`, record: null }).type,
      'passthrough',
      label
    );
  }
});

test('redirect targets must be http or https URLs', () => {
  assert.equal(validateRedirectUrl('https://example.com/you').ok, true);
  assert.equal(validateRedirectUrl('http://example.com').ok, true);
  assert.equal(validateRedirectUrl('').ok, false);
  assert.equal(validateRedirectUrl('not a url').ok, false);
  assert.equal(validateRedirectUrl('ftp://example.com').ok, false);
  assert.equal(validateRedirectUrl('javascript:alert(1)').ok, false);
});

test('nameFromHost only reads single labels under 3dvr.tech', () => {
  assert.equal(nameFromHost('alice.3dvr.tech'), 'alice');
  assert.equal(nameFromHost('ALICE.3dvr.tech:8443'), 'alice');
  assert.equal(nameFromHost('3dvr.tech'), null);
  assert.equal(nameFromHost('a.b.3dvr.tech'), null);
  assert.equal(nameFromHost('alice.example.com'), null);
});

test('registry claim, check, and release follow ownership', async () => {
  const registry = await tempRegistry();
  assert.equal((await registry.check('alice')).status, 'available');

  const claimed = await registry.claim({ name: 'alice', ownerPub: 'pub-a', targetType: 'space' });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.record.fqdn, 'alice.3dvr.tech');
  assert.equal(claimed.record.dnsStatus, 'pending');

  assert.equal((await registry.check('alice')).status, 'claimed');
  const second = await registry.claim({ name: 'alice', ownerPub: 'pub-b', targetType: 'space' });
  assert.equal(second.ok, false);
  assert.equal(second.status, 'claimed');

  const wrongOwner = await registry.release({ name: 'alice', ownerPub: 'pub-b' });
  assert.equal(wrongOwner.ok, false);
  assert.equal(wrongOwner.status, 'forbidden');
  assert.equal((await registry.check('alice')).status, 'claimed');

  assert.deepEqual((await registry.listByOwner('pub-a')).map(r => r.name), ['alice']);
  assert.deepEqual(await registry.listByOwner('pub-b'), []);

  const released = await registry.release({ name: 'alice', ownerPub: 'pub-a' });
  assert.equal(released.ok, true);
  assert.equal((await registry.check('alice')).status, 'available');
});

test('registry refuses reserved and invalid claims', async () => {
  const registry = await tempRegistry();
  assert.equal((await registry.claim({ name: 'portal', ownerPub: 'pub-a', targetType: 'space' })).status, 'reserved');
  assert.equal((await registry.claim({ name: 'bad name', ownerPub: 'pub-a', targetType: 'space' })).status, 'invalid');
  assert.equal((await registry.check('portal')).status, 'reserved');
});

test('handler claims a name from a signed proof and lists it for its owner', async () => {
  const registry = await tempRegistry();
  const handler = makeHandler(registry);
  const pair = await SEA.pair();

  const claimRes = mockRes();
  await handler({
    method: 'POST',
    query: { route: 'claim' },
    headers: {},
    body: await signedBody(pair, NAMES_ACTIONS.claim, { name: 'alice', targetType: 'space', targetUrl: '' })
  }, claimRes);
  assert.equal(claimRes.statusCode, 201);
  assert.equal(claimRes.payload.ok, true);
  assert.equal(claimRes.payload.claim.ownerPub, pair.pub);
  // No VERCEL_API_TOKEN in the test config, so DNS stays pending and the
  // claim still succeeds.
  assert.equal(claimRes.payload.claim.dnsStatus, 'pending');

  const mineRes = mockRes();
  await handler({
    method: 'POST',
    query: { route: 'mine' },
    headers: {},
    body: await signedBody(pair, NAMES_ACTIONS.mine)
  }, mineRes);
  assert.equal(mineRes.statusCode, 200);
  assert.deepEqual(mineRes.payload.names.map(r => r.name), ['alice']);

  const stranger = await SEA.pair();
  const strangerRes = mockRes();
  await handler({
    method: 'POST',
    query: { route: 'mine' },
    headers: {},
    body: await signedBody(stranger, NAMES_ACTIONS.mine)
  }, strangerRes);
  assert.deepEqual(strangerRes.payload.names, []);
});

test('handler rejects unsigned, wrong-action, and mismatched claims', async () => {
  const registry = await tempRegistry();
  const handler = makeHandler(registry);
  const pair = await SEA.pair();

  const unsignedRes = mockRes();
  await handler({
    method: 'POST',
    query: { route: 'claim' },
    headers: {},
    body: { name: 'alice', targetType: 'space' }
  }, unsignedRes);
  assert.equal(unsignedRes.statusCode, 401);

  const wrongActionRes = mockRes();
  await handler({
    method: 'POST',
    query: { route: 'claim' },
    headers: {},
    body: await signedBody(pair, NAMES_ACTIONS.mine, { name: 'alice', targetType: 'space', targetUrl: '' })
  }, wrongActionRes);
  assert.equal(wrongActionRes.statusCode, 401);

  // Body disagrees with the signed proof: the proof wins and the call fails.
  const mismatched = await signedBody(pair, NAMES_ACTIONS.claim, { name: 'alice', targetType: 'space', targetUrl: '' });
  mismatched.name = 'mallory';
  const mismatchRes = mockRes();
  await handler({ method: 'POST', query: { route: 'claim' }, headers: {}, body: mismatched }, mismatchRes);
  assert.equal(mismatchRes.statusCode, 400);
  assert.equal((await registry.check('alice')).status, 'available');
  assert.equal((await registry.check('mallory')).status, 'available');
});

test('handler release honors ownership end to end', async () => {
  const registry = await tempRegistry();
  const handler = makeHandler(registry);
  const owner = await SEA.pair();
  const stranger = await SEA.pair();

  const claimRes = mockRes();
  await handler({
    method: 'POST',
    query: { route: 'claim' },
    headers: {},
    body: await signedBody(owner, NAMES_ACTIONS.claim, {
      name: 'printshop',
      targetType: 'redirect',
      targetUrl: 'https://example.com/shop'
    })
  }, claimRes);
  assert.equal(claimRes.statusCode, 201);
  assert.equal(claimRes.payload.claim.targetUrl, 'https://example.com/shop');

  const strangerRelease = mockRes();
  await handler({
    method: 'POST',
    query: { route: 'release' },
    headers: {},
    body: await signedBody(stranger, NAMES_ACTIONS.release, { name: 'printshop' })
  }, strangerRelease);
  assert.equal(strangerRelease.statusCode, 403);

  const ownerRelease = mockRes();
  await handler({
    method: 'POST',
    query: { route: 'release' },
    headers: {},
    body: await signedBody(owner, NAMES_ACTIONS.release, { name: 'printshop' })
  }, ownerRelease);
  assert.equal(ownerRelease.statusCode, 200);
  assert.equal((await registry.check('printshop')).status, 'available');
});

test('handler check and tls-ask answer from the registry', async () => {
  const registry = await tempRegistry();
  const handler = makeHandler(registry);
  await registry.claim({ name: 'alice', ownerPub: 'pub-a', targetType: 'space' });

  const checkRes = mockRes();
  await handler({ method: 'GET', query: { route: 'check', name: 'alice' }, headers: {} }, checkRes);
  assert.equal(checkRes.payload.status, 'claimed');

  const openRes = mockRes();
  await handler({ method: 'GET', query: { route: 'check', name: 'openwave' }, headers: {} }, openRes);
  assert.equal(openRes.payload.status, 'available');
  assert.equal(openRes.payload.fqdn, 'openwave.3dvr.tech');

  const reservedRes = mockRes();
  await handler({ method: 'GET', query: { route: 'check', name: 'portal' }, headers: {} }, reservedRes);
  assert.equal(reservedRes.payload.status, 'reserved');

  const tlsYes = mockRes();
  await handler({ method: 'GET', query: { route: 'tls-ask', domain: 'alice.3dvr.tech' }, headers: {} }, tlsYes);
  assert.equal(tlsYes.statusCode, 200);

  const tlsNo = mockRes();
  await handler({ method: 'GET', query: { route: 'tls-ask', domain: 'openwave.3dvr.tech' }, headers: {} }, tlsNo);
  assert.equal(tlsNo.statusCode, 404);

  const tlsFirstParty = mockRes();
  await handler({ method: 'GET', query: { route: 'tls-ask', domain: 'portal.3dvr.tech' }, headers: {} }, tlsFirstParty);
  assert.equal(tlsFirstParty.statusCode, 404);
});

test('host routing decisions cover first-party, claimed, and open names', () => {
  const redirect = { name: 'alice', targetType: 'redirect', targetUrl: 'https://example.com/alice' };
  const space = { name: 'bob', targetType: 'space' };

  assert.deepEqual(decideNameHostRoute({ hostname: 'portal.3dvr.tech', record: null }), { type: 'passthrough' });
  assert.deepEqual(decideNameHostRoute({ hostname: '3dvr.tech', record: null }), { type: 'passthrough' });
  assert.deepEqual(decideNameHostRoute({ hostname: 'example.com', record: null }), { type: 'passthrough' });
  assert.deepEqual(decideNameHostRoute({ hostname: 'a.b.3dvr.tech', record: null }), { type: 'passthrough' });
  assert.deepEqual(decideNameHostRoute({ hostname: 'crm.3dvr.tech', record: null }), { type: 'passthrough' });

  assert.deepEqual(
    decideNameHostRoute({ hostname: 'alice.3dvr.tech', record: redirect }),
    { type: 'redirect', name: 'alice', location: 'https://example.com/alice' }
  );
  assert.equal(decideNameHostRoute({ hostname: 'bob.3dvr.tech', record: space }).type, 'space');
  assert.deepEqual(decideNameHostRoute({ hostname: 'openwave.3dvr.tech', record: null }), { type: 'available', name: 'openwave' });
  // A record for a different name never routes this host.
  assert.deepEqual(decideNameHostRoute({ hostname: 'alice.3dvr.tech', record: space }), { type: 'available', name: 'alice' });
});

test('names page, launcher entries, and shared module wiring are in place', async () => {
  const page = await read('names/index.html');
  assert.match(page, /id="check-form"/);
  assert.match(page, /id="claim-button"/);
  assert.match(page, /id="mine-list"/);
  assert.match(page, /Your name, on the web/);

  const app = await read('names/app.js');
  assert.match(app, /createSignedPortalProof/);
  assert.match(app, /portal-names/);
  assert.match(app, /from '..\/src\/names\/validation\.js'/);

  const policy = await read('scripts/self-host-static-policy.mjs');
  assert.match(policy, /'\/src\/names\/validation\.js'/);

  const search = await read('operator/app-search.js');
  assert.match(search, /href: '\/names\/'/);

  const home = await read('index.html');
  assert.match(home, /href="\/names\/"/);

  const manifest = JSON.parse(await read('app-manifests/names.webmanifest'));
  assert.equal(manifest.start_url, '/names/?source=pwa');

  const server = await read('scripts/self-host-server.mjs');
  assert.match(server, /\/api\/names\/claim/);
  assert.match(server, /decideNameHostRoute/);
});
