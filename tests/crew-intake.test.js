import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('mark intake page is private, noindex, and wired to crew-intake', async () => {
  const page = await read('mark-intake/index.html');
  assert.match(page, /noindex/);
  assert.match(page, /crew-intake/);
  assert.match(page, /instead of the group chat/);
  assert.match(page, /never accepts or declines/i);
  assert.doesNotMatch(page, /type="password"|name="bank|name="ssn/i);
});

test('crew intake backend requires a hashed access code and validates screenshots', async () => {
  const api = await read('api/calendar/reminder-email.js');
  assert.match(api, /createCrewIntakeEmailHandler/);
  assert.match(api, /mode === 'crew-intake'/);
  assert.match(api, /mark: \{ name: 'Mark New', codeHash: '[0-9a-f]{64}' \}/);
  assert.match(api, /timingSafeEqual\(plainHash, expected\)/);
  assert.match(api, /crew-intake:global/);
  assert.match(api, /600_000/);
  assert.match(api, /Access code not recognized/);
});
