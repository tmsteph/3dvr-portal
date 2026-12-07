import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import test from 'node:test';

import Gun from 'gun';
import 'gun/sea.js';

import {
  INTAKE_OWNER_EPUB,
  buildIntakeId,
  decryptIntakePayload,
  encryptIntakePayload
} from '../intake/encrypted-intake.js';

const SEA = Gun.SEA;
const execFileAsync = promisify(execFile);

const PII = {
  name: 'Casey Intake-Test',
  email: 'casey.intake-test@example.com',
  contact: 'casey.intake-test@example.com',
  task: 'Run audio for a warehouse show',
  where: 'Harbor Warehouse, San Diego',
  when: 'Saturday 9 PM'
};

test('intake is sealed to the owner epub constant, not a placeholder', () => {
  // The embedded epub must be a real Gun encryption key (two base64url
  // halves), matching the owner's published user node.
  assert.match(INTAKE_OWNER_EPUB, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
});

test('sealed payload opens only for the owner key', async () => {
  const ownerPair = await SEA.pair();
  const box = await encryptIntakePayload(SEA, PII, ownerPair.epub);
  const boxText = JSON.stringify(box);
  for (const value of Object.values(PII)) {
    assert.equal(boxText.includes(value), false, `plaintext leaked into the sealed box: ${value}`);
  }
  assert.deepEqual(await decryptIntakePayload(SEA, ownerPair, boxText), PII);
  const strangerPair = await SEA.pair();
  assert.equal(await decryptIntakePayload(SEA, strangerPair, boxText), null);
});

test('a stored submission is not readable as plaintext from a fresh unauthenticated read', async () => {
  // Gun keeps an in-process graph alive past node --test's drain, so the
  // storage round-trip runs in a child process that exits explicitly (the
  // same pattern as tests/self-host-sea-runtime.test.js). The child seals
  // a submission, puts the exact record shape the public forms write under
  // '3dvr-crm', reads it back through a fresh unauthenticated chain, and
  // reports which PII strings, if any, appear in the raw stored node.
  const moduleUrl = new URL('../intake/encrypted-intake.js', import.meta.url).href;
  const script = `
    const Gun = (await import('gun')).default;
    await import('gun/sea.js');
    const SEA = Gun.SEA;
    const { encryptIntakePayload, decryptIntakePayload, buildIntakeId, INTAKE_SEALED_NOTE } =
      await import(${JSON.stringify(moduleUrl)});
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
    const gun = Gun({ peers: [], localStorage: false, radisk: false });
    // In-process Gun writes can race graph init and silently drop, so
    // re-put (idempotent: same record, same id) until a fresh read chain
    // returns the node, bounded to ~20 seconds.
    let raw = null;
    for (let attempt = 0; attempt < 16 && !(raw && raw.intakeBox); attempt += 1) {
      gun.get('3dvr-crm').get(storedRecord.id).put(storedRecord);
      await new Promise(resolve => setTimeout(resolve, 400));
      raw = await Promise.race([
        new Promise(resolve => {
          gun.get('3dvr-crm').get(storedRecord.id).once(data => resolve(data || null));
        }),
        new Promise(resolve => setTimeout(() => resolve(raw), 600))
      ]);
    }
    const rawText = JSON.stringify(raw || {});
    const leaks = Object.values(PII).filter(value => rawText.includes(value));
    const opened = raw ? await decryptIntakePayload(SEA, ownerPair, raw.intakeBox) : null;
    const strangerPair = await SEA.pair();
    const stranger = raw ? await decryptIntakePayload(SEA, strangerPair, raw.intakeBox) : 'no-record';
    console.log(JSON.stringify({
      readable: Boolean(raw && raw.intakeBox),
      leaks,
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
  assert.equal(result.readable, true, 'stored record never became readable');
  assert.deepEqual(result.leaks, [], 'plaintext PII leaked into the stored record');
  assert.equal(result.opened, true, 'owner could not open the stored submission');
  assert.equal(result.strangerNull, true, 'a non-owner pair opened the stored submission');
});

test('buildIntakeId never repeats for the same contact', () => {
  // Regression guard for the Codex P2 findings on PRs #4141/#4144: record
  // ids used to be a bare slug of the contact, so repeat submissions (and
  // slug collisions like alex.lee@ vs alex-lee@) overwrote earlier ones.
  const ids = new Set();
  for (let i = 0; i < 200; i += 1) {
    ids.add(buildIntakeId('lead-human-api', 1765000000000 + i, Math.random()));
  }
  assert.equal(ids.size, 200);
  assert.ok([...ids].every(id => id.startsWith('lead-human-api-')));
});

test('every public intake form seals through the shared module', () => {
  for (const formPath of ['../human-api/app.js', '../crew-availability/app.js', '../shop-sites/app.js']) {
    const source = fs.readFileSync(new URL(formPath, import.meta.url), 'utf8');
    assert.ok(source.includes("from '../intake/encrypted-intake.js'"), `${formPath} must import the shared intake module`);
    assert.ok(source.includes('encryptIntakePayload'), `${formPath} must seal submissions`);
    assert.ok(source.includes('intakeBox'), `${formPath} must store the sealed box`);
    // The old plaintext writes must be gone: no record may carry the raw
    // name/email variables straight onto the Gun record.
    assert.doesNotMatch(source, /record = \{\s*\n\s*id,\s*\n\s*recordType: '(?:person|business)',\s*\n\s*name,\s*\n\s*email,/);
  }
});

test('every public intake page loads SEA before its form module', () => {
  // Regression guard for the first live verification (2026-12-06): the
  // form pages loaded gun.js but not sea.js, so Gun.SEA was undefined,
  // sealing threw, and submissions silently fell back to mailto. The
  // pages must load sea.js the way the operator and CRM pages do.
  for (const pagePath of ['../human-api/index.html', '../crew-availability/index.html', '../shop-sites/index.html']) {
    const html = fs.readFileSync(new URL(pagePath, import.meta.url), 'utf8');
    assert.ok(html.includes('gun/sea.js'), `${pagePath} must load gun/sea.js`);
  }
});

test('the CRM decrypts sealed intake for the signed-in owner', () => {
  const crm = fs.readFileSync(new URL('../crm/app.js', import.meta.url), 'utf8');
  assert.ok(crm.includes("from '../intake/encrypted-intake.js'"));
  assert.ok(crm.includes('decryptIntakePayload'));
  assert.ok(crm.includes('hydrateSealedIntake'));
});
