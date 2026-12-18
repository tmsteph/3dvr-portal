import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readStoredPortalAuth } from '../operator/forge.js';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('OAuth sign-in preserves a Gun credential stored for a different alias', async () => {
  for (const path of ['oauth.js', 'calendar/oauth.js']) {
    const source = await read(path);
    assert.match(source, /setItem\('gunAlias', priorAlias\)/);
    assert.match(source, /setItem\('gunPassword', priorPassword\)/);
    assert.match(source, /priorAlias !== alias/);
  }
});

test('sign-out clears the preserved Gun credential', async () => {
  const navbar = await read('navbar.js');
  assert.match(navbar, /removeItem\('gunAlias'\)/);
  assert.match(navbar, /removeItem\('gunPassword'\)/);
});

test('portal auth restore falls back to the preserved Gun credential', () => {
  const values = { signedIn: 'true', alias: 'owner@example.com', userPubKey: 'PUB', gunAlias: 'owner@3dvr', gunPassword: 'gun-secret' };
  globalThis.localStorage = { getItem(key){ return values[key] ?? null; } };
  try {
    assert.deepEqual(readStoredPortalAuth(), { alias: 'owner@3dvr', expectedPub: 'PUB', password: 'gun-secret' });
    values.password = 'primary-secret';
    assert.deepEqual(readStoredPortalAuth(), { alias: 'owner@example.com', expectedPub: 'PUB', password: 'primary-secret' });
  } finally {
    delete globalThis.localStorage;
  }
});
