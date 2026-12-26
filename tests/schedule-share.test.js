import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createScheduleShareHandler, keyMatches } from '../src/schedule-share/handler.js';

const KEY = 'test-key-not-a-real-secret';
const HASH = createHash('sha256').update(KEY).digest('hex');
const DATA = JSON.stringify({ title: "Thomas's schedule", groups: [] });

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(body) { this.body = body || ''; }
  };
}

function handler() {
  return createScheduleShareHandler({
    tokenHash: HASH,
    dataFile: '/nonexistent/schedule.json',
    readDataFile: async () => DATA
  });
}

test('keyMatches accepts only the exact key', () => {
  assert.equal(keyMatches(KEY, HASH), true);
  assert.equal(keyMatches('wrong', HASH), false);
  assert.equal(keyMatches('', HASH), false);
  assert.equal(keyMatches(KEY, ''), false);
  assert.equal(keyMatches(KEY, 'not-a-hash'), false);
});

test('no key and wrong key get a generic locked response', async () => {
  for (const headers of [{}, { 'x-schedule-key': 'nope' }]) {
    const res = fakeRes();
    await handler()({ method: 'GET', headers }, res);
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.includes('schedule'), false);
    assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
    assert.equal(res.headers['cache-control'], 'no-store');
  }
});

test('right key returns the schedule data', async () => {
  const res = fakeRes();
  await handler()({ method: 'GET', headers: { 'x-schedule-key': KEY } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).title, "Thomas's schedule");
});

test('page shell contains no schedule data', async () => {
  const html = await readFile(new URL('../schedule/index.html', import.meta.url), 'utf8');
  for (const leak of ['Holiday Bowl', 'PHADA', 'Manchester', 'Dec 29', 'A1', 'OSHA']) {
    assert.equal(html.includes(leak), false, `shell leaks ${leak}`);
  }
  assert.match(html, /noindex, nofollow/);
});
