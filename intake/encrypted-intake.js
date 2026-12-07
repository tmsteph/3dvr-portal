// Owner-scoped encrypted intake for the portal's public lead forms.
//
// Why this exists: the public forms (Human API, Crew Availability, Shop
// Sites) write into the shared Gun CRM roots ('3dvr-crm' records and the
// 'crm-touch-log' touch log). Those roots are readable by any relay client,
// so a submission used to publish the sender's name, contact details, task,
// location, and schedule in plaintext (Codex review on PR #4141, P1).
//
// The fix keeps the same Gun roots and record ids, but seals every personal
// field to the portal owner before anything is put:
//
//   - The form generates a throwaway SEA pair per submission.
//   - SEA.secret(ownerEpub, throwawayPair) derives a one-time shared secret
//     only the owner's private key can reproduce.
//   - The personal payload is SEA.encrypt'ed with that secret and stored as
//     an opaque box: { v, alg, epub (throwaway), ct (ciphertext) }.
//   - A relay client without the owner's key sees only ciphertext plus
//     generic metadata (source, tags, status, timestamps).
//   - The owner read path (crm/app.js, signed in as the owner) derives the
//     same secret with SEA.secret(box.epub, ownerPair) and decrypts.
//
// This is the standard Gun SEA "box" pattern, the same SEA the portal
// already uses for account-scoped sync (operator/sync.js, forge.js); the
// owner's epub is public key material, already published on the owner's
// Gun user node, so embedding it here discloses nothing.
//
// If SEA is unavailable or sealing fails, callers must fall back to the
// form's prepared mailto link instead of storing plaintext.

export const INTAKE_OWNER_PUB =
  'Cg-NVNIbxWPDBqX7OmllJQqjxy2t3KA_U2DqQBjcPQ8.1fppECqamDOHh2tKt1G5t8Yd21NjBCZ3C6qunST3lvg';
export const INTAKE_OWNER_EPUB =
  'N7QorFD0LSGMfSb8nxmhLrPP7vXgPDIwBNtbgjOZR_Y.1WZSj_ixsMunZuBnCJYCgngWAQRTk0mNqv_ayvE5IFo';

export const INTAKE_BOX_ALG = 'sea-box-v1';
export const INTAKE_SEALED_NOTE =
  'Encrypted intake — sign in to the CRM as the owner to read the details.';

// Seal a personal payload for the owner. Returns the box object; store
// JSON.stringify(box) on the Gun record's `intakeBox` field.
export async function encryptIntakePayload(SEA, payload, ownerEpub = INTAKE_OWNER_EPUB) {
  if (!SEA || typeof SEA.pair !== 'function' || typeof SEA.secret !== 'function'
    || typeof SEA.encrypt !== 'function') {
    throw new Error('SEA is unavailable; refusing to store intake unsealed.');
  }
  const ephemeral = await SEA.pair();
  const secret = await SEA.secret(ownerEpub, ephemeral);
  if (!secret) {
    throw new Error('SEA could not derive the intake secret.');
  }
  const ct = await SEA.encrypt(JSON.stringify(payload), secret);
  if (!ct) {
    throw new Error('SEA could not encrypt the intake payload.');
  }
  return { v: 1, alg: INTAKE_BOX_ALG, epub: ephemeral.epub, ct };
}

// Open a sealed intake box with the owner's SEA pair. Returns the parsed
// payload, or null when the pair is not the owner's (or the box is not an
// intake box). Never throws on a wrong key: SEA.decrypt simply fails.
export async function decryptIntakePayload(SEA, ownerPair, box) {
  if (!SEA || typeof SEA.secret !== 'function' || typeof SEA.decrypt !== 'function') {
    return null;
  }
  if (!ownerPair || !ownerPair.epub || !ownerPair.epriv) {
    return null;
  }
  let parsed = box;
  if (typeof box === 'string') {
    try {
      parsed = JSON.parse(box);
    } catch {
      return null;
    }
  }
  if (!parsed || parsed.alg !== INTAKE_BOX_ALG || !parsed.ct || !parsed.epub) {
    return null;
  }
  try {
    const secret = await SEA.secret(parsed.epub, ownerPair);
    if (!secret) return null;
    const plain = await SEA.decrypt(parsed.ct, secret);
    if (!plain) return null;
    return typeof plain === 'string' ? JSON.parse(plain) : plain;
  } catch {
    return null;
  }
}

// Collision-resistant record id suffix. The old ids were a bare slug of the
// contact, so a second submission from the same contact overwrote the first
// (Codex reviews on PR #4141 and #4144, P2). Time plus random entropy makes
// every submission its own record; the prefix keeps records grouped by
// source in the CRM.
export function buildIntakeId(prefix, now = Date.now(), random = Math.random()) {
  const timePart = Math.max(0, Math.floor(now)).toString(36);
  const randomPart = Math.floor(Math.abs(random) * 36 ** 6)
    .toString(36)
    .padStart(6, '0');
  return `${prefix}-${timePart}-${randomPart}`;
}
