import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('little fish shows the shared spinner points total', async () => {
  const page = await read('little-fish/index.html');

  assert.match(page, /id="pointsPill"/);
  assert.match(page, /spinner\.points\.v1/);
  assert.match(page, /localStorage\.getItem\(POINTS_KEY\)/);
  assert.match(page, /localStorage\.setItem\(POINTS_KEY, String\(points\)\)/);
});

test('little fish awards one point only for a throttled feed or bubble interact', async () => {
  const page = await read('little-fish/index.html');

  assert.match(page, /const awardPoint = \(x, y\) =>/);
  assert.match(page, /pop\.textContent = '\+1'/);
  // the single award call site sits inside interact(), after the Quiet
  // ocean return and after the 110 ms throttle, so a snack dropped or a
  // bubble made earns +1 and nothing else can
  assert.match(page, /function interact\(x,y\)\{if\(mode==='quiet'\)\{welcomeBack\(\);return\}const now=performance\.now\(\);if\(now-lastDrop<110\)return;lastDrop=now;awardPoint\(x,y\);/);
  assert.equal((page.match(/awardPoint\(x,y\)/g) || []).length, 1);
  // reduced motion suppresses the floating pop, mirroring the other surfaces
  assert.match(page, /if \(reduced\) return;/);
});
