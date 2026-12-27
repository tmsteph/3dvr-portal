import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('any image or video on 3DVR Girl opens full screen', async () => {
  const [html, css, gallery, fullscreen, app] = await Promise.all([
    read('3dvr-girl/index.html'),
    read('3dvr-girl/styles.css'),
    read('3dvr-girl/gallery.js'),
    read('3dvr-girl/fullscreen.js'),
    read('3dvr-girl/app.js')
  ]);

  // Viewer carries both media kinds, with native video controls.
  assert.match(html, /id="galleryVideo"[^>]*controls/);
  assert.match(html, /id="galleryFullscreen"/);
  assert.match(html, /<script src="fullscreen\.js"><\/script>/);
  assert.match(css, /\.gallery-dialog__figure video/);
  assert.match(css, /\.fullscreen-tap/);

  // Native fullscreen where allowed, lightbox fallback, iOS video path.
  assert.match(gallery, /requestFullscreen/);
  assert.match(gallery, /webkitEnterFullscreen/);
  assert.match(gallery, /exitFullscreen/);
  // Video items render/play in the viewer and stop on close/step.
  assert.match(gallery, /item\.kind === 'video'/);
  assert.match(gallery, /dialogVideo\.pause/);
  // Close, swipe-step, and keys stay wired through the shared viewer.
  assert.match(gallery, /ArrowLeft/);
  assert.match(gallery, /ArrowRight/);
  assert.match(gallery, /toggleFullscreen/);

  // Universal tap binder covers media outside the photo shelves,
  // while private/locked and already-handled shelves stay gated.
  assert.match(fullscreen, /closest\?\.\(MEDIA\)/);
  assert.match(fullscreen, /#afterDarkGrid/);
  assert.match(fullscreen, /grid\.hidden/);
  assert.match(fullscreen, /#castAvatar/);
  assert.match(fullscreen, /PortalViewer\.open/);
  assert.match(fullscreen, /touchend/);
});

test('viewer covers the full set, not the lazy-revealed chunk', async () => {
  const [app, gallery, fullscreen] = await Promise.all([
    read('3dvr-girl/app.js'),
    read('3dvr-girl/gallery.js'),
    read('3dvr-girl/fullscreen.js')
  ]);
  // Archive: full filtered set; golden: all photos.
  assert.match(app, /archiveFilter === 'all'/);
  assert.doesNotMatch(app, /const visible = scenes\.filter/);
  assert.doesNotMatch(app, /const visible = photos\.filter/);
  // Private: full matching set, never the revealed page size.
  assert.match(gallery, /function matchingCards\(\)/);
  assert.doesNotMatch(gallery, /visibleCards/);
  // Neighbors preload so unloaded items swipe in instantly.
  assert.match(gallery, /index - 2, index - 1, index \+ 1, index \+ 2/);
  // Universal groups include lazy-hidden peers.
  assert.doesNotMatch(fullscreen, /offsetParent/);
});
