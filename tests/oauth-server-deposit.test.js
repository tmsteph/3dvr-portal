import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { depositServerGoogleConnection } from '../src/oauth/provider-api.js';

describe('server Gmail deposit', () => {
  it('deposits a known server account through the broker store', async () => {
    const calls = [];
    const storeImpl = async (config, payload) => {
      calls.push({ config, payload });
      return { ok: true };
    };

    const result = await depositServerGoogleConnection(
      {
        email: 'tmsteph1290@gmail.com',
        refreshToken: 'test-refresh-token',
        scope: 'openid email',
        scopeKey: 'control',
      },
      { email: 'tmsteph1290@gmail.com', displayName: 'Thomas Stephens' },
      {},
      storeImpl,
    );

    assert.deepEqual(result, { alias: 'google.oauth.tmsteph', email: 'tmsteph1290@gmail.com' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].payload.secret, 'google.oauth.tmsteph');
    assert.equal(calls[0].payload.capability, 'secret.write');
    assert.equal(calls[0].payload.scope, 'secrets:3dvr-agent');
    assert.equal(calls[0].payload.purpose, 'gmail-server-oauth-deposit');
    assert.equal(calls[0].payload.key, 'GOOGLE_OAUTH_TMSTEPH');
    const stored = JSON.parse(calls[0].payload.value);
    assert.equal(stored.provider, 'google');
    assert.equal(stored.email, 'tmsteph1290@gmail.com');
    assert.equal(stored.refreshToken, 'test-refresh-token');
    assert.equal(stored.scopeKey, 'control');
  });

  it('rejects an account that is not a server Gmail account', async () => {
    let called = false;
    const storeImpl = async () => {
      called = true;
    };

    await assert.rejects(
      depositServerGoogleConnection(
        { email: 'someone@example.com', refreshToken: 'test-refresh-token' },
        { email: 'someone@example.com' },
        {},
        storeImpl,
      ),
      /not a server Gmail account/,
    );
    assert.equal(called, false);
  });

  it('rejects a deposit when Google returns no refresh token', async () => {
    let called = false;
    const storeImpl = async () => {
      called = true;
    };

    await assert.rejects(
      depositServerGoogleConnection(
        { email: '3dvrtech@gmail.com', refreshToken: '' },
        { email: '3dvrtech@gmail.com' },
        {},
        storeImpl,
      ),
      /did not return a refresh token/,
    );
    assert.equal(called, false);
  });
});
