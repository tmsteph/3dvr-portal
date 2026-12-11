(function (root) {
  'use strict';
  // Daedalos desktops — GNOME-style virtual desktops for the 3DVR OS shell.
  // Spec: portal issue #3954 and the workspaces first-slice plan.
  // The pure model is exported for node tests (same pattern as window-manager.js);
  // the DOM wiring below it only runs in a browser.
  const STORAGE_KEY = 'daedalos.desktops.v1';
  let counter = 0;
  const genId = () => 'd-' + Date.now().toString(36) + '-' + (++counter).toString(36);

  function createState(names, assignments) {
    const desktops = (Array.isArray(names) && names.length ? names : ['Main', 'Work'])
      .map(name => ({ id: genId(), name: String(name || 'Desktop').slice(0, 40) }));
    return { desktops, activeId: desktops[0].id, assignments: { ...(assignments || {}) } };
  }
  function isValid(state) {
    return Boolean(state && Array.isArray(state.desktops) && state.desktops.length &&
      state.desktops.every(d => d && typeof d.id === 'string' && typeof d.name === 'string') &&
      state.desktops.some(d => d.id === state.activeId) &&
      state.assignments && typeof state.assignments === 'object' && !Array.isArray(state.assignments));
  }
  function addDesktop(state, name, id) {
    const desktop = { id: id || genId(), name: String(name || 'Desktop ' + state.desktops.length).slice(0, 40) };
    state.desktops.push(desktop);
    return desktop;
  }
  // The one-tap path: create a desktop and land on it in a single step, so
  // the top-bar + button never needs the desktops view as a middleman.
  function createAndActivate(state, name, id) {
    const desktop = addDesktop(state, name, id);
    state.activeId = desktop.id;
    return desktop;
  }
  // The front mirror of addDesktop: insert at the beginning of the order,
  // so a desktop can be opened ahead of the existing ones and the rest
  // rearranged around it. Ids are stable, so nothing renumbers.
  function addDesktopAtFront(state, name, id) {
    const desktop = { id: id || genId(), name: String(name || 'Desktop ' + state.desktops.length).slice(0, 40) };
    state.desktops.unshift(desktop);
    return desktop;
  }
  // The front mirror of createAndActivate: insert at the beginning and
  // land on the new desktop in a single step.
  function createAndActivateAtFront(state, name, id) {
    const desktop = addDesktopAtFront(state, name, id);
    state.activeId = desktop.id;
    return desktop;
  }
  // A desktop counts as holding windows when any window is assigned to it
  // (the same notion the desktops view renders as chips). The blank-spare
  // rule in the shell wiring keys off this.
  function hasWindows(state, id) {
    return Object.values(state.assignments).includes(id);
  }
  function renameDesktop(state, id, name) {
    const desktop = state.desktops.find(d => d.id === id);
    const clean = String(name || '').trim().slice(0, 40);
    if (!desktop || !clean) return false;
    desktop.name = clean;
    return true;
  }
  // Removing a desktop never closes its windows: they move to a neighbour
  // (the previous desktop, or the next one when removing the first).
  function removeDesktop(state, id) {
    if (state.desktops.length <= 1) return false;
    const idx = state.desktops.findIndex(d => d.id === id);
    if (idx < 0) return false;
    const neighbour = state.desktops[idx - 1] || state.desktops[idx + 1];
    for (const app of Object.keys(state.assignments)) {
      if (state.assignments[app] === id) state.assignments[app] = neighbour.id;
    }
    state.desktops.splice(idx, 1);
    if (state.activeId === id) state.activeId = neighbour.id;
    return true;
  }
  function moveDesktop(state, id, toIndex) {
    const from = state.desktops.findIndex(d => d.id === id);
    if (from < 0) return false;
    const to = Math.max(0, Math.min(state.desktops.length - 1, toIndex));
    if (from === to) return true;
    const [moved] = state.desktops.splice(from, 1);
    state.desktops.splice(to, 0, moved);
    return true;
  }
  function setActive(state, id) {
    if (!state.desktops.some(d => d.id === id)) return false;
    state.activeId = id;
    return true;
  }
  // Switching follows visual order and stops at the ends (GNOME-style, no wrap).
  function adjacentId(state, dir) {
    const idx = state.desktops.findIndex(d => d.id === state.activeId);
    const next = state.desktops[idx + (dir < 0 ? -1 : 1)];
    return next ? next.id : null;
  }
  // Touch flicks: a horizontal-dominant travel of at least 56px counts as a
  // swipe. Returns 1 for "next desktop" (swipe left), -1 for "previous"
  // (swipe right), 0 for anything else — vertical scrolls inside windows
  // must never switch desktops, so dominance is strict.
  function classifySwipe(dx, dy) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return 0;
    if (Math.abs(dx) < 56) return 0;
    if (Math.abs(dx) < Math.abs(dy) * 1.6) return 0;
    return dx < 0 ? 1 : -1;
  }
  // Desktop backgrounds: 'calm' is the built-in gradient (no image); the
  // nature set ships as web-sized pictures under 3dvr-os/wallpapers/.
  const BACKGROUND_KEY = 'daedalos.background.v1';
  const HINT_KEY = 'daedalos.hint.v1';
  const BACKGROUNDS = [
    { id: 'calm', name: 'Calm', file: null },
    { id: 'redwoods', name: 'Redwood forest', file: 'wallpapers/redwoods.jpg' },
    { id: 'coast', name: 'Torrey coast', file: 'wallpapers/coast.jpg' },
    { id: 'food-forest', name: 'Food forest', file: 'wallpapers/food-forest.jpg' },
    { id: 'lake', name: 'Sierra lake', file: 'wallpapers/lake.jpg' },
    { id: 'canyon', name: 'Desert canyon', file: 'wallpapers/canyon.jpg' },
    { id: 'night', name: 'Night hills', file: 'wallpapers/night.jpg' },
  ];
  function backgroundById(id) {
    return BACKGROUNDS.find(b => b.id === id) || BACKGROUNDS[0];
  }
  function isValidBackground(id) {
    return BACKGROUNDS.some(b => b.id === id);
  }
  // Shuffle mode: the shell starts on a random wallpaper and rotates to a
  // different one every few minutes. The stored preference records the
  // mode, not the momentary picture: { mode: 'shuffle' } or
  // { mode: 'pinned', id }. PR #4120 stored the bare id ('coast'), so a
  // plain valid id still parses — as a pin, which is what picking it meant.
  const SHUFFLE_INTERVAL_MS = 3 * 60 * 1000;
  const WALLPAPERS = BACKGROUNDS.filter(b => b.file);
  function parseBackgroundPref(raw) {
    if (typeof raw === 'string' && isValidBackground(raw)) return { mode: 'pinned', id: raw };
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed && parsed.mode === 'shuffle') return { mode: 'shuffle', id: null };
      if (parsed && parsed.mode === 'pinned') {
        return { mode: 'pinned', id: isValidBackground(parsed.id) ? parsed.id : 'calm' };
      }
    } catch { /* fall through to the default */ }
    return { mode: 'shuffle', id: null };
  }
  function serializeBackgroundPref(pref) {
    return pref && pref.mode === 'pinned'
      ? JSON.stringify({ mode: 'pinned', id: backgroundById(pref.id).id })
      : JSON.stringify({ mode: 'shuffle' });
  }
  // A random wallpaper, never the one already showing (when the current one
  // is a wallpaper at all). rng is injectable so tests can seed it.
  function pickWallpaperId(currentId, rng) {
    const rand = typeof rng === 'function' ? rng : Math.random;
    const pool = WALLPAPERS.filter(b => b.id !== currentId);
    const pick = pool[Math.floor(rand() * pool.length)] || WALLPAPERS[0];
    return pick.id;
  }
  // What the shell shows first: a pin is honoured; shuffle starts fresh on
  // a random wallpaper every load (that is the point of the mode).
  function initialBackgroundId(pref, rng) {
    return pref && pref.mode === 'pinned' ? backgroundById(pref.id).id : pickWallpaperId(null, rng);
  }
  function assignWindow(state, app, desktopId) {
    if (!state.desktops.some(d => d.id === desktopId)) return false;
    state.assignments[app] = desktopId;
    return true;
  }
  function desktopOf(state, app) {
    const id = state.assignments[app];
    return state.desktops.some(d => d.id === id) ? id : state.activeId;
  }
  function serialize(state) {
    return JSON.stringify({ version: 1, desktops: state.desktops, activeId: state.activeId, assignments: state.assignments, openApps: state.openApps || [] });
  }
  function deserialize(raw, fallback) {
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!isValid(parsed)) return fallback;
      return {
        desktops: parsed.desktops.map(d => ({ id: d.id, name: d.name.slice(0, 40) })),
        activeId: parsed.activeId,
        assignments: { ...parsed.assignments },
        openApps: Array.isArray(parsed.openApps) ? parsed.openApps.filter(a => typeof a === 'string') : [],
      };
    } catch { return fallback; }
  }
  const model = { STORAGE_KEY, BACKGROUND_KEY, HINT_KEY, BACKGROUNDS, WALLPAPERS, SHUFFLE_INTERVAL_MS, backgroundById, isValidBackground, parseBackgroundPref, serializeBackgroundPref, pickWallpaperId, initialBackgroundId, createState, isValid, addDesktop, createAndActivate, addDesktopAtFront, createAndActivateAtFront, hasWindows, renameDesktop, removeDesktop, moveDesktop, setActive, adjacentId, classifySwipe, assignWindow, desktopOf, serialize, deserialize };
  if (typeof module !== 'undefined') module.exports = model;
  root.DaedalosDesktops = model;
  if (!root.document) return;

  /* ---------------- browser wiring ---------------- */
  const doc = root.document;
  const workspace = doc.getElementById('workspace');
  const overlay = doc.getElementById('desktops-overlay');
  if (!workspace || !overlay) return;
  const windows = [...workspace.querySelectorAll('.window')];
  const cardsEl = doc.getElementById('desktop-cards');
  const nameEl = doc.getElementById('current-desktop');
  const dotsEl = doc.getElementById('desktop-dots');
  const toastEl = doc.getElementById('toast');
  const toast = msg => {
    if (!toastEl) return;
    toastEl.textContent = msg; toastEl.classList.add('show');
    clearTimeout(toastEl._t); toastEl._t = setTimeout(() => toastEl.classList.remove('show'), 1800);
  };
  const appTitle = app => windows.find(w => w.dataset.app === app)?.querySelector('.title')?.textContent || app;

  let saved = null;
  try { saved = root.localStorage.getItem(STORAGE_KEY); } catch { saved = null; }
  const hadSaved = Boolean(saved);
  const state = deserialize(saved, createState());
  if (!Array.isArray(state.openApps)) state.openApps = [];
  // First run: the windows the shell auto-opened belong to the first desktop.
  if (!hadSaved) {
    for (const win of windows) if (win.classList.contains('open')) state.assignments[win.dataset.app] = state.activeId;
    state.openApps = windows.filter(w => w.classList.contains('open')).map(w => w.dataset.app);
  }
  function save() {
    state.openApps = windows.filter(w => w.classList.contains('open')).map(w => w.dataset.app);
    try { root.localStorage.setItem(STORAGE_KEY, serialize(state)); } catch { /* storage unavailable: session-only desktops */ }
  }
  function renderDots() {
    if (!dotsEl) return;
    dotsEl.innerHTML = '';
    for (const d of state.desktops) {
      const dot = doc.createElement('button');
      dot.type = 'button';
      dot.className = 'desktop-dot' + (d.id === state.activeId ? ' active' : '');
      dot.setAttribute('aria-label', 'Switch to ' + d.name);
      if (d.id === state.activeId) dot.setAttribute('aria-current', 'true');
      dot.addEventListener('click', () => switchDesktop(d.id));
      dotsEl.appendChild(dot);
    }
  }
  function render() {
    for (const win of windows) {
      const app = win.dataset.app;
      win.classList.toggle('on-other-desktop', desktopOf(state, app) !== state.activeId);
    }
    const active = state.desktops.find(d => d.id === state.activeId);
    if (nameEl && active) { nameEl.textContent = active.name; nameEl.title = 'Current desktop — open the desktops view'; }
    renderDots();
    if (overlay.classList.contains('open')) renderCards();
  }
  function animateSwitch(dir) {
    workspace.classList.remove('slide-next', 'slide-prev');
    void workspace.offsetWidth; // restart the animation when switching rapidly
    workspace.classList.add(dir > 0 ? 'slide-next' : 'slide-prev');
    clearTimeout(animateSwitch._t);
    animateSwitch._t = setTimeout(() => workspace.classList.remove('slide-next', 'slide-prev'), 280);
  }
  function switchDesktop(id) {
    const from = state.desktops.findIndex(d => d.id === state.activeId);
    if (!setActive(state, id)) return;
    const to = state.desktops.findIndex(d => d.id === state.activeId);
    if (from >= 0 && to !== from) animateSwitch(to > from ? 1 : -1);
    render(); save();
  }
  function stepDesktop(dir, moveFocused) {
    let next = adjacentId(state, dir);
    let created = false;
    if (!next && dir < 0) {
      // Going left past the first desktop creates a fresh blank one at the
      // front (Thomas, 2026-12-11: "go left to create new blank workspace
      // as well. This allows us to re-arange more easily."), mirroring how
      // new desktops have always appeared at the right end. One spare
      // blank only: a blank first desktop never grows another blank in
      // front of itself, so blanks cannot pile up at the front. With
      // Shift held, creation needs a focused window to carry onto it.
      const focused = moveFocused ? workspace.querySelector('.window.open.focused') : null;
      const canCreate = moveFocused
        ? Boolean(focused) && desktopOf(state, focused.dataset.app) === state.activeId
        : hasWindows(state, state.activeId);
      if (canCreate) {
        next = addDesktopAtFront(state, 'Desktop ' + state.desktops.length).id;
        created = true;
      }
    }
    if (!next) { toast(dir > 0 ? 'Last desktop' : 'First desktop'); return; }
    if (moveFocused) {
      const focused = workspace.querySelector('.window.open.focused');
      if (!focused || desktopOf(state, focused.dataset.app) !== state.activeId) { toast('No focused window to move'); return; }
      assignWindow(state, focused.dataset.app, next);
    }
    switchDesktop(next);
    if (created) toast(state.desktops[0].name + ' — a fresh desktop at the front');
  }

  /* ----- overlay ----- */
  function renderCards() {
    cardsEl.innerHTML = '';
    state.desktops.forEach((d, i) => {
      const card = doc.createElement('div');
      card.className = 'desktop-card' + (d.id === state.activeId ? ' active' : '');
      const head = doc.createElement('div'); head.className = 'desktop-card-head';
      const moveL = doc.createElement('button'); moveL.type = 'button'; moveL.textContent = '←'; moveL.disabled = i === 0;
      moveL.setAttribute('aria-label', 'Move ' + d.name + ' left');
      moveL.addEventListener('click', () => { moveDesktop(state, d.id, i - 1); render(); save(); });
      const name = doc.createElement('span'); name.className = 'desktop-card-name'; name.textContent = d.name; name.title = d.name;
      const rename = doc.createElement('button'); rename.type = 'button'; rename.textContent = '✎';
      rename.setAttribute('aria-label', 'Rename ' + d.name);
      rename.addEventListener('click', () => startRename(card, d));
      name.addEventListener('dblclick', () => startRename(card, d));
      const moveR = doc.createElement('button'); moveR.type = 'button'; moveR.textContent = '→'; moveR.disabled = i === state.desktops.length - 1;
      moveR.setAttribute('aria-label', 'Move ' + d.name + ' right');
      moveR.addEventListener('click', () => { moveDesktop(state, d.id, i + 1); render(); save(); });
      const remove = doc.createElement('button'); remove.type = 'button'; remove.textContent = '×';
      remove.setAttribute('aria-label', 'Remove ' + d.name); remove.disabled = state.desktops.length <= 1;
      remove.title = state.desktops.length <= 1 ? 'At least one desktop always remains' : 'Remove ' + d.name + ' (its windows move to a neighbour)';
      remove.addEventListener('click', () => { if (removeDesktop(state, d.id)) { render(); save(); toast('Desktop removed — its windows moved'); } });
      head.append(moveL, name, rename, moveR, remove);
      card.appendChild(head);
      const apps = windows.map(w => w.dataset.app).filter(app => desktopOf(state, app) === d.id);
      if (!apps.length) {
        const empty = doc.createElement('span'); empty.className = 'chip closed'; empty.textContent = 'No windows';
        card.appendChild(empty);
      }
      for (const app of apps) {
        const win = windows.find(w => w.dataset.app === app);
        const chip = doc.createElement('button'); chip.type = 'button';
        chip.className = 'chip' + (win.classList.contains('open') ? '' : ' closed');
        chip.textContent = appTitle(app) + (win.classList.contains('open') ? '' : ' (closed)');
        chip.title = d.id === state.activeId ? 'Already on this desktop' : 'Move ' + appTitle(app) + ' to ' + d.name;
        chip.addEventListener('click', event => {
          event.stopPropagation();
          if (desktopOf(state, app) !== d.id) { assignWindow(state, app, d.id); render(); save(); toast(appTitle(app) + ' moved to ' + d.name); }
        });
        card.appendChild(chip);
      }
      const hint = doc.createElement('span'); hint.className = 'desktop-card-hint';
      hint.textContent = d.id === state.activeId ? 'Current desktop' : 'Click to switch';
      card.appendChild(hint);
      card.addEventListener('click', () => {
        if (suppressCardClick) { suppressCardClick = false; return; }
        switchDesktop(d.id); closeOverlay();
      });
      attachCardDrag(card, head, d);
      cardsEl.appendChild(card);
    });
  }
  /* Drag to reorder, the GNOME Activities way: press a card's title row and
     drag it to its new slot. Mouse drags start after a few pixels; touch
     needs a short hold first (the row is touch-action:none, so a hold-then-
     drag in any direction reaches us instead of scrolling the overlay, and
     a quick flick just scrolls/cancels). The order writes through the same
     moveDesktop + save as the arrow buttons, which stay as the fallback;
     the top-bar dots and swipe order read the same state, so they follow
     the new order immediately. */
  let suppressCardClick = false;
  function attachCardDrag(card, head, d) {
    let drag = null;
    const currentIndex = () => state.desktops.findIndex(x => x.id === d.id);
    const clearMarkers = () => cardsEl.querySelectorAll('.drop-before,.drop-after')
      .forEach(c => c.classList.remove('drop-before', 'drop-after'));
    function targetIndex(x, y) {
      // Reading order: a card counts as "before the pointer" when the pointer
      // is past it — below its row in the stacked (phone) layout, or past its
      // midpoint in the row layout. The count is the dragged card's index in
      // the final order, which is exactly what moveDesktop expects.
      const others = [...cardsEl.querySelectorAll('.desktop-card')].filter(c => c !== card);
      if (!others.length) return 0;
      const first = others[0].getBoundingClientRect();
      const second = others[1] ? others[1].getBoundingClientRect() : null;
      const column = !second || Math.abs(second.left - first.left) < Math.abs(second.top - first.top);
      let target = 0;
      for (const other of others) {
        const r = other.getBoundingClientRect();
        const before = column
          ? (y > r.bottom ? true : y < r.top ? false : y > r.top + r.height / 2)
          : (y > r.bottom ? true : y < r.top ? false : x > r.left + r.width / 2);
        if (before) target++;
      }
      return target;
    }
    function markTarget(target) {
      clearMarkers();
      const others = [...cardsEl.querySelectorAll('.desktop-card')].filter(c => c !== card);
      if (target < others.length) others[target].classList.add('drop-before');
      else if (others.length) others[others.length - 1].classList.add('drop-after');
    }
    function beginDrag() {
      drag.active = true;
      card.classList.add('dragging');
    }
    function moveDrag(x, y) {
      card.style.transform = 'translate(' + (x - drag.x) + 'px,' + (y - drag.y) + 'px)';
      drag.target = targetIndex(x, y);
      markTarget(drag.target);
    }
    function finishDrag(commit) {
      if (!drag) return;
      if (drag.timer) clearTimeout(drag.timer);
      const wasActive = drag.active, target = drag.target;
      drag = null;
      card.classList.remove('dragging');
      card.style.transform = '';
      clearMarkers();
      if (!wasActive) return;
      suppressCardClick = true;
      setTimeout(() => { suppressCardClick = false; }, 80);
      if (commit && target !== currentIndex() && moveDesktop(state, d.id, target)) {
        render(); save(); toast(d.name + ' moved');
      }
    }
    const startDrag = (x, y, touch) => {
      drag = { x, y, active: false, target: currentIndex(), timer: null };
      if (touch) drag.timer = setTimeout(() => { if (drag) beginDrag(); }, 320);
    };
    // Mouse and pen: pointer events, drag starts on movement.
    head.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch') return; // touch path below
      if (event.target.closest('button, input') || event.button > 0) return;
      startDrag(event.clientX, event.clientY, false);
      try { head.setPointerCapture(event.pointerId); } catch { /* capture is a nicety */ }
    });
    head.addEventListener('pointermove', event => {
      if (!drag || event.pointerType === 'touch') return;
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
        beginDrag();
      }
      moveDrag(event.clientX, event.clientY);
    });
    head.addEventListener('pointerup', event => { if (event.pointerType !== 'touch') finishDrag(true); });
    head.addEventListener('pointercancel', event => { if (event.pointerType !== 'touch') finishDrag(false); });
    // Touch: hold the title row, then drag. Moving before the hold lands
    // cancels the pending drag (that was a scroll or a tap, not a drag).
    head.addEventListener('touchstart', event => {
      if (event.target.closest('button, input') || event.touches.length !== 1) return;
      const t = event.touches[0];
      startDrag(t.clientX, t.clientY, true);
    }, { passive: true });
    head.addEventListener('touchmove', event => {
      if (!drag) return;
      const t = event.touches[0];
      if (!drag.active) {
        if (Math.hypot(t.clientX - drag.x, t.clientY - drag.y) > 10) {
          clearTimeout(drag.timer); drag.timer = null; drag = null;
        }
        return;
      }
      event.preventDefault();
      moveDrag(t.clientX, t.clientY);
    }, { passive: false });
    head.addEventListener('touchend', () => finishDrag(true));
    head.addEventListener('touchcancel', () => finishDrag(false));
  }
  function startRename(card, d) {
    const nameEl2 = card.querySelector('.desktop-card-name');
    if (!nameEl2 || card.querySelector('.desktop-card-input')) return;
    const input = doc.createElement('input');
    input.className = 'desktop-card-input'; input.value = d.name; input.maxLength = 40;
    input.setAttribute('aria-label', 'Desktop name');
    nameEl2.replaceWith(input);
    input.focus(); input.select();
    const commit = () => { renameDesktop(state, d.id, input.value); render(); save(); };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') input.blur();
      if (event.key === 'Escape') { input.value = d.name; input.blur(); }
      event.stopPropagation();
    });
    input.addEventListener('click', event => event.stopPropagation());
  }
  function openOverlay() { renderCards(); overlay.classList.add('open'); }
  function closeOverlay() { overlay.classList.remove('open'); }
  // The nav orb (nav-orb.js) opens this view through the model instead of
  // synthesizing clicks on the Activities button.
  model.openDesktopsView = openOverlay;
  model.closeDesktopsView = closeOverlay;
  doc.getElementById('activities-btn')?.addEventListener('click', openOverlay);
  nameEl?.addEventListener('click', openOverlay);
  doc.getElementById('close-overlay')?.addEventListener('click', closeOverlay);
  doc.getElementById('add-desktop')?.addEventListener('click', () => {
    const d = addDesktop(state, 'Desktop ' + state.desktops.length);
    render(); save();
    const card = cardsEl.querySelectorAll('.desktop-card')[state.desktops.length - 1];
    if (card) startRename(card, d);
  });
  // One tap from anywhere: the top-bar + creates a desktop and switches to
  // it. Renaming stays in the desktops view; this path is for starting fresh
  // without opening a view to find the control.
  doc.getElementById('new-desktop')?.addEventListener('click', () => {
    const d = createAndActivate(state, 'Desktop ' + state.desktops.length);
    render(); save();
    toast(d.name + ' — a fresh desktop');
  });
  overlay.addEventListener('pointerdown', event => { if (event.target === overlay) closeOverlay(); });

  /* ----- fullscreen ----- */
  function toggleFullscreen() {
    if (doc.fullscreenElement) { doc.exitFullscreen?.(); return; }
    doc.documentElement.requestFullscreen?.().catch(() => toast('Fullscreen was blocked by the browser'));
  }
  function syncFullscreenButtons() {
    const on = Boolean(doc.fullscreenElement);
    doc.querySelectorAll('.fullscreen-action').forEach(btn => {
      btn.setAttribute('aria-pressed', String(on));
      const label = btn.querySelector('.fullscreen-label');
      if (label) label.textContent = on ? 'Exit fullscreen' : 'Fullscreen';
    });
  }
  doc.querySelectorAll('.fullscreen-action').forEach(btn => btn.addEventListener('click', toggleFullscreen));
  doc.addEventListener('fullscreenchange', syncFullscreenButtons);
  syncFullscreenButtons();

  /* ----- dock: opening an app that lives elsewhere switches to its desktop ----- */
  const dock = doc.querySelector('.dock');
  let restoring = false;
  dock?.addEventListener('click', event => {
    if (restoring) return;
    const btn = event.target.closest('[data-open]');
    if (!btn) return;
    const target = desktopOf(state, btn.dataset.open);
    if (target !== state.activeId) switchDesktop(target);
    if (!state.assignments[btn.dataset.open]) { assignWindow(state, btn.dataset.open, state.activeId); save(); }
  }, true);

  /* ----- track open/close so assignments + the open set persist ----- */
  for (const win of windows) {
    let wasOpen = win.classList.contains('open');
    new root.MutationObserver(() => {
      const isOpen = win.classList.contains('open');
      if (isOpen && !wasOpen && !state.assignments[win.dataset.app]) assignWindow(state, win.dataset.app, state.activeId);
      wasOpen = isOpen;
      render(); save();
    }).observe(win, { attributes: true, attributeFilter: ['class'] });
  }

  /* ----- restore the saved open set (replaces the forced startup layout) ----- */
  if (hadSaved) {
    restoring = true;
    for (const win of windows) {
      const app = win.dataset.app;
      const shouldOpen = state.openApps.includes(app);
      if (shouldOpen && !win.classList.contains('open')) doc.querySelector(`[data-open="${app}"]`)?.click();
      if (!shouldOpen && win.classList.contains('open')) win.querySelector('[data-close]')?.click();
    }
    restoring = false;
  }
  render(); save();

  /* ----- backgrounds, desktop icons, right-click menu, first-run hint ----- */
  const shell = doc.getElementById('desktop');

  /* Backgrounds: the preference persists like the desktops do (device-local,
     daedalos.*) as a mode, not a fixed picture. Shuffle is the default: a
     fresh random wallpaper on every load, rotating to a different one every
     few minutes. Picking a picture (or Calm) pins it and pauses rotation;
     picking Shuffle resumes with a fresh pick. Pictures get a dark scrim
     over them so the welcome text and top bar stay legible. */
  let bgPref = { mode: 'shuffle', id: null };
  try { bgPref = parseBackgroundPref(root.localStorage.getItem(BACKGROUND_KEY)); } catch { /* storage unavailable: session shuffle */ }
  let backgroundId = initialBackgroundId(bgPref);
  const bgPicker = doc.getElementById('bg-picker');
  const bgOptions = doc.getElementById('bg-options');

  /* Crossfade: two stacked layers behind everything else in the shell. The
     incoming picture fades in over the outgoing one; Calm fades both out to
     the shell's own gradient. Layers never take pointer events, so the
     desktop's clicks, swipes, and right-click menu are untouched. */
  const SCRIM = 'linear-gradient(rgba(7,10,11,.42), rgba(7,10,11,.58))';
  const wpLayers = [];
  if (shell) {
    for (let i = 0; i < 2; i++) {
      const layer = doc.createElement('div');
      layer.className = 'wallpaper-layer';
      layer.setAttribute('aria-hidden', 'true');
      shell.insertBefore(layer, shell.firstChild);
      wpLayers.push(layer);
    }
  }
  let wpFront = 0; // index of the layer currently faded in
  function showBackground(id) {
    const bg = backgroundById(id);
    backgroundId = bg.id;
    if (shell && wpLayers.length) {
      if (bg.file) {
        shell.classList.add('has-wallpaper');
        const back = wpLayers[1 - wpFront];
        back.style.backgroundImage = SCRIM + ', url("' + bg.file + '")';
        void back.offsetWidth; // settle the new image before the fade starts
        back.style.opacity = '1';
        wpLayers[wpFront].style.opacity = '0';
        wpFront = 1 - wpFront;
      } else {
        shell.classList.remove('has-wallpaper');
        for (const layer of wpLayers) layer.style.opacity = '0';
      }
    }
    renderBackgroundOptions();
  }
  function saveBackgroundPref() {
    try { root.localStorage.setItem(BACKGROUND_KEY, serializeBackgroundPref(bgPref)); } catch { /* storage unavailable: session-only background */ }
  }
  function renderBackgroundOptions() {
    if (!bgOptions) return;
    bgOptions.innerHTML = '';
    const shuffleOpt = doc.createElement('button');
    shuffleOpt.type = 'button';
    shuffleOpt.className = 'bg-option' + (bgPref.mode === 'shuffle' ? ' active' : '');
    shuffleOpt.setAttribute('aria-pressed', String(bgPref.mode === 'shuffle'));
    const shuffleSw = doc.createElement('span'); shuffleSw.className = 'bg-swatch shuffle'; shuffleOpt.appendChild(shuffleSw);
    const shuffleLabel = doc.createElement('span'); shuffleLabel.className = 'bg-name'; shuffleLabel.textContent = 'Shuffle — a new view every few minutes';
    shuffleOpt.appendChild(shuffleLabel);
    shuffleOpt.addEventListener('click', () => enableShuffle(true));
    bgOptions.appendChild(shuffleOpt);
    for (const bg of BACKGROUNDS) {
      const opt = doc.createElement('button');
      opt.type = 'button';
      const active = bgPref.mode === 'pinned' && bg.id === bgPref.id;
      opt.className = 'bg-option' + (active ? ' active' : '');
      opt.setAttribute('aria-pressed', String(active));
      if (bg.file) {
        const img = doc.createElement('img');
        img.src = bg.file; img.alt = ''; img.loading = 'lazy';
        opt.appendChild(img);
      } else {
        const sw = doc.createElement('span'); sw.className = 'bg-swatch calm'; opt.appendChild(sw);
      }
      const label = doc.createElement('span'); label.className = 'bg-name'; label.textContent = bg.name;
      opt.appendChild(label);
      opt.addEventListener('click', () => pinBackground(bg.id, true));
      bgOptions.appendChild(opt);
    }
  }
  /* Rotation runs on a timeout chain, not an interval, so hiding the tab
     pauses it cleanly and showing the tab again resumes with a fresh
     countdown. The next picture is chosen and preloaded right after each
     switch, so the fade never waits on the network. */
  let rotationTimer = null;
  let nextWallpaperId = null;
  function preloadWallpaper(id) {
    const bg = backgroundById(id);
    if (bg.file) { const img = new root.Image(); img.src = bg.file; }
  }
  function scheduleRotation() {
    clearTimeout(rotationTimer); rotationTimer = null;
    if (bgPref.mode !== 'shuffle' || doc.hidden) return;
    nextWallpaperId = pickWallpaperId(backgroundId);
    preloadWallpaper(nextWallpaperId);
    rotationTimer = setTimeout(rotateBackground, SHUFFLE_INTERVAL_MS);
  }
  function rotateBackground() {
    rotationTimer = null;
    if (bgPref.mode !== 'shuffle' || doc.hidden) return;
    const next = nextWallpaperId && nextWallpaperId !== backgroundId ? nextWallpaperId : pickWallpaperId(backgroundId);
    showBackground(next);
    scheduleRotation();
  }
  function pinBackground(id, announce) {
    bgPref = { mode: 'pinned', id: backgroundById(id).id };
    saveBackgroundPref();
    clearTimeout(rotationTimer); rotationTimer = null;
    showBackground(bgPref.id);
    if (announce) toast('Background: ' + backgroundById(bgPref.id).name);
  }
  function enableShuffle(announce) {
    bgPref = { mode: 'shuffle', id: null };
    saveBackgroundPref();
    showBackground(pickWallpaperId(backgroundId));
    scheduleRotation();
    if (announce) toast('Background: Shuffle');
  }
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden) { clearTimeout(rotationTimer); rotationTimer = null; }
    else scheduleRotation();
  });
  function openBackgroundPicker() { renderBackgroundOptions(); bgPicker?.classList.add('open'); }
  function closeBackgroundPicker() { bgPicker?.classList.remove('open'); }
  doc.getElementById('bg-close')?.addEventListener('click', closeBackgroundPicker);
  doc.getElementById('bg-open')?.addEventListener('click', () => { closeOverlay(); openBackgroundPicker(); });
  bgPicker?.addEventListener('pointerdown', event => { if (event.target === bgPicker) closeBackgroundPicker(); });
  showBackground(backgroundId);
  scheduleRotation();

  /* Desktop icons: the same door as the dock — opening an app that lives on
     another desktop switches to that desktop first. */
  doc.getElementById('desktop-icons')?.addEventListener('click', event => {
    if (restoring) return;
    const btn = event.target.closest('[data-open]');
    if (!btn) return;
    const target = desktopOf(state, btn.dataset.open);
    if (target !== state.activeId) switchDesktop(target);
    if (!state.assignments[btn.dataset.open]) { assignWindow(state, btn.dataset.open, state.activeId); save(); }
  }, true);

  /* Right-click menu on the desktop background (windows, the dock, and the
     top bar keep their own behaviour). */
  const menu = doc.createElement('div');
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Desktop menu');
  menu.hidden = true;
  for (const [label, run] of [
    ['Activities — all desktops', () => openOverlay()],
    ['Add desktop', () => {
      const d = addDesktop(state, 'Desktop ' + state.desktops.length);
      render(); save();
      toast(d.name + ' added — Ctrl+Alt+→ visits it');
    }],
    ['Change background…', () => openBackgroundPicker()],
    ['Fullscreen', () => toggleFullscreen()],
  ]) {
    const item = doc.createElement('button');
    item.type = 'button'; item.className = 'context-item'; item.textContent = label;
    item.setAttribute('role', 'menuitem');
    item.addEventListener('click', () => { closeMenu(); run(); });
    menu.appendChild(item);
  }
  doc.body.appendChild(menu);
  function closeMenu() { menu.hidden = true; }
  function openMenu(x, y) {
    menu.hidden = false;
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(x, root.innerWidth - w - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, root.innerHeight - h - 8)) + 'px';
    menu.querySelector('.context-item')?.focus();
  }
  doc.addEventListener('contextmenu', event => {
    const t = event.target;
    if (!shell || !shell.contains(t)) return;
    if (t.closest('.window, .dock, .topbar, .desktops-overlay, .palette-wrap, .bg-picker, .first-run-hint, .context-menu')) return;
    event.preventDefault();
    openMenu(event.clientX, event.clientY);
  });
  doc.addEventListener('pointerdown', event => { if (!menu.hidden && !menu.contains(event.target)) closeMenu(); });
  doc.addEventListener('keydown', event => { if (event.key === 'Escape') { closeMenu(); closeBackgroundPicker(); } });
  root.addEventListener('resize', closeMenu);

  /* First-run hint: teaches the handful of gestures once, then goes away. */
  const hint = doc.getElementById('first-run-hint');
  if (hint) {
    let seen = false;
    try { seen = root.localStorage.getItem(HINT_KEY) === 'seen'; } catch { seen = false; }
    if (!seen && root.innerWidth > 680) hint.hidden = false;
    doc.getElementById('hint-dismiss')?.addEventListener('click', () => {
      hint.hidden = true;
      try { root.localStorage.setItem(HINT_KEY, 'seen'); } catch { /* storage unavailable */ }
    });
  }

  /* ----- keyboard ----- */
  let metaAlone = false;
  doc.addEventListener('keydown', event => {
    if (event.key === 'Meta') { metaAlone = true; return; }
    if (event.key !== 'Control' && event.key !== 'Alt' && event.key !== 'Shift') metaAlone = false;
    const target = event.target;
    const typing = Boolean(target) && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable);
    if (event.key === 'Escape' && overlay.classList.contains('open')) { closeOverlay(); return; }
    if (typing) return;
    if (event.ctrlKey && event.altKey && !event.metaKey) {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        stepDesktop(event.key === 'ArrowRight' ? 1 : -1, event.shiftKey);
      } else if (event.key === 'ArrowUp') { event.preventDefault(); openOverlay(); }
      else if (event.key === 'ArrowDown') { event.preventDefault(); closeOverlay(); }
      else if (event.key.toLowerCase() === 'f') { event.preventDefault(); toggleFullscreen(); }
    } else if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault(); toggleFullscreen();
    }
  });
  // Super alone toggles the overlay (GNOME). Best effort: some systems
  // intercept Super before the page ever sees it — the Activities button,
  // the desktop name, and Ctrl+Alt+Up are the always-available doors.
  doc.addEventListener('keyup', event => {
    if (event.key !== 'Meta') return;
    const wasAlone = metaAlone; metaAlone = false;
    if (!wasAlone) return;
    overlay.classList.contains('open') ? closeOverlay() : openOverlay();
  });

  /* ----- touch -----
     Phones have no Ctrl+Alt, so switching needs a gesture that cannot fight
     the vertical scrolling inside windows. A horizontal flick counts when it
     starts on the top bar, on the empty desktop background, or within 28px
     of either screen edge; classifySwipe() rejects anything vertical-ish.
     The always-available touch doors are the top-bar dots, the desktop-name
     pill (opens the overlay), and the overlay's full-width cards. */
  const desktopEl = doc.getElementById('desktop');
  if (desktopEl) {
    let touchStart = null;
    desktopEl.addEventListener('touchstart', event => {
      if (event.touches.length !== 1) { touchStart = null; return; }
      const t = event.touches[0];
      touchStart = {
        x: t.clientX, y: t.clientY, target: event.target,
        edge: Math.min(t.clientX, root.innerWidth - t.clientX) <= 28,
      };
    }, { passive: true });
    desktopEl.addEventListener('touchcancel', () => { touchStart = null; }, { passive: true });
    desktopEl.addEventListener('touchend', event => {
      if (!touchStart) return;
      const start = touchStart; touchStart = null;
      if (overlay.classList.contains('open')) return;
      if (doc.querySelector('.palette-wrap.open')) return;
      const t = event.changedTouches[0];
      const dir = classifySwipe(t.clientX - start.x, t.clientY - start.y);
      if (!dir) return;
      const el = start.target;
      const inTopbar = Boolean(el.closest && el.closest('.topbar'));
      const onBackground = el === workspace || Boolean(el.closest && el.closest('.welcome'));
      if (!inTopbar && !onBackground && !start.edge) return;
      stepDesktop(dir, false);
    }, { passive: true });
  }
})(globalThis);
