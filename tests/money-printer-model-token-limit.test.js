import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getModelProviderStatus, runModelPrompt } from '../src/money-printer/moneyPrinterModelProvider.js';

const fixtureAuthority = {
  reserve: async () => ({ id: 'fixture-reservation', reservedCents: 1 }),
  account: async () => true
};

const baseEnv = { MONEY_PRINTER_AI_MODE: 'openai', OPENAI_API_KEY: 'fixture-not-real' };

test('model requests always have a validated explicit output token limit', async () => {
  for (const [raw, expected] of [[undefined, 2500], ['16', 16], ['4000', 4000], ['32768', 32768]]) {
    const env = raw === undefined ? baseEnv : { ...baseEnv, MONEY_PRINTER_MAX_OUTPUT_TOKENS: raw };
    let calls = 0;
    const result = await runModelPrompt('fixture', {
      env,
      modelCostAuthority: fixtureAuthority,
      fetchImpl: async (_url, options) => {
        calls++;
        assert.equal(JSON.parse(options.body).max_output_tokens, expected);
        return { ok: true, json: async () => ({ output_text: 'fixture' }) };
      }
    });
    assert.equal(calls, 1);
    assert.equal(result.mode, 'openai');
    assert.equal(getModelProviderStatus({}, env).maxOutputTokens, expected);
  }
});

test('invalid model token limits are rejected before any provider fetch', async () => {
  for (const raw of ['', '0', '-1', '16.5', '2500junk', '15', '9007199254740992', '32769', '1e3']) {
    const env = { ...baseEnv, MONEY_PRINTER_MAX_OUTPUT_TOKENS: raw };
    let calls = 0;
    await assert.rejects(runModelPrompt('fixture', {
      env, modelCostAuthority: fixtureAuthority, fetchImpl: async () => { calls++; throw new Error('unexpected provider fetch'); }
    }), /MONEY_PRINTER_MAX_OUTPUT_TOKENS/);
    assert.equal(calls, 0);
    assert.equal(getModelProviderStatus({}, env).maxOutputTokens, null);
  }
});

test('model cost authority must reserve before fetch and account before success', async () => {
  const events = [];
  const result = await runModelPrompt('fixture', {
    env: baseEnv,
    modelCostAuthority: {
      reserve: async ({ model, requestBody }) => {
        events.push(['reserve', model, requestBody]);
        return { id: 'r1', reservedCents: 3 };
      },
      account: async ({ id }) => { events.push(['account', id]); return true; }
    },
    fetchImpl: async (_url, options) => {
      events.push(['fetch', options.body]);
      return { ok: true, json: async () => ({ output_text: 'fixture' }) };
    }
  });
  assert.equal(result.text, 'fixture');
  assert.deepEqual(events.map(event => event[0]), ['reserve', 'fetch', 'account']);
  assert.equal(events[0][2], events[1][1]);
  assert.equal(events[2][1], 'r1');
});

test('absent, malformed or denied reservations prevent any provider I/O', async () => {
  for (const modelCostAuthority of [
    undefined, { reserve: fixtureAuthority.reserve },
    ...[null, {}, { id: '', reservedCents: 1 }, { id: 'r', reservedCents: 0 },
      { id: 'r', reservedCents: 1.5 }, { id: 'r', reservedCents: '1' }].map(
      value => ({ reserve: async () => value, account: fixtureAuthority.account })),
    { reserve: async () => { throw new Error('authority unavailable'); }, account: fixtureAuthority.account }
  ]) {
    let calls = 0;
    await assert.rejects(runModelPrompt('fixture', {
      env: baseEnv, modelCostAuthority,
      fetchImpl: async () => { calls++; throw new Error('unexpected fetch'); }
    }), /cost authority|cost reservation|authority unavailable/);
    assert.equal(calls, 0);
  }
});

test('uncertain provider failure is not released and denied accounting is not success', async () => {
  for (const fetchImpl of [
    async () => { throw new Error('network failure'); },
    async () => ({ ok: false, status: 503, text: async () => 'unavailable' }),
    async () => ({ ok: true, json: async () => { throw new Error('bad json'); } })
  ]) {
    let accounted = 0;
    let released = 0;
    await assert.rejects(runModelPrompt('fixture', {
      env: baseEnv, fetchImpl,
      modelCostAuthority: {
        reserve: fixtureAuthority.reserve,
        account: async () => { accounted++; return true; },
        release: async () => { released++; }
      }
    }));
    assert.equal(accounted, 0);
    assert.equal(released, 0);
  }
  await assert.rejects(runModelPrompt('fixture', {
    env: baseEnv,
    modelCostAuthority: { reserve: fixtureAuthority.reserve, account: async () => false },
    fetchImpl: async () => ({ ok: true, json: async () => ({ output_text: 'fixture' }) })
  }), /accounting not confirmed/);
});

test('successful response is accounted even if output validation fails', async () => {
  let accounted = 0;
  await assert.rejects(runModelPrompt('fixture', {
    env: baseEnv,
    modelCostAuthority: {
      reserve: fixtureAuthority.reserve,
      account: async () => { accounted++; return true; }
    },
    fetchImpl: async () => ({ ok: true, json: async () => ({}) })
  }), /did not include output text/);
  assert.equal(accounted, 1);
});


test('cancelled worker does not dispatch a paid request before or after reservation', async () => {
  for (const cancelDuringReserve of [false, true]) {
    const controller = new AbortController();
    const events = [];
    if (!cancelDuringReserve) controller.abort(new Error('claim revoked'));
    await assert.rejects(runModelPrompt('fixture', {
      env: baseEnv, signal: controller.signal,
      modelCostAuthority: {
        reserve: async () => {
          events.push('reserve');
          controller.abort(new Error('claim revoked'));
          return { id: 'fixture-reservation', reservedCents: 1 };
        },
        account: async () => { events.push('account'); return true; },
        release: async () => { events.push('release'); }
      },
      fetchImpl: async () => { events.push('fetch'); throw new Error('unexpected provider fetch'); }
    }), /claim revoked/);
    assert.deepEqual(events, cancelDuringReserve ? ['reserve'] : []);
  }
});

test('worker cancellation reaches transport and ambiguous charges stay reserved', async () => {
  const controller = new AbortController();
  let accounted = 0;
  await assert.rejects(runModelPrompt('fixture', {
    env: baseEnv, signal: controller.signal,
    modelCostAuthority: { reserve: fixtureAuthority.reserve, account: async () => { accounted++; return true; } },
    fetchImpl: async (_url, options) => {
      assert.equal(options.signal, controller.signal);
      controller.abort(new Error('lease expired'));
      options.signal.throwIfAborted();
    }
  }), /lease expired/);
  assert.equal(accounted, 0);
});

test('known provider response is accounted but cancelled worker receives no output', async () => {
  const controller = new AbortController();
  let accounted = 0;
  await assert.rejects(runModelPrompt('fixture', {
    env: baseEnv, signal: controller.signal,
    modelCostAuthority: {
      reserve: fixtureAuthority.reserve,
      account: async () => { accounted++; return true; }
    },
    fetchImpl: async () => ({
      ok: true,
      json: async () => {
        controller.abort(new Error('claim revoked after response'));
        return { output_text: 'fixture' };
      }
    })
  }), /claim revoked after response/);
  assert.equal(accounted, 1);
});
