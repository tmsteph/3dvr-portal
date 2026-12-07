import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import test from 'node:test';

import Gun from 'gun';
import 'gun/sea.js';

import {
  buildIntakeId,
  decryptIntakePayload,
  encryptIntakePayload,
  INTAKE_SEALED_NOTE
} from '../intake/encrypted-intake.js';
import {
  SEALED_INTAKE_DECRYPTED_FIELDS,
  sanitizeCrmRecord,
  sealedForm
} from '../crm/crm-editing.js';

const SEA = Gun.SEA;
const execFileAsync = promisify(execFile);

// Labeled test PII only, in the exact payload shape the public forms seal
// (human-api/app.js): name, email, company, role, and notes.
const PII = {
  name: 'Casey Intake-Test',
  email: 'casey.intake-test@example.com',
  company: 'Casey Intake-Test',
  role: 'Human API job request',
  notes: 'Run audio for a warehouse show at Harbor Warehouse, San Diego, Saturday 9 PM'
};

// The exact sealed record shape the public forms write: generic label +
// placeholder notes + the box. Personal fields exist only inside intakeBox.
function sealedRecordShape(box) {
  return {
    id: buildIntakeId('lead-human-api'),
    recordType: 'person',
    name: 'Encrypted job request',
    email: '',
    company: 'Encrypted job request',
    role: 'Human API job request',
    source: 'human-api',
    tags: 'human-api, job-request',
    status: 'new',
    intakeEncrypted: true,
    intakeBox: JSON.stringify(box),
    notes: INTAKE_SEALED_NOTE
  };
}

// The owner hydrate merge, mirroring crm/app.js mergeSealedIntake: the
// decrypted payload overwrites the generic fields in memory only.
function ownerHydratedRecord(stored, payload) {
  const merged = { ...stored, intakeDecrypted: true };
  for (const field of ['name', 'email', 'company', 'role', 'notes']) {
    if (payload[field]) merged[field] = payload[field];
  }
  return merged;
}

test('sealedForm strips decrypted fields from a sealed record and keeps the box', () => {
  const stored = sealedRecordShape({ v: 1, alg: 'sea-box-v1', epub: 'x', ct: 'y' });
  const merged = ownerHydratedRecord(stored, PII);
  assert.equal(merged.name, PII.name);
  const sealed = sealedForm(merged);
  assert.equal(sealed.id, stored.id);
  assert.equal(sealed.intakeBox, stored.intakeBox);
  assert.equal(sealed.intakeEncrypted, true);
  assert.equal(sealed.source, 'human-api');
  for (const field of SEALED_INTAKE_DECRYPTED_FIELDS) {
    assert.equal(field in sealed, false, `sealed form still carries ${field}`);
  }
  assert.equal('intakeDecrypted' in sealed, false);
  const sealedText = JSON.stringify(sealed);
  for (const value of Object.values(PII)) {
    assert.equal(sealedText.includes(value), false, `plaintext leaked into sealed form: ${value}`);
  }
  // The in-memory merged record is untouched: the decrypt display still works.
  assert.equal(merged.name, PII.name);
});

test('sealedForm leaves non-sealed records untouched', () => {
  const plain = { id: 'lead-plain-1', recordType: 'person', name: 'Pat Plain', email: 'pat@example.com', notes: 'Met at a show' };
  assert.deepEqual(sealedForm(plain), plain);
  assert.equal(sealedForm(null), null);
  assert.equal(sealedForm(undefined), undefined);
});

test('the CRM cache write is the sealed form even for a hydrated record', () => {
  const stored = sealedRecordShape({ v: 1, alg: 'sea-box-v1', epub: 'x', ct: 'y' });
  const merged = ownerHydratedRecord(stored, PII);
  // Exact composition cacheCrmRecord uses: sanitize(sealedForm(record)).
  const cached = sanitizeCrmRecord(sealedForm(merged));
  const cachedText = JSON.stringify(cached);
  for (const value of Object.values(PII)) {
    assert.equal(cachedText.includes(value), false, `plaintext leaked into the cached record: ${value}`);
  }
  assert.equal(cached.intakeBox, stored.intakeBox);
});

test('the CRM routes every sealed-record exit through sealedForm', () => {
  // Regression guard for the Codex P1 on PR #4147: the decrypted merge
  // used to flow straight into cacheCrmRecord, putCrmRecord, and the Gun
  // sync, republishing plaintext under the public 3dvr-crm root. Each of
  // those exits must strip through the single choke-point helper.
  const crm = fs.readFileSync(new URL('../crm/app.js', import.meta.url), 'utf8');
  assert.ok(crm.includes('sealedForm'), 'crm/app.js must use the sealed-form helper');
  const bodyOf = name => {
    const start = crm.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `${name} missing from crm/app.js`);
    const end = crm.indexOf('\n}\n', start);
    assert.notEqual(end, -1, `could not find the end of ${name}`);
    return crm.slice(start, end);
  };
  for (const name of ['cacheCrmRecord', 'syncCrmRecordToGun', 'putCrmRecord']) {
    assert.ok(bodyOf(name).includes('sealedForm'), `${name} must strip through sealedForm`);
  }
  // A touch logged on a hydrated sealed record must not publish its
  // decrypted contact name into the public touch log either.
  assert.ok(bodyOf('appendTouchLogEntry').includes('sealedForm'), 'appendTouchLogEntry must strip through sealedForm');
  // A stale pre-fix cache must not re-enter memory decrypted.
  assert.ok(bodyOf('hydrateLocalCrmCache').includes('sealedForm'), 'hydrateLocalCrmCache must strip through sealedForm');
});

test('decrypt + cache + sync cycle leaves no plaintext PII in a fresh unauthenticated read', async () => {
  // Same child-process round-trip pattern as tests/encrypted-intake.test.js:
  // Gun keeps an in-process graph alive past node --test drain, so the
  // storage round-trip runs in a child that exits explicitly. The child
  // seals a submission, runs the owner decrypt/hydrate path, then simulates
  // the fixed cache+sync cycle and reads the record back through a fresh
  // unauthenticated chain. A control id written with the pre-fix shape
  // (the raw hydrated merge straight to Gun) proves the test can tell
  // fixed from broken.
  const moduleUrl = new URL('../intake/encrypted-intake.js', import.meta.url).href;
  const editingUrl = new URL('../crm/crm-editing.js', import.meta.url).href;
  const script = `
    const Gun = (await import('gun')).default;
    await import('gun/sea.js');
    const SEA = Gun.SEA;
    const { encryptIntakePayload, decryptIntakePayload, buildIntakeId, INTAKE_SEALED_NOTE } =
      await import(${JSON.stringify(moduleUrl)});
    const { sealedForm, sanitizeCrmRecord } = await import(${JSON.stringify(editingUrl)});
    const PII = ${JSON.stringify(PII)};
    const ownerPair = await SEA.pair();
    const box = await encryptIntakePayload(SEA, PII, ownerPair.epub);
    const storedRecord = {
      id: buildIntakeId('lead-human-api'),
      recordType: 'person',
      name: 'Encrypted job request',
      email: '',
      company: 'Encrypted job request',
      role: 'Human API job request',
      source: 'human-api',
      tags: 'human-api, job-request',
      status: 'new',
      intakeEncrypted: true,
      intakeBox: JSON.stringify(box),
      notes: INTAKE_SEALED_NOTE
    };
    const payload = await decryptIntakePayload(SEA, ownerPair, storedRecord.intakeBox);
    const merged = { ...storedRecord, intakeDecrypted: true };
    for (const field of ['name', 'email', 'company', 'role', 'notes']) {
      if (payload[field]) merged[field] = payload[field];
    }
    const cached = sanitizeCrmRecord(sealedForm(merged));
    const synced = sanitizeCrmRecord(sealedForm(merged));
    const controlId = buildIntakeId('lead-human-api-control');
    const control = { ...merged, id: controlId };
    const gun = Gun({ peers: [], localStorage: false, radisk: false });
    const readBack = id => Promise.race([
      new Promise(resolve => {
        gun.get('3dvr-crm').get(id).once(data => resolve(data || null));
      }),
      new Promise(resolve => setTimeout(() => resolve(null), 600))
    ]);
    let raw = null;
    let controlRaw = null;
    for (let attempt = 0; attempt < 16 && !(raw && raw.intakeBox && controlRaw && controlRaw.intakeBox); attempt += 1) {
      gun.get('3dvr-crm').get(storedRecord.id).put(synced);
      gun.get('3dvr-crm').get(controlId).put(control);
      await new Promise(resolve => setTimeout(resolve, 400));
      raw = await readBack(storedRecord.id);
      controlRaw = await readBack(controlId);
    }
    const leaks = Object.values(PII).filter(value => JSON.stringify(raw || {}).includes(value));
    const cacheLeaks = Object.values(PII).filter(value => JSON.stringify(cached).includes(value));
    const controlLeaks = Object.values(PII).filter(value => JSON.stringify(controlRaw || {}).includes(value));
    const opened = raw ? await decryptIntakePayload(SEA, ownerPair, raw.intakeBox) : null;
    const strangerPair = await SEA.pair();
    const stranger = raw ? await decryptIntakePayload(SEA, strangerPair, raw.intakeBox) : 'no-record';
    console.log(JSON.stringify({
      readable: Boolean(raw && raw.intakeBox),
      leaks,
      cacheLeaks,
      controlLeaks,
      opened: JSON.stringify(opened) === JSON.stringify(PII),
      strangerNull: stranger === null
    }));
    process.exit(0);
  `;
  const { stdout } = await execFileAsync(
    process.execPath,
    ['--input-type=module', '-e', script],
    { timeout: 30000 }
  );
  const result = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.equal(result.readable, true, 'synced record never became readable');
  assert.deepEqual(result.leaks, [], 'plaintext PII leaked into the synced Gun record');
  assert.deepEqual(result.cacheLeaks, [], 'plaintext PII leaked into the cached record');
  assert.ok(result.controlLeaks.length > 0, 'control did not leak: this test cannot tell fixed from broken');
  assert.equal(result.opened, true, 'owner could not open the box after the fixed cycle');
  assert.equal(result.strangerNull, true, 'a non-owner pair opened the stored submission');
});
