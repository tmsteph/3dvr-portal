import { createHash, randomUUID } from 'node:crypto';
import { createFreeSiteConfirmationStore } from './free-site-confirmation-store.js';
import { sendReservedFreeSiteConfirmation } from './free-site-confirmation-send.js';

// Draft: a private, durable DB owned by the intake service. No production setup
// or legacy CRM migration here. Client key is a replay token, not a lead ID.
export function createFreeSiteIntakeStore(db) {
  const confirmations = createFreeSiteConfirmationStore(db);
  db.exec(
    "CREATE TABLE IF NOT EXISTS free_site_lead_identity (recipient TEXT PRIMARY KEY NOT NULL, lead_id TEXT UNIQUE NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS free_site_intakes (client_key TEXT PRIMARY KEY NOT NULL, payload_hash TEXT NOT NULL, request_id TEXT UNIQUE NOT NULL, owner_recipient TEXT NOT NULL, owner_message_id TEXT UNIQUE NOT NULL, owner_state TEXT NOT NULL CHECK(owner_state IN ('reserved','sending','accepted','uncertain')));"
  );
  const lookup = db.prepare("SELECT payload_hash AS payloadHash, request_id AS requestId, owner_recipient AS recipient, owner_message_id AS messageId, owner_state AS state FROM free_site_intakes WHERE client_key = ?");
  const ownerLookup = db.prepare("SELECT request_id AS requestId, owner_recipient AS recipient, owner_message_id AS messageId, owner_state AS state FROM free_site_intakes WHERE request_id = ?");
  const leadInsert = db.prepare("INSERT INTO free_site_lead_identity VALUES (?, ?) ON CONFLICT(recipient) DO NOTHING");
  const leadLookup = db.prepare("SELECT lead_id AS leadId FROM free_site_lead_identity WHERE recipient = ?");
  const insert = db.prepare("INSERT INTO free_site_intakes VALUES (?, ?, ?, ?, ?, 'reserved')");
  const change = db.prepare("UPDATE free_site_intakes SET owner_state = ? WHERE request_id = ? AND owner_state = ?");
  const transition = (id, from, to) => Number(change.run(to, id, from).changes) === 1;
  const owners = {
    get: id => ownerLookup.get(id) ?? null,
    begin: id => transition(id, 'reserved', 'sending'),
    markAccepted: id => transition(id, 'sending', 'accepted'),
    markUncertain: id => transition(id, 'sending', 'uncertain')
  };
  function normalizeIntake({ clientKey, name, email, offer, owner }) {
    // Caller passes the same validated, normalized fields used to compose mail.
    if (typeof clientKey !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(clientKey)
      || ![name,email,offer,owner].every(v => typeof v === 'string' && v.length > 0)
      || name.length > 120 || offer.length > 1600 || email.length > 254 || owner.length > 254
      || ![email,owner].every(v => /^[^\s@<>]+@[a-z0-9.-]+$/i.test(v))) throw new TypeError('Invalid intake');
    clientKey = clientKey.toLowerCase();
    const normalize = v => v.replace(/@([^@]+)$/, (_, domain) => '@' + domain.toLowerCase());
    email = normalize(email);
    owner = normalize(owner);
    const hash = createHash('sha256').update(JSON.stringify([name,email,offer,owner])).digest('hex');
    return { clientKey, email, owner, hash };
  }
  // This path never reserves, claims or sends mail. Only exact matching
  // payloads can read back a terminal or in-flight outcome.
  function replayStatus(input) {
    const { clientKey, hash } = normalizeIntake(input);
    const existing = lookup.get(clientKey);
    if (!existing) return 'missing';
    if (existing.payloadHash !== hash) return 'conflict';
    const confirmation = confirmations.get(existing.requestId);
    if (!confirmation) return 'pending';
    if (existing.state === 'reserved') return 'requires-send';
    if (existing.state !== 'accepted') return 'pending';
    if (confirmation.state === 'reserved') return 'requires-send';
    return confirmation.state === 'accepted' ? 'accepted' : 'pending';
  }
  function reserve(input) {
    const { clientKey, email, owner, hash } = normalizeIntake(input);
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = lookup.get(clientKey);
      if (existing) {
        const result = existing.payloadHash === hash
          ? { outcome: 'existing', requestId: existing.requestId }
          : { outcome: 'conflict' };
        db.exec('COMMIT');
        return result;
      }
      const requestId = randomUUID();
      leadInsert.run(email, 'lead-free-site-' + randomUUID());
      const { leadId } = leadLookup.get(email);
      insert.run(clientKey, hash, requestId, owner, '<owner-' + requestId + '@3dvr.tech>');
      confirmations.reserve({ requestId, leadId, recipient: email, messageId: '<confirm-' + requestId + '@3dvr.tech>' });
      db.exec('COMMIT');
      return { outcome: 'reserved', requestId };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return { reserve, replayStatus, owners, confirmations };
}

// Accept only exact SMTP envelopes. One owner claim and one confirmation claim.
// Recovery never retries a sending/uncertain envelope, even after restart.
export async function sendFreeSiteIntake({ store, requestId, transport, ownerMail, confirmationMail }) {
  const owner = store.owners.get(requestId);
  const confirmation = store.confirmations.get(requestId);
  if (!owner || !confirmation) return { outcome: 'missing' };
  if (owner.state === 'reserved') {
    await sendReservedFreeSiteConfirmation({ ...ownerMail, store: store.owners, requestId, transport });
  }
  if (store.owners.get(requestId)?.state !== 'accepted') return { outcome: 'owner-pending' };
  if (store.confirmations.get(requestId)?.state === 'reserved') {
    await sendReservedFreeSiteConfirmation({ ...confirmationMail, store: store.confirmations, requestId, transport });
  }
  return { outcome: store.confirmations.get(requestId)?.state === 'accepted' ? 'accepted' : 'confirmation-pending' };
}
