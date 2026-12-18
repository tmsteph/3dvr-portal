import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const pointsScript = page => {
  const match = page.match(/\/\* Notes shows the shared spinner points total[\s\S]*?<\/script>/);
  assert.ok(match, 'notes points script block exists');
  return match[0];
};

test('notes shows the shared spinner points total', async () => {
  const page = await read('notes/index.html');

  assert.match(page, /id="pointsPill"/);
  assert.match(page, /spinner\.points\.v1/);
  assert.match(pointsScript(page), /localStorage\.getItem\(POINTS_KEY\)/);
});

test('notes points pill is display-only and never writes the key', async () => {
  const page = await read('notes/index.html');
  const script = pointsScript(page);

  assert.doesNotMatch(script, /localStorage\.setItem/);
  assert.doesNotMatch(script, /awardPoint/);
});

test('notes points pill labels singular and plural and hides on storage failure', async () => {
  const page = await read('notes/index.html');
  const script = pointsScript(page);

  assert.match(script, /points === 1 \? '1 point' : points \+ ' points'/);
  assert.match(script, /pointsPill\.hidden = true/);
  // refreshes when the page regains focus or becomes visible again
  assert.match(script, /addEventListener\('focus', renderPoints\)/);
  assert.match(script, /visibilitychange/);
});
