import { createSignedPortalProof } from '../operator/forge.js';
import {
  fqdnForName,
  normalizeName,
  validateName,
  validateRedirectUrl
} from '../src/names/validation.js';

const $ = id => document.getElementById(id);
const NAMES_SCOPE = 'portal-names';
const SIGN_IN_HREF = `/sign-in.html?redirect=${encodeURIComponent('/names/')}`;

let checkedName = '';

function setResult(el, message, tone = '') {
  el.textContent = message;
  if (tone) el.dataset.tone = tone;
  else delete el.dataset.tone;
}

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    cache: 'no-store',
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

function signInMessage(el, action) {
  el.innerHTML = '';
  el.append(`${action} needs a sign-in that carries your account key. `);
  const link = document.createElement('a');
  link.href = SIGN_IN_HREF;
  link.textContent = 'Sign in with your username and password';
  el.append(link, ' and come right back.');
  el.dataset.tone = 'warm';
}

async function runCheck(name) {
  const resultEl = $('check-result');
  const claimBox = $('claim-box');
  claimBox.hidden = true;
  checkedName = '';

  const verdict = validateName(name);
  if (!verdict.ok) {
    setResult(resultEl, verdict.reason, verdict.status === 'reserved' ? 'warm' : 'bad');
    return;
  }

  setResult(resultEl, 'Checking…');
  try {
    const { payload } = await api(`/api/names/check?name=${encodeURIComponent(verdict.name)}`);
    if (payload.status === 'available') {
      checkedName = verdict.name;
      $('claim-name-label').textContent = fqdnForName(verdict.name);
      setResult(resultEl, `${fqdnForName(verdict.name)} is open. It could be yours.`, 'good');
      claimBox.hidden = false;
    } else if (payload.status === 'claimed') {
      setResult(resultEl, `${fqdnForName(verdict.name)} already has a home. Try another name you love.`, 'warm');
    } else if (payload.status === 'reserved') {
      setResult(resultEl, 'That name is kept for 3DVR itself.', 'warm');
    } else {
      setResult(resultEl, payload.reason || 'That name cannot be used.', 'bad');
    }
  } catch {
    setResult(resultEl, 'Names is having a moment. Try again in a bit.', 'bad');
  }
}

function selectedTarget() {
  const targetType = document.querySelector('input[name="target-type"]:checked')?.value || 'space';
  if (targetType !== 'redirect') return { targetType: 'space', targetUrl: '' };
  const verdict = validateRedirectUrl($('redirect-input').value);
  if (!verdict.ok) return { error: verdict.reason };
  return { targetType: 'redirect', targetUrl: verdict.url };
}

async function runClaim() {
  const resultEl = $('claim-result');
  const button = $('claim-button');
  if (!checkedName) return;
  const target = selectedTarget();
  if (target.error) {
    setResult(resultEl, target.error, 'bad');
    return;
  }

  button.disabled = true;
  setResult(resultEl, 'Claiming…');
  try {
    const proof = await createSignedPortalProof(NAMES_SCOPE, 'names-claim', {
      name: checkedName,
      targetType: target.targetType,
      targetUrl: target.targetUrl
    });
    if (!proof) {
      signInMessage(resultEl, 'Claiming a name');
      return;
    }
    const { response, payload } = await api('/api/names/claim', {
      method: 'POST',
      body: { ...proof, name: checkedName, targetType: target.targetType, targetUrl: target.targetUrl }
    });
    if (!response.ok || !payload.ok) {
      setResult(resultEl, payload.error || 'That claim did not go through. Try again in a bit.', 'bad');
      return;
    }
    const claim = payload.claim || {};
    const fqdn = claim.fqdn || fqdnForName(checkedName);
    setResult(
      resultEl,
      claim.dnsStatus === 'active'
        ? `${fqdn} is yours, and it is live.`
        : `${fqdn} is yours. Its address is still on its way; that can take a little while.`,
      'good'
    );
    $('claim-box').hidden = true;
    checkedName = '';
    await loadMine();
  } catch {
    setResult(resultEl, 'That claim did not go through. Try again in a bit.', 'bad');
  } finally {
    button.disabled = false;
  }
}

function mineCard(record) {
  const article = document.createElement('article');
  const top = document.createElement('div');
  top.className = 'card-top';
  const strong = document.createElement('strong');
  const link = document.createElement('a');
  link.href = `https://${record.fqdn}`;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = record.fqdn;
  strong.append(link);
  const badge = document.createElement('span');
  badge.className = 'category';
  badge.textContent = record.dnsStatus === 'active' ? 'Live' : 'On its way';
  top.append(strong, badge);

  const detail = document.createElement('p');
  detail.textContent = record.targetType === 'redirect'
    ? `Sends people to ${record.targetUrl}`
    : 'Points at your portal space.';

  const release = document.createElement('button');
  release.type = 'button';
  release.className = 'release-button';
  release.textContent = 'Release this name';
  release.addEventListener('click', () => runRelease(record));

  article.append(top, detail, release);
  return article;
}

async function loadMine() {
  const list = $('mine-list');
  const empty = $('mine-empty');
  let proof = null;
  try {
    proof = await createSignedPortalProof(NAMES_SCOPE, 'names-mine');
  } catch {
    proof = null;
  }
  if (!proof) {
    list.replaceChildren();
    empty.innerHTML = '';
    empty.append('Sign in to see the names you hold. ');
    const link = document.createElement('a');
    link.href = SIGN_IN_HREF;
    link.textContent = 'Sign in';
    empty.append(link);
    return;
  }
  try {
    const { response, payload } = await api('/api/names/mine', { method: 'POST', body: { ...proof } });
    if (!response.ok || !payload.ok) {
      empty.textContent = payload.error || 'Your names would not load just now.';
      return;
    }
    const names = Array.isArray(payload.names) ? payload.names : [];
    list.replaceChildren(...names.map(mineCard));
    empty.textContent = names.length
      ? ''
      : 'No names yet. When you claim one, it will live here.';
  } catch {
    empty.textContent = 'Your names would not load just now.';
  }
}

async function runRelease(record) {
  if (!globalThis.confirm(`Let go of ${record.fqdn}? Once released, someone else could claim it.`)) return;
  const empty = $('mine-empty');
  try {
    const proof = await createSignedPortalProof(NAMES_SCOPE, 'names-release', { name: record.name });
    if (!proof) {
      signInMessage(empty, 'Releasing a name');
      return;
    }
    const { response, payload } = await api('/api/names/release', {
      method: 'POST',
      body: { ...proof, name: record.name }
    });
    if (!response.ok || !payload.ok) {
      empty.textContent = payload.error || 'That release did not go through.';
      return;
    }
    empty.textContent = `${record.fqdn} is released. Thank you for holding it gently.`;
    await loadMine();
  } catch {
    empty.textContent = 'That release did not go through.';
  }
}

$('check-form').addEventListener('submit', (event) => {
  event.preventDefault();
  runCheck($('name-input').value);
});

document.querySelectorAll('input[name="target-type"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    $('redirect-row').hidden = document.querySelector('input[name="target-type"]:checked')?.value !== 'redirect';
  });
});

$('claim-button').addEventListener('click', runClaim);

const prefill = new URLSearchParams(location.search).get('claim');
if (prefill) {
  $('name-input').value = normalizeName(prefill);
  runCheck(prefill);
}

loadMine();
