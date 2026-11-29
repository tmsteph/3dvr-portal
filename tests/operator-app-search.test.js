import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('operator app search stays closed while typing a plain message', async () => {
  const search = await read('operator/app-search.js');
  // The panel may only refresh results on explicit search intent: a leading
  // slash or a launch verb. Ordinary composer typing must never pop it open.
  assert.match(search, /function hasSearchIntent\(rawValue\)/);
  assert.match(search, /raw\.startsWith\('\/'\)/);
  assert.match(search, /SEARCH_VERBS\.has\(queryWords\[0\]\)/);
  assert.match(search, /if \(!query \|\| query\.length < 2 \|\| !hasSearchIntent\(query\)\) return hideResults\(\);/);
  // The deliberate Browse apps path still opens the full list.
  assert.match(search, /operator:browse-apps/);
});
