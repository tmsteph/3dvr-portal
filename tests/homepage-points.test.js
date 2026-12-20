import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('homepage shows the shared spinner points total', async () => {
  const page = await read('index.html');

  assert.match(page, /id="pointsPill"/);
  assert.match(page, /spinner\.points\.v1/);
  assert.match(page, /localStorage\.getItem\(POINTS_KEY\)/);
  assert.match(page, /localStorage\.setItem\(POINTS_KEY, String\(points\)\)/);
});

test('homepage awards one point only for a play that starts on the logo', async () => {
  const page = await read('index.html');

  assert.match(page, /const awardPoint = \(x, y\) =>/);
  assert.match(page, /pop\.textContent = '\+1'/);
  assert.match(page, /logo\.addEventListener\('pointerdown', \(\) => \{ playStartedOnLogo = true; \}\);/);
  assert.match(
    page,
    /document\.addEventListener\('pointerup', \(event\) => \{\s*if \(!playStartedOnLogo\) return;\s*playStartedOnLogo = false;\s*awardPoint\(event\.clientX, event\.clientY\);/
  );
});
