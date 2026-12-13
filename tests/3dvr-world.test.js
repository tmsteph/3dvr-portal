import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('3DVR World menus are fully keyboard navigable', async () => {
  const page = await read('3dvr-world/index.html');

  // Keyboard focus is visible on every menu control.
  assert.match(page, /:focus-visible \{ outline: 2px solid #57b6ff; outline-offset: 2px; \}/);
  // Arrow keys (plus Home/End) move through the mode nav, the mode tiles,
  // and the character grid.
  assert.match(page, /function arrowNav\(container, itemSelector, columnsOf\)/);
  assert.match(page, /arrowNav\(document\.getElementById\('modeNav'\), 'button', \(\) => 1\);/);
  assert.match(page, /arrowNav\(tilesEl, 'button\.tile', gridColumns\);/);
  assert.match(page, /arrowNav\(castGrid, '\.castPick', gridColumns\);/);
  // The character panel is a modal dialog: focus moves in on open, Tab is
  // trapped inside, Escape backs out, and focus returns to the opener.
  assert.match(page, /id="charPanel" role="dialog" aria-modal="true"/);
  assert.match(page, /function openCharPanel\(opener\)/);
  assert.match(page, /panelOpener = opener/);
  assert.match(page, /if \(panelOpener\) panelOpener\.focus\(\);/);
  assert.match(page, /function panelFocusables\(\)/);
  assert.match(page, /e\.key === 'Escape'/);
  assert.match(page, /e\.key === 'Tab'/);
  // Every cast card action is a real button: picking a character and
  // deleting a custom one are both reachable and operable by keyboard.
  assert.match(page, /pick\.className = 'castPick';/);
  assert.match(page, /const del = document\.createElement\('button'\);/);
  assert.match(page, /del\.setAttribute\('aria-label', 'Delete ' \+ def\.name\);/);
  // Switching modes never strands focus on a control that just hid.
  assert.match(page, /const hadFocus = document\.activeElement;/);
  assert.match(page, /if \(navBtn\) navBtn\.focus\(\);/);
});

test('3DVR World shell still owns the shared character and four modes', async () => {
  const page = await read('3dvr-world/index.html');

  assert.match(page, /const WORLD_CHAR_KEY = 'world\.character\.v1';/);
  assert.match(page, /data-mode="preserve"/);
  assert.match(page, /data-mode="valley"/);
  assert.match(page, /data-mode="companion"/);
  assert.match(page, /data-mode="office"/);
  assert.match(page, /window\.__world = \{/);
});

test('3DVR World menus open in a new tab on ctrl/cmd/middle click', async () => {
  const page = await read('3dvr-world/index.html');

  // Modes are hash-deep-linkable, so a new tab at pathname + #mode lands
  // in the right mode; home needs no hash.
  assert.match(page, /function openModeInNewTab\(key\)/);
  assert.match(page, /window\.open\(location\.pathname \+ \(key === 'home' \? '' : '#' \+ key\), '_blank'\)/);
  // Both the home tiles and the mode nav branch on ctrl/cmd click and
  // handle middle click via auxclick instead of switching in place.
  assert.match(page, /if \(e\.ctrlKey \|\| e\.metaKey\) \{ openModeInNewTab\(key\); return; \}/);
  assert.match(page, /if \(e\.ctrlKey \|\| e\.metaKey\) \{ openModeInNewTab\(b\.dataset\.mode\); return; \}/);
  assert.match(page, /addEventListener\('auxclick', e => \{ if \(e\.button === 1\) openModeInNewTab\(key\); \}\)/);
  assert.match(page, /addEventListener\('auxclick', e => \{ if \(e\.button === 1\) openModeInNewTab\(b\.dataset\.mode\); \}\)/);
});
