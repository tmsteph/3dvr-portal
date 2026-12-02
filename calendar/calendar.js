const PROVIDERS = {
  google: {
    label: 'Google Calendar',
    storageKey: 'calendar.google.connection',
    endpoint: '/api/calendar/google',
    defaults: { calendarId: 'primary' }
  },
  outlook: {
    label: 'Outlook',
    storageKey: 'calendar.outlook.connection',
    endpoint: '/api/calendar/outlook',
    defaults: { mailbox: '' }
  }
};

const SHARE_TOKEN = readCalendarShareToken();
const LOCAL_EVENTS_KEY = SHARE_TOKEN ? `calendar.shared.events:${SHARE_TOKEN}` : 'calendar.local.events';
const SHARE_LINKS_STORAGE_PREFIX = 'calendar.share.links:';
const PROVIDER_LABELS = {
  local: 'Local',
  google: 'Google',
  outlook: 'Outlook'
};

const DEFAULT_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const DEFAULT_EVENT_START_OFFSET_MINUTES = 5;
const DEFAULT_EVENT_DURATION_MINUTES = 10;
const AUTO_SEEDED_METADATA_KEY = 'autoSeededOn';
const DEFAULT_REMINDER_TIME = '10:00';
const DEFAULT_REMINDER_DAY_OFFSET = 0;
const DEFAULT_REPEAT_WEEKS = null;
const MAX_REPEAT_WEEKS = 52;
const DEFAULT_REPEAT_GENERATION_WEEKS = MAX_REPEAT_WEEKS;
const ROLLING_WEEK_VISIBLE_DAYS = 7;
const ROLLING_WEEK_BUFFER_DAYS = 21;
const FORWARD_WEEKS_DAYS = 28;
const CALENDAR_VIEW_MODE_KEY = 'calendar.view.mode.v2';

function startOfMonth(date) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  result.setDate(1);
  return result;
}

function startOfDay(date) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

function toDateKey(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toISOString().slice(0, 10);
}

const state = {
  connections: new Map(),
  localEvents: []
};

const today = startOfDay(new Date());
const calendarState = {
  viewDate: startOfDay(new Date()),
  rollingAnchorDate: startOfDay(new Date()),
  viewMode: 'month',
  weekStartsOn: 0,
  selectedDate: today.toISOString().slice(0, 10),
  dayEvents: new Map(),
  focusedEventId: null
};
const reminderTimers = new Map();
let rollingScrollTimer = null;
let rollingDragState = null;
let suppressCalendarClickAfterDrag = false;

const GUN_PEERS = (typeof window !== 'undefined' && window.__GUN_PEERS__) || [
  'wss://relay.3dvr.tech/gun',
  'wss://portal.3dvr.tech/gun-relay'
];
const gun = typeof Gun === 'function' ? Gun(GUN_PEERS) : null;
const portalRoot = gun ? gun.get('3dvr-portal') : null;
const calendarRoot = portalRoot ? portalRoot.get('calendar') : null;
const personalCalendarOwnerKey = calendarRoot ? resolveCalendarOwnerKey() : null;
let calendarOwnerKey = SHARE_TOKEN ? null : personalCalendarOwnerKey;
let gunEvents = calendarOwnerKey ? calendarRoot.get('users').get(calendarOwnerKey).get('events') : null;
let isGunApplying = false;
let shareGunStarted = false;
const shareState = {
  token: SHARE_TOKEN,
  mode: SHARE_TOKEN ? 'loading' : 'owner',
  permission: SHARE_TOKEN ? 'view' : 'owner',
  active: !SHARE_TOKEN,
  label: '',
  ownerKey: calendarOwnerKey || '',
};

const statusElements = new Map(
  Array.from(document.querySelectorAll('[data-status]')).map(el => [el.dataset.status, el])
);

const eventList = document.querySelector('[data-event-list]');
const emptyState = document.querySelector('[data-empty]');
const logPanel = document.querySelector('[data-log]');
const eventTemplate = document.getElementById('event-template');
const syncForm = document.getElementById('event-sync-form');
const createEventContainer = document.querySelector('[data-create-event-container]');
const createEventToggle = document.querySelector('[data-action="toggle-create-event"]');
const createEventForm = document.getElementById('create-event-form');
const createEventSubmitButton = createEventForm
  ? createEventForm.querySelector('button[type="submit"]')
  : null;
const calendarDayNames = document.querySelector('[data-calendar-day-names]');
const calendarGrid = document.querySelector('[data-calendar-grid]');
const calendarGridViewport = document.querySelector('.calendar-view__grid');
const calendarViewTitle = document.querySelector('[data-calendar-view-title]');
const calendarViewModeButtons = document.querySelectorAll('[data-calendar-view-mode]');
const calendarControls = document.querySelector('.calendar-view__controls');
const calendarCurrentLabel = document.querySelector('[data-calendar-current]');
const calendarTodayButton = document.querySelector('[data-calendar-today]');
const calendarNavButtons = document.querySelectorAll('[data-calendar-nav]');
const calendarDetails = document.querySelector('[data-calendar-details]');
const calendarDetailsTitle = document.querySelector('[data-calendar-details-title]');
const calendarDetailsList = document.querySelector('[data-calendar-details-list]');
const calendarDetailsEmpty = document.querySelector('[data-calendar-details-empty]');
const calendarDetailsActions = document.querySelector('[data-calendar-details-actions]');
const addEventForDayButton = document.querySelector('[data-action="add-event-for-day"]');
const calendarQuickUpcoming = document.getElementById('calendarQuickUpcoming');
const calendarQuickUpcomingMeta = document.getElementById('calendarQuickUpcomingMeta');
const calendarQuickConnected = document.getElementById('calendarQuickConnected');
const calendarQuickConnectedMeta = document.getElementById('calendarQuickConnectedMeta');
const calendarQuickSelected = document.getElementById('calendarQuickSelected');
const calendarQuickSelectedMeta = document.getElementById('calendarQuickSelectedMeta');
const portalHomeLink = document.querySelector('[data-portal-home-link]');
const shareAccessBanner = document.querySelector('[data-share-access]');
const shareAccessTitle = document.querySelector('[data-share-access-title]');
const shareAccessCopy = document.querySelector('[data-share-access-copy]');
const shareForm = document.querySelector('[data-share-form]');
const shareLinkOutput = document.querySelector('[data-share-link-output]');
const shareLinkField = document.querySelector('[data-share-link]');
const shareList = document.querySelector('[data-share-list]');

const calendarMonthFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'long',
  year: 'numeric'
});
const calendarShortDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric'
});
const calendarWeekdayFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: 'short'
});
const calendarFullDateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'full'
});
const DEFAULT_PORTAL_ORIGIN = 'https://portal.3dvr.tech';

function normalizeOrigin(value = '') {
  const normalizedValue = typeof value === 'string' ? value.trim() : '';
  if (!normalizedValue) return '';
  try {
    return new URL(normalizedValue).origin;
  } catch (_error) {
    return '';
  }
}

function inferPortalOriginFromStandaloneHost(currentOrigin = '') {
  const normalizedCurrent = normalizeOrigin(currentOrigin);
  if (!normalizedCurrent) {
    return '';
  }

  try {
    const currentUrl = new URL(normalizedCurrent);
    const host = (currentUrl.hostname || '').trim();
    const lowerHost = host.toLowerCase();
    let siblingHost = '';

    if (lowerHost.startsWith('calendar-staging.')) {
      siblingHost = `portal-staging.${host.slice('calendar-staging.'.length)}`;
    } else if (lowerHost.startsWith('calendar.')) {
      siblingHost = `portal.${host.slice('calendar.'.length)}`;
    }

    if (!siblingHost) {
      return '';
    }

    return `${currentUrl.protocol}//${siblingHost}${currentUrl.port ? `:${currentUrl.port}` : ''}`;
  } catch (_error) {
    return '';
  }
}

function resolvePortalOrigin({
  configuredOrigin = '',
  currentOrigin = '',
  pathname = '',
  fallbackOrigin = DEFAULT_PORTAL_ORIGIN,
} = {}) {
  const configured = normalizeOrigin(configuredOrigin);
  if (configured) {
    return configured;
  }

  const current = normalizeOrigin(currentOrigin);
  const normalizedPath = typeof pathname === 'string' ? pathname.trim() : '';
  if (current && (normalizedPath === '/calendar' || normalizedPath.startsWith('/calendar/'))) {
    return current;
  }

  const inferredPortal = inferPortalOriginFromStandaloneHost(current);
  if (inferredPortal) {
    return inferredPortal;
  }

  const fallback = normalizeOrigin(fallbackOrigin);
  if (fallback) {
    return fallback;
  }
  if (current) {
    return current;
  }
  return DEFAULT_PORTAL_ORIGIN;
}

function hydratePortalHomeLink() {
  if (!portalHomeLink || typeof window === 'undefined') {
    return;
  }

  const portalOrigin = resolvePortalOrigin({
    currentOrigin: window.location.origin,
    pathname: window.location.pathname,
  });
  portalHomeLink.href = new URL('/', `${portalOrigin}/`).toString();
}

function slugifyKey(value, fallback = '') {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!normalized) {
    return fallback;
  }
  const slug = normalized.replace(/[^a-z0-9_-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '');
  return slug || fallback;
}

function ensureCalendarGuestId() {
  try {
    const legacyId = localStorage.getItem('userId');
    if (legacyId && !localStorage.getItem('guestId')) {
      localStorage.setItem('guestId', legacyId);
    }
    if (legacyId) {
      localStorage.removeItem('userId');
    }
    let guestId = localStorage.getItem('guestId');
    if (!guestId) {
      guestId = `guest_${Math.random().toString(36).slice(2, 11)}`;
      localStorage.setItem('guestId', guestId);
    }
    if (!localStorage.getItem('guestDisplayName')) {
      localStorage.setItem('guestDisplayName', 'Guest');
    }
    localStorage.setItem('guest', 'true');
    return guestId;
  } catch (err) {
    console.warn('Unable to ensure guest identity for calendar sync', err);
    return 'guest';
  }
}

function resolveCalendarOwnerKey() {
  const signedIn = localStorage.getItem('signedIn') === 'true';
  const alias = (localStorage.getItem('alias') || '').trim();
  const username = (localStorage.getItem('username') || '').trim();
  if (signedIn) {
    const aliasKey = slugifyKey(alias || username, '');
    if (aliasKey) {
      return `user:${aliasKey}`;
    }
  }
  if (window.ScoreSystem && typeof window.ScoreSystem.ensureGuestIdentity === 'function') {
    const guestId = window.ScoreSystem.ensureGuestIdentity();
    if (guestId) {
      return `guest:${slugifyKey(guestId, 'guest')}`;
    }
  }
  const fallbackGuestId = ensureCalendarGuestId();
  return `guest:${slugifyKey(fallbackGuestId, 'guest')}`;
}


function readCalendarShareToken() {
  if (typeof window === 'undefined' || !window.location) return '';
  const hash = String(window.location.hash || '').replace(/^#/, '');
  if (!hash) return '';
  const params = new URLSearchParams(hash);
  const token = (params.get('share') || '').trim();
  return /^(?:calv|cale)_[A-Za-z0-9_-]{32,160}$/.test(token) ? token : '';
}

function sharePermissionFromToken(token = SHARE_TOKEN) {
  return String(token || '').startsWith('cale_') ? 'edit' : 'view';
}

function canEditCalendar() {
  return shareState.mode === 'owner' || (shareState.mode === 'share' && shareState.active && shareState.permission === 'edit');
}

function isSharedCalendar() {
  return Boolean(shareState.token);
}

function shareRegistryStorageKey() {
  return `${SHARE_LINKS_STORAGE_PREFIX}${personalCalendarOwnerKey || 'guest'}`;
}

function readShareRegistry() {
  try {
    const parsed = JSON.parse(localStorage.getItem(shareRegistryStorageKey()) || '[]');
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.token === 'string') : [];
  } catch (_err) {
    return [];
  }
}

function writeShareRegistry(records) {
  try {
    localStorage.setItem(shareRegistryStorageKey(), JSON.stringify(Array.isArray(records) ? records : []));
  } catch (err) {
    console.warn('Unable to persist calendar share links', err);
  }
}

function generateShareToken(permission = 'view') {
  const bytes = new Uint8Array(32);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  let binary = '';
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  const prefix = permission === 'edit' ? 'cale' : 'calv';
  return `${prefix}_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')}`;
}

function buildShareUrl(token) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = `share=${encodeURIComponent(token)}`;
  return url.toString();
}

function getShareMetaNode(token) {
  if (!gun || !token) return null;
  return gun.get(`3dvr-calendar-share:${token}`).get('meta');
}

function setOwnerOnlyVisibility(shared) {
  document.querySelectorAll('[data-owner-only]').forEach(element => {
    element.hidden = Boolean(shared);
  });
}

function applyShareModeUi() {
  const shared = isSharedCalendar();
  document.body.dataset.calendarAccess = shared ? shareState.permission : 'owner';
  setOwnerOnlyVisibility(shared);

  if (shareAccessBanner) {
    shareAccessBanner.hidden = !shared;
  }
  if (shared && shareAccessTitle) {
    if (shareState.mode === 'loading') shareAccessTitle.textContent = 'Opening shared calendar…';
    else if (!shareState.active) shareAccessTitle.textContent = 'This share link is no longer active';
    else shareAccessTitle.textContent = shareState.permission === 'edit' ? 'Shared calendar • Can edit' : 'Shared calendar • View only';
  }
  if (shared && shareAccessCopy) {
    if (shareState.mode === 'loading') shareAccessCopy.textContent = 'Checking the secret link and loading the calendar.';
    else if (!shareState.active) shareAccessCopy.textContent = 'Ask the calendar owner for a new link.';
    else {
      const label = shareState.label ? `${shareState.label}. ` : '';
      shareAccessCopy.textContent = `${label}${shareState.permission === 'edit' ? 'You can add and change 3DVR events.' : 'You can view this calendar without signing in.'}`;
    }
  }

  const editable = canEditCalendar();
  if (createEventToggle) createEventToggle.hidden = !editable;
  if (addEventForDayButton) addEventForDayButton.hidden = !editable;
  if (!editable && createEventContainer) createEventContainer.hidden = true;
}

function renderShareLinks() {
  if (!shareList) return;
  shareList.innerHTML = '';
  const records = readShareRegistry().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  if (!records.length) {
    const empty = document.createElement('li');
    empty.className = 'share-link-list__empty';
    empty.textContent = 'No secret share links yet.';
    shareList.appendChild(empty);
    return;
  }
  records.forEach(record => {
    const item = document.createElement('li');
    item.className = 'share-link-list__item';
    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = record.label || (record.permission === 'edit' ? 'Edit link' : 'View link');
    const meta = document.createElement('span');
    meta.textContent = `${record.permission === 'edit' ? 'Can edit' : 'View only'}${record.active === false ? ' • Revoked' : ''}`;
    info.append(title, meta);
    const actions = document.createElement('div');
    actions.className = 'share-link-list__actions';
    if (record.active !== false) {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'button-secondary';
      copy.dataset.action = 'copy-existing-share';
      copy.dataset.shareToken = record.token;
      copy.textContent = 'Copy';
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'button-secondary';
      revoke.dataset.action = 'revoke-share';
      revoke.dataset.shareToken = record.token;
      revoke.textContent = 'Revoke';
      actions.append(copy, revoke);
    }
    item.append(info, actions);
    shareList.appendChild(item);
  });
}

async function copyShareUrl(token) {
  const url = buildShareUrl(token);
  try {
    await navigator.clipboard.writeText(url);
    showLog('Secret calendar link copied.', 'success');
  } catch (_err) {
    if (shareLinkField) {
      shareLinkField.value = url;
      shareLinkField.focus();
      shareLinkField.select();
    }
    showLog('Share link is ready to copy.', 'info');
  }
  return url;
}

function handleShareCreate(event) {
  event.preventDefault();
  if (!shareForm) return;
  if (!personalCalendarOwnerKey || !personalCalendarOwnerKey.startsWith('user:')) {
    showLog('Sign in to create a secret calendar share link.', 'error');
    return;
  }
  if (!gun) {
    showLog('The 3DVR relay is unavailable, so a live share link cannot be created right now.', 'error');
    return;
  }
  const form = new FormData(shareForm);
  const permission = form.get('permission') === 'edit' ? 'edit' : 'view';
  const label = String(form.get('label') || '').trim().slice(0, 80);
  const token = generateShareToken(permission);
  const createdAt = new Date().toISOString();
  const record = { token, permission, label, createdAt, active: true };
  const metaNode = getShareMetaNode(token);
  metaNode.put({
    version: 1,
    active: true,
    ownerKey: personalCalendarOwnerKey,
    permission,
    label,
    createdAt,
  });
  const records = readShareRegistry();
  records.push(record);
  writeShareRegistry(records);
  renderShareLinks();
  const url = buildShareUrl(token);
  if (shareLinkField) shareLinkField.value = url;
  if (shareLinkOutput) shareLinkOutput.hidden = false;
  showLog(`${permission === 'edit' ? 'Editable' : 'View-only'} secret link created.`, 'success');
}

function revokeShareToken(token) {
  const records = readShareRegistry().map(record => record.token === token
    ? { ...record, active: false, revokedAt: new Date().toISOString() }
    : record);
  writeShareRegistry(records);
  const metaNode = getShareMetaNode(token);
  if (metaNode) metaNode.put({ active: false, revokedAt: new Date().toISOString() });
  renderShareLinks();
  showLog('Share link revoked. It will no longer load the live calendar.', 'success');
}

function handleShareListClick(event) {
  const button = event.target.closest('button[data-share-token]');
  if (!button) return;
  const token = button.dataset.shareToken || '';
  if (!token) return;
  if (button.dataset.action === 'revoke-share') revokeShareToken(token);
  else if (button.dataset.action === 'copy-existing-share') copyShareUrl(token);
}

function initializeOwnerShareControls() {
  if (isSharedCalendar()) return;
  renderShareLinks();
  if (shareForm) shareForm.addEventListener('submit', handleShareCreate);
  if (shareList) shareList.addEventListener('click', handleShareListClick);
  const copyButton = document.querySelector('[data-action="copy-share-link"]');
  if (copyButton) copyButton.addEventListener('click', () => {
    const value = shareLinkField?.value || '';
    const token = (() => {
      try { return new URL(value).hash.replace(/^#/, '') ? new URLSearchParams(new URL(value).hash.slice(1)).get('share') || '' : ''; }
      catch (_err) { return ''; }
    })();
    if (token) copyShareUrl(token);
  });
}

function initializeSharedCalendar() {
  if (!SHARE_TOKEN) return false;
  applyShareModeUi();
  if (!gun || !calendarRoot) {
    shareState.mode = 'share';
    shareState.active = false;
    applyShareModeUi();
    showLog('The shared calendar relay is unavailable.', 'error');
    return true;
  }
  const metaNode = getShareMetaNode(SHARE_TOKEN);
  metaNode.on(raw => {
    const meta = stripGunMeta(raw);
    const ownerKey = typeof meta?.ownerKey === 'string' ? meta.ownerKey.trim() : '';
    const active = meta?.active !== false && Boolean(ownerKey);
    shareState.mode = 'share';
    shareState.active = active;
    // Permission is part of the unguessable capability token, not mutable relay metadata.
    shareState.permission = sharePermissionFromToken(SHARE_TOKEN);
    shareState.label = typeof meta?.label === 'string' ? meta.label.trim() : '';
    shareState.ownerKey = ownerKey;
    applyShareModeUi();
    if (!active) {
      if (gunEvents && typeof gunEvents.off === 'function') gunEvents.off();
      gunEvents = null;
      shareGunStarted = false;
      state.localEvents = [];
      try { localStorage.removeItem(LOCAL_EVENTS_KEY); } catch (_err) {}
      renderEvents();
      showLog('This share link has been revoked or is invalid.', 'error');
      return;
    }
    if (!/^user:[a-z0-9_-]+$/.test(ownerKey)) {
      shareState.active = false;
      applyShareModeUi();
      showLog('This share link is invalid.', 'error');
      return;
    }
    if (!shareGunStarted) {
      calendarOwnerKey = ownerKey;
      gunEvents = calendarRoot.get('users').get(ownerKey).get('events');
      shareGunStarted = true;
      state.localEvents = [];
      try { localStorage.removeItem(LOCAL_EVENTS_KEY); } catch (_err) {}
      renderEvents();
      setupGunSync({ pushInitial: false });
      showLog(shareState.permission === 'edit'
        ? 'Shared calendar loaded. Changes you make here sync through the 3DVR relay.'
        : 'Shared calendar loaded in view-only mode.', 'success');
    }
  });
  return true;
}

function stripGunMeta(value) {
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(stripGunMeta);
  }
  const result = {};
  Object.entries(value).forEach(([key, current]) => {
    if (key === '_') {
      return;
    }
    result[key] = stripGunMeta(current);
  });
  return result;
}

function normalizeSyncedProviders(value) {
  if (Array.isArray(value)) {
    return value
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .map(key => (typeof value[key] === 'string' ? value[key].trim() : ''))
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeRecipientList(value) {
  const asArray = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const emails = asArray
    .map(entry => (typeof entry === 'string' ? entry.trim().toLowerCase() : ''))
    .filter(Boolean)
    .filter(entry => /.+@.+\..+/.test(entry));
  return Array.from(new Set(emails));
}

function normalizeReminderMetadata(value) {
  if (!value || typeof value !== 'object') {
    return {};
  }

  const result = {};

  if (typeof value.timeOfDay === 'string' && /^\d{2}:\d{2}$/.test(value.timeOfDay.trim())) {
    result.timeOfDay = value.timeOfDay.trim();
  }

  if (typeof value.dayOffset === 'number' && Number.isFinite(value.dayOffset)) {
    result.dayOffset = value.dayOffset;
  }

  const recipients = normalizeRecipientList(value.recipients);
  if (recipients.length) {
    result.recipients = recipients;
  }

  if (typeof value.message === 'string' && value.message.trim()) {
    result.message = value.message.trim();
  }

  if (typeof value.link === 'string' && value.link.trim()) {
    result.link = value.link.trim();
  }

  if (value.sendAt && !Number.isNaN(Date.parse(value.sendAt))) {
    result.sendAt = new Date(value.sendAt).toISOString();
  }

  if (value.lastSentAt && !Number.isNaN(Date.parse(value.lastSentAt))) {
    result.lastSentAt = new Date(value.lastSentAt).toISOString();
  }

  return result;
}

function clampRepeatWeeks(value) {
  if (!Number.isFinite(value)) {
    return null;
  }
  const bounded = Math.max(1, Math.min(Math.trunc(value), MAX_REPEAT_WEEKS));
  return bounded;
}

function normalizeRecurrenceMetadata(value) {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const frequency = value.frequency === 'weekly' ? 'weekly' : null;
  if (!frequency) {
    return null;
  }

  const recurrence = { frequency };
  const count = clampRepeatWeeks(Number.parseInt(value.count, 10));
  if (Number.isFinite(count)) {
    recurrence.count = count;
  }
  const sequence = clampRepeatWeeks(Number.parseInt(value.sequence, 10));
  if (Number.isFinite(sequence)) {
    recurrence.sequence = sequence;
  }
  if (typeof value.seriesId === 'string' && value.seriesId.trim()) {
    recurrence.seriesId = value.seriesId.trim();
  }

  return recurrence;
}

function sanitizeMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') {
    return {};
  }
  const cleaned = {};
  Object.entries(metadata).forEach(([key, value]) => {
    if (key === '_' || value === undefined) {
      return;
    }
    if (key === 'syncedProviders') {
      const providers = normalizeSyncedProviders(value);
      if (providers.length) {
        cleaned.syncedProviders = providers;
      }
      return;
    }
    if (key === 'reminder') {
      const reminder = normalizeReminderMetadata(value);
      if (Object.keys(reminder).length) {
        cleaned.reminder = reminder;
      }
      return;
    }
    if (key === 'recurrence') {
      const recurrence = normalizeRecurrenceMetadata(value);
      if (recurrence) {
        cleaned.recurrence = recurrence;
      }
      return;
    }
    if (value === null) {
      cleaned[key] = null;
      return;
    }
    if (Array.isArray(value)) {
      const normalized = value
        .map(item => (typeof item === 'object' ? sanitizeMetadata(item) : item))
        .filter(item => item !== undefined);
      if (normalized.length) {
        cleaned[key] = normalized;
      }
      return;
    }
    if (typeof value === 'object') {
      const nested = sanitizeMetadata(value);
      if (Object.keys(nested).length) {
        cleaned[key] = nested;
      }
      return;
    }
    cleaned[key] = value;
  });
  return cleaned;
}

function prepareEventForGun(event) {
  if (!event || typeof event !== 'object' || !event.id) {
    return null;
  }
  const metadata = sanitizeMetadata(event.metadata);
  const payload = {
    id: event.id,
    provider: event.provider,
    title: event.title,
    description: event.description,
    start: event.start,
    end: event.end,
    timeZone: event.timeZone,
    link: event.link,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt
  };
  if (Object.keys(metadata).length) {
    payload.metadata = metadata;
  } else {
    payload.metadata = {};
  }
  return payload;
}

function syncEventsToGun(events, previousIds = new Set()) {
  if (!gunEvents) {
    return;
  }
  events.forEach(event => {
    const payload = prepareEventForGun(event);
    if (!payload) {
      return;
    }
    gunEvents.get(payload.id).put(payload);
    previousIds.delete(payload.id);
  });
  previousIds.forEach(id => {
    gunEvents.get(id).put(null);
  });
}

function setupGunSync(options = {}) {
  const { pushInitial = !isSharedCalendar() } = options;
  if (!gunEvents) {
    console.info('3DVR calendar relay unavailable; continuing with local-only events.');
    return;
  }

  gunEvents.map().on((raw, id) => {
    if (!id) {
      return;
    }
    if (raw == null) {
      if (!state.localEvents.some(event => event.id === id)) {
        return;
      }
      isGunApplying = true;
      deleteLocalEvent(id, { skipGunSync: true, silent: true });
      isGunApplying = false;
      return;
    }
    if (!raw || typeof raw !== 'object') {
      return;
    }
    const existing = state.localEvents.find(event => event.id === id) || null;
    const sanitized = normalizeStoredEvent({
      ...(existing || {}),
      ...stripGunMeta(raw),
      id
    });
    if (!sanitized) {
      return;
    }
    const hasExisting = Boolean(existing);
    const nextList = hasExisting
      ? state.localEvents.map(event => (event.id === sanitized.id ? { ...event, ...sanitized } : event))
      : [...state.localEvents, sanitized];
    isGunApplying = true;
    writeLocalEvents(nextList, { skipGunSync: true });
    isGunApplying = false;
  });

  if (pushInitial && state.localEvents.length) {
    syncEventsToGun(state.localEvents);
  }
}

function readConnection(provider) {
  const config = PROVIDERS[provider];
  if (!config) return null;
  try {
    const stored = localStorage.getItem(config.storageKey);
    if (!stored) return null;
    const parsed = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.accessToken) return null;
    return parsed;
  } catch (err) {
    console.warn('Unable to parse stored connection', provider, err);
    return null;
  }
}

function getOauthProviderName(provider) {
  return provider === 'outlook' ? 'microsoft' : provider;
}

function readOauthConnection(provider) {
  const runtime = window.PortalOAuth;
  if (!runtime || typeof runtime.getConnection !== 'function') {
    return null;
  }
  const connection = runtime.getConnection(getOauthProviderName(provider));
  if (!connection || typeof connection !== 'object' || !connection.accessToken) {
    return null;
  }
  if (provider === 'google') {
    return {
      accessToken: connection.accessToken,
      refreshToken: connection.refreshToken || '',
      expiresAt: connection.expiresAt || 0,
      scopeKey: connection.scopeKey || 'calendar',
      calendarId: connection.calendarId || PROVIDERS.google.defaults.calendarId,
      source: 'oauth',
      email: connection.email || '',
      updatedAt: connection.updatedAt || new Date().toISOString(),
    };
  }
  return {
    accessToken: connection.accessToken,
    refreshToken: connection.refreshToken || '',
    expiresAt: connection.expiresAt || 0,
    scopeKey: connection.scopeKey || 'calendar',
    mailbox: connection.email || connection.mailbox || '',
    source: 'oauth',
    email: connection.email || '',
    updatedAt: connection.updatedAt || new Date().toISOString(),
  };
}

function writeConnection(provider, payload) {
  const config = PROVIDERS[provider];
  if (!config) return;
  const record = {
    ...config.defaults,
    ...payload,
    updatedAt: new Date().toISOString()
  };
  localStorage.setItem(config.storageKey, JSON.stringify(record));
  state.connections.set(provider, record);
  updateStatus(provider, true);
  updateCalendarQuickStats(state.localEvents);
}

function removeConnection(provider) {
  const config = PROVIDERS[provider];
  if (!config) return;
  localStorage.removeItem(config.storageKey);
  state.connections.delete(provider);
  updateStatus(provider, false);
  updateCalendarQuickStats(state.localEvents);
}

function invalidateProviderConnection(provider, message = '') {
  removeConnection(provider);
  const runtime = window.PortalOAuth;
  if (runtime && typeof runtime.clearConnection === 'function') {
    runtime.clearConnection(getOauthProviderName(provider));
  }
  if (message) {
    showLog(message, 'error');
  }
}

function updateStatus(provider, isConnected) {
  const el = statusElements.get(provider);
  if (!el) return;
  el.dataset.connected = String(Boolean(isConnected));
  el.textContent = isConnected ? 'Connected' : 'Disconnected';
}

function hydrateForms() {
  Object.keys(PROVIDERS).forEach(provider => {
    const form = document.querySelector(`form[data-provider="${provider}"]`);
    if (!form) return;
    const connection = state.connections.get(provider);
    const config = PROVIDERS[provider];
    const controls = new FormData(form);
    controls.forEach((_, key) => {
      const field = form.elements.namedItem(key);
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) {
        return;
      }
      if (connection && typeof connection[key] === 'string') {
        field.value = connection[key];
      } else if (config.defaults[key]) {
        field.value = config.defaults[key];
      } else {
        field.value = '';
      }
    });
  });
}

function hydrateState() {
  state.connections.clear();
  Object.keys(PROVIDERS).forEach(provider => {
    const oauthConnection = readOauthConnection(provider);
    const stored = oauthConnection || readConnection(provider);
    if (stored) {
      state.connections.set(provider, stored);
    }
    updateStatus(provider, Boolean(stored));
  });
  hydrateForms();
  updateCalendarQuickStats(state.localEvents);
}

function showLog(message, type = 'info') {
  if (!logPanel) return;
  const prefix = type === 'error' ? '⚠️' : type === 'success' ? '✅' : 'ℹ️';
  logPanel.textContent = `${prefix} ${message}`;
}

function parseEventDate(value) {
  if (!value) return Number.MAX_SAFE_INTEGER;
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? Number.MAX_SAFE_INTEGER : timestamp;
}

function normalizeStoredEvent(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const cleaned = stripGunMeta(raw);
  const provider = cleaned.provider === 'google' || cleaned.provider === 'outlook' ? cleaned.provider : 'local';
  const now = new Date().toISOString();
  const metadata = sanitizeMetadata(cleaned.metadata);
  const base = {
    id:
      typeof cleaned.id === 'string' && cleaned.id.trim()
        ? cleaned.id.trim()
        : generateLocalId(provider),
    provider,
    title:
      typeof cleaned.title === 'string' && cleaned.title.trim()
        ? cleaned.title.trim()
        : 'Untitled event',
    description: typeof cleaned.description === 'string' ? cleaned.description : '',
    start: typeof cleaned.start === 'string' ? cleaned.start : cleaned.start === null ? null : '',
    end: typeof cleaned.end === 'string' ? cleaned.end : cleaned.end === null ? null : '',
    timeZone: typeof cleaned.timeZone === 'string' ? cleaned.timeZone : '',
    link: typeof cleaned.link === 'string' ? cleaned.link : '',
    metadata,
    createdAt: typeof cleaned.createdAt === 'string' ? cleaned.createdAt : now,
    updatedAt: typeof cleaned.updatedAt === 'string' ? cleaned.updatedAt : now
  };
  return base;
}

function sortEvents(events) {
  return events
    .slice()
    .sort((a, b) => {
      const startA = parseEventDate(a.start);
      const startB = parseEventDate(b.start);
      if (startA !== startB) {
        return startA - startB;
      }
      return a.title.localeCompare(b.title);
    });
}

function readLocalEvents() {
  try {
    const stored = localStorage.getItem(LOCAL_EVENTS_KEY);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeStoredEvent)
      .filter(Boolean);
  } catch (err) {
    console.warn('Unable to parse local events', err);
    return [];
  }
}

function writeLocalEvents(events, options = {}) {
  const { skipGunSync = false } = options;
  const normalized = Array.isArray(events)
    ? events.map(normalizeStoredEvent).filter(Boolean)
    : [];
  const sorted = sortEvents(normalized);
  const previousIds = new Set(state.localEvents.map(event => event.id));
  state.localEvents = sorted;
  try {
    localStorage.setItem(LOCAL_EVENTS_KEY, JSON.stringify(sorted));
  } catch (err) {
    console.warn('Unable to persist local events', err);
  }
  renderEvents();
  scheduleReminders(sorted);
  if (gunEvents && canEditCalendar() && !skipGunSync && !isGunApplying) {
    syncEventsToGun(sorted, previousIds);
  }
}

function hydrateLocalEvents() {
  const events = sortEvents(readLocalEvents());
  state.localEvents = events;
  renderEvents();
  scheduleReminders(events);
}

function ensureDefaultTodayEvent() {
  if (isSharedCalendar()) return;
  const today = new Date();
  const todayKey = toDateKey(today);
  if (!todayKey) {
    return;
  }
  const alreadySeeded = state.localEvents.some(
    event => event?.metadata?.[AUTO_SEEDED_METADATA_KEY] === todayKey
  );
  if (alreadySeeded) {
    return;
  }
  const hasEventsToday = state.localEvents.some(event => {
    if (!event || typeof event.start !== 'string') {
      return false;
    }
    const date = new Date(event.start);
    if (Number.isNaN(date.getTime())) {
      return false;
    }
    return toDateKey(date) === todayKey;
  });
  if (hasEventsToday) {
    return;
  }
  const { start, end } = computeDefaultEventTimes(todayKey);
  if (
    !(start instanceof Date) ||
    Number.isNaN(start.getTime()) ||
    !(end instanceof Date) ||
    Number.isNaN(end.getTime())
  ) {
    return;
  }
  const timestamp = new Date().toISOString();
  const seededEvent = {
    id: generateLocalId('local'),
    provider: 'local',
    title: 'New event',
    description: '',
    start: start.toISOString(),
    end: end.toISOString(),
    timeZone: DEFAULT_TIME_ZONE || 'UTC',
    link: '',
    metadata: { [AUTO_SEEDED_METADATA_KEY]: todayKey },
    createdAt: timestamp,
    updatedAt: timestamp
  };
  writeLocalEvents([...state.localEvents, seededEvent]);
}

function pruneLegacyAutoSeedEvents() {
  const before = state.localEvents.length;
  const cleaned = state.localEvents.filter(event => {
    const seededOn = event?.metadata?.[AUTO_SEEDED_METADATA_KEY];
    if (!seededOn) return true;
    const title = typeof event.title === 'string' ? event.title.trim().toLowerCase() : '';
    const description = typeof event.description === 'string' ? event.description.trim() : '';
    const start = Date.parse(event.start || '');
    const end = Date.parse(event.end || '');
    const durationMinutes = Number.isNaN(start) || Number.isNaN(end) ? Infinity : Math.round((end - start) / 60000);
    const untouchedTitle = !title || title === 'new event' || title === 'untitled event';
    return !(untouchedTitle && !description && durationMinutes > 0 && durationMinutes <= 15);
  });
  if (cleaned.length !== before) {
    writeLocalEvents(cleaned);
    showLog(`Removed ${before - cleaned.length} old placeholder event${before - cleaned.length === 1 ? '' : 's'}.`, 'success');
  }
}

function withTimeZoneLabel(text, timeZone) {
  if (!timeZone || !text || text === '—') {
    return text;
  }
  return `${text} (${timeZone})`;
}

function getWeekdayIndex(day) {
  return (day - calendarState.weekStartsOn + 7) % 7;
}

function formatCalendarTime(value, timeZone) {
  if (!value) return '';
  try {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const options = { hour: 'numeric', minute: '2-digit' };
    if (timeZone) {
      options.timeZone = timeZone;
    }
    const formatter = new Intl.DateTimeFormat(undefined, options);
    return formatter.format(date);
  } catch (err) {
    console.warn('Unable to format calendar time', value, err);
    return '';
  }
}

function formatCalendarRange(event) {
  if (!event) return '';
  const start = formatCalendarTime(event.start, event.timeZone);
  const end = formatCalendarTime(event.end, event.timeZone);
  if (start && end) {
    return `${start} – ${end}`;
  }
  return start || '';
}

function formatCompactCalendarTime(value, timeZone) {
  if (!value) return '';
  try {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const options = { hour: 'numeric', minute: '2-digit', hour12: true };
    if (timeZone) options.timeZone = timeZone;
    const parts = new Intl.DateTimeFormat(undefined, options).formatToParts(date);
    const hour = parts.find(part => part.type === 'hour')?.value || '';
    const minute = parts.find(part => part.type === 'minute')?.value || '';
    const period = (parts.find(part => part.type === 'dayPeriod')?.value || '').slice(0, 1).toLowerCase();
    return `${hour}${minute && minute !== '00' ? `:${minute}` : ''}${period}`;
  } catch (err) {
    console.warn('Unable to format compact calendar time', value, err);
    return '';
  }
}

function formatCompactCalendarRange(event) {
  if (!event) return '';
  const start = formatCompactCalendarTime(event.start, event.timeZone);
  const end = formatCompactCalendarTime(event.end, event.timeZone);
  const overnight =
    typeof event.start === 'string' &&
    typeof event.end === 'string' &&
    event.start.slice(0, 10) !== event.end.slice(0, 10);
  if (start && end) return `${start}–${end}${overnight ? '+1' : ''}`;
  return start || '';
}

function renderCalendarDayNames() {
  if (!calendarDayNames) return;
  calendarDayNames.innerHTML = '';
  const reference = new Date(Date.UTC(2023, 0, 1));
  for (let index = 0; index < 7; index += 1) {
    const weekday = (calendarState.weekStartsOn + index) % 7;
    const date = new Date(reference);
    date.setUTCDate(reference.getUTCDate() + weekday);
    const cell = document.createElement('div');
    cell.className = 'calendar-view__day-name';
    cell.textContent = calendarWeekdayFormatter.format(date);
    cell.setAttribute('aria-hidden', 'true');
    calendarDayNames.appendChild(cell);
  }
}

function formatForwardCalendarRange(anchorDate, days = FORWARD_WEEKS_DAYS) {
  const start = startOfDay(anchorDate instanceof Date ? anchorDate : new Date());
  const end = new Date(start);
  end.setDate(end.getDate() + Math.max(1, days) - 1);
  const startLabel = calendarShortDateFormatter.format(start);
  const endLabel = calendarShortDateFormatter.format(end);
  return start.getFullYear() === end.getFullYear()
    ? `${startLabel} – ${endLabel}, ${end.getFullYear()}`
    : `${startLabel}, ${start.getFullYear()} – ${endLabel}, ${end.getFullYear()}`;
}

function appendCalendarEventChip(list, event) {
  const item = document.createElement('li');
  item.className = 'calendar-view__event';
  item.dataset.eventId = event.id || '';
  item.setAttribute('role', 'button');
  item.setAttribute('tabindex', '0');
  const timeLabel = formatCalendarRange(event);
  const compactTimeLabel = formatCompactCalendarRange(event);
  if (timeLabel) {
    const time = document.createElement('span');
    time.className = 'calendar-view__event-time';
    const full = document.createElement('span');
    full.className = 'calendar-view__event-time-full';
    full.textContent = timeLabel;
    const compact = document.createElement('span');
    compact.className = 'calendar-view__event-time-compact';
    compact.textContent = compactTimeLabel || timeLabel;
    const micro = document.createElement('span');
    micro.className = 'calendar-view__event-time-micro';
    const microStart = formatCompactCalendarTime(event.start, event.timeZone);
    const microEnd = formatCompactCalendarTime(event.end, event.timeZone);
    micro.innerHTML = `<span>${microStart || ''}</span><span aria-hidden="true">→</span><span>${microEnd || ''}</span>`;
    time.append(full, compact, micro);
    item.appendChild(time);
  }
  const titleText = event.title || 'Busy';
  item.setAttribute('aria-label', `${timeLabel ? `${timeLabel}, ` : ''}${titleText}. Open event details.`);
  const title = document.createElement('span');
  title.className = 'calendar-view__event-title';
  title.textContent = titleText;
  item.appendChild(title);
  list.appendChild(item);
}

function renderMonthCalendar(events = state.localEvents) {
  const today = startOfDay(new Date());
  let rangeStart = startOfDay(calendarState.viewDate || today);
  if (rangeStart < today) {
    rangeStart = today;
    calendarState.viewDate = today;
  }
  if (calendarCurrentLabel) {
    calendarCurrentLabel.textContent = formatForwardCalendarRange(rangeStart);
  }
  if (!calendarGrid) return;
  if (calendarGridViewport) calendarGridViewport.dataset.calendarView = 'month';
  if (calendarDayNames) calendarDayNames.hidden = true;
  calendarGrid.removeAttribute('data-rolling');
  calendarGrid.innerHTML = '';
  const normalizedEvents = Array.isArray(events) ? events : [];
  const todayKey = today.getTime();
  calendarState.dayEvents = new Map();

  for (let index = 0; index < FORWARD_WEEKS_DAYS; index += 1) {
    const cellDate = new Date(rangeStart);
    cellDate.setDate(rangeStart.getDate() + index);
    const cellDayTime = startOfDay(cellDate).getTime();
    const dayKey = cellDate.toISOString().slice(0, 10);
    const cell = document.createElement('div');
    cell.className = 'calendar-view__day calendar-view__day--forward';
    cell.setAttribute('role', 'button');
    cell.setAttribute('tabindex', '0');
    cell.dataset.date = dayKey;
    if (cellDayTime === todayKey) {
      cell.classList.add('calendar-view__day--today');
      cell.setAttribute('aria-current', 'date');
    }

    const dateHeader = document.createElement('p');
    dateHeader.className = 'calendar-view__date calendar-view__date--rolling';
    const weekday = document.createElement('span');
    weekday.className = 'calendar-view__rolling-weekday';
    weekday.textContent = calendarWeekdayFormatter.format(cellDate);
    const date = document.createElement('span');
    date.className = 'calendar-view__rolling-date';
    date.textContent = String(cellDate.getDate());
    date.title = calendarShortDateFormatter.format(cellDate);
    dateHeader.append(weekday, date);
    cell.appendChild(dateHeader);

    const eventsForDay = normalizedEvents.filter(event => {
      if (!event || typeof event.start !== 'string' || !event.start) return false;
      const eventDate = new Date(event.start);
      if (Number.isNaN(eventDate.getTime())) return false;
      return startOfDay(eventDate).getTime() === cellDayTime;
    });

    if (eventsForDay.length) {
      cell.classList.add('calendar-view__day--has-events');
      const list = document.createElement('ul');
      list.className = 'calendar-view__events';
      eventsForDay.slice(0, 3).forEach(event => appendCalendarEventChip(list, event));
      if (eventsForDay.length > 3) {
        const more = document.createElement('li');
        more.className = 'calendar-view__more';
        more.textContent = `+${eventsForDay.length - 3} more`;
        list.appendChild(more);
      }
      cell.appendChild(list);
    }

    const labelParts = [calendarFullDateFormatter.format(cellDate)];
    if (eventsForDay.length === 1) labelParts.push('1 event');
    else if (eventsForDay.length > 1) labelParts.push(`${eventsForDay.length} events`);
    eventsForDay.slice(0, 3).forEach(event => {
      const range = formatCalendarRange(event);
      labelParts.push(`${range ? `${range} ` : ''}${event.title || 'Busy'}`);
    });
    cell.setAttribute('aria-label', labelParts.join(', '));
    calendarState.dayEvents.set(dayKey, eventsForDay.slice());
    if (calendarState.selectedDate === dayKey) {
      cell.classList.add('calendar-view__day--selected');
      cell.setAttribute('aria-pressed', 'true');
    } else {
      cell.setAttribute('aria-pressed', 'false');
    }
    calendarGrid.appendChild(cell);
  }

  renderSelectedDayDetails();
  updateCalendarNavigationState();
}
function formatRollingCalendarRange(anchorDate) {
  const start = startOfDay(anchorDate instanceof Date ? anchorDate : new Date());
  const end = new Date(start);
  end.setDate(end.getDate() + ROLLING_WEEK_VISIBLE_DAYS - 1);
  const startLabel = calendarShortDateFormatter.format(start);
  const endLabel = calendarShortDateFormatter.format(end);
  if (start.getFullYear() === end.getFullYear()) {
    return `${startLabel} – ${endLabel}, ${end.getFullYear()}`;
  }
  return `${startLabel}, ${start.getFullYear()} – ${endLabel}, ${end.getFullYear()}`;
}

function updateCalendarPeriodLabel() {
  if (!calendarCurrentLabel) return;
  if (calendarState.viewMode === 'week') {
    calendarCurrentLabel.textContent = formatRollingCalendarRange(calendarState.rollingAnchorDate);
  } else {
    calendarCurrentLabel.textContent = formatForwardCalendarRange(calendarState.viewDate);
  }
}

function renderRollingWeek(events = state.localEvents) {
  if (!calendarGrid) return;
  if (calendarGridViewport) calendarGridViewport.dataset.calendarView = 'week';
  if (calendarDayNames) calendarDayNames.hidden = true;
  calendarGrid.dataset.rolling = 'true';
  calendarGrid.innerHTML = '';

  const anchor = startOfDay(calendarState.rollingAnchorDate || new Date());
  const rangeStart = new Date(anchor);
  const totalDays = ROLLING_WEEK_VISIBLE_DAYS + ROLLING_WEEK_BUFFER_DAYS;
  const normalizedEvents = Array.isArray(events) ? events : [];
  const todayTime = startOfDay(new Date()).getTime();
  calendarState.dayEvents = new Map();

  for (let index = 0; index < totalDays; index += 1) {
    const cellDate = new Date(rangeStart);
    cellDate.setDate(rangeStart.getDate() + index);
    const cellDayTime = startOfDay(cellDate).getTime();
    const dayKey = cellDate.toISOString().slice(0, 10);
    const cell = document.createElement('div');
    cell.className = 'calendar-view__day calendar-view__day--rolling';
    cell.setAttribute('role', 'button');
    cell.setAttribute('tabindex', '0');
    cell.dataset.date = dayKey;
    if (index === 0) cell.dataset.rollingAnchor = 'true';
    if (cellDayTime === todayTime) {
      cell.classList.add('calendar-view__day--today');
      cell.setAttribute('aria-current', 'date');
    }

    const dateHeader = document.createElement('p');
    dateHeader.className = 'calendar-view__date calendar-view__date--rolling';
    const weekday = document.createElement('span');
    weekday.className = 'calendar-view__rolling-weekday';
    weekday.textContent = calendarWeekdayFormatter.format(cellDate);
    const date = document.createElement('span');
    date.className = 'calendar-view__rolling-date';
    date.textContent = calendarShortDateFormatter.format(cellDate);
    dateHeader.append(weekday, date);
    cell.appendChild(dateHeader);

    const eventsForDay = normalizedEvents.filter(event => {
      if (!event || typeof event.start !== 'string' || !event.start) return false;
      const eventDate = new Date(event.start);
      if (Number.isNaN(eventDate.getTime())) return false;
      return startOfDay(eventDate).getTime() === cellDayTime;
    });

    if (eventsForDay.length) {
      cell.classList.add('calendar-view__day--has-events');
      const list = document.createElement('ul');
      list.className = 'calendar-view__events';
      eventsForDay.slice(0, 6).forEach(event => appendCalendarEventChip(list, event));
      if (eventsForDay.length > 6) {
        const more = document.createElement('li');
        more.className = 'calendar-view__more';
        more.textContent = `+${eventsForDay.length - 6} more`;
        list.appendChild(more);
      }
      cell.appendChild(list);
    }

    const labelParts = [calendarFullDateFormatter.format(cellDate)];
    if (eventsForDay.length === 1) labelParts.push('1 event');
    else if (eventsForDay.length > 1) labelParts.push(`${eventsForDay.length} events`);
    eventsForDay.slice(0, 6).forEach(event => {
      const range = formatCalendarRange(event);
      labelParts.push(`${range ? `${range} ` : ''}${event.title || 'Busy'}`);
    });
    cell.setAttribute('aria-label', labelParts.join(', '));
    calendarState.dayEvents.set(dayKey, eventsForDay.slice());
    if (calendarState.selectedDate === dayKey) {
      cell.classList.add('calendar-view__day--selected');
      cell.setAttribute('aria-pressed', 'true');
    } else {
      cell.setAttribute('aria-pressed', 'false');
    }
    calendarGrid.appendChild(cell);
  }

  updateCalendarPeriodLabel();
  requestAnimationFrame(() => {
    if (!calendarGridViewport || calendarState.viewMode !== 'week') return;
    const anchorCell = calendarGrid.querySelector('[data-rolling-anchor="true"]');
    if (anchorCell) calendarGridViewport.scrollLeft = Math.max(0, rollingCellScrollLeft(anchorCell));
  });
  renderSelectedDayDetails();
  updateCalendarNavigationState();
}

function rollingCellScrollLeft(cell) {
  if (!cell || !calendarGridViewport) return 0;
  const viewportRect = calendarGridViewport.getBoundingClientRect();
  const cellRect = cell.getBoundingClientRect();
  return calendarGridViewport.scrollLeft + (cellRect.left - viewportRect.left);
}

function renderCalendar(events = state.localEvents) {
  if (calendarState.viewMode === 'week') {
    renderRollingWeek(events);
  } else {
    renderMonthCalendar(events);
  }
}

function syncRollingAnchorFromScroll() {
  if (calendarState.viewMode !== 'week' || !calendarGridViewport || !calendarGrid) return;
  const cells = Array.from(calendarGrid.querySelectorAll('.calendar-view__day[data-date]'));
  if (!cells.length) return;
  const target = calendarGridViewport.scrollLeft + 4;
  let anchorCell = cells[0];
  for (const cell of cells) {
    if (rollingCellScrollLeft(cell) <= target + 2) anchorCell = cell;
    else break;
  }
  const parsed = new Date(`${anchorCell.dataset.date}T00:00:00`);
  if (!Number.isNaN(parsed.getTime())) {
    calendarState.rollingAnchorDate = startOfDay(parsed);
    updateCalendarPeriodLabel();
  }
}

function handleRollingCalendarScroll() {
  if (calendarState.viewMode !== 'week') return;
  if (rollingScrollTimer) window.clearTimeout(rollingScrollTimer);
  rollingScrollTimer = window.setTimeout(syncRollingAnchorFromScroll, 90);
}

function startRollingCalendarDrag(event) {
  if (calendarState.viewMode !== 'week' || !calendarGridViewport) return;
  if (event.pointerType === 'touch' || event.button !== 0) return;
  rollingDragState = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startScrollLeft: calendarGridViewport.scrollLeft,
    moved: false
  };
  if (typeof calendarGridViewport.setPointerCapture === 'function') {
    calendarGridViewport.setPointerCapture(event.pointerId);
  }
}

function moveRollingCalendarDrag(event) {
  if (!rollingDragState || rollingDragState.pointerId !== event.pointerId || !calendarGridViewport) return;
  const delta = event.clientX - rollingDragState.startX;
  if (!rollingDragState.moved && Math.abs(delta) < 5) return;
  rollingDragState.moved = true;
  calendarGridViewport.classList.add('is-dragging');
  calendarGridViewport.scrollLeft = rollingDragState.startScrollLeft - delta;
  event.preventDefault();
}

function endRollingCalendarDrag(event) {
  if (!rollingDragState || rollingDragState.pointerId !== event.pointerId || !calendarGridViewport) return;
  const moved = rollingDragState.moved;
  if (typeof calendarGridViewport.releasePointerCapture === 'function'
      && calendarGridViewport.hasPointerCapture?.(event.pointerId)) {
    calendarGridViewport.releasePointerCapture(event.pointerId);
  }
  rollingDragState = null;
  calendarGridViewport.classList.remove('is-dragging');
  if (moved) {
    suppressCalendarClickAfterDrag = true;
    window.setTimeout(() => { suppressCalendarClickAfterDrag = false; }, 0);
  }
}

function readStoredCalendarViewMode() {
  try {
    return localStorage.getItem(CALENDAR_VIEW_MODE_KEY) === 'month' ? 'month' : 'week';
  } catch (_err) {
    return 'week';
  }
}

function setCalendarViewMode(mode, options = {}) {
  const nextMode = mode === 'week' ? 'week' : 'month';
  calendarState.viewMode = nextMode;
  if (nextMode === 'week') {
    const selected = calendarState.selectedDate ? new Date(`${calendarState.selectedDate}T00:00:00`) : null;
    calendarState.rollingAnchorDate = selected && !Number.isNaN(selected.getTime())
      ? startOfDay(selected)
      : startOfDay(new Date());
  } else {
    const selected = calendarState.selectedDate ? new Date(`${calendarState.selectedDate}T00:00:00`) : null;
    if (selected && !Number.isNaN(selected.getTime())) calendarState.viewDate = startOfDay(selected);
  }

  if (calendarViewTitle) calendarViewTitle.textContent = nextMode === 'week' ? 'Next 7 days' : 'Next 4 weeks';
  calendarViewModeButtons.forEach(button => {
    const active = button.dataset.calendarViewMode === nextMode;
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    button.classList.toggle('calendar-view__mode-button--active', active);
  });
  if (calendarControls) {
    calendarControls.setAttribute('aria-label', nextMode === 'week' ? 'Move 7-day view by day' : 'Move 4-week view');
  }
  calendarNavButtons.forEach(button => {
    const forward = button.dataset.calendarNav === 'next';
    button.setAttribute('aria-label', nextMode === 'week'
      ? `${forward ? 'Next' : 'Previous'} day`
      : `${forward ? 'Next' : 'Previous'} 4 weeks`);
  });
  if (options.persist !== false) {
    try { localStorage.setItem(CALENDAR_VIEW_MODE_KEY, nextMode); } catch (_err) {}
  }
  renderCalendar();
}

function renderSelectedDayDetails() {
  if (!calendarDetails || !calendarDetailsTitle || !calendarDetailsList || !calendarDetailsEmpty) {
    updateCalendarQuickStats(state.localEvents);
    return;
  }
  const { selectedDate } = calendarState;
  if (calendarDetailsActions) {
    calendarDetailsActions.hidden = true;
  }
  if (!selectedDate || !calendarState.dayEvents.has(selectedDate)) {
    calendarDetails.hidden = true;
    calendarDetailsTitle.textContent = '';
    calendarDetailsList.innerHTML = '';
    calendarDetailsEmpty.hidden = true;
    prefillCreateEventForm(null);
    updateCalendarQuickStats(state.localEvents);
    return;
  }

  const eventsForDay = calendarState.dayEvents.get(selectedDate) || [];
  calendarDetails.hidden = false;
  calendarDetailsList.innerHTML = '';
  if (calendarDetailsActions) {
    calendarDetailsActions.hidden = !canEditCalendar();
  }

  const displayDate = new Date(`${selectedDate}T00:00:00`);
  calendarDetailsTitle.textContent = calendarFullDateFormatter.format(displayDate);

  if (!eventsForDay.length) {
    calendarDetailsEmpty.hidden = false;
    prefillCreateEventForm(selectedDate);
    updateCalendarQuickStats(state.localEvents);
    return;
  }

  calendarDetailsEmpty.hidden = true;
  const sortedEvents = [...eventsForDay].sort((a, b) => {
    const aTime = new Date(a.start || '').getTime();
    const bTime = new Date(b.start || '').getTime();
    const aInvalid = Number.isNaN(aTime);
    const bInvalid = Number.isNaN(bTime);
    if (aInvalid && bInvalid) return 0;
    if (aInvalid) return 1;
    if (bInvalid) return -1;
    return aTime - bTime;
  });

  sortedEvents
    .map(event => ({ raw: event, normalized: normalizeEvent(event) }))
    .filter(item => item.normalized)
    .forEach(item => {
      const listItem = document.createElement('li');
      listItem.className = 'calendar-view__details-item';
      listItem.dataset.eventId = item.raw.id || '';
      listItem.tabIndex = -1;
      if (calendarState.focusedEventId && item.raw.id === calendarState.focusedEventId) {
        listItem.classList.add('calendar-view__details-item--focused');
      }

      const title = document.createElement('p');
      title.className = 'calendar-view__details-item-title';
      title.textContent = item.normalized.title;
      listItem.appendChild(title);

      const metaParts = [];
      const range = formatCalendarRange(item.raw);
      if (range) {
        metaParts.push(range);
      }
      if (item.normalized.providerLabel) {
        metaParts.push(item.normalized.providerLabel);
      }
      if (metaParts.length) {
        const meta = document.createElement('p');
        meta.className = 'calendar-view__details-item-meta';
        meta.textContent = metaParts.join(' • ');
        listItem.appendChild(meta);
      }

      if (item.normalized.description) {
        const description = document.createElement('p');
        description.className = 'calendar-view__details-item-description';
        description.textContent = item.normalized.description;
        listItem.appendChild(description);
      }

      if (item.normalized.provider === 'local' && canEditCalendar()) {
        const actions = document.createElement('div');
        actions.className = 'calendar-view__details-item-actions';

        const editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.className = 'button-secondary calendar-view__details-edit';
        editButton.dataset.action = 'edit-event';
        editButton.dataset.eventId = item.raw.id;
        editButton.textContent = 'Edit';
        actions.appendChild(editButton);

        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'button-secondary calendar-view__details-delete';
        deleteButton.dataset.action = 'delete-event';
        deleteButton.dataset.eventId = item.raw.id;
        deleteButton.setAttribute('aria-label', `Delete ${item.normalized.title}`);
        deleteButton.textContent = 'Delete';
        actions.appendChild(deleteButton);

        listItem.appendChild(actions);
      }

      calendarDetailsList.appendChild(listItem);
    });

  prefillCreateEventForm(selectedDate);
  updateCalendarQuickStats(state.localEvents);
}

function selectCalendarDate(dateString) {
  if (!dateString) {
    calendarState.selectedDate = null;
    renderSelectedDayDetails();
    if (!calendarGrid) {
      return;
    }
    calendarGrid.querySelectorAll('.calendar-view__day').forEach(cell => {
      cell.classList.remove('calendar-view__day--selected');
      cell.setAttribute('aria-pressed', 'false');
    });
    return;
  }

  if (calendarState.selectedDate === dateString) {
    renderSelectedDayDetails();
    return;
  }

  calendarState.focusedEventId = null;
  calendarState.selectedDate = dateString;
  renderCalendar();
  if (calendarGrid) {
    const nextCell = calendarGrid.querySelector(`.calendar-view__day[data-date="${dateString}"]`);
    if (nextCell && typeof nextCell.focus === 'function') {
      nextCell.focus();
    }
  }
}


function focusCalendarEvent(eventId, dateString) {
  if (!eventId || !dateString) return;
  calendarState.selectedDate = dateString;
  calendarState.focusedEventId = eventId;
  renderCalendar();
  requestAnimationFrame(() => {
    const detail = calendarDetailsList?.querySelector(`[data-event-id="${CSS.escape(eventId)}"]`);
    if (!detail) return;
    detail.focus({ preventScroll: true });
    detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

function handleCalendarGridClick(event) {
  if (suppressCalendarClickAfterDrag) {
    suppressCalendarClickAfterDrag = false;
    return;
  }
  const eventChip = event.target.closest('.calendar-view__event[data-event-id]');
  const cell = event.target.closest('.calendar-view__day');
  if (!cell) return;
  const { date } = cell.dataset;
  if (eventChip?.dataset.eventId && date) {
    event.stopPropagation();
    focusCalendarEvent(eventChip.dataset.eventId, date);
    return;
  }
  if (date) {
    selectCalendarDate(date);
  }
}

function handleCalendarGridKeydown(event) {
  if (event.defaultPrevented) return;
  const eventChip = event.target.closest('.calendar-view__event[data-event-id]');
  const cell = event.target.closest('.calendar-view__day');
  if (!cell) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    const { date } = cell.dataset;
    if (eventChip?.dataset.eventId && date) {
      focusCalendarEvent(eventChip.dataset.eventId, date);
    } else if (date) {
      selectCalendarDate(date);
    }
  }
}

function handleAddEventForSelectedDay() {
  if (!canEditCalendar()) {
    showLog('This shared calendar is view only.', 'info');
    return;
  }
  const targetDate = calendarState.selectedDate || toDateKey(new Date());
  resetCreateEventFormDirty();
  prefillCreateEventForm(targetDate, { force: true });
  setCreateEventExpanded(true);
}

function getEventsForSelectedDate(events = state.localEvents) {
  const { selectedDate } = calendarState;
  if (!selectedDate) {
    return [];
  }

  const cachedEvents = calendarState.dayEvents.get(selectedDate);
  if (Array.isArray(cachedEvents)) {
    return cachedEvents;
  }

  return (Array.isArray(events) ? events : []).filter(event => {
    if (!event || typeof event.start !== 'string' || !event.start) {
      return false;
    }
    const eventDate = new Date(event.start);
    if (Number.isNaN(eventDate.getTime())) {
      return false;
    }
    return toDateKey(eventDate) === selectedDate;
  });
}

function updateCalendarQuickStats(events = state.localEvents) {
  const nextEvents = (Array.isArray(events) ? events : [])
    .filter(event => {
      if (!event || typeof event.start !== 'string' || !event.start) {
        return false;
      }
      const startTime = Date.parse(event.start);
      return !Number.isNaN(startTime) && startTime >= Date.now();
    })
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

  if (calendarQuickUpcoming) {
    calendarQuickUpcoming.textContent = String(nextEvents.length);
  }
  if (calendarQuickUpcomingMeta) {
    if (!nextEvents.length) {
      calendarQuickUpcomingMeta.textContent = 'No future events yet.';
    } else {
      const nextEvent = nextEvents[0];
      const nextTime = formatDateTime(nextEvent.start, nextEvent.timeZone);
      calendarQuickUpcomingMeta.textContent = `${nextEvent.title || 'Untitled event'} • ${nextTime}`;
    }
  }

  const connectedProviders = Object.keys(PROVIDERS).filter(provider => state.connections.has(provider));
  if (calendarQuickConnected) {
    calendarQuickConnected.textContent = String(connectedProviders.length);
  }
  if (calendarQuickConnectedMeta) {
    if (!connectedProviders.length) {
      calendarQuickConnectedMeta.textContent = 'Local-only workflow active.';
    } else {
      const labels = connectedProviders.map(provider => PROVIDERS[provider]?.label || provider);
      calendarQuickConnectedMeta.textContent = `${labels.join(' + ')} connected.`;
    }
  }

  const { selectedDate } = calendarState;
  if (!calendarQuickSelected || !calendarQuickSelectedMeta) {
    return;
  }
  if (!selectedDate) {
    calendarQuickSelected.textContent = 'None';
    calendarQuickSelectedMeta.textContent = 'Pick a day to review its schedule.';
    return;
  }

  const selectedDay = new Date(`${selectedDate}T00:00:00`);
  const isValidSelectedDay = !Number.isNaN(selectedDay.getTime());
  const isToday = selectedDate === toDateKey(new Date());
  const selectedEvents = getEventsForSelectedDate(events);

  calendarQuickSelected.textContent = isToday
    ? 'Today'
    : isValidSelectedDay
      ? calendarShortDateFormatter.format(selectedDay)
      : 'Selected';

  if (!isValidSelectedDay) {
    calendarQuickSelectedMeta.textContent = 'Pick a day to review its schedule.';
    return;
  }

  const count = selectedEvents.length;
  if (!count) {
    calendarQuickSelectedMeta.textContent = `${calendarFullDateFormatter.format(selectedDay)} has no events yet.`;
    return;
  }

  calendarQuickSelectedMeta.textContent =
    count === 1
      ? `1 event scheduled on ${calendarFullDateFormatter.format(selectedDay)}.`
      : `${count} events scheduled on ${calendarFullDateFormatter.format(selectedDay)}.`;
}

function renderEvents(events = state.localEvents) {
  renderCalendar(events);
  if (!eventList || !eventTemplate) return;
  eventList.innerHTML = '';
  const normalized = events.map(normalizeEvent).filter(Boolean);
  if (!normalized.length) {
    if (emptyState) {
      emptyState.hidden = false;
    }
    return;
  }
  if (emptyState) {
    emptyState.hidden = true;
  }
  normalized.forEach(entry => {
    const fragment = eventTemplate.content.cloneNode(true);
    fragment.querySelector('[data-field="title"]').textContent = entry.title;
    fragment.querySelector('[data-field="provider"]').textContent = entry.providerLabel;
    fragment.querySelector('[data-field="start"]').textContent = entry.start;
    fragment.querySelector('[data-field="end"]').textContent = entry.end;
    fragment.querySelector('[data-field="description"]').textContent = entry.description;
    const reminderText = fragment.querySelector('[data-field="reminder"]');
    const reminderBlock = fragment.querySelector('[data-reminder-block]');
    if (reminderText) {
      reminderText.textContent = entry.reminderLabel;
    }
    if (reminderBlock) {
      reminderBlock.hidden = !entry.reminderEnabled;
    }
    const link = fragment.querySelector('[data-field="link"]');
    if (link) {
      if (entry.link) {
        link.href = entry.link;
        link.hidden = false;
      } else {
        link.hidden = true;
      }
    }
    const editButton = fragment.querySelector('[data-action="edit-event"]');
    if (editButton) {
      if (entry.provider === 'local' && canEditCalendar()) {
        editButton.dataset.eventId = entry.id;
        editButton.hidden = false;
      } else {
        editButton.hidden = true;
      }
    }
    const deleteButton = fragment.querySelector('[data-action="delete-event"]');
    if (deleteButton) {
      deleteButton.dataset.eventId = entry.id;
      deleteButton.hidden = !canEditCalendar();
    }
    const reminderButton = fragment.querySelector('[data-action="send-reminder"]');
    if (reminderButton) {
      reminderButton.dataset.eventId = entry.id;
      reminderButton.hidden = !entry.reminderEnabled || isSharedCalendar();
    }
    eventList.appendChild(fragment);
  });
}

function normalizeEvent(entry) {
  if (!entry) return null;
  const provider = typeof entry.provider === 'string' ? entry.provider : 'local';
  const baseLabel = PROVIDER_LABELS[provider] || PROVIDER_LABELS.local;
  const syncedProviders = Array.isArray(entry.metadata?.syncedProviders)
    ? entry.metadata.syncedProviders
    : [];
  const reminder = normalizeReminderMetadata(entry.metadata?.reminder);
  let providerLabel = baseLabel;
  if (provider === 'local' && syncedProviders.length) {
    const syncedLabels = syncedProviders
      .map(key => PROVIDER_LABELS[key] || key)
      .join(', ');
    providerLabel = `${baseLabel} • Synced to ${syncedLabels}`;
  } else if (provider !== 'local') {
    providerLabel = `${baseLabel} • Imported`;
  }
  const recurrence = normalizeRecurrenceMetadata(entry.metadata?.recurrence);
  if (recurrence?.frequency === 'weekly') {
    providerLabel = `${providerLabel} • Weekly`;
  }
  const title = entry.title || 'Untitled event';
  const description = entry.description || '';
  const start = withTimeZoneLabel(formatDateTime(entry.start, entry.timeZone), entry.timeZone);
  const end = withTimeZoneLabel(formatDateTime(entry.end, entry.timeZone), entry.timeZone);
  const reminderLabel = formatReminderLabel(reminder, entry);
  const reminderEnabled = Boolean(reminder.sendAt && reminder.recipients?.length);
  return {
    id: entry.id,
    provider,
    providerLabel,
    title,
    description,
    start,
    end,
    link: entry.link || '',
    reminderLabel,
    reminderEnabled
  };
}

function formatDateTime(value, timeZone) {
  if (!value) return '—';
  try {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return '—';
    }
    const formatter = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone
    });
    return formatter.format(date);
  } catch (err) {
    console.warn('Unable to format date', value, err);
    return '—';
  }
}

function formatReminderLabel(reminder, event) {
  if (!reminder || !reminder.sendAt) {
    return 'No reminder scheduled';
  }
  const sendDate = new Date(reminder.sendAt);
  if (Number.isNaN(sendDate.getTime())) {
    return 'No reminder scheduled';
  }
  const dateLabel = calendarFullDateFormatter.format(sendDate);
  const timeLabel = formatCalendarTime(reminder.sendAt, event?.timeZone || DEFAULT_TIME_ZONE || 'UTC');
  const recipients = Array.isArray(reminder.recipients) ? reminder.recipients.join(', ') : '';
  const recipientLabel = recipients ? ` • ${recipients}` : '';
  const extras = [];
  if (reminder.message) {
    extras.push('custom note');
  }
  if (reminder.link) {
    extras.push('link');
  }
  const extrasLabel = extras.length ? ` • ${extras.join(' and ')} included` : '';
  return `${dateLabel} at ${timeLabel}${recipientLabel}${extrasLabel}`;
}

async function callProvider(provider, payload) {
  const config = PROVIDERS[provider];
  if (!config) throw new Error('Unknown provider');
  const response = await fetch(config.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data?.error || data?.message || 'Request failed';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

function isProviderAuthorizationError(error) {
  const status = Number(error?.status) || 0;
  // A 401 means the access token is no longer usable. A 403 can also mean
  // quota, scope, policy, or resource permission problems, so keep the saved
  // refresh token instead of forcing the user through OAuth again.
  return status === 401;
}

function getSelectedProvider() {
  if (!syncForm) return 'google';
  const formData = new FormData(syncForm);
  return formData.get('provider') || 'google';
}

function getConnectionOrWarn(provider) {
  const connection = state.connections.get(provider);
  if (!connection) {
    showLog(`${PROVIDERS[provider].label} is not connected yet. Save a token first.`, 'error');
    return null;
  }
  return connection;
}


async function getFreshConnectionOrWarn(provider, options = {}) {
  const { silent = false } = options;
  let connection = state.connections.get(provider);
  if (!connection) {
    if (!silent) showLog(`${PROVIDERS[provider].label} is not connected yet. Use the account connection button first.`, 'error');
    return null;
  }
  if (connection.source !== 'oauth') return connection;
  const runtime = window.PortalOAuth;
  if (!runtime || typeof runtime.ensureFreshConnection !== 'function') return connection;
  try {
    const refreshed = await runtime.ensureFreshConnection(getOauthProviderName(provider));
    if (refreshed?.accessToken) {
      hydrateState();
      connection = state.connections.get(provider) || connection;
    }
  } catch (err) {
    const expired = Number(connection.expiresAt) > 0 && Number(connection.expiresAt) <= Date.now();
    if (!silent) showLog(err.message || `Unable to refresh ${PROVIDERS[provider].label}.`, 'error');
    if (expired) return null;
  }
  return connection;
}

function toISOStringIfPossible(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function toLocalDateTimeInputValue(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return '';
  }
  const pad = value => String(value).padStart(2, '0');
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

function readCreateEventPrefillFromQuery() {
  if (typeof window === 'undefined' || !window.location || !window.location.search) {
    return null;
  }

  const params = new URLSearchParams(window.location.search);
  if (
    !params.has('prefill') &&
    !params.has('title') &&
    !params.has('start') &&
    !params.has('description')
  ) {
    return null;
  }

  const prefill = {
    title: params.get('title')?.trim() || '',
    start: params.get('start')?.trim() || '',
    end: params.get('end')?.trim() || '',
    timeZone: params.get('timeZone')?.trim() || DEFAULT_TIME_ZONE || 'UTC',
    description: params.get('description')?.trim() || '',
    reminderRecipients: params.get('reminderRecipients')?.trim() || '',
    reminderMessage: params.get('reminderMessage')?.trim() || '',
    reminderLink: params.get('reminderLink')?.trim() || '',
    source: params.get('source')?.trim() || '',
  };

  if (!prefill.title && !prefill.start && !prefill.description) {
    return null;
  }

  return prefill;
}

function computeDefaultEventTimes(dateString) {
  const now = new Date();
  const todayKey = toDateKey(now);
  const targetKey = typeof dateString === 'string' && dateString ? dateString : todayKey;

  const buildTargetDate = (key, hours, minutes) => {
    const base = new Date(`${key}T00:00:00`);
    if (Number.isNaN(base.getTime())) {
      return null;
    }
    base.setHours(hours, minutes, 0, 0);
    return base;
  };

  let start;

  if (targetKey === todayKey) {
    start = new Date(now);
    start.setMinutes(start.getMinutes() + DEFAULT_EVENT_START_OFFSET_MINUTES);
    if (Number.isNaN(start.getTime()) || toDateKey(start) !== targetKey) {
      start = buildTargetDate(targetKey, 9, 0) || new Date(now);
    }
  } else {
    start = buildTargetDate(targetKey, 9, 0) || new Date(now);
  }

  if (Number.isNaN(start.getTime())) {
    start = new Date(now);
  }

  start.setSeconds(0, 0);

  const end = new Date(start);
  end.setMinutes(end.getMinutes() + DEFAULT_EVENT_DURATION_MINUTES);

  return { start, end };
}

function addDaysToIso(isoString, days) {
  if (!isoString) return null;
  const base = new Date(isoString);
  if (Number.isNaN(base.getTime())) {
    return null;
  }
  const shifted = new Date(base);
  shifted.setDate(shifted.getDate() + Number(days || 0));
  return Number.isNaN(shifted.getTime()) ? null : shifted.toISOString();
}

function resolveDefaultRecipientAddresses() {
  try {
    const candidates = [
      localStorage.getItem('email'),
      localStorage.getItem('userEmail'),
      localStorage.getItem('contactEmail')
    ];
    return normalizeRecipientList(candidates.filter(Boolean));
  } catch (err) {
    console.warn('Unable to read default reminder recipients', err);
    return [];
  }
}

function computeReminderSendAt(startIso, timeOfDay, dayOffset = DEFAULT_REMINDER_DAY_OFFSET) {
  if (!startIso) return null;
  const start = new Date(startIso);
  if (Number.isNaN(start.getTime())) return null;
  const [hours = '0', minutes = '0'] = (timeOfDay || '').split(':');
  const target = new Date(start);
  target.setDate(target.getDate() + Number(dayOffset || 0));
  target.setHours(Number(hours), Number(minutes), 0, 0);
  if (Number.isNaN(target.getTime())) {
    return null;
  }
  return target;
}

function buildReminderMetadata(eventStart, options = {}, previous = {}) {
  const merged = normalizeReminderMetadata({
    ...previous,
    timeOfDay: options.timeOfDay || previous.timeOfDay || DEFAULT_REMINDER_TIME,
    dayOffset:
      typeof options.dayOffset === 'number'
        ? options.dayOffset
        : typeof previous.dayOffset === 'number'
          ? previous.dayOffset
          : DEFAULT_REMINDER_DAY_OFFSET,
    recipients: normalizeRecipientList(options.recipients?.length ? options.recipients : previous.recipients),
    message: typeof options.message === 'string' ? options.message : previous.message,
    link: typeof options.link === 'string' ? options.link : previous.link
  });

  const sendAt = computeReminderSendAt(
    eventStart,
    merged.timeOfDay || DEFAULT_REMINDER_TIME,
    typeof merged.dayOffset === 'number' ? merged.dayOffset : DEFAULT_REMINDER_DAY_OFFSET
  );

  if (sendAt) {
    merged.sendAt = sendAt.toISOString();
  } else {
    delete merged.sendAt;
  }

  return Object.keys(merged).length ? merged : undefined;
}

function generateLocalId(prefix = 'local') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function remoteEventTitle(provider, raw) {
  if (!raw || typeof raw !== 'object') return 'Busy';
  const primary = provider === 'google' ? raw.summary : raw.subject;
  if (typeof primary === 'string' && primary.trim()) return primary.trim();

  const fallbackCandidates = provider === 'google'
    ? [raw.location, raw.organizer?.displayName, raw.creator?.displayName]
    : [raw.location?.displayName, raw.organizer?.emailAddress?.name];
  const fallback = fallbackCandidates.find(value => typeof value === 'string' && value.trim());
  if (fallback) return fallback.trim();

  if (provider === 'google') {
    if (raw.eventType === 'workingLocation') return 'Working location';
    if (raw.eventType === 'outOfOffice') return 'Out of office';
    if (raw.eventType === 'focusTime') return 'Focus time';
  }
  return 'Busy';
}

function mapRemoteEvent(provider, raw) {
  if (!raw) return null;
  if (provider === 'google') {
    const start = raw.start?.dateTime || raw.start?.date;
    const end = raw.end?.dateTime || raw.end?.date;
    const timeZone = raw.start?.timeZone || raw.end?.timeZone || '';
    return {
      id: `remote:${provider}:${raw.id || `${start || ''}:${end || ''}`}`,
      provider,
      title: remoteEventTitle(provider, raw),
      description: raw.description || '',
      start: toISOStringIfPossible(start),
      end: toISOStringIfPossible(end),
      timeZone,
      link: raw.htmlLink || '',
      metadata: {
        remoteId: raw.id || null,
        remoteEventType: raw.eventType || '',
        remoteTitleMissing: !(typeof raw.summary === 'string' && raw.summary.trim())
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  }
  if (provider === 'outlook') {
    const start = raw.start?.dateTime;
    const end = raw.end?.dateTime;
    const timeZone = raw.start?.timeZone || raw.end?.timeZone || '';
    return {
      id: `remote:${provider}:${raw.id || `${start || ''}:${end || ''}`}`,
      provider,
      title: remoteEventTitle(provider, raw),
      description: raw.bodyPreview || '',
      start: toISOStringIfPossible(start),
      end: toISOStringIfPossible(end),
      timeZone,
      link: raw.webLink || '',
      metadata: {
        remoteId: raw.id || null,
        remoteTitleMissing: !(typeof raw.subject === 'string' && raw.subject.trim())
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  }
  return null;
}

function importRemoteEvents(provider, events = []) {
  if (!Array.isArray(events) || !events.length) {
    return { added: 0, updated: 0, total: 0 };
  }
  const list = [...state.localEvents];
  let added = 0;
  let updated = 0;
  events.forEach(raw => {
    const mapped = mapRemoteEvent(provider, raw);
    if (!mapped) {
      return;
    }
    const index = list.findIndex(item => item.id === mapped.id);
    if (index === -1) {
      list.push(mapped);
      added += 1;
    } else {
      list[index] = {
        ...list[index],
        ...mapped,
        updatedAt: new Date().toISOString()
      };
      updated += 1;
    }
  });
  if (added || updated) {
    writeLocalEvents(list);
  } else {
    renderEvents();
  }
  return { added, updated, total: added + updated };
}


async function importUpcomingScheduleFromProvider(provider, anchorDate = new Date()) {
  if (!PROVIDERS[provider]) return { added: 0, updated: 0, total: 0 };
  const connection = await getFreshConnectionOrWarn(provider, { silent: true });
  if (!connection) throw new Error(`${PROVIDERS[provider].label} is not ready to sync.`);
  const monthStart = startOfMonth(anchorDate instanceof Date ? anchorDate : new Date());
  const windowEnd = new Date(monthStart);
  windowEnd.setMonth(windowEnd.getMonth() + 3);
  const payload = {
    action: 'listEvents',
    accessToken: connection.accessToken,
    timeMin: monthStart.toISOString(),
    timeMax: windowEnd.toISOString(),
    maxResults: 100,
  };
  if (provider === 'google') payload.calendarId = connection.calendarId || PROVIDERS.google.defaults.calendarId;
  if (provider === 'outlook' && connection.mailbox) payload.mailbox = connection.mailbox;
  try {
    const data = await callProvider(provider, payload);
    return importRemoteEvents(provider, data.events || []);
  } catch (err) {
    if (isProviderAuthorizationError(err)) {
      const label = PROVIDERS[provider].label;
      invalidateProviderConnection(
        provider,
        `${label} needs to be reconnected before calendar events can sync.`
      );
    }
    throw err;
  }
}

let providerRefreshInFlight = null;

function refreshConnectedProviderCalendars() {
  if (isSharedCalendar()) return Promise.resolve();
  if (providerRefreshInFlight) return providerRefreshInFlight;

  const status = document.querySelector('[data-schedule-refresh-status]');
  const button = document.querySelector('[data-action="refresh-connected-schedule"]');
  const providers = Array.from(state.connections.keys()).filter(provider => PROVIDERS[provider]);
  if (!providers.length) {
    if (status) status.textContent = 'No calendar connection on this browser. Connect a provider to refresh; blank dates are not confirmed availability.';
    return Promise.resolve();
  }
  if (status) status.textContent = 'Refreshing connected calendars…';
  if (button) button.disabled = true;
  providerRefreshInFlight = Promise.allSettled(
    providers.map(provider => importUpcomingScheduleFromProvider(provider))
  ).then(results => {
    const successes = results.filter(result => result.status === 'fulfilled');
    const imported = successes.reduce((total, result) => total + (result.value?.total || 0), 0);
    const failed = providers.filter((_, index) => results[index].status !== 'fulfilled')
      .map(provider => PROVIDERS[provider].label);
    const time = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const detail = failed.length
      ? `Refresh incomplete at ${time}: ${failed.join(', ')} could not sync. Cached events may be stale.`
      : `Refreshed at ${time}: ${imported} event${imported === 1 ? '' : 's'} loaded or checked. Blank dates are not confirmed availability.`;
    if (status) status.textContent = detail;
    showLog(detail, failed.length ? 'error' : 'success');
  }).finally(() => {
    providerRefreshInFlight = null;
    if (button) button.disabled = false;
  });
  return providerRefreshInFlight;
}

async function refreshUntitledImportedEvents() {
  if (isSharedCalendar()) return;
  const providers = Array.from(new Set(
    state.localEvents
      .filter(event => (event.provider === 'google' || event.provider === 'outlook') && /^untitled event$/i.test(String(event.title || '').trim()))
      .map(event => event.provider)
  ));
  for (const provider of providers) {
    if (!state.connections.has(provider)) continue;
    const before = state.localEvents.filter(event => event.provider === provider && /^untitled event$/i.test(String(event.title || '').trim())).length;
    try {
      await importUpcomingScheduleFromProvider(provider);
      const after = state.localEvents.filter(event => event.provider === provider && /^untitled event$/i.test(String(event.title || '').trim())).length;
      if (after < before) {
        showLog(`Restored ${before - after} event title${before - after === 1 ? '' : 's'} from ${PROVIDERS[provider].label}.`, 'success');
      }
    } catch (err) {
      console.warn(`Unable to refresh untitled ${provider} events`, err);
    }
  }
}

async function handleFetchEvents() {
  if (!syncForm) return;
  const provider = getSelectedProvider();
  const connection = await getFreshConnectionOrWarn(provider);
  if (!connection) {
    return;
  }
  const params = new FormData(syncForm);
  const payload = {
    action: 'listEvents',
    accessToken: connection.accessToken
  };
  if (provider === 'google') {
    payload.calendarId = connection.calendarId || PROVIDERS.google.defaults.calendarId;
  }
  if (provider === 'outlook' && connection.mailbox) {
    payload.mailbox = connection.mailbox;
  }
  const timeMin = params.get('timeMin');
  const timeMax = params.get('timeMax');
  const maxResults = params.get('maxResults');
  if (timeMin) payload.timeMin = new Date(timeMin).toISOString();
  if (timeMax) payload.timeMax = new Date(timeMax).toISOString();
  if (maxResults) payload.maxResults = Number(maxResults);
  try {
    showLog(`Importing events from ${PROVIDERS[provider].label}…`);
    const data = await callProvider(provider, payload);
    const imported = importRemoteEvents(provider, data.events || []);
    if (!imported.total) {
      showLog(`No new events from ${PROVIDERS[provider].label}.`, 'info');
      return;
    }
    const summary = [];
    if (imported.added) summary.push(`${imported.added} new`);
    if (imported.updated) summary.push(`${imported.updated} updated`);
    const detail = summary.join(' and ');
    showLog(`Imported ${detail} event${imported.total === 1 ? '' : 's'} from ${PROVIDERS[provider].label}.`, 'success');
  } catch (err) {
    showLog(err.message || 'Unable to import events.', 'error');
  }
}

async function triggerReminderEmail(eventId, options = {}) {
  const { silent = false } = options;
  const event = state.localEvents.find(entry => entry.id === eventId);
  if (!event) {
    if (!silent) {
      showLog('This event is no longer available for reminders.', 'error');
    }
    return;
  }
  const reminder = normalizeReminderMetadata(event.metadata?.reminder);
  if (!reminder.sendAt || !reminder.recipients?.length) {
    if (!silent) {
      showLog('Add a reminder time and at least one recipient before sending.', 'error');
    }
    return;
  }
  try {
    await sendReminderEmail(event, reminder);
    const sendAtTimestamp = Date.parse(reminder.sendAt) || Date.now();
    const lastSentValue = new Date(Math.max(sendAtTimestamp, Date.now())).toISOString();
    updateLocalEvent(event.id, {
      metadata: {
        ...(event.metadata || {}),
        reminder: {
          ...reminder,
          lastSentAt: lastSentValue
        }
      }
    });
    scheduleReminders(state.localEvents);
    if (!silent) {
      showLog('Reminder email sent.', 'success');
    }
  } catch (err) {
    if (!silent) {
      showLog(err.message || 'Unable to send reminder email.', 'error');
    }
  }
}

async function sendReminderEmail(event, reminder) {
  const payload = {
    recipients: reminder.recipients,
    event: {
      title: event.title,
      description: event.description,
      start: event.start,
      end: event.end,
      timeZone: event.timeZone,
      link: event.link,
      reminderSendAt: reminder.sendAt,
      reminderMessage: reminder.message,
      reminderLink: reminder.link
    }
  };

  const response = await fetch('/api/calendar/reminder-email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data?.error || data?.message || 'Unable to send reminder email.';
    throw new Error(message);
  }
  return data;
}

function scheduleReminders(events = state.localEvents) {
  if (typeof window === 'undefined') {
    return;
  }
  reminderTimers.forEach(timer => clearTimeout(timer));
  reminderTimers.clear();

  const now = Date.now();

  events.forEach(event => {
    const reminder = normalizeReminderMetadata(event.metadata?.reminder);
    if (!reminder.sendAt || !reminder.recipients?.length) {
      return;
    }
    const sendAt = Date.parse(reminder.sendAt);
    if (Number.isNaN(sendAt)) {
      return;
    }
    if (reminder.lastSentAt && Date.parse(reminder.lastSentAt) >= sendAt) {
      return;
    }
    const delay = sendAt - now;
    if (delay <= 0) {
      triggerReminderEmail(event.id, { silent: true });
      return;
    }
    const timeout = window.setTimeout(() => triggerReminderEmail(event.id, { silent: true }), delay);
    reminderTimers.set(event.id, timeout);
  });
}

function updateLocalEvent(eventId, patch, options = {}) {
  if (!canEditCalendar() && !options.skipGunSync) {
    showLog('This shared calendar is view only.', 'info');
    return;
  }
  const list = state.localEvents.map(entry => {
    if (entry.id !== eventId) {
      return entry;
    }
    const mergedMetadata = {
      ...(entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}),
      ...(patch.metadata || {})
    };
    return {
      ...entry,
      ...patch,
      metadata: mergedMetadata,
      updatedAt: new Date().toISOString()
    };
  });
  writeLocalEvents(list, options);
}

function confirmAndDeleteEvent(id) {
  if (!id || !canEditCalendar()) return;
  const target = state.localEvents.find(event => event.id === id);
  if (!target) return;
  const title = typeof target.title === 'string' && target.title.trim() ? target.title.trim() : 'this event';
  if (!window.confirm(`Delete “${title}”? This can’t be undone.`)) return;
  deleteLocalEvent(id);
}

function deleteLocalEvent(id, options = {}) {
  if (!id) return;
  if (!canEditCalendar() && !options.skipGunSync) {
    showLog('This shared calendar is view only.', 'info');
    return;
  }
  const remaining = state.localEvents.filter(event => event.id !== id);
  if (remaining.length === state.localEvents.length) {
    return;
  }
  writeLocalEvents(remaining, options);
  if (!options.silent) {
    showLog('Event removed from your local calendar.', 'info');
  }
}

function openEventEditor(eventId) {
  if (!createEventForm || !eventId) return;
  if (!canEditCalendar()) {
    showLog('This shared calendar is view only.', 'info');
    return;
  }
  const target = state.localEvents.find(event => event.id === eventId);
  if (!target) {
    showLog('This event could not be found. It may have been removed from another session.', 'error');
    return;
  }
  if (target.provider !== 'local') {
    showLog('Editing is limited to local events. Update imported events in their original calendar.', 'error');
    return;
  }

  setCreateEventMode('edit');

  if (target.start) {
    const startDate = new Date(target.start);
    if (!Number.isNaN(startDate.getTime())) {
      calendarState.viewDate = startOfMonth(startDate);
      calendarState.selectedDate = toDateKey(startDate);
      renderCalendar();
    }
  }

  createEventForm.reset();

  const idField = createEventForm.elements.namedItem('eventId');
  if (idField instanceof HTMLInputElement) {
    idField.value = target.id;
  }
  const titleField = createEventForm.elements.namedItem('title');
  if (titleField instanceof HTMLInputElement) {
    titleField.value = target.title || '';
  }
  const startField = createEventForm.elements.namedItem('start');
  if (startField instanceof HTMLInputElement) {
    const startDate = target.start ? new Date(target.start) : null;
    startField.value = startDate && !Number.isNaN(startDate.getTime())
      ? toLocalDateTimeInputValue(startDate)
      : '';
  }
  const endField = createEventForm.elements.namedItem('end');
  if (endField instanceof HTMLInputElement) {
    const endDate = target.end ? new Date(target.end) : null;
    endField.value = endDate && !Number.isNaN(endDate.getTime())
      ? toLocalDateTimeInputValue(endDate)
      : '';
  }
  const timeZoneField = createEventForm.elements.namedItem('timeZone');
  if (timeZoneField instanceof HTMLInputElement) {
    timeZoneField.value = target.timeZone || DEFAULT_TIME_ZONE || 'UTC';
  }
  const descriptionField = createEventForm.elements.namedItem('description');
  if (descriptionField instanceof HTMLTextAreaElement) {
    descriptionField.value = target.description || '';
  }

  const reminderTimeField = createEventForm.elements.namedItem('reminderTime');
  if (reminderTimeField instanceof HTMLInputElement) {
    const timeOfDay = target.metadata?.reminder?.timeOfDay || DEFAULT_REMINDER_TIME;
    reminderTimeField.value = timeOfDay;
  }
  const reminderDayField = createEventForm.elements.namedItem('reminderDayOffset');
  if (reminderDayField instanceof HTMLSelectElement || reminderDayField instanceof HTMLInputElement) {
    const dayOffset =
      typeof target.metadata?.reminder?.dayOffset === 'number'
        ? target.metadata.reminder.dayOffset
        : DEFAULT_REMINDER_DAY_OFFSET;
    reminderDayField.value = String(dayOffset);
  }
  const reminderRecipientsField = createEventForm.elements.namedItem('reminderRecipients');
  if (reminderRecipientsField instanceof HTMLInputElement) {
    reminderRecipientsField.value = Array.isArray(target.metadata?.reminder?.recipients)
      ? target.metadata.reminder.recipients.join(', ')
      : '';
  }

  const reminderMessageField = createEventForm.elements.namedItem('reminderMessage');
  if (reminderMessageField instanceof HTMLTextAreaElement) {
    reminderMessageField.value = target.metadata?.reminder?.message || '';
  }

  const reminderLinkField = createEventForm.elements.namedItem('reminderLink');
  if (reminderLinkField instanceof HTMLInputElement) {
    reminderLinkField.value = target.metadata?.reminder?.link || '';
  }

  const recurrence = normalizeRecurrenceMetadata(target.metadata?.recurrence);
  const repeatWeeklyField = createEventForm.elements.namedItem('repeatWeekly');
  if (repeatWeeklyField instanceof HTMLInputElement) {
    repeatWeeklyField.checked = recurrence?.frequency === 'weekly';
  }
  const repeatWeeksField = createEventForm.elements.namedItem('repeatWeeks');
  if (repeatWeeksField instanceof HTMLInputElement) {
    repeatWeeksField.value = recurrence?.count ? String(recurrence.count) : '';
  }

  const syncCheckboxes = createEventForm.querySelectorAll('input[name="syncProviders"]');
  const syncedProviders = Array.isArray(target.metadata?.syncedProviders)
    ? target.metadata.syncedProviders
    : [];
  syncCheckboxes.forEach(input => {
    if (!(input instanceof HTMLInputElement)) {
      return;
    }
    input.checked = syncedProviders.includes(input.value);
  });

  resetCreateEventFormDirty();
  setCreateEventExpanded(true);
  showLog('Editing event. Update the fields and save when ready.');
}

function handleEventListClick(event) {
  const editButton = event.target.closest('button[data-action="edit-event"]');
  if (editButton) {
    const { eventId } = editButton.dataset;
    if (eventId) {
      openEventEditor(eventId);
    }
    return;
  }

  const reminderButton = event.target.closest('button[data-action="send-reminder"]');
  if (reminderButton) {
    const { eventId } = reminderButton.dataset;
    if (eventId) {
      triggerReminderEmail(eventId);
    }
    return;
  }

  const deleteButton = event.target.closest('button[data-action="delete-event"]');
  if (!deleteButton) return;
  const { eventId } = deleteButton.dataset;
  if (eventId) {
    confirmAndDeleteEvent(eventId);
  }
}

function handleCalendarDetailsClick(event) {
  const editButton = event.target.closest('button[data-action="edit-event"]');
  if (editButton) {
    const { eventId } = editButton.dataset;
    if (eventId) openEventEditor(eventId);
    return;
  }

  const deleteButton = event.target.closest('button[data-action="delete-event"]');
  if (!deleteButton) return;
  const { eventId } = deleteButton.dataset;
  if (eventId) confirmAndDeleteEvent(eventId);
}

async function handleCreateEvent(event) {
  event.preventDefault();
  if (!createEventForm) return;
  if (!canEditCalendar()) {
    showLog('This shared calendar is view only.', 'info');
    return;
  }
  const formData = new FormData(createEventForm);
  const eventIdValue = formData.get('eventId');
  const requestedId = typeof eventIdValue === 'string' ? eventIdValue.trim() : '';
  const isEditing = createEventForm.dataset.mode === 'edit' && requestedId;
  const title = formData.get('title')?.toString().trim();
  const startValue = formData.get('start')?.toString();
  const endValue = formData.get('end')?.toString();
  const timeZone = formData.get('timeZone')?.toString().trim() || DEFAULT_TIME_ZONE || 'UTC';
  const description = formData.get('description')?.toString().trim() || '';
  const reminderTime = formData.get('reminderTime')?.toString() || DEFAULT_REMINDER_TIME;
  const reminderDayOffsetRaw = Number.parseInt(formData.get('reminderDayOffset'), 10);
  const reminderDayOffset = Number.isFinite(reminderDayOffsetRaw)
    ? reminderDayOffsetRaw
    : DEFAULT_REMINDER_DAY_OFFSET;
  const requestedRecipients = formData.get('reminderRecipients')?.toString() || '';
  const reminderMessage = formData.get('reminderMessage')?.toString().trim() || '';
  const reminderLink = formData.get('reminderLink')?.toString().trim() || '';
  const sendReminderAfterSave = formData.get('sendReminderAfterSave') === 'on';
  const repeatWeekly = formData.get('repeatWeekly') === 'on';
  const repeatWeeksValue = clampRepeatWeeks(Number.parseInt(formData.get('repeatWeeks'), 10));
  const repeatWeeks = repeatWeekly
    ? repeatWeeksValue ?? DEFAULT_REPEAT_GENERATION_WEEKS
    : 1;
  const reminderRecipients = normalizeRecipientList(requestedRecipients);
  const defaultRecipients = resolveDefaultRecipientAddresses();
  const reminderOptions = {
    timeOfDay: reminderTime,
    dayOffset: reminderDayOffset,
    recipients: reminderRecipients.length ? reminderRecipients : defaultRecipients,
    message: reminderMessage,
    link: reminderLink
  };

  if (!title || !startValue || !endValue) {
    showLog('Please provide a title, start, and end time.', 'error');
    return;
  }

  const start = toISOStringIfPossible(startValue);
  const end = toISOStringIfPossible(endValue);
  if (!start || !end) {
    showLog('Please provide valid start and end times.', 'error');
    return;
  }

  if (new Date(start).getTime() > new Date(end).getTime()) {
    showLog('End time must be after the start time.', 'error');
    return;
  }

  const storedEvents = [];
  const messages = [];
  let messageType = 'success';

  if (isEditing) {
    const existing = state.localEvents.find(item => item.id === requestedId);
    if (!existing) {
      showLog('This event is no longer available. It may have been removed in another session.', 'error');
      setCreateEventExpanded(false, { focusToggle: true });
      return;
    }
    const existingRecurrence = normalizeRecurrenceMetadata(existing.metadata?.recurrence);
    const reminder = buildReminderMetadata(start, reminderOptions, existing.metadata?.reminder);
    const recurrenceSeriesId = repeatWeekly && repeatWeeks > 1
      ? existingRecurrence?.seriesId || generateLocalId('series')
      : null;
    const recurrenceCount = repeatWeeksValue;
    if (repeatWeekly && repeatWeeks > 0) {
      const now = new Date().toISOString();
      const baseMetadata = {
        ...(existing.metadata || {}),
        reminder,
        recurrence: recurrenceSeriesId
          ? {
            frequency: 'weekly',
            ...(Number.isFinite(recurrenceCount) ? { count: recurrenceCount } : {}),
            seriesId: recurrenceSeriesId,
            sequence: 1
          }
          : null
      };
      const regenerated = [
        {
          ...existing,
          title,
          description,
          start,
          end,
          timeZone,
          metadata: baseMetadata,
          updatedAt: now
        }
      ];
      for (let index = 1; index < repeatWeeks; index += 1) {
        const startIso = addDaysToIso(start, index * 7);
        const endIso = addDaysToIso(end, index * 7);
        if (!startIso || !endIso) {
          continue;
        }
        regenerated.push({
          ...existing,
          id: generateLocalId('local'),
          start: startIso,
          end: endIso,
          metadata: {
            ...(existing.metadata || {}),
            reminder: buildReminderMetadata(startIso, reminderOptions, existing.metadata?.reminder),
            recurrence: recurrenceSeriesId
              ? {
                frequency: 'weekly',
                ...(Number.isFinite(recurrenceCount) ? { count: recurrenceCount } : {}),
                seriesId: recurrenceSeriesId,
                sequence: index + 1
              }
              : null
          },
          createdAt: existing.createdAt || now,
          updatedAt: now
        });
      }
      const filtered = recurrenceSeriesId
        ? state.localEvents.filter(entry => {
          const recurrence = normalizeRecurrenceMetadata(entry.metadata?.recurrence);
          if (entry.id === existing.id) {
            return false;
          }
          return recurrence?.seriesId !== recurrenceSeriesId;
        })
        : state.localEvents.filter(entry => entry.id !== existing.id);
      writeLocalEvents([...filtered, ...regenerated]);
      storedEvents.push(...regenerated);
      messages.push(`Saved ${regenerated.length} weekly events to your local calendar.`);
    } else {
      updateLocalEvent(requestedId, {
        title,
        description,
        start,
        end,
        timeZone,
        metadata: {
          ...(existing.metadata || {}),
          reminder,
          recurrence: null
        }
      });
      const storedEvent = state.localEvents.find(item => item.id === requestedId) || {
        ...existing,
        title,
        description,
        start,
        end,
        timeZone,
        metadata: {
          ...(existing.metadata || {}),
          reminder,
          recurrence: null
        }
      };
      storedEvents.push(storedEvent);
      messages.push('Event updated in your local calendar.');
    }
  } else {
    const recurrenceSeriesId = repeatWeekly && repeatWeeks > 1 ? generateLocalId('series') : null;
    const now = new Date().toISOString();
    const nextEvents = [];
    const recurrenceCount = repeatWeeksValue;
    for (let index = 0; index < (repeatWeekly ? repeatWeeks : 1); index += 1) {
      const startIso = index === 0 ? start : addDaysToIso(start, index * 7);
      const endIso = index === 0 ? end : addDaysToIso(end, index * 7);
      if (!startIso || !endIso) {
        continue;
      }
      const reminder = buildReminderMetadata(startIso, reminderOptions);
      const metadata = {
        createdFrom: isSharedCalendar() ? 'shared-edit' : 'local',
        reminder
      };
      if (recurrenceSeriesId) {
        metadata.recurrence = {
          frequency: 'weekly',
          ...(Number.isFinite(recurrenceCount) ? { count: recurrenceCount } : {}),
          seriesId: recurrenceSeriesId,
          sequence: index + 1
        };
      }
      nextEvents.push({
        id: generateLocalId('local'),
        provider: 'local',
        title,
        description,
        start: startIso,
        end: endIso,
        timeZone,
        link: '',
        metadata,
        createdAt: now,
        updatedAt: now
      });
    }

    if (!nextEvents.length) {
      showLog('Unable to schedule this event. Please try again.', 'error');
      return;
    }

    writeLocalEvents([...state.localEvents, ...nextEvents]);
    storedEvents.push(...nextEvents);
    if (recurrenceSeriesId) {
      messages.push(`Saved ${nextEvents.length} weekly events to your local calendar.`);
    } else {
      messages.push('Event saved to your local calendar.');
    }
  }

  const syncTargets = Array.from(
    new Set(
      formData
        .getAll('syncProviders')
        .map(value => value?.toString())
        .filter(value => value && PROVIDERS[value])
    )
  );

  if (syncTargets.length && storedEvents.length) {
    for (const eventEntry of storedEvents) {
      const result = await syncEventToProviders(eventEntry, syncTargets);
      if (result.lines.length) {
        messages.push(...result.lines);
      }
      if (result.type === 'error') {
        messageType = 'error';
      }
    }
  }

  const primaryEvent = storedEvents[0];
  if (sendReminderAfterSave && primaryEvent) {
    const reminder = normalizeReminderMetadata(primaryEvent.metadata?.reminder);
    if (!reminder.sendAt || !reminder.recipients?.length) {
      messages.push('Reminder not sent: add a reminder time and at least one recipient.');
      messageType = 'error';
    } else {
      try {
        await triggerReminderEmail(primaryEvent.id, { silent: true });
        messages.push('Reminder email sent immediately.');
      } catch (err) {
        messages.push(err.message || 'Unable to send the reminder email after saving.');
        messageType = 'error';
      }
    }
  }

  showLog(messages.join('\n'), messageType);
  if (messageType !== 'error') {
    setCreateEventExpanded(false, { focusToggle: true });
  }
}

async function syncEventToProviders(localEvent, providers) {
  const lines = [];
  let overallType = 'success';
  const syncedProviders = Array.isArray(localEvent.metadata?.syncedProviders)
    ? [...localEvent.metadata.syncedProviders]
    : [];

  for (const provider of providers) {
    const config = PROVIDERS[provider];
    if (!config) {
      continue;
    }
    const label = config.label;
    const connection = await getFreshConnectionOrWarn(provider, { silent: true });
    if (!connection) {
      lines.push(`${label} is not connected. Open the section above to add a token and try again.`);
      overallType = 'error';
      continue;
    }
    const payload = {
      action: 'createEvent',
      accessToken: connection.accessToken,
      title: localEvent.title,
      description: localEvent.description,
      start: localEvent.start,
      end: localEvent.end,
      timeZone: localEvent.timeZone || DEFAULT_TIME_ZONE || 'UTC'
    };
    if (provider === 'google') {
      payload.calendarId = connection.calendarId || PROVIDERS.google.defaults.calendarId;
    }
    if (provider === 'outlook' && connection.mailbox) {
      payload.mailbox = connection.mailbox;
    }
    try {
      const response = await callProvider(provider, payload);
      lines.push(`Synced to ${label}${response.event?.id ? ` (id: ${response.event.id})` : ''}.`);
      if (!syncedProviders.includes(provider)) {
        syncedProviders.push(provider);
      }
    } catch (err) {
      lines.push(`Failed to sync to ${label}: ${err.message || 'Unknown error.'}`);
      overallType = 'error';
    }
  }

  if (syncedProviders.length !== (localEvent.metadata?.syncedProviders?.length || 0)) {
    updateLocalEvent(localEvent.id, {
      metadata: {
        ...localEvent.metadata,
        syncedProviders
      }
    });
  }

  return {
    lines,
    type: overallType
  };
}

function onConnectionSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const provider = form.dataset.provider;
  const formData = new FormData(form);
  const accessToken = formData.get('accessToken')?.trim();
  if (!accessToken) {
    showLog('Access token is required.', 'error');
    return;
  }
  const record = { accessToken };
  if (provider === 'google') {
    record.calendarId = formData.get('calendarId')?.trim() || PROVIDERS.google.defaults.calendarId;
  }
  if (provider === 'outlook') {
    record.mailbox = formData.get('mailbox')?.trim();
  }
  writeConnection(provider, record);
  showLog(`${PROVIDERS[provider].label} connection stored locally.`, 'success');
}

function handleDisconnect(event) {
  const button = event.currentTarget;
  const provider = button.dataset.provider;
  removeConnection(provider);
  const runtime = window.PortalOAuth;
  if (runtime && typeof runtime.clearConnection === 'function') {
    runtime.clearConnection(getOauthProviderName(provider));
  }
  const form = document.querySelector(`form[data-provider="${provider}"]`);
  if (form) {
    form.reset();
  }
  hydrateForms();
  showLog(`${PROVIDERS[provider].label} tokens removed from this browser.`, 'info');
}

async function refreshOauthButtons() {
  const runtime = window.PortalOAuth;
  const buttons = Array.from(document.querySelectorAll('button[data-action="oauth-connect"][data-provider]'));
  if (!runtime || typeof runtime.fetchProviderConfig !== 'function') {
    buttons.forEach(button => {
      button.disabled = true;
    });
    return;
  }
  await Promise.all(buttons.map(async button => {
    const provider = button.dataset.provider || '';
    const oauthProvider = getOauthProviderName(provider);
    try {
      const config = await runtime.fetchProviderConfig(oauthProvider);
      button.disabled = !config.configured;
      button.title = config.configured
        ? `Connect ${config.label} with OAuth`
        : `${config.label} OAuth is not configured on this deployment yet.`;
    } catch (err) {
      button.disabled = true;
      button.title = err.message || 'OAuth config unavailable.';
    }
  }));
}

function handleOauthConnect(event) {
  const button = event.currentTarget;
  const provider = button.dataset.provider || '';
  const runtime = window.PortalOAuth;
  if (!runtime || typeof runtime.begin !== 'function') {
    showLog('OAuth is not available in this browser.', 'error');
    return;
  }
  runtime.begin(getOauthProviderName(provider), {
    intent: 'calendar-connect',
    scopeKey: 'calendar',
    returnTo: `${window.location.pathname}${window.location.search}`,
    aliasHint: localStorage.getItem('signedIn') === 'true' ? (localStorage.getItem('alias') || '') : '',
    popup: true,
  });
}

function consumePendingOauthResult() {
  const runtime = window.PortalOAuth;
  if (!runtime || typeof runtime.consumePendingResult !== 'function') {
    return false;
  }
  const result = runtime.consumePendingResult();
  if (!result) {
    return false;
  }
  if (!result.ok) {
    showLog(result.error || 'OAuth connection could not be completed.', 'error');
    return true;
  }
  if (typeof runtime.storeConnectionFromResult === 'function') {
    runtime.storeConnectionFromResult(result);
  }
  if (result.intent === 'calendar-connect') {
    hydrateState();
    const provider = result.provider === 'microsoft' ? 'outlook' : 'google';
    const providerName = provider === 'outlook' ? 'Outlook' : 'Google';
    showLog(`${providerName} connected. Importing your upcoming schedule…`, 'success');
    refreshConnectedProviderCalendars().catch(err => showLog(`${providerName} connected, but calendar refresh failed: ${err.message || 'Unknown error.'}`, 'error'));
  }
  return true;
}

function resetCreateEventFormDirty() {
  if (!createEventForm) return;
  createEventForm.dataset.dirty = 'false';
}

function markCreateEventFormDirty() {
  if (!createEventForm) return;
  createEventForm.dataset.dirty = 'true';
}

function setCreateEventMode(mode) {
  if (!createEventForm) return;
  const nextMode = mode === 'edit' ? 'edit' : 'create';
  createEventForm.dataset.mode = nextMode;
  if (createEventSubmitButton) {
    createEventSubmitButton.textContent =
      nextMode === 'edit' ? 'Update event' : 'Save event';
  }
  const isExpanded = createEventContainer ? !createEventContainer.hidden : false;
  updateCreateEventToggleLabel(isExpanded);
}

function resetCreateEventFormState() {
  if (!createEventForm) return;
  createEventForm.reset();
  setCreateEventMode('create');
  hydrateCreateFormDefaults();
}

function prefillCreateEventForm(dateString, options = {}) {
  if (!createEventForm) return;
  if (createEventForm.dataset.mode === 'edit') {
    return;
  }
  const { force = false } = options;
  if (!force && createEventForm.dataset.dirty === 'true') {
    return;
  }
  if (force) {
    createEventForm.dataset.dirty = 'false';
  }
  const { start, end } = computeDefaultEventTimes(dateString);
  const startField = createEventForm.elements.namedItem('start');
  if (startField instanceof HTMLInputElement) {
    startField.value = toLocalDateTimeInputValue(start);
  }
  const endField = createEventForm.elements.namedItem('end');
  if (endField instanceof HTMLInputElement) {
    endField.value = toLocalDateTimeInputValue(end);
  }
  const timeZoneField = createEventForm.elements.namedItem('timeZone');
  if (timeZoneField instanceof HTMLInputElement) {
    timeZoneField.value = timeZoneField.value || DEFAULT_TIME_ZONE || 'UTC';
  }
}

function hydrateCreateFormDefaults() {
  if (!createEventForm) return;
  resetCreateEventFormDirty();
  const reminderTimeField = createEventForm.elements.namedItem('reminderTime');
  if (reminderTimeField instanceof HTMLInputElement && !reminderTimeField.value) {
    reminderTimeField.value = DEFAULT_REMINDER_TIME;
  }
  const reminderDayField = createEventForm.elements.namedItem('reminderDayOffset');
  if (reminderDayField instanceof HTMLSelectElement || reminderDayField instanceof HTMLInputElement) {
    reminderDayField.value = String(DEFAULT_REMINDER_DAY_OFFSET);
  }
  const repeatWeeklyField = createEventForm.elements.namedItem('repeatWeekly');
  if (repeatWeeklyField instanceof HTMLInputElement) {
    repeatWeeklyField.checked = false;
  }
  const repeatWeeksField = createEventForm.elements.namedItem('repeatWeeks');
  if (repeatWeeksField instanceof HTMLInputElement && !repeatWeeksField.value) {
    repeatWeeksField.value = '';
  }
  prefillCreateEventForm(calendarState.selectedDate, { force: true });
}

function applyCreateEventPrefillFromQuery() {
  if (!createEventForm) {
    return false;
  }

  const prefill = readCreateEventPrefillFromQuery();
  if (!prefill) {
    return false;
  }

  const startDate = prefill.start ? new Date(prefill.start) : null;
  const endDate = prefill.end ? new Date(prefill.end) : null;
  if (startDate instanceof Date && !Number.isNaN(startDate.getTime())) {
    calendarState.viewDate = startOfMonth(startDate);
    calendarState.selectedDate = toDateKey(startDate);
    renderCalendar();
  }

  setCreateEventMode('create');
  setCreateEventExpanded(true);
  resetCreateEventFormDirty();

  const titleField = createEventForm.elements.namedItem('title');
  if (titleField instanceof HTMLInputElement) {
    titleField.value = prefill.title || titleField.value;
  }

  const startField = createEventForm.elements.namedItem('start');
  if (startField instanceof HTMLInputElement && startDate instanceof Date && !Number.isNaN(startDate.getTime())) {
    startField.value = toLocalDateTimeInputValue(startDate);
  }

  const endField = createEventForm.elements.namedItem('end');
  if (endField instanceof HTMLInputElement && endDate instanceof Date && !Number.isNaN(endDate.getTime())) {
    endField.value = toLocalDateTimeInputValue(endDate);
  }

  const timeZoneField = createEventForm.elements.namedItem('timeZone');
  if (timeZoneField instanceof HTMLInputElement) {
    timeZoneField.value = prefill.timeZone || timeZoneField.value || DEFAULT_TIME_ZONE || 'UTC';
  }

  const descriptionField = createEventForm.elements.namedItem('description');
  if (descriptionField instanceof HTMLTextAreaElement) {
    descriptionField.value = prefill.description || '';
  }

  const reminderRecipientsField = createEventForm.elements.namedItem('reminderRecipients');
  if (reminderRecipientsField instanceof HTMLInputElement && prefill.reminderRecipients) {
    reminderRecipientsField.value = prefill.reminderRecipients;
  }

  const reminderMessageField = createEventForm.elements.namedItem('reminderMessage');
  if (reminderMessageField instanceof HTMLTextAreaElement && prefill.reminderMessage) {
    reminderMessageField.value = prefill.reminderMessage;
  }

  const reminderLinkField = createEventForm.elements.namedItem('reminderLink');
  if (reminderLinkField instanceof HTMLInputElement && prefill.reminderLink) {
    reminderLinkField.value = prefill.reminderLink;
  }

  resetCreateEventFormDirty();
  showLog(
    prefill.source === 'sales-research'
      ? 'Loaded an interview draft from Sales Research. Save it to put the slot on your calendar.'
      : 'Loaded a prefilled event draft. Review it and save when ready.',
    'info'
  );
  return true;
}

function updateCreateEventToggleLabel(expanded) {
  if (!createEventToggle) return;
  const mode = createEventForm?.dataset.mode === 'edit' ? 'edit' : 'create';
  const openLabel =
    mode === 'edit'
      ? createEventToggle.dataset.labelEditOpen || 'Editing event'
      : createEventToggle.dataset.labelOpen || 'Add event';
  const closeLabel =
    mode === 'edit'
      ? createEventToggle.dataset.labelEditClose || 'Cancel edit'
      : createEventToggle.dataset.labelClose || 'Hide event form';
  createEventToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  createEventToggle.textContent = expanded ? closeLabel : openLabel;
}

function setCreateEventExpanded(expanded, options = {}) {
  if (!createEventContainer || !createEventToggle) return;
  if (!expanded) {
    resetCreateEventFormState();
  }
  createEventContainer.hidden = !expanded;
  updateCreateEventToggleLabel(expanded);
  if (expanded) {
    if (!createEventForm || createEventForm.dataset.mode !== 'edit') {
      prefillCreateEventForm(calendarState.selectedDate);
    }
    if (createEventForm) {
      const firstField = createEventForm.elements.namedItem('title');
      if (firstField instanceof HTMLElement) {
        requestAnimationFrame(() => {
          firstField.focus();
        });
      }
    }
  } else if (options.focusToggle && typeof createEventToggle.focus === 'function') {
    createEventToggle.focus();
  }
}

function toggleCreateEventForm() {
  if (!createEventToggle) return;
  const expanded = createEventToggle.getAttribute('aria-expanded') === 'true';
  setCreateEventExpanded(!expanded, { focusToggle: expanded });
}

function initializeCreateEventToggle() {
  if (createEventContainer) {
    createEventContainer.hidden = true;
  }
  setCreateEventMode('create');
  updateCreateEventToggleLabel(false);
}

function updateCalendarNavigationState() {
  const previousButton = Array.from(calendarNavButtons).find(button => button.dataset.calendarNav === 'prev');
  if (!previousButton) return;
  const today = startOfDay(new Date()).getTime();
  const anchor = calendarState.viewMode === 'week'
    ? startOfDay(calendarState.rollingAnchorDate || new Date()).getTime()
    : startOfDay(calendarState.viewDate || new Date()).getTime();
  previousButton.disabled = anchor <= today;
  previousButton.title = previousButton.disabled ? 'You are already at today.' : '';
}

function changeCalendarPeriod(offset) {
  const today = startOfDay(new Date());
  if (calendarState.viewMode === 'week') {
    const next = new Date(calendarState.rollingAnchorDate || today);
    next.setDate(next.getDate() + offset);
    calendarState.rollingAnchorDate = startOfDay(next < today ? today : next);
  } else {
    const next = new Date(calendarState.viewDate || today);
    next.setDate(next.getDate() + (offset * FORWARD_WEEKS_DAYS));
    calendarState.viewDate = startOfDay(next < today ? today : next);
  }
  renderCalendar();
}

function goToCalendarToday() {
  const now = startOfDay(new Date());
  calendarState.viewDate = now;
  calendarState.rollingAnchorDate = now;
  calendarState.selectedDate = now.toISOString().slice(0, 10);
  renderCalendar();
}

function initializeCalendarView() {
  renderCalendarDayNames();
  setCalendarViewMode(readStoredCalendarViewMode(), { persist: false });
}

function bindEvents() {
  document
    .querySelectorAll('.connection-card__form')
    .forEach(form => form.addEventListener('submit', onConnectionSubmit));

  document
    .querySelectorAll('button[data-action="disconnect"]')
    .forEach(button => button.addEventListener('click', handleDisconnect));

  document
    .querySelectorAll('button[data-action="oauth-connect"][data-provider]')
    .forEach(button => button.addEventListener('click', handleOauthConnect));

  const scheduleRefreshButton = document.querySelector('[data-action="refresh-connected-schedule"]');
  if (scheduleRefreshButton) {
    scheduleRefreshButton.addEventListener('click', () => {
      if (isSharedCalendar()) return;
      hydrateState();
      refreshConnectedProviderCalendars().catch(err => showLog(err.message || 'Calendar refresh failed.', 'error'));
    });
  }

  if (syncForm) {
    const fetchButton = syncForm.querySelector('[data-action="fetch-events"]');
    const refreshButton = syncForm.querySelector('[data-action="refresh-status"]');
    if (fetchButton) {
      fetchButton.addEventListener('click', handleFetchEvents);
    }
    if (refreshButton) {
      refreshButton.addEventListener('click', hydrateState);
    }
  }

  if (createEventForm) {
    createEventForm.addEventListener('submit', handleCreateEvent);
    createEventForm.addEventListener('input', markCreateEventFormDirty);
  }

  if (createEventToggle) {
    createEventToggle.addEventListener('click', toggleCreateEventForm);
  }

  if (eventList) {
    eventList.addEventListener('click', handleEventListClick);
  }

  if (calendarDetailsList) {
    calendarDetailsList.addEventListener('click', handleCalendarDetailsClick);
  }

  calendarNavButtons.forEach(button => {
    button.addEventListener('click', () => {
      const direction = button.dataset.calendarNav === 'next' ? 1 : -1;
      changeCalendarPeriod(direction);
    });
  });

  calendarViewModeButtons.forEach(button => {
    button.addEventListener('click', () => {
      setCalendarViewMode(button.dataset.calendarViewMode);
    });
  });

  if (calendarTodayButton) {
    calendarTodayButton.addEventListener('click', goToCalendarToday);
  }

  if (calendarGrid) {
    calendarGrid.addEventListener('click', handleCalendarGridClick);
    calendarGrid.addEventListener('keydown', handleCalendarGridKeydown);
  }

  if (calendarGridViewport) {
    calendarGridViewport.addEventListener('scroll', handleRollingCalendarScroll, { passive: true });
    calendarGridViewport.addEventListener('pointerdown', startRollingCalendarDrag);
    calendarGridViewport.addEventListener('pointermove', moveRollingCalendarDrag);
    calendarGridViewport.addEventListener('pointerup', endRollingCalendarDrag);
    calendarGridViewport.addEventListener('pointercancel', endRollingCalendarDrag);
  }

  if (addEventForDayButton) {
    addEventForDayButton.addEventListener('click', handleAddEventForSelectedDay);
  }
}

initializeCalendarView();
hydrateState();
const consumedOauthResult = consumePendingOauthResult();
hydrateLocalEvents();
initializeCreateEventToggle();
hydrateCreateFormDefaults();
bindEvents();
hydratePortalHomeLink();
refreshOauthButtons();
applyShareModeUi();

if (initializeSharedCalendar()) {
  showLog('Opening private shared calendar…', 'info');
} else {
  pruneLegacyAutoSeedEvents();
  setupGunSync();
  refreshUntitledImportedEvents();
  if (!consumedOauthResult) {
    refreshConnectedProviderCalendars().catch(err => {
      console.warn('Unable to refresh connected calendars', err);
    });
  }
  initializeOwnerShareControls();
  const readyMessage = gunEvents
    ? 'Ready to manage your calendar. Events sync through the 3DVR relay and can connect to Google or Outlook when needed.'
    : 'Ready to manage your local calendar. Connect Google or Outlook to sync when needed.';
  showLog(readyMessage);
  applyCreateEventPrefillFromQuery();
}
