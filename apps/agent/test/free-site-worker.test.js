const test = require('node:test');
const assert = require('node:assert/strict');
const { topicFromRequest, slugify, resolveRequestEmail, junkReason, requestFingerprint } = require('../thomas-agent/node/free-site-worker');
const { checkpointDisposition, processRequest, sendReplyWithCheckpoint, ensureState, withFulfillmentLock } = require('../thomas-agent/node/free-site-worker');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FORM_BOILERPLATE = [
  'I want a free live one-page website on a 3DVR-hosted address.',
].join('\n');

function formRequest({ name, email, description }) {
  return {
    from: email,
    subject: `Free 3DVR website request — ${name}`,
    body: [
      FORM_BOILERPLATE,
      `Name/business: ${name}`,
      `Best email for the live link: ${email}`,
      'What the website should explain:',
      description,
      'Please build the smallest useful version and email me the live URL.',
    ].join('\n'),
  };
}

test('standard free-site subject resolves to requested name', () => {
  assert.equal(topicFromRequest('Free 3DVR website request — Test', 'Please build it.'), 'Test');
  assert.equal(slugify(topicFromRequest('Free 3DVR website request — Test', 'Please build it.')), 'test');
});

test('duplicated MIME body does not duplicate the topic slug', () => {
  const topic = topicFromRequest('Make me a website', 'A website about cats A website about cats');
  assert.equal(topic, 'cats');
  assert.equal(slugify(topic), 'cats');
});

test('natural language topic remains supported', () => {
  const topic = topicFromRequest('Website', "I'd like a free website please about potatoes.");
  assert.equal(topic, 'potatoes');
});

test('junk filter catches the 2026-11-10 triple-submitted junk request', () => {
  const request = formRequest({
    name: 'UXFtRUNFKiwQFhlXlaqqItd',
    email: '1.3o.ffi.ci.al..je.et@gmail.com',
    description: '1.3o.ffi.ci.al..je.et@gmail.com',
  });
  assert.equal(junkReason(request), 'random-name-and-empty-description');
});

test('junk filter catches the 2026-11-08 junk request', () => {
  const request = formRequest({
    name: 'hDkrjZOHNWokzwjxJszuC',
    email: 'pe.w.us.ida.sik.3.3.7@gmail.com',
    description: 'pe.w.us.ida.sik.3.3.7@gmail.com',
  });
  assert.equal(junkReason(request), 'random-name-and-empty-description');
});

test('junk filter leaves a genuine business request alone', () => {
  const request = formRequest({
    name: 'Cruisers Garage',
    email: 'jonny@example.com',
    description: 'Motorcycle rentals and sales in Old Town San Diego, open weekends.',
  });
  assert.equal(junkReason(request), '');
});

test('junk filter leaves a long-named business with a real description alone', () => {
  const request = formRequest({
    name: 'AbcdefghijKlmnopqrStuv',
    email: 'owner@example.com',
    description: 'We repair vintage radios and sell restored sets at the swap meet.',
  });
  assert.equal(junkReason(request), '');
});

test('request fingerprint matches identical resubmissions but not corrections', () => {
  const first = formRequest({ name: 'Cruisers Garage', email: 'jonny@example.com', description: 'Rentals and sales.' });
  const again = formRequest({ name: 'Cruisers Garage', email: 'jonny@example.com', description: 'Rentals and sales.' });
  const corrected = formRequest({ name: 'Cruisers Garage', email: 'jonny@example.com', description: 'Rentals, sales, and repairs.' });
  assert.equal(requestFingerprint(first), requestFingerprint(again));
  assert.notEqual(requestFingerprint(first), requestFingerprint(corrected));
});

test('free-site request email trusts Reply-To only for the configured mailbox', () => {
  const mailbox = '3dvr.tech@gmail.com';
  assert.equal(resolveRequestEmail({
    from: [{ address: mailbox }],
    replyTo: [{ address: 'customer@example.com' }],
  }, mailbox), 'customer@example.com');

  assert.equal(resolveRequestEmail({
    from: [{ address: 'outside@example.com' }],
    replyTo: [{ address: 'spoofed@example.com' }],
  }, mailbox), 'outside@example.com');

  assert.equal(resolveRequestEmail({
    from: [{ address: mailbox }],
    replyTo: [],
  }, mailbox), '');
});

test('legacy publishing checkpoints are held unchanged without any external work', async () => {
  for (const slug of ['removed-test-site', 'live-test-site']) {
    const state = { messages: { 'synthetic-id': { status: 'publishing', siteUrl: 'https://example.invalid/' + slug, prUrl: 'https://example.invalid/pr/1' } } };
    const before = structuredClone(state);
    assert.deepEqual(await processRequest({ state, request: { messageId: 'synthetic-id' } }), { reconciliationRequired: true });
    assert.deepEqual(state, before);
  }
});

test('existing, uncertain, failed and unknown records all fail closed before generation or mail', async () => {
  for (const record of [{ status: 'existing' }, { status: 'reply_pending' }, { status: 'failed' }, {}, null]) {
    const state = { messages: { 'synthetic-id': record } };
    assert.equal(checkpointDisposition(state, 'synthetic-id'), 'reconcile');
    assert.deepEqual(await processRequest({ state, request: { messageId: 'synthetic-id' } }), { reconciliationRequired: true });
  }
  for (const status of ['processed', 'junk', 'duplicate']) {
    assert.equal(checkpointDisposition({ messages: { x: { status } } }, 'x'), 'terminal');
  }
  assert.equal(checkpointDisposition({ messages: {} }, 'x'), 'new');
});

test('reply reservation is saved before SMTP and survives ambiguous send outcome', async () => {
  const state = { messages: { x: { status: 'publishing', slug: 'example' } } };
  let persisted;
  let sends = 0;
  await assert.rejects(sendReplyWithCheckpoint({
    state, key: 'x', siteUrl: 'https://example.invalid/',
    persist: (value) => { persisted = structuredClone(value); },
    send: async () => { assert.equal(persisted.messages.x.status, 'reply_pending'); sends++; throw new Error('ambiguous SMTP'); },
  }), /ambiguous SMTP/);
  assert.equal(sends, 1);
  assert.equal(persisted.messages.x.slug, 'example');
  assert.deepEqual(await processRequest({ state: persisted, request: { messageId: 'x' } }), { reconciliationRequired: true });
});

test('failed reservation persistence prevents SMTP', async () => {
  const state = { messages: {} };
  let sends = 0;
  await assert.rejects(sendReplyWithCheckpoint({
    state, key: 'x', siteUrl: 'https://example.invalid/',
    persist: () => { throw new Error('disk full'); },
    send: async () => { sends++; },
  }), /disk full/);
  assert.equal(sends, 0);
});

test('corrupt fulfillment state is not silently replaced', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-site-test-'));
  try {
    const file = path.join(dir, 'state.json');
    fs.writeFileSync(file, '{invalid');
    assert.throws(() => ensureState(file), /Unreadable free-site fulfillment state/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{invalid');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('separate fulfillment invocations cannot enter the same local ledger concurrently', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-site-lock-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  const active = withFulfillmentLock(file, () => blocked);
  let calls = 0;
  try {
    await assert.rejects(withFulfillmentLock(file, () => { calls += 1; }), /lock held/);
    assert.equal(calls, 0);
  } finally {
    release();
    await active;
  }
  await withFulfillmentLock(file, () => { calls += 1; });
  assert.equal(calls, 1);
});

test('abandoned fulfillment lock fails closed; ordinary errors release the claim', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-site-lock-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  fs.mkdirSync(file + '.lock');
  await assert.rejects(withFulfillmentLock(file, () => assert.fail('must not run')), /reconciliation/);
  assert.ok(fs.existsSync(file + '.lock'));
  fs.rmdirSync(file + '.lock');
  await assert.rejects(withFulfillmentLock(file, async () => { throw new Error('fake failure'); }), /fake failure/);
  assert.equal(fs.existsSync(file + '.lock'), false);
});

test('independent process cannot enter a held ledger and a killed owner leaves the claim quarantined', { timeout: 15000 }, async (t) => {
  const { spawn, spawnSync } = require('node:child_process');
  const { once } = require('node:events');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-site-process-lock-test-'));
  const file = path.join(dir, 'state.json');
  const worker = require.resolve('../thomas-agent/node/free-site-worker');
  const ownerCode = `
    const { withFulfillmentLock } = require(process.argv[1]);
    withFulfillmentLock(process.argv[2], () => new Promise(() => {
      process.send('held');
      setInterval(() => {}, 1000);
    })).catch(() => process.exit(2));
  `;
  const contenderCode = `
    const { withFulfillmentLock } = require(process.argv[1]);
    withFulfillmentLock(process.argv[2], () => { process.exitCode = 3; })
      .catch(error => { process.exitCode = /lock held/.test(error.message) ? 0 : 4; });
  `;
  const owner = spawn(process.execPath, ['-e', ownerCode, worker, file], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exited = once(owner, 'exit');
  t.after(async () => {
    if (owner.exitCode === null && owner.signalCode === null) owner.kill('SIGKILL');
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const ready = await Promise.race([
    once(owner, 'message').then(([message]) => message),
    exited.then(() => 'exited before acquiring lock'),
  ]);
  assert.equal(ready, 'held');
  const contend = () => spawnSync(process.execPath, ['-e', contenderCode, worker, file], {
    encoding: 'utf8', timeout: 5000,
  });
  const overlapping = contend();
  assert.equal(overlapping.error, undefined);
  assert.equal(overlapping.status, 0, 'other process must fail closed while owner is active');
  assert.equal(owner.kill('SIGKILL'), true);
  const [, signal] = await exited;
  assert.equal(signal, 'SIGKILL');
  assert.ok(fs.existsSync(file + '.lock'), 'abrupt owner death must preserve uncertainty');
  const afterCrash = contend();
  assert.equal(afterCrash.error, undefined);
  assert.equal(afterCrash.status, 0, 'other process must not steal abandoned claim');
  // Only the synthetic fixture is reconciled here; no live ledger is used.
  fs.rmdirSync(file + '.lock');
  let calls = 0;
  await withFulfillmentLock(file, () => { calls += 1; });
  assert.equal(calls, 1);
});

test('ledger file aliases and non-regular paths fail closed without invoking fulfillment', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-site-alias-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const symlink = path.join(dir, 'symlink.json');
  const dangling = path.join(dir, 'dangling.json');
  const hardlink = path.join(dir, 'hardlink.json');
  const directory = path.join(dir, 'directory.json');
  const parent = path.join(dir, 'parent');
  fs.writeFileSync(file, '{}');
  fs.symlinkSync(file, symlink);
  fs.symlinkSync(path.join(dir, 'missing'), dangling);
  fs.mkdirSync(directory);
  fs.symlinkSync(dir, parent, 'dir');
  let calls = 0;
  const work = () => { calls += 1; };
  for (const alias of [symlink, dangling, directory]) {
    await assert.rejects(withFulfillmentLock(alias, work), /Unsupported fulfillment ledger/);
    assert.equal(fs.existsSync(alias + '.lock'), false);
  }
  fs.linkSync(file, hardlink);
  for (const alias of [file, hardlink]) {
    await assert.rejects(withFulfillmentLock(alias, work), /Unsupported fulfillment ledger/);
    assert.equal(fs.existsSync(alias + '.lock'), false);
  }
  assert.equal(calls, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), '{}');
  fs.unlinkSync(hardlink);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const owner = withFulfillmentLock(file, () => held);
  try {
    await assert.rejects(withFulfillmentLock(path.join(parent, 'state.json'), work), /lock held/);
  } finally {
    release();
    await owner;
  }
  assert.equal(calls, 0);
  await withFulfillmentLock(file, work);
  await withFulfillmentLock(path.join(dir, 'new.json'), work);
  assert.equal(calls, 2);
});

const { runLocked, requestDigest, reserveRequest } = require('../thomas-agent/node/free-site-worker');

function claimRequest(messageId, description = 'Synthetic repairs and sales.') {
  return { ...formRequest({ name: 'Synthetic Shop', email: 'owner@example.invalid', description }), messageId };
}

test('persisted request claim blocks aliases after restart, even without original message', async () => {
  for (const status of ['processed', 'reply_pending', null]) {
    let disk = { messages: {} };
    let calls = 0;
    const first = claimRequest('first');
    const alias = claimRequest('alias');
    const run = (requests) => runLocked({
      loadState: () => structuredClone(disk),
      auth: async () => ({}),
      loadRequests: async () => requests,
      persist: (state) => { disk = structuredClone(state); },
      process: async ({ state, request }) => {
        calls++;
        assert.equal(disk.requestClaims.byDigest[requestDigest(request)], request.messageId);
        if (status) {
          state.messages[request.messageId] = { status };
          disk = structuredClone(state);
        }
        return { processed: true };
      },
    });
    await run([first]);
    const result = await run([alias]);
    assert.equal(calls, 1);
    assert.equal(result.reconciliationRequired, 1);
    assert.equal(Object.hasOwn(disk.messages, 'alias'), false);
    assert.equal((await run([first])).acted, 0);
    assert.equal(calls, 1);
  }
});

test('claim persistence failure aborts before processing any request', async () => {
  const state = { messages: {} };
  let calls = 0;
  await assert.rejects(runLocked({
    loadState: () => state,
    auth: async () => ({}),
    loadRequests: async () => [claimRequest('first'), claimRequest('second')],
    persist: () => { throw new Error('synthetic disk failure'); },
    process: async () => { calls++; },
  }), /synthetic disk failure/);
  assert.equal(calls, 0);
  assert.equal(Object.hasOwn(state, 'requestClaims'), false);
});

test('visible legacy checkpoint holds alias even when alias sorts first, without backfill', async () => {
  for (const status of ['processed', 'reply_pending']) {
    const state = { messages: { original: { status } } };
    const result = await runLocked({
      loadState: () => state,
      auth: async () => ({}),
      loadRequests: async () => [claimRequest('alias'), claimRequest('original')],
      persist: () => assert.fail('legacy history must not be backfilled'),
      process: async () => assert.fail('alias must not be processed'),
    });
    assert.equal(result.acted, 0);
    assert.ok(result.reconciliationRequired >= 1);
    assert.equal(Object.hasOwn(state, 'requestClaims'), false);
  }
});

test('new corrections can reserve distinct digests; malformed or conflicting claims fail closed', async () => {
  const state = { messages: {} };
  const persist = () => {};
  const first = claimRequest('first');
  const corrected = claimRequest('second', 'A genuinely different description.');
  assert.match(requestDigest(first), /^[a-f0-9]{64}$/);
  assert.notEqual(requestDigest(first), requestDigest(corrected));
  assert.equal(reserveRequest({ state, request: first, persist }), true);
  assert.equal(reserveRequest({ state, request: corrected, persist }), true);
  assert.equal(reserveRequest({ state, request: claimRequest('first', 'changed content'), persist }), false);
  for (const requestClaims of [null, { version: 2, byDigest: {} }, { version: 1, byDigest: [] }, { version: 1, byDigest: { invalid: 'first' } }, { version: 1, byDigest: { ['a'.repeat(64)]: 'same', ['b'.repeat(64)]: 'same' } }]) {
    await assert.rejects(runLocked({
      loadState: () => ({ messages: {}, requestClaims }),
      auth: async () => assert.fail('must reject malformed claims before mail access'),
    }), /request claims/);
  }
});

function publicationResponse(body, { url, status = 200, type = 'text/html; charset=utf-8' }) {
  const response = new Response(body, { status, headers: { 'content-type': type } });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

test('publication requires exact artifact bytes at the canonical customer URL', async () => {
  const { artifactDigest, verifyLive } = require('../thomas-agent/node/free-site-worker');
  const body = Buffer.from('<html><h1>Synthetic customer</h1></html>\n');
  const expected = artifactDigest(body);
  const canonical = 'https://www.3dvr.tech/free-sites/synthetic/';
  let requested;
  const fetchImpl = async (url, options) => {
    requested = { url, options };
    return publicationResponse(body, { url });
  };
  assert.equal(await verifyLive('https://3dvr.tech/free-sites/synthetic/', expected, { fetchImpl, attempts: 1 }), true);
  assert.equal(requested.url, canonical);
  assert.equal(requested.options.redirect, 'manual');
  assert.equal(requested.options.cache, 'no-store');
  assert.equal(await verifyLive(canonical, expected, { fetchImpl, attempts: 1 }), true);
});

test('publication rejects stale or unrelated HTML, redirect and partial responses', async () => {
  const { artifactDigest, verifyLive } = require('../thomas-agent/node/free-site-worker');
  const body = Buffer.from('<html>Expected</html>');
  const expected = artifactDigest(body);
  const url = 'https://www.3dvr.tech/free-sites/synthetic/';
  for (const result of [
    { status: 200, url, bytes: Buffer.from('<html>Not found</html>') },
    { status: 200, url, bytes: Buffer.from('<html>Previous version</html>') },
    { status: 200, url: 'https://www.3dvr.tech/', bytes: body },
    { status: 200, url: 'https://example.invalid/free-sites/synthetic/', bytes: body },
    { status: 302, url, bytes: body },
    { status: 206, url, bytes: body },
  ]) {
    const fetchImpl = async () => publicationResponse(result.bytes, result);
    assert.equal(await verifyLive(url, expected, { fetchImpl, attempts: 1 }), false);
  }
});

test('publication fails closed for absent digest and retries only until exact content appears', async () => {
  const { artifactDigest, verifyLive } = require('../thomas-agent/node/free-site-worker');
  const url = 'https://www.3dvr.tech/free-sites/synthetic/';
  const body = Buffer.from('<html>Expected</html>');
  const expected = artifactDigest(body);
  let calls = 0, pauses = 0;
  const fetchImpl = async () => {
    calls++;
    return publicationResponse(calls === 2 ? body : Buffer.from('stale'), { url });
  };
  const options = { fetchImpl, attempts: 3, pause: async () => { pauses++; } };
  assert.equal(await verifyLive(url, '', options), false);
  assert.equal(await verifyLive('http://www.3dvr.tech/free-sites/synthetic/', expected, options), false);
  assert.equal(calls, 0);
  assert.equal(await verifyLive(url, expected, options), true);
  assert.equal(calls, 2);
  assert.equal(pauses, 1);
});

test('publication streams exact HTML across chunk boundaries and accepts the byte limit', async () => {
  const { artifactDigest, verifyLive } = require('../thomas-agent/node/free-site-worker');
  const url = 'https://www.3dvr.tech/free-sites/synthetic/';
  const bytes = Buffer.concat([Buffer.from('<!DOCTYPE html>\n<html>'), Buffer.alloc(1024 * 1024 - 29, 32), Buffer.from('</html>')]);
  assert.equal(bytes.length, 1024 * 1024);
  const fetchImpl = async () => publicationResponse(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 4));
      controller.enqueue(bytes.subarray(4, 19));
      controller.enqueue(bytes.subarray(19));
      controller.close();
    },
  }), { url });
  assert.equal(await verifyLive(url, artifactDigest(bytes), { fetchImpl, attempts: 1 }), true);
});

test('publication cancels oversized streams without consuming the remainder', async () => {
  const { verifyLive } = require('../thomas-agent/node/free-site-worker');
  const url = 'https://www.3dvr.tech/free-sites/synthetic/';
  let cancelled = false, pulled = 0;
  const fetchImpl = async () => publicationResponse(new ReadableStream({
    pull(controller) { pulled++; controller.enqueue(new Uint8Array(600 * 1024)); },
    cancel() { cancelled = true; },
  }), { url });
  assert.equal(await verifyLive(url, 'a'.repeat(64), { fetchImpl, attempts: 1 }), false);
  assert.equal(cancelled, true);
  assert.ok(pulled <= 3);
});

test('publication rejects non-HTML matching bytes and stream failures', async () => {
  const { artifactDigest, verifyLive } = require('../thomas-agent/node/free-site-worker');
  const url = 'https://www.3dvr.tech/free-sites/synthetic/';
  for (const [body, type] of [['<html>ok</html>', 'text/plain'], ['not html', 'text/html'], ['<htmlish>', 'text/html']]) {
    const fetchImpl = async () => publicationResponse(body, { url, type });
    assert.equal(await verifyLive(url, artifactDigest(Buffer.from(body)), { fetchImpl, attempts: 1 }), false);
  }
  const fetchImpl = async () => publicationResponse(new ReadableStream({
    start(controller) { controller.error(new Error('synthetic stream failure')); },
  }), { url });
  assert.equal(await verifyLive(url, 'a'.repeat(64), { fetchImpl, attempts: 1 }), false);
});


test('unmatched historical checkpoints hold all new requests even when original is absent', async () => {
  for (const status of ['processed', 'reply_pending', 'publishing', 'failed', 'junk', 'duplicate', null]) {
    const state = { messages: { original: { status } } };
    const before = structuredClone(state);
    const result = await runLocked({
      loadState: () => state,
      auth: async () => ({}),
      loadRequests: async () => [claimRequest('alias'), claimRequest('different', 'A genuinely different description.')],
      persist: () => assert.fail('unreconciled history must not be changed'),
      process: async () => assert.fail('new requests must remain unread'),
    });
    assert.deepEqual(result, { requests: 2, acted: 0, failed: 0, reconciliationRequired: 2 });
    assert.deepEqual(state, before);
  }
});

test('fully claimed historical checkpoints allow distinct requests but not aliases', async () => {
  const original = claimRequest('original');
  const state = {
    messages: { original: { status: 'processed' } },
    requestClaims: { version: 1, byDigest: { [requestDigest(original)]: 'original' } },
  };
  let writes = 0;
  const processed = [];
  const result = await runLocked({
    loadState: () => state,
    auth: async () => ({}),
    loadRequests: async () => [claimRequest('alias'), claimRequest('different', 'A genuinely different description.')],
    persist: () => { writes++; },
    process: async ({ request }) => { processed.push(request.messageId); return { processed: true }; },
  });
  assert.deepEqual(processed, ['different']);
  assert.equal(writes, 1);
  assert.equal(result.reconciliationRequired, 1);
  assert.equal(result.acted, 1);
});
