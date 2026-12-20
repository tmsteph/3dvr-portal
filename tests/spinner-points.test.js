import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('spinner playground shows a persistent points counter', async () => {
  const page = await read('spinner/index.html');

  assert.match(page, /id="pointsPill"/);
  assert.match(page, /spinner\.points\.v1/);
  assert.match(page, /localStorage\.getItem\(POINTS_KEY\)/);
  assert.match(page, /localStorage\.setItem\(POINTS_KEY, String\(points\)\)/);
});

test('spinner playground awards one point per play release with a +1 pop', async () => {
  const page = await read('spinner/index.html');

  assert.match(page, /const awardPoint = \(x, y\) =>/);
  assert.match(page, /pop\.textContent = '\+1'/);
  assert.match(page, /class="point-pop"|\.point-pop \{/);
  assert.match(
    page,
    /stage\.addEventListener\('pointerup', \(event\) => \{\s*wake\(1\);\s*addPulse\(event\.clientX, event\.clientY\);\s*awardPoint\(event\.clientX, event\.clientY\);/
  );
});
