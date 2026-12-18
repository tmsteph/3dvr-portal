import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import SEA from 'gun/sea.js';
import { createFinanceHandler } from '../src/finance/handler.js';

const ORIGIN = 'https://portal.3dvr.tech';

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end(payload) {
      this.body = payload ?? this.body;
      return this;
    },
    setHeader(key, value) {
      this.headers[key] = value;
    }
  };
}

async function makeProof(pair, overrides = {}) {
  const authProof = await SEA.sign({
    scope: 'portal-finance',
    action: 'finance-snapshot',
    alias: 'owner@3dvr',
    pub: pair.pub,
    origin: ORIGIN,
    iat: Date.now(),
    ...overrides
  }, pair);
  return {
    authPub: pair.pub,
    authProof,
    origin: ORIGIN
  };
}

async function makeHandler({ pubs, snapshot } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'finance-handler-'));
  const accessPath = join(dir, 'finance-access.json');
  const snapshotPath = join(dir, 'finance-snapshot.json');
  if (pubs !== undefined) {
    await writeFile(accessPath, JSON.stringify({ pubs }));
  }
  if (snapshot !== undefined) {
    await writeFile(snapshotPath, typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot));
  }
  return createFinanceHandler({
    config: { PORTAL_ORIGIN: ORIGIN },
    accessPath,
    snapshotPath
  });
}

function postReq(body) {
  return {
    method: 'POST',
    headers: { host: 'portal.3dvr.tech' },
    body
  };
}

test('finance handler serves the snapshot to an access-listed account', async () => {
  const pair = await SEA.pair();
  const snapshot = { generatedAt: '2026-12-04T15:45:00.000Z', balances: { checking: 745 } };
  const handler = await makeHandler({ pubs: [pair.pub], snapshot });
  const res = createMockRes();

  await handler(postReq(await makeProof(pair)), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.balances.checking, 745);
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('finance handler rejects an account that is not on the access list', async () => {
  const owner = await SEA.pair();
  const stranger = await SEA.pair();
  const handler = await makeHandler({ pubs: [owner.pub], snapshot: { secret: true } });
  const res = createMockRes();

  await handler(postReq(await makeProof(stranger)), res);

  assert.equal(res.statusCode, 403);
  assert.equal(res.body.secret, undefined);
});

test('finance handler rejects a request with no proof', async () => {
  const pair = await SEA.pair();
  const handler = await makeHandler({ pubs: [pair.pub], snapshot: { secret: true } });
  const res = createMockRes();

  await handler(postReq({}), res);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.secret, undefined);
});

test('finance handler rejects a proof made for a different action', async () => {
  const pair = await SEA.pair();
  const handler = await makeHandler({ pubs: [pair.pub], snapshot: { secret: true } });
  const res = createMockRes();

  await handler(postReq(await makeProof(pair, { action: 'names-claim' })), res);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.secret, undefined);
});

test('finance handler fails closed when the access list is missing', async () => {
  const pair = await SEA.pair();
  const handler = await makeHandler({ snapshot: { secret: true } });
  const res = createMockRes();

  await handler(postReq(await makeProof(pair)), res);

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.secret, undefined);
});

test('finance handler reports 404 when no snapshot exists yet', async () => {
  const pair = await SEA.pair();
  const handler = await makeHandler({ pubs: [pair.pub] });
  const res = createMockRes();

  await handler(postReq(await makeProof(pair)), res);

  assert.equal(res.statusCode, 404);
});

test('finance handler only accepts POST', async () => {
  const handler = await makeHandler({ pubs: [], snapshot: {} });
  const res = createMockRes();

  await handler({ method: 'GET', headers: { host: 'portal.3dvr.tech' }, body: {} }, res);

  assert.equal(res.statusCode, 405);
});
