// Shared name rules for 3DVR Names (community naming service, Phase 1).
//
// This module is pure and dependency-free so the /names page in the browser
// and the server-side names module validate names exactly the same way.
// The self-host static policy allowlists this file for browser import; keep
// every other src/names module server-only.

export const NAME_MIN_LENGTH = 1;
export const NAME_MAX_LENGTH = 30;
export const NAMES_BASE_DOMAIN = '3dvr.tech';

// Names 3DVR keeps for itself: infrastructure, product surfaces, and words
// that would confuse or endanger people if a member held them. Reserved
// names can never be claimed, which is also what keeps first-party hosts
// (portal, operator, mail, ...) safe from the member-name routing.
export const RESERVED_NAMES = new Set([
  'www', 'mail', 'portal', 'operator', 'helm', 'ladies', 'calendar', 'meet',
  'api', 'admin', 'support', 'help', 'blog', 'app', 'os', 'gun', 'relay',
  'ns1', 'ns2', 'selfhost', 'apefrequency', 'esai', '3dvr', 'login', 'signup',
  'account', 'billing', 'pay', 'shop', 'store', 'news', 'about', 'contact',
  'team', 'jobs', 'legal', 'privacy', 'terms', 'root', 'system', 'official',
  'staff', 'mod', 'security', 'abuse', 'postmaster', 'webmaster', 'hostmaster',
  'noc', 'ftp', 'smtp', 'imap', 'pop', 'vpn', 'dev', 'test', 'staging',
  'beta', 'alpha', 'demo', 'example', 'null', 'undefined', 'me', 'my', 'the',
  'get', 'go', 'try', 'use', 'join', 'claim', 'names', 'name', 'domain',
  'domains', 'dns', 'hosting', 'host', 'server', 'servers', 'cloud', 'mail2',
  'email'
]);

export function normalizeName(value = '') {
  return String(value || '').trim().toLowerCase();
}

// Returns { ok, status, name, reason } where status is one of
// 'valid' | 'invalid' | 'reserved'. The server maps 'reserved' and
// 'invalid' straight onto the /api/names/check response vocabulary.
export function validateName(value = '') {
  const name = normalizeName(value);
  if (!name) {
    return { ok: false, status: 'invalid', name, reason: 'Type a name first.' };
  }
  if (name.length < NAME_MIN_LENGTH || name.length > NAME_MAX_LENGTH) {
    return {
      ok: false,
      status: 'invalid',
      name,
      reason: `Names are ${NAME_MIN_LENGTH} to ${NAME_MAX_LENGTH} characters long.`
    };
  }
  if (!/^[a-z0-9-]+$/.test(name)) {
    return {
      ok: false,
      status: 'invalid',
      name,
      reason: 'Use lowercase letters, numbers, and hyphens only.'
    };
  }
  if (name.startsWith('-') || name.endsWith('-')) {
    return {
      ok: false,
      status: 'invalid',
      name,
      reason: 'Names cannot start or end with a hyphen.'
    };
  }
  if (RESERVED_NAMES.has(name)) {
    return {
      ok: false,
      status: 'reserved',
      name,
      reason: 'That name is kept for 3DVR itself.'
    };
  }
  return { ok: true, status: 'valid', name, reason: '' };
}

export function isReservedName(value = '') {
  return RESERVED_NAMES.has(normalizeName(value));
}

export function validateRedirectUrl(value = '') {
  const raw = String(value || '').trim();
  if (!raw) {
    return { ok: false, reason: 'Add the address this name should send people to.' };
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'That does not look like a web address yet.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'Use an address that starts with http:// or https://' };
  }
  return { ok: true, url: url.toString() };
}

export function fqdnForName(name = '') {
  const label = normalizeName(name);
  return label ? `${label}.${NAMES_BASE_DOMAIN}` : '';
}

// Extracts the single member label from a host like alice.3dvr.tech.
// Returns null for the apex, other domains, and multi-label hosts.
export function nameFromHost(hostname = '') {
  const host = String(hostname || '').split(':')[0].trim().toLowerCase();
  const suffix = `.${NAMES_BASE_DOMAIN}`;
  if (!host || host === NAMES_BASE_DOMAIN || !host.endsWith(suffix)) return null;
  const label = host.slice(0, -suffix.length);
  if (!label || label.includes('.')) return null;
  return label;
}
