import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFreeSiteConfirmationStore } from '../src/outreach/free-site-confirmation-store.js';

const record = { requestId: 'req-1', messageId: '<req-1@3dvr.tech>', recipient: 'A+b@example.invalid', leadId: 'lead-1' };
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'free-site-confirmation-'));
  const connections = [];
  const open = () => {
    const db = new DatabaseSync(join(dir, 'test.sqlite'));
    connections.push(db);
    return createFreeSiteConfirmationStore(db);
  };
  t.after(() => { for (const db of connections) db.close(); rmSync(dir, { recursive: true, force: true }); });
  return open;
}
test('reservation is visible to another database connection before SMTP', t => {
  const open = fixture(t), a = open();
  a.reserve(record);
  assert.deepEqual(open().get(record.requestId), { ...record, state: 'reserved', purpose: 'free-site-confirmation' });
});
test('duplicate request or message ID cannot replace original correlation', t => {
  const a = fixture(t)(); a.reserve(record);
  assert.throws(() => a.reserve({ ...record, messageId: '<other@3dvr.tech>' }));
  assert.throws(() => a.reserve({ ...record, requestId: 'req-2' }));
  assert.equal(a.get(record.requestId).messageId, record.messageId);
  assert.equal(a.get('req-2'), null);
});
test('only one connection may claim a reserved send', t => {
  const open = fixture(t), a = open(), b = open(); a.reserve(record);
  assert.equal(a.begin(record.requestId), true);
  assert.equal(b.begin(record.requestId), false);
  assert.equal(b.get(record.requestId).state, 'sending');
});
test('accepted is terminal and cannot be confused with delivery or retried', t => {
  const a = fixture(t)(); a.reserve(record);
  assert.equal(a.markAccepted(record.requestId), false);
  assert.equal(a.begin(record.requestId), true);
  assert.equal(a.markAccepted(record.requestId), true);
  assert.equal(a.get(record.requestId).state, 'accepted');
  assert.equal(a.begin(record.requestId), false);
  assert.equal(a.markUncertain(record.requestId), false);
});
test('uncertain or interrupted sends cannot be claimed again', t => {
  const open = fixture(t), a = open(); a.reserve(record); a.begin(record.requestId);
  const b = open();
  assert.equal(b.begin(record.requestId), false);
  assert.equal(b.markUncertain(record.requestId), true);
  assert.equal(a.begin(record.requestId), false);
  assert.equal(a.markAccepted(record.requestId), false);
  assert.equal(a.get(record.requestId).state, 'uncertain');
});
test('malformed correlation and unknown IDs fail closed', t => {
  const a = fixture(t)();
  for (const bad of [{requestId: ''}, {messageId: 'bad'}, {recipient: 'bad'}, {leadId: ''}]) {
    assert.throws(() => a.reserve({...record, ...bad}), TypeError);
  }
  assert.equal(a.get(record.requestId), null);
  assert.equal(a.begin('missing'), false);
});
