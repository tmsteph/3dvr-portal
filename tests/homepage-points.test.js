import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('homepage header has no spinner points pill', async () => {
  const page = await read('index.html');

  assert.doesNotMatch(page, /pointsPill/);
  assert.doesNotMatch(page, /points-pill/);
  assert.doesNotMatch(page, /point-pop/);
  assert.doesNotMatch(page, /spinner\.points\.v1/);
});
