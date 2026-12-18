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

test('backgrounds: calm leads the list and every picture ships on disk', () => {
  assert.equal(M.BACKGROUND_KEY, 'daedalos.background.v1');
  assert.equal(M.BACKGROUNDS[0].id, 'calm');
  assert.equal(M.BACKGROUNDS[0].file, null); // the built-in gradient needs no image
  assert.ok(M.BACKGROUNDS.length >= 5, 'a real nature set, not a token pair');
  for (const bg of M.BACKGROUNDS.slice(1)) {
    assert.match(bg.file, /^wallpapers\/[\w-]+\.jpg$/);
    assert.ok(fs.existsSync('3dvr-os/' + bg.file), bg.file + ' exists');
  }
  assert.equal(M.backgroundById('redwoods').name, 'Redwood forest');
  assert.equal(M.backgroundById('bogus').id, 'calm'); // unknown ids fall back to calm
  assert.equal(M.backgroundById(null).id, 'calm');
  assert.equal(M.isValidBackground('night'), true);
  assert.equal(M.isValidBackground('bogus'), false);
});

test('desktop intuitiveness: icons, right-click menu, picker, first-run hint', () => {
  const h = fs.readFileSync('3dvr-os/index.html', 'utf8');
  const d = fs.readFileSync('3dvr-os/desktops.js', 'utf8');
  assert.match(h, /id="desktop-icons"/); // app launchers live on the desktop itself
  assert.match(h, /class="desktop-icon" data-open="terminal"/);
  assert.match(h, /id="first-run-hint"/); // the teach-once card
  assert.match(h, /id="hint-dismiss"/);
  assert.match(h, /id="bg-picker"/); // background picker panel
  assert.match(h, /id="bg-open"/); // ... also reachable from the desktops view
  assert.match(d, /addEventListener\('contextmenu'/); // right-click menu is wired
  assert.match(d, /localStorage\.setItem\(BACKGROUND_KEY/); // the choice persists
  assert.match(d, /HINT_KEY/); // the hint shows once, keyed separately
  assert.match(d, /has-wallpaper/); // picture backgrounds get the legibility scrim class
});

test('backgrounds: shuffle is the default mode and pins survive the round-trip', () => {
  assert.equal(M.SHUFFLE_INTERVAL_MS, 3 * 60 * 1000); // "every few minutes"
  // Nothing stored (or junk) means shuffle — the default behaviour.
  assert.deepEqual(M.parseBackgroundPref(null), { mode: 'shuffle', id: null });
  assert.deepEqual(M.parseBackgroundPref(''), { mode: 'shuffle', id: null });
  assert.deepEqual(M.parseBackgroundPref('not json'), { mode: 'shuffle', id: null });
  assert.deepEqual(M.parseBackgroundPref('{"mode":"shuffle"}'), { mode: 'shuffle', id: null });
  assert.deepEqual(M.parseBackgroundPref('{"mode":"pinned","id":"coast"}'), { mode: 'pinned', id: 'coast' });
  assert.deepEqual(M.parseBackgroundPref('{"mode":"pinned","id":"bogus"}'), { mode: 'pinned', id: 'calm' });
  // PR #4120 stored the bare id: that was an explicit pick, so it is a pin.
  assert.deepEqual(M.parseBackgroundPref('lake'), { mode: 'pinned', id: 'lake' });
  assert.deepEqual(M.parseBackgroundPref('calm'), { mode: 'pinned', id: 'calm' });
  // Round-trips.
  assert.deepEqual(M.parseBackgroundPref(M.serializeBackgroundPref({ mode: 'shuffle', id: null })), { mode: 'shuffle', id: null });
  assert.deepEqual(M.parseBackgroundPref(M.serializeBackgroundPref({ mode: 'pinned', id: 'night' })), { mode: 'pinned', id: 'night' });
});

test('backgrounds: shuffle picks are random wallpapers, never the current one twice', () => {
  const ids = M.WALLPAPERS.map(b => b.id);
  assert.equal(ids.length, 6); // the nature set, calm excluded
  assert.ok(!ids.includes('calm'));
  // A seeded rng makes the rotation sequence checkable.
  let s = 42;
  const rng = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  let current = M.pickWallpaperId(null, rng);
  assert.ok(ids.includes(current));
  for (let i = 0; i < 200; i++) {
    const next = M.pickWallpaperId(current, rng);
    assert.ok(ids.includes(next));
    assert.notEqual(next, current); // never the same one twice in a row
    current = next;
  }
  // From Calm (not a wallpaper) any wallpaper may come up.
  assert.ok(ids.includes(M.pickWallpaperId('calm', rng)));
  // The start-of-load choice: shuffle starts on a fresh random wallpaper,
  // a pin starts on the pin.
  assert.ok(ids.includes(M.initialBackgroundId({ mode: 'shuffle', id: null }, rng)));
  assert.equal(M.initialBackgroundId({ mode: 'pinned', id: 'coast' }), 'coast');
  assert.equal(M.initialBackgroundId({ mode: 'pinned', id: 'calm' }), 'calm');
});

test('backgrounds: picker offers Shuffle and the shell wires the rotation', () => {
  const h = fs.readFileSync('3dvr-os/index.html', 'utf8');
  const d = fs.readFileSync('3dvr-os/desktops.js', 'utf8');
  assert.match(h, /wallpaper-layer/); // crossfade layers ship in the page styles
  assert.match(h, /transition:opacity 1s/); // the fade is gentle, not a cut
  assert.match(d, /enableShuffle/); // picking Shuffle resumes rotation
  assert.match(d, /pinBackground/); // picking a picture pins it and pauses
  assert.match(d, /visibilitychange/); // rotation pauses in a hidden tab
  assert.match(d, /SHUFFLE_INTERVAL_MS/);
  assert.match(d, /localStorage\.setItem\(BACKGROUND_KEY, serializeBackgroundPref\(bgPref\)\)/); // the mode persists
});

test('one-tap create: createAndActivate appends and lands on the new desktop', () => {
  const s = seed(); // Main, Work, Comms — Main active
  const d = M.createAndActivate(s, 'Desktop ' + s.desktops.length);
  assert.equal(s.desktops.length, 4);
  assert.equal(s.desktops[3].id, d.id); // appended at the end of the order
  assert.equal(d.name, 'Desktop 3'); // the top-bar naming pattern
  assert.equal(s.activeId, d.id); // one tap lands on it — no view in between
  assert.ok(M.isValid(s));
  const back = M.deserialize(M.serialize(s), null);
  assert.equal(back.activeId, d.id); // the landing survives a reload
  assert.deepEqual(back.desktops.map(x => x.name), ['Main', 'Work', 'Comms', 'Desktop 3']);
});

test('reorder persists: moveDesktop order survives a serialize round-trip', () => {
  const s = seed();
  const comms = s.desktops[2].id;
  assert.equal(M.moveDesktop(s, comms, 0), true);
  const back = M.deserialize(M.serialize(s), null);
  assert.deepEqual(back.desktops.map(d => d.name), ['Comms', 'Main', 'Work']);
  // Switching follows the persisted order: from Main, previous is Comms.
  assert.equal(M.adjacentId(back, -1), comms);
  assert.equal(M.adjacentId(back, 1), back.desktops[2].id);
});

test('one-tap UX: top-bar + button, always-visible dots, drag-to-reorder wiring', () => {
  const h = fs.readFileSync('3dvr-os/index.html', 'utf8');
  const d = fs.readFileSync('3dvr-os/desktops.js', 'utf8');
  assert.match(h, /id="new-desktop"/); // the + lives in the top bar itself
  assert.match(h, /class="topbtn new-desktop-btn" id="new-desktop"/);
  assert.doesNotMatch(h, /\.desktop-dots\{display:none\}/); // dots are a switcher at every width now
  assert.match(d, /getElementById\('new-desktop'\)/);
  assert.match(d, /createAndActivate\(state, 'Desktop ' \+ state\.desktops\.length\)/); // create + switch in one step
  assert.match(d, /attachCardDrag\(card, head, d\)/); // cards drag by their title row
  assert.match(d, /head\.addEventListener\('touchstart'/); // touch: long-press then drag
  assert.match(d, /moveDesktop\(state, d\.id, target\)/); // the drop writes through the shared model
  assert.match(h, /\.desktop-card\.dragging/); // the lifted-card style ships
  assert.match(h, /touch-action:none/); // the title row gives its gestures to the drag, not the scroll
});

test('front create: addDesktopAtFront inserts at the beginning, active untouched', () => {
  const s = seed(); // Main, Work, Comms, Main active
  const d = M.addDesktopAtFront(s, 'Lobby', 'd-lobby');
  assert.equal(s.desktops.length, 4);
  assert.equal(s.desktops[0].id, 'd-lobby');
  assert.deepEqual(s.desktops.map(x => x.name), ['Lobby', 'Main', 'Work', 'Comms']);
  assert.equal(s.activeId, s.desktops[1].id); // still Main, now second
  assert.equal(M.adjacentId(s, -1), 'd-lobby'); // left from Main is the new front desktop
  assert.equal(M.adjacentId(s, 1), s.desktops[2].id);
  assert.ok(M.isValid(s));
});

test('front create: createAndActivateAtFront lands on the new first desktop', () => {
  const s = seed();
  const d = M.createAndActivateAtFront(s, 'Desktop ' + s.desktops.length);
  assert.equal(s.desktops[0].id, d.id);
  assert.equal(d.name, 'Desktop 3'); // the same naming pattern as the top-bar +
  assert.equal(s.activeId, d.id); // one step lands on it
  assert.equal(M.adjacentId(s, -1), null); // it is the front: nothing beyond it
  assert.equal(M.adjacentId(s, 1), s.desktops[1].id); // right is the old first desktop
  const back = M.deserialize(M.serialize(s), null);
  assert.deepEqual(back.desktops.map(x => x.name), ['Desktop 3', 'Main', 'Work', 'Comms']); // order persists
  assert.equal(back.activeId, d.id);
});

test('blank rule: hasWindows follows assignments, so a blank front cannot stack', () => {
  const s = seed();
  const [main, work] = s.desktops.map(d => d.id);
  assert.equal(M.hasWindows(s, main), false); // nothing assigned yet: blank
  M.assignWindow(s, 'files', main);
  assert.equal(M.hasWindows(s, main), true);
  assert.equal(M.hasWindows(s, work), false);
  assert.equal(M.hasWindows(s, 'no-such-id'), false);
  // Removing the desktop hands its windows to a neighbour, so blankness moves with them.
  assert.equal(M.removeDesktop(s, main), true);
  assert.equal(M.hasWindows(s, work), true);
});

test('left-create wiring: stepping left past the first desktop creates at the front, once', () => {
  const d = fs.readFileSync('3dvr-os/desktops.js', 'utf8');
  const h = fs.readFileSync('3dvr-os/index.html', 'utf8');
  assert.match(d, /addDesktopAtFront\(state, 'Desktop ' \+ state\.desktops\.length\)/); // the step creates through the model
  assert.match(d, /hasWindows\(state, state\.activeId\)/); // the blank-spare guard gates plain steps
  assert.match(d, /'First desktop'/); // a blank first desktop still just stops
  assert.match(d, /a fresh desktop at the front/); // creation is announced, not silent
  assert.match(h, /Ctrl\+Alt\+← from the first desktop starts a fresh one at the front/); // the view teaches it
});
