(function (root) {
  'use strict';
  // Daedalos nav orb — one floating door for the whole portal, on every
  // desktop: open it and pick Apps, Talk to Operator, Workspaces, or Home.
  // The pure model is exported for node tests (same pattern as desktops.js);
  // the DOM wiring below it only runs in a browser.
  //
  // Where the entries actually go (verified 2026-12-04):
  // - Apps opens the shell's command palette (the app list: "Open an app or
  //   run a command…"), through the DaedalosPalette bridge in index.html.
  // - Talk to Operator navigates to https://operator.3dvr.tech/ — the live
  //   Operator chat, the same destination as the /os/ launcher's Operator
  //   tile. (The separate hosted-pilot task page under operator/hosted-pilot/
  //   is disabled on the server and is NOT linked from here.)
  // - Workspaces opens the desktops view, through DaedalosDesktops.
  // - Home navigates to /os/, the portal launcher.
  const OPERATOR_URL = 'https://operator.3dvr.tech/';
  const HOME_URL = '/os/';
  // Model order is the order the destinations are listed in the menu's
  // reading order (nearest the orb last in the fan: Apps sits closest).
  const ITEMS = [
    { id: 'apps', label: 'Apps', icon: '▦' },
    { id: 'operator', label: 'Talk to Operator', icon: '◉' },
    { id: 'workspaces', label: 'Workspaces', icon: '❏' },
    { id: 'home', label: 'Home', icon: '⌂' },
  ];
  function itemById(id) {
    return ITEMS.find(item => item.id === id) || null;
  }
  // What an item does, as data, so the wiring stays a thin switch and the
  // destinations are testable without a DOM.
  function resolveAction(item) {
    if (!item) return null;
    switch (item.id) {
      case 'apps': return { type: 'apps' };
      case 'workspaces': return { type: 'workspaces' };
      case 'operator': return { type: 'navigate', href: OPERATOR_URL };
      case 'home': return { type: 'navigate', href: HOME_URL };
      default: return null;
    }
  }
  function createNavState() {
    return { open: false };
  }
  function setOpen(state, open) {
    state.open = Boolean(open);
    return state.open;
  }
  function toggleOpen(state) {
    return setOpen(state, !state.open);
  }
  /* ------- orb position: pure model (drag / persist / clamp) ------- */
  const POSITION_KEY = 'daedalos.navOrb.v1';
  const DRAG_THRESHOLD_PX = 6;
  // Has the pointer travelled far enough from where it went down to
  // count as a drag rather than a tap?
  function isDragDistance(dx, dy, threshold = DRAG_THRESHOLD_PX) {
    return Math.hypot(dx, dy) > threshold;
  }
  // Clamp an orb centre so the whole orb (w x h) stays inside the
  // viewport; a viewport smaller than the orb just centres it.
  function clampCenter(cx, cy, vw, vh, w, h) {
    const axis = (c, size, span) => {
      if (!(span > size)) return span / 2;
      return Math.min(Math.max(c, size / 2), span - size / 2);
    };
    return { x: axis(cx, w, vw), y: axis(cy, h, vh) };
  }
  // Positions persist as fractions of the viewport, so a spot picked on
  // one screen lands in the same relative place on any other screen,
  // and a resize can re-derive (and re-clamp) the pixel position.
  function centerToFractions(cx, cy, vw, vh) {
    if (!(vw > 0) || !(vh > 0)) return null;
    const unit = n => Math.min(1, Math.max(0, n));
    return { x: unit(cx / vw), y: unit(cy / vh) };
  }
  function parsePosition(raw) {
    if (!raw) return null;
    let data = raw;
    if (typeof raw === 'string') {
      try { data = JSON.parse(raw); } catch { return null; }
    }
    if (!data || typeof data !== 'object') return null;
    const { x, y } = data;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x, y };
  }
  function serializePosition(frac) {
    return JSON.stringify({ x: frac.x, y: frac.y });
  }
  function fractionsToCenter(frac, vw, vh, w, h) {
    const parsed = parsePosition(frac);
    if (!parsed) return null;
    return clampCenter(parsed.x * vw, parsed.y * vh, vw, vh, w, h);
  }
  const model = { OPERATOR_URL, HOME_URL, ITEMS, itemById, resolveAction, createNavState, setOpen, toggleOpen, POSITION_KEY, DRAG_THRESHOLD_PX, isDragDistance, clampCenter, centerToFractions, parsePosition, serializePosition, fractionsToCenter };
  if (typeof module !== 'undefined') module.exports = model;
  root.DaedalosNavOrb = model;
  if (!root.document) return;

  /* ---------------- browser wiring ---------------- */
  const doc = root.document;
  const orbRoot = doc.getElementById('nav-orb-root');
  const orbBtn = doc.getElementById('nav-orb');
  const menu = doc.getElementById('nav-orb-menu');
  const catcher = doc.getElementById('nav-orb-catcher');
  if (!orbRoot || !orbBtn || !menu) return;
  const state = createNavState();

  function render() {
    orbBtn.setAttribute('aria-expanded', String(state.open));
    if (state.open) {
      menu.hidden = false;
      if (catcher) catcher.hidden = false;
      // A dragged orb can sit too high for the fan to open upwards;
      // fan downwards instead so the pills always stay reachable.
      orbRoot.classList.toggle('fan-below', orbBtn.getBoundingClientRect().top < menu.offsetHeight + 24);
      // Parked near a side edge, the centred fan would spill off the
      // left or right; shift it just enough to stay on screen.
      const menuRect = menu.getBoundingClientRect();
      let shift = 0;
      if (menuRect.left < 6) shift = 6 - menuRect.left;
      else if (menuRect.right > root.innerWidth - 6) shift = root.innerWidth - 6 - menuRect.right;
      orbRoot.style.setProperty('--fan-shift', shift + 'px');
      void menu.offsetWidth; // settle the closed pose so the fan animates open
      orbRoot.classList.add('open');
    } else {
      orbRoot.classList.remove('open');
      orbRoot.classList.remove('fan-below');
      orbRoot.style.removeProperty('--fan-shift');
      menu.hidden = true;
      if (catcher) catcher.hidden = true;
    }
  }
  function openOrb() {
    setOpen(state, true);
    render();
    menu.querySelector('[data-orb-item]')?.focus();
  }
  function closeOrb() {
    if (!state.open) return;
    setOpen(state, false);
    render();
  }
  function activate(id) {
    const action = resolveAction(itemById(id));
    closeOrb();
    if (!action) return;
    if (action.type === 'apps') {
      root.DaedalosPalette?.show?.();
    } else if (action.type === 'workspaces') {
      if (root.DaedalosDesktops?.openDesktopsView) root.DaedalosDesktops.openDesktopsView();
      else doc.getElementById('activities-btn')?.click();
    } else if (action.type === 'navigate') {
      root.location.assign(action.href);
    }
  }
  let suppressClick = false;
  orbBtn.addEventListener('click', () => {
    if (suppressClick) { suppressClick = false; return; }
    if (state.open) closeOrb();
    else openOrb();
  });
  menu.addEventListener('click', event => {
    const btn = event.target.closest('[data-orb-item]');
    if (btn) activate(btn.dataset.orbItem);
  });
  catcher?.addEventListener('pointerdown', closeOrb);
  doc.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !state.open) return;
    closeOrb();
    orbBtn.focus();
  });
  // Keep orb touches out of the shell's desktop-swipe logic (desktops.js
  // listens on #desktop): a tap on the orb is navigation, never a desktop
  // switch, and a swipe that starts on the open menu's catcher just closes.
  for (const el of [orbRoot, catcher]) {
    if (!el) continue;
    el.addEventListener('touchstart', event => event.stopPropagation(), { passive: true });
    el.addEventListener('touchend', event => event.stopPropagation(), { passive: true });
    el.addEventListener('contextmenu', event => event.stopPropagation());
  }
  /* ---------------- drag to reposition ---------------- */
  // Thomas (2026-12-04): "Can you make the button draggable? So I can
  // put it where I want to?" A press that barely moves is still a tap
  // and toggles the fan exactly as before; past DRAG_THRESHOLD_PX it
  // becomes a drag. Behaviour choice: starting a drag closes the fan
  // first, so the thing under the finger is always just the orb. (The
  // menu is absolutely positioned above the button, so the root's box
  // is the orb's box whether the fan is open or closed.)
  // The drop spot persists as viewport fractions (see the model above)
  // and is restored on load; with nothing stored the CSS default
  // (bottom-centre above the dock) applies untouched.
  let savedFractions = null;
  try { savedFractions = parsePosition(root.localStorage.getItem(POSITION_KEY)); } catch { savedFractions = null; }

  function parentOrigin() {
    const parent = orbRoot.offsetParent;
    if (!parent) return { left: 0, top: 0 };
    const r = parent.getBoundingClientRect();
    return { left: r.left, top: r.top };
  }
  // Switch the root from its CSS default (centred, bottom-anchored) to
  // an explicit left/top whose orb centre lands on (cx, cy) in viewport
  // coordinates, clamped fully inside the viewport.
  function placeAtCenter(cx, cy) {
    const rect = orbRoot.getBoundingClientRect();
    const origin = parentOrigin();
    const center = clampCenter(cx, cy, root.innerWidth, root.innerHeight, rect.width, rect.height);
    orbRoot.style.transform = 'none';
    orbRoot.style.bottom = 'auto';
    orbRoot.style.left = (center.x - rect.width / 2 - origin.left) + 'px';
    orbRoot.style.top = (center.y - rect.height / 2 - origin.top) + 'px';
    return center;
  }
  function restorePosition() {
    if (!savedFractions) return;
    const rect = orbRoot.getBoundingClientRect();
    const center = fractionsToCenter(savedFractions, root.innerWidth, root.innerHeight, rect.width, rect.height);
    if (center) placeAtCenter(center.x, center.y);
  }
  function persistPosition() {
    const rect = orbRoot.getBoundingClientRect();
    const frac = centerToFractions(rect.left + rect.width / 2, rect.top + rect.height / 2, root.innerWidth, root.innerHeight);
    if (!frac) return;
    savedFractions = frac;
    try { root.localStorage.setItem(POSITION_KEY, serializePosition(frac)); } catch { /* storage unavailable: session-only spot */ }
  }

  let drag = null;
  orbBtn.addEventListener('pointerdown', event => {
    if (event.button !== undefined && event.button !== 0) return;
    drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, moved: false, left: 0, top: 0, width: 0, height: 0, originLeft: 0, originTop: 0 };
    try { orbBtn.setPointerCapture(event.pointerId); } catch { /* capture is a nicety, not a requirement */ }
  });
  orbBtn.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (!isDragDistance(dx, dy)) return;
      // The press becomes a drag: close the fan, then pin the root at
      // the orb's current visual spot so deltas apply 1:1.
      closeOrb();
      const rect = orbRoot.getBoundingClientRect();
      const origin = parentOrigin();
      drag.left = rect.left - origin.left;
      drag.top = rect.top - origin.top;
      drag.width = rect.width;
      drag.height = rect.height;
      drag.originLeft = origin.left;
      drag.originTop = origin.top;
      orbRoot.style.transform = 'none';
      orbRoot.style.bottom = 'auto';
      orbRoot.style.left = drag.left + 'px';
      orbRoot.style.top = drag.top + 'px';
      drag.moved = true;
      orbRoot.classList.add('dragging');
    }
    event.preventDefault();
    const center = clampCenter(
      drag.left + drag.originLeft + drag.width / 2 + dx,
      drag.top + drag.originTop + drag.height / 2 + dy,
      root.innerWidth, root.innerHeight, drag.width, drag.height);
    orbRoot.style.left = (center.x - drag.width / 2 - drag.originLeft) + 'px';
    orbRoot.style.top = (center.y - drag.height / 2 - drag.originTop) + 'px';
  });
  function endDrag(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const wasDrag = drag.moved;
    drag = null;
    orbRoot.classList.remove('dragging');
    if (wasDrag) {
      suppressClick = true; // the click that follows a drag is not a tap
      persistPosition();
    }
  }
  orbBtn.addEventListener('pointerup', endDrag);
  orbBtn.addEventListener('pointercancel', endDrag);
  // A stored spot from a bigger screen must never strand the orb
  // off-screen: re-derive it from the fractions (clamped) on resize and
  // orientation change.
  root.addEventListener('resize', restorePosition);
  restorePosition();
  render();
})(globalThis);
