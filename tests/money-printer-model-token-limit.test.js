import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getModelProviderStatus, runModelPrompt } from '../src/money-printer/moneyPrinterModelProvider.js';

const baseEnv = { MONEY_PRINTER_AI_MODE: 'openai', OPENAI_API_KEY: 'fixture-not-real' };

test('model requests always have a validated explicit output token limit', async () => {
  for (const [raw, expected] of [[undefined, 2500], ['16', 16], ['4000', 4000], ['32768', 32768]]) {
    const env = raw === undefined ? baseEnv : { ...baseEnv, MONEY_PRINTER_MAX_OUTPUT_TOKENS: raw };
    let calls = 0;
    const result = await runModelPrompt('fixture', {
      env,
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
      env, fetchImpl: async () => { calls++; throw new Error('unexpected provider fetch'); }
    }), /MONEY_PRINTER_MAX_OUTPUT_TOKENS/);
    assert.equal(calls, 0);
    assert.equal(getModelProviderStatus({}, env).maxOutputTokens, null);
  }
});
