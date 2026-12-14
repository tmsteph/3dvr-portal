import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createFreeSiteConfirmationStore } from '../src/outreach/free-site-confirmation-store.js';
import { sendReservedFreeSiteConfirmation } from '../src/outreach/free-site-confirmation-send.js';
const record = { requestId: 'req-1', messageId: '<req-1@3dvr.tech>', recipient: 'A+b@example.invalid', leadId: 'lead-1' };
const accepted = { messageId: record.messageId, accepted: [record.recipient], rejected: [] };
function fixture(t, reserve = true) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = createFreeSiteConfirmationStore(db);
  if (reserve) store.reserve(record);
  const send = sendMail => sendReservedFreeSiteConfirmation({ store, requestId: record.requestId, transport: { sendMail }, from: 'sender@example.invalid', subject: 'Synthetic', text: 'Synthetic' });
  return { store, send };
}
test('claim precedes SMTP, reserved envelope is exact, acceptance is terminal', async t => {
  const { store, send } = fixture(t);
  let calls = 0;
  const transport = async mail => {
    calls++;
    assert.equal(store.get(record.requestId).state, 'sending');
    assert.equal(mail.to, record.recipient);
    assert.equal(mail.messageId, record.messageId);
    return accepted;
  };
  assert.deepEqual(await send(transport), { outcome: 'accepted' });
  assert.deepEqual(await send(transport), { outcome: 'not-claimed' });
  assert.equal(store.get(record.requestId).state, 'accepted');
  assert.equal(calls, 1);
});
test('concurrent callers send once', async t => {
  const { send } = fixture(t);
  let calls = 0;
  const results = await Promise.all([send(async () => { calls++; return accepted; }), send(async () => { calls++; return accepted; })]);
  assert.equal(calls, 1);
  assert.deepEqual(results.map(r => r.outcome).sort(), ['accepted', 'not-claimed']);
});
test('missing reservation never sends', async t => {
  const { send } = fixture(t, false);
  assert.deepEqual(await send(() => assert.fail('unexpected SMTP')), { outcome: 'missing' });
});
test('transport exception leaves uncertain and cannot retry', async t => {
  const { store, send } = fixture(t);
  assert.deepEqual(await send(async () => { throw new Error('ambiguous SMTP failure'); }), { outcome: 'uncertain' });
  assert.equal(store.get(record.requestId).state, 'uncertain');
  assert.deepEqual(await send(() => assert.fail('unexpected retry')), { outcome: 'not-claimed' });
});
for (const [name, response] of [
  ['rewritten Message-ID', { ...accepted, messageId: '<other@example.invalid>' }],
  ['wrong recipient', { ...accepted, accepted: ['A.b@example.invalid'] }],
  ['local case mismatch', { ...accepted, accepted: ['a+b@example.invalid'] }],
  ['rejected recipient', { ...accepted, rejected: [record.recipient] }],
  ['missing response', undefined]
]) test(name + ' is uncertain and does not retry', async t => {
  const { store, send } = fixture(t);
  assert.deepEqual(await send(async () => response), { outcome: 'uncertain' });
  assert.equal(store.get(record.requestId).state, 'uncertain');
  assert.deepEqual(await send(() => assert.fail('unexpected retry')), { outcome: 'not-claimed' });
});
