const test = require('node:test');
const assert = require('node:assert/strict');

// This test process uses only a synthetic credential and injected transport.
process.env.THREEDVR_OUTREACH_EMAIL_ENDPOINT = 'https://portal.example.test/api/calendar/reminder-email';
process.env.THREEDVR_OUTREACH_EMAIL_TOKEN = 'synthetic-test-token';
const { sendViaPortal } = require('../thomas-agent/node/send-outreach-email');

const options = { to: 'owner@example.test', subject: 'Synthetic', text: 'Synthetic only', idempotencyKey: 'fixture-key-0123456789' };
const receipt = { success: true, mode: 'lead-outreach', idempotencyKey: options.idempotencyKey };

test('portal acknowledgement must match the actual request and must not follow redirects', async () => {
  let calls = 0;
  const result = await sendViaPortal(options, { fetchImpl: async (url, init) => {
    calls++;
    assert.equal(url, 'https://portal.example.test/api/calendar/reminder-email');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['Idempotency-Key'], options.idempotencyKey);
    assert.equal(JSON.parse(init.body).idempotencyKey, options.idempotencyKey);
    return { ok: true, status: 200, json: async () => receipt };
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result, { acknowledged: true, transport: 'portal', idempotencyKey: options.idempotencyKey });
});

test('HTTP 200 without matching explicit portal receipt is not a send acknowledgement', async () => {
  for (const payload of [{}, null, { ...receipt, success: false }, { ...receipt, mode: 'calendar' },
    { ...receipt, idempotencyKey: 'different-key' }, { success: true, mode: 'lead-outreach' }]) {
    await assert.rejects(sendViaPortal(options, { fetchImpl: async () => ({
      ok: true, status: 200, json: async () => payload,
    }) }), /acknowledgement missing or mismatched/);
  }
  await assert.rejects(sendViaPortal(options, { fetchImpl: async () => ({
    ok: true, status: 200, json: async () => { throw new Error('not JSON'); },
  }) }), /acknowledgement missing or mismatched/);
  await assert.rejects(sendViaPortal(options, { fetchImpl: async () => ({
    ok: false, status: 503, json: async () => receipt,
  }) }), /503/);
});
