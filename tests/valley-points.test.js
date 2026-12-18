import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('valley shows the shared spinner points total', async () => {
  const page = await read('valley/index.html');

  assert.match(page, /id="pointsPill"/);
  assert.match(page, /spinner\.points\.v1/);
  assert.match(page, /localStorage\.getItem\(POINTS_KEY\)/);
  assert.match(page, /localStorage\.setItem\(POINTS_KEY, String\(points\)\)/);
});

test('valley awards one point only for a hop or a completed stroll', async () => {
  const page = await read('valley/index.html');

  assert.match(page, /const awardPoint = \(x, y\) =>/);
  assert.match(page, /pop\.textContent = '\+1'/);
  // right-click hop awards at the press
  assert.match(page, /e\.pointerType === 'mouse' && e\.button === 2\) \{ awardPoint\(e\.clientX, e\.clientY\); return; \}/);
  // a stroll awards only when its pointerup completes without a drag
  assert.match(page, /strollPending = \{ x: e\.clientX, y: e\.clientY \};/);
  assert.match(page, /if \(strollPending && Math\.abs\(e\.clientX - strollPending\.x\) > 14\) strollPending = null;/);
  assert.match(page, /if \(!strollPending\) return;\s*strollPending = null;\s*awardPoint\(e\.clientX, e\.clientY\);/);
  // exactly two award call sites: no award on wheel, keys, or idle
  assert.equal((page.match(/awardPoint\(e\.clientX, e\.clientY\)/g) || []).length, 2);
});
