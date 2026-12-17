import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('shelf clips open full screen from one delegated tap handler', async () => {
  const app = await read('3dvr-girl/app.js');
  // One delegated listener, not per-card bindings: the golden hour and
  // dance shelves build their cards as the file runs, so a binding
  // attached per card would silently miss the clips toward the end of
  // the page (Thomas, 2026-12-17: the last clips would not open full
  // screen while the earlier ones did).
  assert.match(app, /document\.addEventListener\('click', event => \{\s*\n\s*const video = event\.target\.closest\?\.\('\.living-card video, \.motion-card video'\)/);
  // Storybook cards are links to the living book; their clips keep
  // that navigation instead of opening full screen.
  assert.match(app, /if \(!video \|\| video\.closest\('a'\)\) return;/);
  // The standard player first, the iOS video player as the fallback.
  assert.match(app, /video\.requestFullscreen\(\)/);
  assert.match(app, /video\.webkitEnterFullscreen\(\)/);
  // Full screen carries controls and the clip's own sound; leaving it
  // restores the quiet inline shelves.
  assert.match(app, /video\.controls = true;/);
  assert.match(app, /document\.addEventListener\('fullscreenchange', \(\) => \{/);
  assert.match(app, /video\.controls = false;/);
});

test('After Dark viewer walks the whole filtered set, not the revealed chunks', async () => {
  const gallery = await read('3dvr-girl/gallery.js');
  // The grid reveals 12 frames at a time as the visitor scrolls. The
  // viewer must be built from every card the two filters select, so
  // its length never depends on how far the page has scrolled, and
  // frames load on demand as the visitor steps to them (Thomas,
  // 2026-12-17: unopened sets only showed the frames already loaded).
  assert.match(gallery, /const list = cards\.filter\(cardMatches\);/);
  assert.match(gallery, /openViewer\(list\.map\(cardItem\), list\.indexOf\(card\), 'afterdark'\)/);
  assert.equal(/visibleCards/.test(gallery), false,
    'the viewer list must not be built from the currently unhidden cards');
  // The filters still decide membership: who and which set, combined.
  assert.match(gallery, /cardTags\(card\)\.includes\(adFilter\)/);
  assert.match(gallery, /card\.dataset\.set === adSetFilter/);
});
