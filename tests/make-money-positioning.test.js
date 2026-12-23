import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('make-money positioning states the goal without guaranteeing outcomes', async () => {
  const [home, landing, freePage, crew, shop] = await Promise.all([
    read('index.html'), read('make-money/index.html'), read('free-page/index.html'),
    read('crew-availability/index.html'), read('shop-sites/index.html')
  ]);
  for (const html of [home, landing, freePage, crew, shop]) {
    assert.match(html, /help people make and save money/i);
    assert.match(html, /does not guarantee|No income/i);
    assert.doesNotMatch(html, /guaranteed (income|leads|bookings|sales)|passive income|hands-free income/i);
  }
  assert.match(landing, /Paid and completed/);
  assert.match(landing, /Built, awaiting launch/);
  assert.match(landing, /headline.*websites/);
  assert.doesNotMatch(landing, /Tom Butcher|Pakk|Jason|CTUS/);
});
