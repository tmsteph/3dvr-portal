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
  const model = { OPERATOR_URL, HOME_URL, ITEMS, itemById, resolveAction, createNavState, setOpen, toggleOpen };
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
      void menu.offsetWidth; // settle the closed pose so the fan animates open
      orbRoot.classList.add('open');
    } else {
      orbRoot.classList.remove('open');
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
  orbBtn.addEventListener('click', () => {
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
  render();
})(globalThis);
