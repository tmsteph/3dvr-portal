// The Ladies shell: slim top bar, five-target bottom bar
// (World, Golden, Motion, Story, Girls), and a cast sheet.
// Sections keep anchors/order and data-stage groups; desktop swaps
// stage panels, phones keep one scroll and jump to the shelf.
// The private shelf lives inside Girls, never labeled in the bars.
// Without this module every section simply shows, stacked.
import { characters } from './characters.js';

const STAGES = ['world', 'archive', 'goldenhour', 'afterdark'];
const STAGE_FOR_SECTION = {
  archive: 'archive',
  'golden-hour': 'goldenhour',
  'after-dark': 'afterdark'
};
const SECTION_FOR_STAGE = {
  world: 'top',
  archive: 'archive',
  goldenhour: 'golden-hour',
  afterdark: 'after-dark'
};
const GO = {
  world: { stage: 'world', section: null, hash: '#top' },
  golden: { stage: 'goldenhour', section: 'golden-hour', hash: '#golden-hour' },
  motion: { stage: 'world', section: 'motion', hash: '#motion' },
  story: { stage: 'world', section: 'storybook', hash: '#storybook' }
};

const stageEl = document.querySelector('.hud-stage');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const phoneLayout = window.matchMedia('(max-width: 760px)');
const stageSections = [...document.querySelectorAll('[data-stage]')];
const bottomButtons = [...document.querySelectorAll('.bottom-bar__btn[data-go]')];
let currentStage = 'world';
let currentGo = 'world';

/* ---------- Cast sheet: built from the cast data, same sheet from
   the top-bar avatar and the Girls bottom target. ---------- */
const sheet = document.querySelector('#castSheet');
const backdrop = document.querySelector('#castSheetBackdrop');
const grid = document.querySelector('#castSheetGrid');
const avatarBtn = document.querySelector('#castAvatar');

if (grid) {
  for (const entry of characters) {
    const link = document.createElement('a');
    link.className = 'cast-sheet__girl';
    link.href = `character/?c=${encodeURIComponent(entry.id)}`;
    const img = document.createElement('img');
    img.src = entry.heroImage.src;
    img.alt = entry.heroImage.alt;
    img.loading = 'lazy';
    const label = document.createElement('span');
    label.textContent = entry.name;
    link.append(img, label);
    grid.append(link);
  }
}

function setSheet(open) {
  if (!sheet) return;
  sheet.hidden = !open;
  if (backdrop) backdrop.hidden = !open;
  avatarBtn?.setAttribute('aria-expanded', String(open));
  if (open) {
    currentGo = 'girls';
    syncBottom();
    sheet.querySelector('.cast-sheet__close')?.focus();
  }
}
const sheetOpen = () => sheet && !sheet.hidden;
avatarBtn?.addEventListener('click', () => setSheet(!sheetOpen()));
document.querySelector('#castSheetClose')?.addEventListener('click', () => setSheet(false));
backdrop?.addEventListener('click', () => setSheet(false));
sheet?.addEventListener('click', event => {
  if (event.target.closest('a')) setSheet(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && sheetOpen()) setSheet(false);
});

/* ---------- Stage select ---------- */
function scrollStageTo(el) {
  if (!stageEl) return;
  const go = behavior => {
    if (el) el.scrollIntoView({ block: 'start', behavior });
    else stageEl.scrollTo({ top: 0, behavior });
  };
  go(reduceMotion ? 'auto' : 'smooth');
  // Grids above the shelf keep growing as media loads; land again
  // once layout settles so a deep link ends on its shelf.
  if (el) setTimeout(() => go('auto'), 700);
}

function applyStageVisibility(name) {
  // One shelf at a time at every width, like the mockup: the
  // bottom bar is the map, no endless scroll past every shelf.
  stageSections.forEach(section => {
    section.hidden = section.dataset.stage !== name;
  });
}

function syncBottom() {
  bottomButtons.forEach(button => {
    const on = button.dataset.go === currentGo;
    button.classList.toggle('is-active', on);
    button.setAttribute('aria-pressed', String(on));
  });
}

function activateStage(name, { scrollTarget = null, go = null } = {}) {
  if (!STAGES.includes(name)) name = 'world';
  currentStage = name;
  applyStageVisibility(name);
  if (go) currentGo = go;
  else if (name === 'goldenhour') currentGo = 'golden';
  else if (name === 'afterdark') currentGo = 'girls';
  else if (name === 'world' && !['motion', 'story'].includes(currentGo)) currentGo = 'world';
  syncBottom();
  if (!scrollTarget && name !== 'world') {
    const id = SECTION_FOR_STAGE[name];
    scrollTarget = id ? document.getElementById(id) : null;
  }
  // A shelf stage starts at its own top; only World sub-shelves
  // (Motion, Story) scroll inside their stage.
  scrollStageTo(name === 'world' ? scrollTarget : null);
  return name;
}

phoneLayout.addEventListener?.('change', () => applyStageVisibility(currentStage));

function goTo(name) {
  if (name === 'girls') { setSheet(!sheetOpen()); return; }
  const target = GO[name];
  if (!target) return;
  setSheet(false);
  const el = target.section ? document.getElementById(target.section) : null;
  activateStage(target.stage, { scrollTarget: el, go: name });
  if (location.hash !== target.hash) history.replaceState(null, '', target.hash);
}

bottomButtons.forEach(button => {
  button.addEventListener('click', () => goTo(button.dataset.go));
});

/* Anchors keep their meaning: a link to a section opens its stage
   and scrolls the stage to it. */
document.addEventListener('click', event => {
  const link = event.target.closest('a[href^="#"]');
  if (!link) return;
  const id = link.getAttribute('href').slice(1).split('/')[0];
  if (!id) return;
  const el = document.getElementById(id);
  if (id !== 'top' && !el) return;
  event.preventDefault();
  if (id === 'top') activateStage('world', { go: 'world' });
  else if (id === 'motion') activateStage('world', { scrollTarget: el, go: 'motion' });
  else if (id === 'storybook') activateStage('world', { scrollTarget: el, go: 'story' });
  else activateStage(STAGE_FOR_SECTION[id] || 'world', { scrollTarget: el });
  const target = `#${id}`;
  if (location.hash !== target) history.replaceState(null, '', target);
});

function stageFromHash() {
  const id = location.hash.replace(/^#/, '').split('/')[0];
  if (id.startsWith('after-dark')) return 'afterdark';
  return STAGE_FOR_SECTION[id] || 'world';
}

function applyHash() {
  const id = location.hash.replace(/^#/, '').split('/')[0];
  const el = id && id !== 'top' ? document.getElementById(id) : null;
  const go = id === 'motion' ? 'motion' : id === 'storybook' ? 'story' : null;
  activateStage(stageFromHash(), { scrollTarget: el, go });
}

applyHash();
if (new URLSearchParams(location.search).has('sheet')) setSheet(true);
window.addEventListener('hashchange', applyHash);

/* Bottom bar on the number keys: 1 World, 2 Golden, 3 Motion,
   4 Story, 5 Girls. Never while a viewer is open or typing. */
document.addEventListener('keydown', event => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  const target = event.target;
  if (target && (target.matches?.('input, textarea, select') || target.isContentEditable)) return;
  const name = ['world', 'golden', 'motion', 'story', 'girls'][['1', '2', '3', '4', '5'].indexOf(event.key)];
  if (name) goTo(name);
});

window.LadiesHud = { activateStage, goTo, get stage() { return currentStage; } };
