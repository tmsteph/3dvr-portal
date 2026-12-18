// Human API job request form.
// Stores requests in the same Gun CRM the free page, Crew Availability, and
// Shop Sites use ('3dvr-crm' records plus the 'crm-touch-log' touch log),
// with every personal field sealed to the portal owner first (see
// intake/encrypted-intake.js): the shared Gun roots are readable by any
// relay client, so names, contacts, tasks, and schedules never touch Gun
// in plaintext. If Gun is unreachable or sealing fails, falls back to a
// prepared email so the request is never lost.
import {
  INTAKE_SEALED_NOTE,
  buildIntakeId,
  encryptIntakePayload
} from '../intake/encrypted-intake.js';
const form = document.querySelector('#humanApiRequest');
const status = document.querySelector('#request-status');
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

async function saveRequest(formData) {
  const name = valueFor(formData, 'name', 'Human API requester');
  const contact = valueFor(formData, 'contact');
  const task = valueFor(formData, 'task');
  const where = valueFor(formData, 'where');
  const when = valueFor(formData, 'when');
  const email = contact.includes('@') ? contact : '';
  const now = new Date().toISOString();
  const id = buildIntakeId('lead-human-api');
  const notes = [
    'Inbound Human API job request',
    `Contact: ${contact}`,
    `Task: ${task}`,
    `Where: ${where}`,
    `When: ${when}`
  ].join('\n');
  const box = await encryptIntakePayload(Gun.SEA, {
    name,
    email,
    company: name,
    role: 'Human API job request',
    notes
  });
  const record = {
    id,
    recordType: 'person',
    name: 'Encrypted job request',
    email: '',
    company: 'Encrypted job request',
    role: 'Human API job request',
    intakeEncrypted: true,
    intakeBox: JSON.stringify(box),
    // The CRM stores tags as one comma-separated string (see crm/app.js);
    // Gun rejects raw arrays in a put, so never pass an array here.
    tags: 'human-api, job-request',
    status: 'new',
    warmth: 'warm',
    source: 'human-api',
    offerAmount: 'Per-job negotiated rate; no pricing set',
    nextBestAction: 'Reply with a per-job quote for the requested task.',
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
    message: JSON.stringify({ name, contact, task, where, when })
  });
  const touch = {
    id: buildIntakeId('touch-human-api'),
    recordId: id,
    contactName: '',
    contactEmail: '',
    type: 'inbound',
    channel: 'human-api',
    source: 'human-api',
    summary: 'Sent a Human API job request.',
    outcome: 'Job request captured; quote owed.',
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
  const name = valueFor(formData, 'name', 'A Human API requester');
  const contact = valueFor(formData, 'contact');
  const task = valueFor(formData, 'task');
  const where = valueFor(formData, 'where');
  const when = valueFor(formData, 'when');
  const subject = `Human API job request — ${name}`;
  const body = [
    'I want to send a Human API job request.',
    '',
    `Name: ${name}`,
    `Contact: ${contact}`,
    `Task: ${task}`,
    `Where: ${where}`,
    `When: ${when}`,
    '',
    'Please send me a per-job quote.'
  ].join('\n');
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
    status.textContent = 'Sending your job…';

    const saved = await saveRequest(formData).catch(() => false);
    if (saved) {
      status.textContent = 'Job received. You will get a per-job quote back at the contact you left.';
      if (submitButton) submitButton.textContent = 'Job sent';
      form.reset();
      return;
    }

    const href = buildMailto(formData);
    if (mailtoLink) mailtoLink.href = href;
    status.textContent = 'The request line is unreachable right now. Send the prepared email instead and the job will be quoted by hand.';
    if (submitButton) submitButton.disabled = false;
    window.location.href = href;
  });
}

// Labor registration form (supply side). Same Gun CRM, distinguishable
// shape: records are 'lead-human-api-labor-*' with source 'human-api-labor'.
const registerForm = document.querySelector('#humanApiRegister');
const registerStatus = document.querySelector('#register-status');
const registerMailtoLink = document.querySelector('#registerMailtoLink');

async function saveRegistration(formData) {
  const name = valueFor(formData, 'name', 'Human API registrant');
  const contact = valueFor(formData, 'contact');
  const skills = valueFor(formData, 'skills');
  const based = valueFor(formData, 'based');
  const range = valueFor(formData, 'range');
  const extra = valueFor(formData, 'notes');
  const email = contact.includes('@') ? contact : '';
  const now = new Date().toISOString();
  const id = buildIntakeId('lead-human-api-labor');
  const notes = [
    'Inbound Human API labor registration',
    `Contact: ${contact}`,
    `Skills: ${skills}`,
    `Based: ${based}`,
    `Range: ${range}`,
    `Anything else: ${extra || '(none)'}`
  ].join('\n');
  const box = await encryptIntakePayload(Gun.SEA, {
    name,
    email,
    company: name,
    role: 'Human API labor registration',
    notes
  });
  const record = {
    id,
    recordType: 'person',
    name: 'Encrypted labor registration',
    email: '',
    company: 'Encrypted labor registration',
    role: 'Human API labor registration',
    intakeEncrypted: true,
    intakeBox: JSON.stringify(box),
    // Same rule as the job form: tags are one comma-separated string.
    tags: 'human-api, labor-registration',
    status: 'new',
    warmth: 'warm',
    source: 'human-api-labor',
    offerAmount: 'Per-job negotiated rate; no pricing set',
    nextBestAction: 'Review skills and range; hold for matching jobs nearby.',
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
    message: JSON.stringify({ name, contact, skills, based, range, notes: extra })
  });
  const touch = {
    id: buildIntakeId('touch-human-api-labor'),
    recordId: id,
    contactName: '',
    contactEmail: '',
    type: 'inbound',
    channel: 'human-api-labor',
    source: 'human-api-labor',
    summary: 'Registered labor with Human API.',
    outcome: 'Registration captured; no jobs matched yet.',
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

function buildRegisterMailto(formData) {
  const name = valueFor(formData, 'name', 'A Human API registrant');
  const contact = valueFor(formData, 'contact');
  const skills = valueFor(formData, 'skills');
  const based = valueFor(formData, 'based');
  const range = valueFor(formData, 'range');
  const extra = valueFor(formData, 'notes');
  const subject = `Human API labor registration — ${name}`;
  const body = [
    'I want to register my labor with Human API.',
    '',
    `Name: ${name}`,
    `Contact: ${contact}`,
    `What I can do: ${skills}`,
    `Based: ${based}`,
    `How far I will go: ${range}`,
    `Anything else: ${extra || '(none)'}`,
    '',
    'Please keep me on the list for matching jobs.'
  ].join('\n');
  return `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

if (registerForm && registerStatus) {
  registerForm.addEventListener('input', () => {
    if (registerMailtoLink) registerMailtoLink.href = buildRegisterMailto(new FormData(registerForm));
  });

  registerForm.addEventListener('submit', async event => {
    event.preventDefault();
    const formData = new FormData(registerForm);
    if (valueFor(formData, 'website')) return; // honeypot: silently drop bots
    const submitButton = registerForm.querySelector('button[type="submit"]');
    if (submitButton) submitButton.disabled = true;
    registerStatus.textContent = 'Registering your labor…';

    const saved = await saveRegistration(formData).catch(() => false);
    if (saved) {
      registerStatus.textContent = 'Registered. When a job near you matches what you can do, you will get the call at the contact you left.';
      if (submitButton) submitButton.textContent = 'Registered';
      registerForm.reset();
      return;
    }

    const href = buildRegisterMailto(formData);
    if (registerMailtoLink) registerMailtoLink.href = href;
    registerStatus.textContent = 'The registration line is unreachable right now. Send the prepared email instead and the registration will be added by hand.';
    if (submitButton) submitButton.disabled = false;
    window.location.href = href;
  });
}
