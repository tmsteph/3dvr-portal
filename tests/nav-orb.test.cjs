const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
// Same pattern as desktops.test.cjs: the browser IIFE publishes its model on
// globalThis in every environment, so require() reaches it despite the repo
// being "type": "module".
require('../3dvr-os/nav-orb.js');
const M = globalThis.DaedalosNavOrb;

test('the orb offers exactly the four universal destinations', () => {
  assert.deepEqual(M.ITEMS.map(i => i.id), ['apps', 'operator', 'workspaces', 'home']);
  assert.equal(new Set(M.ITEMS.map(i => i.id)).size, M.ITEMS.length);
  for (const item of M.ITEMS) {
    assert.ok(item.label.length > 0, item.id + ' has a label');
    assert.ok(item.icon.length > 0, item.id + ' has an icon');
  }
  assert.equal(M.itemById('operator').label, 'Talk to Operator');
  assert.equal(M.itemById('nope'), null);
});

test('destinations resolve to real shell actions', () => {
  assert.deepEqual(M.resolveAction(M.itemById('apps')), { type: 'apps' });
  assert.deepEqual(M.resolveAction(M.itemById('workspaces')), { type: 'workspaces' });
  // Operator is the live chat at operator.3dvr.tech (the same destination
  // as the /os/ launcher tile) — never the disabled hosted-pilot page.
  assert.deepEqual(M.resolveAction(M.itemById('operator')), { type: 'navigate', href: 'https://operator.3dvr.tech/' });
  assert.deepEqual(M.resolveAction(M.itemById('home')), { type: 'navigate', href: '/os/' });
  assert.equal(M.resolveAction(null), null);
  assert.equal(M.resolveAction({ id: 'nope' }), null);
});

test('open state starts closed and toggles cleanly', () => {
  const s = M.createNavState();
  assert.equal(s.open, false);
  assert.equal(M.toggleOpen(s), true);
  assert.equal(s.open, true);
  assert.equal(M.toggleOpen(s), false);
  assert.equal(M.setOpen(s, true), true);
  assert.equal(M.setOpen(s, true), true);
  assert.equal(M.setOpen(s, false), false);
});

test('a press only becomes a drag past the movement threshold', () => {
  assert.equal(M.DRAG_THRESHOLD_PX, 6);
  assert.equal(M.isDragDistance(0, 0), false);
  assert.equal(M.isDragDistance(6, 0), false); // exactly at the threshold is still a tap
  assert.equal(M.isDragDistance(3, 4), false); // 5px diagonal
  assert.equal(M.isDragDistance(7, 0), true);
  assert.equal(M.isDragDistance(5, 5), true); // ~7.07px diagonal
  assert.equal(M.isDragDistance(0, -20), true);
  assert.equal(M.isDragDistance(2, 0, 1), true); // custom threshold honoured
});

test('orb centres clamp fully inside the viewport', () => {
  // Already inside: untouched.
  assert.deepEqual(M.clampCenter(195, 400, 390, 844, 56, 56), { x: 195, y: 400 });
  // Past each edge: pulled back by the orb radius.
  assert.deepEqual(M.clampCenter(-50, 400, 390, 844, 56, 56), { x: 28, y: 400 });
  assert.deepEqual(M.clampCenter(9999, 400, 390, 844, 56, 56), { x: 362, y: 400 });
  assert.deepEqual(M.clampCenter(195, -10, 390, 844, 56, 56), { x: 195, y: 28 });
  assert.deepEqual(M.clampCenter(195, 9999, 390, 844, 56, 56), { x: 195, y: 816 });
  // A viewport smaller than the orb centres it rather than stranding it.
  assert.deepEqual(M.clampCenter(10, 10, 40, 40, 56, 56), { x: 20, y: 20 });
});

test('orb positions persist as viewport fractions and round-trip', () => {
  assert.equal(M.POSITION_KEY, 'daedalos.navOrb.v1');
  const frac = M.centerToFractions(195, 422, 390, 844);
  assert.deepEqual(frac, { x: 0.5, y: 0.5 });
  const raw = M.serializePosition(frac);
  assert.deepEqual(M.parsePosition(raw), frac);
  assert.deepEqual(M.parsePosition(frac), frac); // object input also accepted
  // Restoring on the same viewport returns the same centre.
  assert.deepEqual(M.fractionsToCenter(frac, 390, 844, 56, 56), { x: 195, y: 422 });
  // Restoring on a smaller viewport clamps instead of stranding the orb.
  assert.deepEqual(M.fractionsToCenter({ x: 1, y: 1 }, 320, 480, 56, 56), { x: 292, y: 452 });
  assert.deepEqual(M.fractionsToCenter({ x: 0, y: 0 }, 320, 480, 56, 56), { x: 28, y: 28 });
});

test('stored positions are validated before use', () => {
  assert.equal(M.parsePosition(null), null);
  assert.equal(M.parsePosition(''), null);
  assert.equal(M.parsePosition('not json'), null);
  assert.equal(M.parsePosition('{"x":"0.5","y":0.5}'), null);
  assert.equal(M.parsePosition('{"x":1.5,"y":0.5}'), null); // out of range
  assert.equal(M.parsePosition('{"x":0.5}'), null); // missing axis
  assert.equal(M.parsePosition('{"x":null,"y":0.5}'), null);
  assert.equal(M.fractionsToCenter(null, 390, 844, 56, 56), null);
  assert.equal(M.centerToFractions(10, 10, 0, 844), null); // no viewport, no position
});

test('the shell page wires the orb in', () => {
  const page = fs.readFileSync(new URL('../3dvr-os/index.html', `file://${__filename}`), 'utf8');
  assert.match(page, /<script src="nav-orb\.js"><\/script>/);
  assert.match(page, /id="nav-orb"/);
  assert.match(page, /id="nav-orb-menu"/);
  for (const item of M.ITEMS) {
    assert.match(page, new RegExp('data-orb-item="' + item.id + '"'), 'menu entry for ' + item.id);
  }
  // Apps reaches the command palette through the bridge the inline script
  // publishes; Workspaces reaches the desktops view through the model.
  assert.match(page, /window\.DaedalosPalette=\{show:showPalette,hide:hidePalette\}/);
  const desktops = fs.readFileSync(new URL('../3dvr-os/desktops.js', `file://${__filename}`), 'utf8');
  assert.match(desktops, /model\.openDesktopsView = openOverlay/);
});

test('the orb is draggable, persists its spot, and stays on screen', () => {
  const src = fs.readFileSync(new URL('../3dvr-os/nav-orb.js', `file://${__filename}`), 'utf8');
  // Pointer drag with capture, tap/drag split, click suppression.
  assert.match(src, /addEventListener\('pointerdown'/);
  assert.match(src, /addEventListener\('pointermove'/);
  assert.match(src, /addEventListener\('pointerup'/);
  assert.match(src, /setPointerCapture/);
  assert.match(src, /suppressClick/);
  // Position persists under its own key and is restored + re-clamped.
  assert.match(src, /localStorage\.getItem\(POSITION_KEY\)/);
  assert.match(src, /localStorage\.setItem\(POSITION_KEY/);
  assert.match(src, /addEventListener\('resize', restorePosition\)/);
  // The button must not let the browser turn a touch drag into a scroll.
  const page = fs.readFileSync(new URL('../3dvr-os/index.html', `file://${__filename}`), 'utf8');
  assert.match(page, /\.nav-orb\{touch-action:none;cursor:grab\}/);
  // The fan menu floats above the button instead of sitting in flow, so
  // opening it never shoves a repositioned orb downwards.
  assert.match(page, /\.nav-orb-menu\{position:absolute;bottom:calc\(100% \+ 12px\)/);
  // Parked near the top, the fan flips below the orb so its pills stay
  // on screen (decided at open time from the orb's position).
  assert.match(src, /fan-below/);
  assert.match(page, /\.nav-orb-root\.fan-below \.nav-orb-menu\{bottom:auto;top:calc\(100% \+ 12px\)/);
  // Parked near a side edge, the fan shifts sideways to stay on screen.
  assert.match(src, /--fan-shift/);
  assert.match(page, /var\(--fan-shift,0px\)/);
});
