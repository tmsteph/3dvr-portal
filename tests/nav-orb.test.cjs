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
