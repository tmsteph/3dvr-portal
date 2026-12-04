const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
// The repo is "type": "module", so require() of the browser IIFE returns an
// empty namespace; the model publishes itself on globalThis in every
// environment (the same reason window-manager.test.cjs's pure-function
// requires fail on main — a pre-existing issue this file avoids).
require('../3dvr-os/desktops.js');
const M = globalThis.DaedalosDesktops;

function seed() {
  const s = M.createState(['Main', 'Work', 'Comms']);
  return s;
}

test('seed creates ordered desktops with the first one active', () => {
  const s = seed();
  assert.deepEqual(s.desktops.map(d => d.name), ['Main', 'Work', 'Comms']);
  assert.equal(s.activeId, s.desktops[0].id);
  assert.ok(M.isValid(s));
});

test('default seed is Main and Work', () => {
  const s = M.createState();
  assert.deepEqual(s.desktops.map(d => d.name), ['Main', 'Work']);
});

test('switching follows visual order and stops at the ends (no wrap)', () => {
  const s = seed();
  assert.equal(M.adjacentId(s, -1), null);
  assert.equal(M.adjacentId(s, 1), s.desktops[1].id);
  M.setActive(s, s.desktops[2].id);
  assert.equal(M.adjacentId(s, 1), null);
  assert.equal(M.adjacentId(s, -1), s.desktops[1].id);
  assert.equal(M.setActive(s, 'no-such-id'), false);
  assert.equal(s.activeId, s.desktops[2].id);
});

test('reorder changes the order switching follows', () => {
  const s = seed();
  const comms = s.desktops[2].id;
  assert.equal(M.moveDesktop(s, comms, 0), true);
  assert.deepEqual(s.desktops.map(d => d.name), ['Comms', 'Main', 'Work']);
  // Active is still Main, now in the middle: right is Work, left is Comms.
  assert.equal(M.adjacentId(s, 1), s.desktops[2].id);
  assert.equal(M.adjacentId(s, -1), s.desktops[0].id);
  assert.equal(M.moveDesktop(s, 'nope', 0), false);
  assert.equal(M.moveDesktop(s, comms, 99), true); // clamps to the end
  assert.equal(s.desktops[2].id, comms);
});

test('add and rename validate their input', () => {
  const s = seed();
  const d = M.addDesktop(s, '  Studio  '.trim(), 'd-studio');
  assert.equal(d.name, 'Studio');
  assert.equal(s.desktops.length, 4);
  assert.equal(M.renameDesktop(s, 'd-studio', '  Lab '), true);
  assert.equal(s.desktops[3].name, 'Lab');
  assert.equal(M.renameDesktop(s, 'd-studio', '   '), false);
  assert.equal(M.renameDesktop(s, 'missing', 'X'), false);
});

test('removing a desktop moves its windows to a neighbour and never closes them', () => {
  const s = seed();
  const [main, work, comms] = s.desktops.map(d => d.id);
  M.assignWindow(s, 'terminal', work);
  M.assignWindow(s, 'files', comms);
  M.setActive(s, work);
  assert.equal(M.removeDesktop(s, work), true);
  assert.equal(M.desktopOf(s, 'terminal'), main); // previous neighbour
  assert.equal(s.activeId, main); // active follows the neighbour
  assert.equal(M.removeDesktop(s, main), true);
  assert.equal(M.desktopOf(s, 'terminal'), comms); // removing the first moves to the next
  assert.equal(M.desktopOf(s, 'files'), comms);
  assert.equal(M.removeDesktop(s, comms), false); // at least one desktop always remains
  assert.equal(s.desktops.length, 1);
});

test('window assignment falls back to the active desktop for unknown apps', () => {
  const s = seed();
  assert.equal(M.desktopOf(s, 'editor'), s.activeId);
  assert.equal(M.assignWindow(s, 'editor', 'missing'), false);
  assert.equal(M.assignWindow(s, 'editor', s.desktops[1].id), true);
  assert.equal(M.desktopOf(s, 'editor'), s.desktops[1].id);
});

test('serialize/deserialize round-trips and rejects junk', () => {
  const s = seed();
  M.assignWindow(s, 'linux', s.desktops[2].id);
  s.openApps = ['linux', 'terminal'];
  const back = M.deserialize(M.serialize(s), null);
  assert.deepEqual(back.desktops, s.desktops);
  assert.equal(back.activeId, s.activeId);
  assert.equal(back.assignments.linux, s.desktops[2].id);
  assert.deepEqual(back.openApps, ['linux', 'terminal']);
  const fallback = M.createState(['Fallback']);
  assert.equal(M.deserialize('not json', fallback), fallback);
  assert.equal(M.deserialize('{"desktops":[]}', fallback), fallback);
  assert.equal(M.deserialize(null, fallback), fallback);
  assert.equal(M.STORAGE_KEY, 'daedalos.desktops.v1');
});

test('shell page wires the model, the fullscreen button, and the overlay', () => {
  const h = fs.readFileSync('3dvr-os/index.html', 'utf8');
  const d = fs.readFileSync('3dvr-os/desktops.js', 'utf8');
  assert.match(h, /<script src="desktops\.js"><\/script>/);
  assert.match(h, /id="fullscreen-btn"/);
  assert.match(h, /class="topbtn fullscreen-action" id="fullscreen-btn"/);
  assert.match(h, /<span class="fullscreen-label">Fullscreen<\/span>/);
  assert.match(h, /id="activities-btn"/);
  assert.match(h, /id="desktops-overlay"/);
  assert.match(h, /Ctrl\+Alt\+F toggles fullscreen/); // the overlay teaches the hotkey
  assert.match(h, /id="current-desktop"/);
  assert.match(d, /requestFullscreen/);
  assert.match(d, /fullscreenchange/);
  assert.match(d, /event\.key === 'ArrowLeft' \|\| event\.key === 'ArrowRight'/);
  assert.match(d, /localStorage\.setItem\(STORAGE_KEY, serialize\(state\)\)/);
});

test('demo consumes the shared model for its desktop operations', () => {
  const demo = fs.readFileSync('3dvr-os/desktops-demo/index.html', 'utf8');
  assert.match(demo, /<script src="\.\.\/desktops\.js"><\/script>/);
  assert.match(demo, /DeskModel\.adjacentId\(state, dir\)/);
  assert.match(demo, /DeskModel\.moveDesktop\(state/);
  assert.match(demo, /DeskModel\.addDesktop\(state/);
  assert.match(demo, /DeskModel\.renameDesktop\(state/);
  assert.match(demo, /DeskModel\.setActive\(state, id\)/);
});

test('swipe classification: horizontal flicks only, left is next, right is previous', () => {
  assert.equal(M.classifySwipe(-120, 10), 1); // swipe left -> next desktop
  assert.equal(M.classifySwipe(120, -10), -1); // swipe right -> previous desktop
  assert.equal(M.classifySwipe(-56, 0), 1); // exactly at the travel threshold
  assert.equal(M.classifySwipe(-55, 0), 0); // too short to count
  assert.equal(M.classifySwipe(0, -140), 0); // pure vertical scroll
  assert.equal(M.classifySwipe(-120, 90), 0); // diagonal: not dominant enough (120 < 144)
  assert.equal(M.classifySwipe(-120, 60), 1); // dominant horizontal (120 >= 96)
  assert.equal(M.classifySwipe(NaN, 0), 0);
  assert.equal(M.classifySwipe(-120, Infinity), 0);
});

test('phone shell: dots switcher, touch wiring, and 44px touch targets', () => {
  const h = fs.readFileSync('3dvr-os/index.html', 'utf8');
  const d = fs.readFileSync('3dvr-os/desktops.js', 'utf8');
  assert.match(h, /id="desktop-dots"/); // top-bar switcher dots live in the page
  assert.match(h, /class="desktop-dot/); // dot styling ships (base + phone rules)
  assert.match(h, /\.desktop-dot\.active::after/); // the active desktop is marked
  assert.match(h, /min-height:44px/); // primary phone targets are 44px tall
  assert.match(h, /slide-next/); // switching has a visible transition
  assert.match(d, /classifySwipe/); // gesture classification is the shared model fn
  assert.match(d, /addEventListener\('touchstart'/);
  assert.match(d, /addEventListener\('touchend'/);
  assert.match(d, /getElementById\('desktop-dots'\)/);
  assert.match(d, /'Switch to ' \+ d\.name/); // dots are labelled switch buttons
});
