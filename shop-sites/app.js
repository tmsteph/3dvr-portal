// Shop Sites early-access signup.
// Stores signups in the same Gun CRM the free page and Crew Availability
// use ('3dvr-crm' records plus the 'crm-touch-log' touch log), with every
// personal field sealed to the portal owner first (see
// intake/encrypted-intake.js): the shared Gun roots are readable by any
// relay client, so names and contacts never touch Gun in plaintext. If Gun
// is unreachable or sealing fails, falls back to a prepared email so the
// signup is never lost.
import {
  INTAKE_SEALED_NOTE,
  buildIntakeId,
  encryptIntakePayload
} from '../intake/encrypted-intake.js';
const form = document.querySelector('#shopSignup');
const status = document.querySelector('#signup-status');
const mailtoLink = document.querySelector('#mailtoLink');

const CONTACT_EMAIL = '3dvr.tech@gmail.com';
const CRM_NODE = '3dvr-crm';
const TOUCH_LOG_NODE = 'crm-touch-log';

const gun = typeof Gun === 'function'
  ? Gun(window.__GUN_PEERS__ || [])
  : null;
const crmRoot = gun?.get(CRM_NODE) || null;
const touchLogRoot = gun?.get('3dvr-portal')?.get(TOUCH_LOG_NODE) || null;

function valueFor(formData, key, fallback = '') {
  const value = String(formData.get(key) || '').trim();
  return value || fallback;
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
    const timer = window.setTimeout(() => finish(false), 2500);
    node.put(payload, ack => {
      window.clearTimeout(timer);
      finish(!ack?.err);
    });
  });
}

async function saveSignup(formData) {
  const name = valueFor(formData, 'name', 'New shop owner');
  const email = valueFor(formData, 'email');
  const shop = valueFor(formData, 'shop', 'Unnamed shop');
  const shopType = valueFor(formData, 'shopType', 'Local shop');
  const city = valueFor(formData, 'city');
  const now = new Date().toISOString();
  const id = buildIntakeId('lead-shop-sites');
  const notes = [
    'Inbound Shop Sites early-access signup',
    `Shop: ${shop}`,
    `Shop type: ${shopType}`,
    city ? `City: ${city}` : null
  ].filter(Boolean).join('\n');
  const box = await encryptIntakePayload(Gun.SEA, {
    name,
    email,
    company: shop,
    role: shopType,
    notes
  });
  const record = {
    id,
    recordType: 'business',
    name: 'Encrypted shop signup',
    email: '',
    company: 'Encrypted shop signup',
    role: 'Shop Sites signup',
    intakeEncrypted: true,
    intakeBox: JSON.stringify(box),
    // The CRM stores tags as one comma-separated string (see crm/app.js);
    // Gun rejects raw arrays in a put, so never pass an array here.
    tags: 'shop-sites, early-access, waitlist',
    status: 'new',
    warmth: 'warm',
    source: 'shop-sites',
    offerAmount: 'Free early access to a one-page shop website; no pricing set',
    nextBestAction: 'Email when Shop Sites early access opens.',
    nextFollowUp: now.slice(0, 10),
    activityCount: 1,
    created: now,
    updated: now,
    notes: INTAKE_SEALED_NOTE
  };
  const touchBox = await encryptIntakePayload(Gun.SEA, {
    contactName: name,
    contactEmail: email,
    note: notes,
    message: JSON.stringify({ name, email, shop, shopType, city })
  });
  const touch = {
    id: buildIntakeId('touch-shop-sites'),
    recordId: id,
    contactName: '',
    contactEmail: '',
    type: 'inbound',
    channel: 'shop-sites',
    source: 'shop-sites',
    summary: 'Joined the Shop Sites early-access list.',
    outcome: 'Waitlist signup captured.',
    message: '',
    intakeEncrypted: true,
    intakeBox: JSON.stringify(touchBox),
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
  const name = valueFor(formData, 'name', 'A shop owner');
  const email = valueFor(formData, 'email');
  const shop = valueFor(formData, 'shop');
  const shopType = valueFor(formData, 'shopType');
  const city = valueFor(formData, 'city');
  const subject = `Shop Sites early access — ${shop || name}`;
  const body = [
    'I want to join the Shop Sites early-access list.',
    '',
    `Name: ${name}`,
    `Email: ${email}`,
    `Shop: ${shop}`,
    `Shop type: ${shopType}`,
    city ? `City: ${city}` : null,
    '',
    'Please email me when the first shop pages open up.'
  ].filter(line => line !== null).join('\n');
  return `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

if (form && status) {
  form.addEventListener('input', () => {
    if (mailtoLink) mailtoLink.href = buildMailto(new FormData(form));
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const formData = new FormData(form);
    if (valueFor(formData, 'website')) return; // honeypot: silently drop bots
    const submitButton = form.querySelector('button[type="submit"]');
    if (submitButton) submitButton.disabled = true;
    status.textContent = 'Saving your spot…';

    const saved = await saveSignup(formData).catch(() => false);
    if (saved) {
      status.textContent = 'You are on the list. We will email you when early access opens.';
      if (submitButton) submitButton.textContent = 'You are on the list';
      form.reset();
      return;
    }

    const href = buildMailto(formData);
    if (mailtoLink) mailtoLink.href = href;
    status.textContent = 'The list is unreachable right now. Send the prepared email instead and we will add you by hand.';
    if (submitButton) submitButton.disabled = false;
    window.location.href = href;
  });
}
