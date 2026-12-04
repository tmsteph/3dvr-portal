import {
  createAnalyticsSessionId,
  createFreePageAnalyticsClient
} from '../src/analytics/freePage.js';

const form = document.querySelector('#freePageBrief');
const confirmationPanel = document.querySelector('#freePageConfirmation');
const confirmationEmail = document.querySelector('#confirmationEmail');
const confirmationResetButton = document.querySelector('#confirmationReset');
const emailWarning = document.querySelector('#emailWarning');
const mailtoLink = document.querySelector('#mailtoLink');
const handoffCopy = document.querySelector('#handoffCopy');
const shareButton = document.querySelector('#shareFreePage');
const copyButton = document.querySelector('#copyFreePage');
const shareStatus = document.querySelector('#shareStatus');

const email = '3dvr.tech@gmail.com';
const CRM_NODE = '3dvr-crm';
const TOUCH_LOG_NODE = 'crm-touch-log';
const sessionKey = '3dvr-free-page-analytics-session';
const analyticsClient = createFreePageAnalyticsClient();
const crmGun = typeof Gun === 'function'
  ? Gun(window.__GUN_PEERS__ || ['wss://portal.3dvr.tech/gun-relay'])
  : null;
const crmRoot = crmGun?.get(CRM_NODE) || null;
const touchLogRoot = crmGun?.get('3dvr-portal')?.get(TOUCH_LOG_NODE) || null;

function analyticsSessionId() {
  try {
    const existing = sessionStorage.getItem(sessionKey);
    if (existing) return existing;
    const created = createAnalyticsSessionId();
    sessionStorage.setItem(sessionKey, created);
    return created;
  } catch (_error) {
    return createAnalyticsSessionId();
  }
}

const sessionId = analyticsSessionId();
const shareUrl = `${window.location.origin}/free-page/`;

function setShareStatus(message) {
  if (shareStatus) shareStatus.textContent = message;
}

function trackFirstPartyEvent(eventType) {
  if (!analyticsClient) return Promise.resolve();
  return analyticsClient.track(eventType, { sessionId }).catch(error => {
    console.info('First-party analytics unavailable.', error.message);
  });
}

function valueFor(formData, key, fallback) {
  const value = String(formData.get(key) || '').trim();
  return value || fallback;
}

function slug(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'lead';
}

function putGun(node, payload) {
  return new Promise(resolve => {
    if (!node || typeof node.put !== 'function') {
      resolve(false);
      return;
    }
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(false), 1800);
    node.put(payload, ack => {
      window.clearTimeout(timer);
      finish(!ack?.err);
    });
  });
}

async function saveBriefToCrm(formData) {
  const name = valueFor(formData, 'name', 'New free website lead');
  const leadEmail = valueFor(formData, 'email', '');
  const offer = valueFor(formData, 'offer', 'Needs a simple first website.');
  const now = new Date().toISOString();
  const id = `lead-free-site-${slug(leadEmail || name)}`;
  const record = {
    id,
    recordType: 'person',
    name,
    email: leadEmail,
    company: name,
    role: 'Founder / operator',
    // The CRM stores tags as one comma-separated string (see crm/app.js);
    // Gun rejects raw arrays in a put, so never pass an array here.
    tags: 'free-site, inbound, automated-build',
    status: 'new',
    warmth: 'warm',
    source: 'free-page',
    offerAmount: 'Free one-page site on a 3DVR-hosted address; optional paid upgrades',
    nextBestAction: 'Build and publish the smallest useful one-page website, then email the live URL.',
    nextFollowUp: now.slice(0, 10),
    activityCount: 1,
    created: now,
    updated: now,
    notes: [`Inbound free website request`, `Offer/project: ${offer}`].join('\n')
  };
  const touch = {
    id: `touch-free-site-${slug(leadEmail || name)}-${Date.now()}`,
    recordId: id,
    contactName: name,
    contactEmail: leadEmail,
    type: 'inbound',
    channel: 'free-page',
    source: 'free-page',
    summary: 'Inbound request for a free live 3DVR-hosted website.',
    outcome: 'Lead captured for automated build and email delivery.',
    message: JSON.stringify({ name, email: leadEmail, offer }),
    created: now,
    updated: now
  };
  const [recordSaved, touchSaved] = await Promise.all([
    putGun(crmRoot?.get(id), record),
    putGun(touchLogRoot?.get(touch.id), touch)
  ]);
  return recordSaved && touchSaved;
}

function buildMailto(formData) {
  const name = valueFor(formData, 'name', 'A new 3DVR website');
  const offer = valueFor(formData, 'offer', 'I need a simple website that explains what I do and how to contact me.');
  const leadEmail = valueFor(formData, 'email', '');

  const subject = `Free 3DVR website request — ${name}`;
  const body = [
    'I want a free live one-page website on a 3DVR-hosted address.',
    '',
    `Name/business: ${name}`,
    `Best email for the live link: ${leadEmail}`,
    '',
    'What the website should explain:',
    offer,
    '',
    'Please build the smallest useful version and email me the live URL.',
    '',
    'Optional: I can reply with my current website, social profile, logo, photos, phone number, booking link, or other details if needed.'
  ].join('\n');

  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

// Retain the retry token for the same brief during this page lifetime. Do not
// persist contact details or the brief in browser storage. Reload recovery is
// a separate release gate; this does not claim cross-reload idempotency.
let pendingBrief = null;

async function submitDirectRequest(formData) {
  const body = JSON.stringify({
    mode: 'free-site-request',
    name: valueFor(formData, 'name', ''),
    email: valueFor(formData, 'email', ''),
    offer: valueFor(formData, 'offer', ''),
    website: valueFor(formData, 'website', '')
  });
  if (pendingBrief && pendingBrief.body !== body) {
    throw Object.assign(new Error('Your previous request may already be queued. Restore the original brief to retry it, or contact us before starting another request.'), { status: 409 });
  }
  if (!pendingBrief) {
    pendingBrief = { body, key: window.crypto.randomUUID(), attempts: 0 };
  }
  const attempt = pendingBrief;
  const firstAttempt = ++attempt.attempts === 1;
  const response = await fetch('/api/calendar/reminder-email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.key },
    body
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload?.success) {
    // Only a validation rejection proves this submission did not send mail.
    if (response.status === 400 && firstAttempt && attempt.attempts === 1 && pendingBrief === attempt) pendingBrief = null;
    throw Object.assign(new Error(payload?.error || `Free-site intake returned ${response.status}`), { status: response.status });
  }
  if (pendingBrief === attempt) pendingBrief = null;
  return payload;
}

let placeholderWarningEmail = '';

function looksLikePlaceholderEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  const parts = normalized.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (/(^|\.)example\.(com|org|net|test)$/.test(domain)) return true;
  if (domain === 'test' || domain.endsWith('.test') || domain.endsWith('.example')) return true;
  return /^(test|testing|fake|asdf|qwerty|xxx+|none|no-?reply|placeholder|your-?email|sample|example)/.test(local);
}

function showPlaceholderEmailWarning(email) {
  if (!emailWarning) return;
  emailWarning.textContent = `That email looks like a placeholder. Your confirmation and live link will be sent to ${email}, so double-check it. If that address is right, tap submit again to send it anyway.`;
  emailWarning.hidden = false;
  emailWarning.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function hidePlaceholderEmailWarning() {
  if (emailWarning) emailWarning.hidden = true;
}

function showConfirmation(email) {
  if (confirmationEmail) confirmationEmail.textContent = email || '';
  if (form) form.hidden = true;
  if (confirmationPanel) {
    confirmationPanel.hidden = false;
    confirmationPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function showBriefFormAgain() {
  placeholderWarningEmail = '';
  hidePlaceholderEmailWarning();
  if (confirmationPanel) confirmationPanel.hidden = true;
  if (!form) return;
  form.hidden = false;
  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) {
    submitButton.disabled = false;
    submitButton.textContent = 'Request my free live site';
  }
  if (handoffCopy) {
    handoffCopy.textContent = 'Your request goes straight to the automated build queue. We’ll email you right away to confirm we got it, then email you again when the live site is ready.';
  }
  form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  form.querySelector('input[name="email"]')?.focus({ preventScroll: true });
}

confirmationResetButton?.addEventListener('click', showBriefFormAgain);

function trackLeadIntent() {
  if (typeof window.gtag === 'function') {
    window.gtag('event', 'generate_lead', {
      method: 'free_live_site_direct'
    });
  }
  return trackFirstPartyEvent('generate_lead');
}

trackFirstPartyEvent('page_view');

shareButton?.addEventListener('click', async () => {
  const shareData = {
    title: 'Get a free live website from 3DVR',
    text: '3DVR will build a simple one-page site, publish it on a 3DVR-hosted address, and email you the live link for free.',
    url: shareUrl
  };
  try {
    if (typeof navigator.share === 'function') {
      await navigator.share(shareData);
      setShareStatus('Shared.');
      return;
    }
    await navigator.clipboard.writeText(shareUrl);
    setShareStatus('Link copied.');
  } catch (error) {
    if (error?.name !== 'AbortError') setShareStatus('Copy the link below to share it.');
  }
});

copyButton?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(shareUrl);
    setShareStatus('Link copied.');
  } catch (_error) {
    setShareStatus(shareUrl);
  }
});

function prefillOfferFromLink() {
  if (!form || !mailtoLink) return;
  const offer = String(new URLSearchParams(window.location.search).get('offer') || '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim()
    .slice(0, 600);
  if (!offer) return;
  const offerField = form.querySelector('textarea[name="offer"]');
  if (!offerField || offerField.value.trim()) return;
  offerField.value = offer;
  mailtoLink.href = buildMailto(new FormData(form));
}

prefillOfferFromLink();

const sampleButton = document.querySelector('#buildSampleSite');
const sampleStatus = document.querySelector('#sampleStatus');

function setSampleStatus(message) {
  if (sampleStatus) sampleStatus.textContent = message;
}

// A signed-in visitor's public key and alias, read from the Gun session
// this browser already holds. Cosmetic only: the sample wears their name,
// and claiming anything real still goes through the signed names flow.
// Resolves {} for anonymous visitors, and never blocks for long.
function gunIdentityHint() {
  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      resolve(value || {});
    };
    let user = null;
    try {
      user = crmGun?.user?.();
    } catch (_error) {
      user = null;
    }
    if (!user) {
      finish({});
      return;
    }
    const readIdentity = () => {
      const is = user.is;
      return is?.pub ? { pub: String(is.pub), alias: String(is.alias || '') } : {};
    };
    const timer = window.setTimeout(() => finish(readIdentity()), 1500);
    try {
      user.recall({ sessionStorage: false }, () => {
        window.clearTimeout(timer);
        finish(readIdentity());
      });
    } catch (_error) {
      window.clearTimeout(timer);
      finish(readIdentity());
    }
  });
}

const identityHintPromise = gunIdentityHint();

async function saveSampleTouchToCrm(sample) {
  if (!touchLogRoot) return false;
  const now = new Date().toISOString();
  const touch = {
    id: `touch-sample-site-${sample.name}-${Date.now()}`,
    recordId: `lead-sample-site-${sample.name}`,
    contactName: sample.businessName || sample.name,
    contactEmail: '',
    type: 'inbound',
    channel: 'free-page',
    source: 'one-click-sample',
    summary: 'One-click sample site created from the free page.',
    outcome: `Sample live at ${sample.url}`,
    message: JSON.stringify({ name: sample.name, url: sample.url, trade: sample.trade }),
    created: now,
    updated: now
  };
  return putGun(touchLogRoot.get(touch.id), touch);
}

sampleButton?.addEventListener('click', async () => {
  const originalLabel = sampleButton.textContent;
  sampleButton.disabled = true;
  sampleButton.textContent = 'Building your site…';
  setSampleStatus('Building your sample site…');
  try {
    const identity = await identityHintPromise;
    const response = await fetch('/api/samples/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(identity)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload?.url) {
      throw Object.assign(new Error(payload?.error || `Sample builder returned ${response.status}`), { status: response.status });
    }
    await Promise.race([
      Promise.allSettled([saveSampleTouchToCrm(payload), trackFirstPartyEvent('sample_site_created')]),
      new Promise(resolve => setTimeout(resolve, 800))
    ]);
    window.location.assign(payload.url);
  } catch (error) {
    setSampleStatus(error.status === 429
      ? 'So many samples are being built right now. Give it a minute and tap again.'
      : 'The sample builder hit a snag. Try again in a moment, or use the one-minute brief below.');
    sampleButton.disabled = false;
    sampleButton.textContent = originalLabel;
  }
});

if (form && mailtoLink && handoffCopy) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const formData = new FormData(form);
    const leadEmail = valueFor(formData, 'email', '');
    if (looksLikePlaceholderEmail(leadEmail) && placeholderWarningEmail !== leadEmail) {
      placeholderWarningEmail = leadEmail;
      showPlaceholderEmailWarning(leadEmail);
      return;
    }
    hidePlaceholderEmailWarning();
    const href = buildMailto(formData);
    const submitButton = form.querySelector('button[type="submit"]');
    mailtoLink.href = href;
    if (submitButton) submitButton.disabled = true;
    handoffCopy.textContent = 'Submitting your request to the automated build queue…';

    try {
      const result = await submitDirectRequest(formData);
      const sideEffects = result.confirmationSent
        ? Promise.allSettled([saveBriefToCrm(formData), trackLeadIntent()])
        : Promise.resolve();
      await Promise.race([
        sideEffects,
        new Promise(resolve => setTimeout(resolve, 800))
      ]);
      handoffCopy.textContent = 'Request received. Check your email for confirmation now. We’ll email you again when the live site is ready.';
      if (submitButton) submitButton.textContent = 'Request received';
      form.reset();
      showConfirmation(leadEmail);
    } catch (error) {
      handoffCopy.textContent = [400, 409, 429, 503].includes(error.status)
        ? error.message
        : 'We could not verify your request. Retry the same brief without reloading, or contact us before starting a new request.';
      if (submitButton) submitButton.disabled = false;
    }
  });

  form.addEventListener('input', () => {
    mailtoLink.href = buildMailto(new FormData(form));
  });

  const emailInput = form.querySelector('input[name="email"]');
  emailInput?.addEventListener('input', () => {
    if (placeholderWarningEmail && emailInput.value.trim().toLowerCase() !== placeholderWarningEmail) {
      placeholderWarningEmail = '';
      hidePlaceholderEmailWarning();
    }
  });
}
