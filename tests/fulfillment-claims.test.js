import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFulfillmentClaims } from '../src/money/fulfillment-claims.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fulfillment-claims-'));
  const path = join(dir, 'claims.sqlite');
  const stores = [];
  t.after(() => { for (const s of stores) s.close(); rmSync(dir, { recursive: true, force: true }); });
  return () => { const s = openFulfillmentClaims(path); stores.push(s); return s; };
}

test('independent connections share a session claim, and only the winner can record', t => {
  const open = fixture(t), a = open(), b = open();
  const first = a.claim('cs_test_same');
  assert.equal(first.status, 'acquired');
  assert.deepEqual(b.claim('cs_test_same'), { status: 'reconcile-required' });
  assert.throws(() => b.record('cs_test_same', 'wrong', 42));
  a.record('cs_test_same', first.token, 42);
  assert.deepEqual(b.claim('cs_test_same'), { status: 'recorded', issueNumber: 42 });
});
test('a fresh connection cannot resend an ambiguous pending claim', t => {
  const open = fixture(t);
  assert.equal(open().claim('cs_test_ambiguous').status, 'acquired');
  assert.deepEqual(open().claim('cs_test_ambiguous'), { status: 'reconcile-required' });
});
test('independent sessions and invalid input', t => {
  const a = fixture(t)();
  assert.equal(a.claim('cs_test_a').status, 'acquired');
  assert.equal(a.claim('cs_test_b').status, 'acquired');
  assert.throws(() => a.claim(''));
  assert.throws(() => openFulfillmentClaims(':memory:'));
});
