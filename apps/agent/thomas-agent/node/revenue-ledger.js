const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const STATES = new Set(['prospect', 'verified', 'drafted', 'eligible', 'sent', 'bounced', 'replied', 'suppressed', 'failed']);
const TRANSITIONS = {
  prospect: new Set(['verified', 'suppressed', 'failed']),
  verified: new Set(['drafted', 'eligible', 'suppressed', 'failed']),
  drafted: new Set(['eligible', 'suppressed', 'failed']),
  eligible: new Set(['sent', 'suppressed', 'failed']),
  sent: new Set(['bounced', 'replied', 'suppressed', 'failed']),
  bounced: new Set(['suppressed']),
  replied: new Set(['suppressed']),
  suppressed: new Set(),
  failed: new Set(['prospect', 'verified', 'drafted', 'eligible', 'suppressed']),
};

function normalize(value) {
  return String(value || '').trim();
}

function resolveLedgerPath(filePath = process.env.THREEDVR_REVENUE_LEDGER_FILE) {
  return normalize(filePath) || path.join(process.env.THREEDVR_AUTOPILOT_STATE_DIR || path.join(process.cwd(), 'state'), 'revenue-ledger.sqlite');
}

function openLedger(options = {}) {
  const filePath = resolveLedgerPath(options.filePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS prospects (
      id TEXT PRIMARY KEY,
      contact_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      source_url TEXT NOT NULL DEFAULT '',
      contact TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL CHECK (state IN ('prospect','verified','drafted','eligible','sent','bounced','replied','suppressed','failed')),
      campaign_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS revenue_events (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      prospect_id TEXT NOT NULL REFERENCES prospects(id),
      type TEXT NOT NULL,
      from_state TEXT NOT NULL DEFAULT '',
      to_state TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS revenue_runs (
      id TEXT PRIMARY KEY,
      trigger_id TEXT NOT NULL UNIQUE,
      release_sha TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed')),
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL DEFAULT '',
      summary_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS delivery_attempts (
      id TEXT PRIMARY KEY,
      attempt_key TEXT NOT NULL UNIQUE,
      prospect_id TEXT NOT NULL REFERENCES prospects(id),
      status TEXT NOT NULL CHECK (status IN ('in_flight','acknowledged','failed')),
      message_id TEXT NOT NULL DEFAULT '',
      transport TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projection_outbox (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      prospect_id TEXT NOT NULL REFERENCES prospects(id),
      event_id TEXT NOT NULL REFERENCES revenue_events(id),
      destination TEXT NOT NULL CHECK (destination IN ('crm')),
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  return db;
}

function reserveDeliveryAttempt(db, { attemptId, prospectId } = {}) {
  const key = normalize(attemptId);
  const prospect = normalize(prospectId);
  if (!key || !prospect) throw new Error('attemptId and prospectId are required');
  // A new attempt key must not bypass a reservation left by a dead worker.
  // Serialize the check and insert across SQLite connections.
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('SELECT * FROM delivery_attempts WHERE attempt_key = ?').get(key);
    if (existing && existing.prospect_id !== prospect) throw new Error('Delivery attempt belongs to another prospect');
    if (existing) {
      db.exec('COMMIT');
      return { attempt: existing, replayed: true };
    }
    // Recheck authoritative state while holding the same writer reservation.
    // A candidate may have been suppressed or sent since it was prepared.
    const current = getProspect(db, prospect);
    if (!current || current.state !== 'eligible') throw new Error('Prospect is not eligible for a new delivery attempt');
    // Never reserve a new send against an unresolved historical email alias.
    if (current.contact) findProspectByContact(db, current.contact);
    const ambiguous = db.prepare("SELECT 1 FROM delivery_attempts WHERE prospect_id = ? AND status = 'in_flight' LIMIT 1").get(prospect);
    if (ambiguous) throw new Error('Previous delivery attempt is ambiguous; reconciliation required');
    const now = new Date().toISOString();
    const attempt = {
      id: randomUUID(), attempt_key: key, prospect_id: prospect, status: 'in_flight',
      message_id: '', transport: '', error: '', created_at: now, updated_at: now,
    };
    db.prepare(`INSERT INTO delivery_attempts
      (id, attempt_key, prospect_id, status, message_id, transport, error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...Object.values(attempt));
    db.exec('COMMIT');
    return { attempt, replayed: false };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function finishDeliveryAttempt(db, { attemptId, status, messageId = '', transport = '', error = '' } = {}) {
  if (!['acknowledged', 'failed'].includes(status)) throw new Error('delivery status must be acknowledged or failed');
  const result = db.prepare(`UPDATE delivery_attempts
    SET status = ?, message_id = ?, transport = ?, error = ?, updated_at = ?
    WHERE attempt_key = ? AND status = 'in_flight'`)
    .run(status, normalize(messageId), normalize(transport), normalize(error), new Date().toISOString(), normalize(attemptId));
  if (!result.changes) throw new Error('Delivery attempt was not in flight');
  return db.prepare('SELECT * FROM delivery_attempts WHERE attempt_key = ?').get(normalize(attemptId));
}

function acknowledgedDeliveryCount(db, { since = '', campaignId = '' } = {}) {
  const values = [normalize(since)];
  let campaign = '';
  if (normalize(campaignId)) {
    campaign = ' AND p.campaign_id = ?';
    values.push(normalize(campaignId));
  }
  return db.prepare(`SELECT COUNT(*) AS total FROM delivery_attempts d
    JOIN prospects p ON p.id = d.prospect_id
    WHERE d.status = 'acknowledged' AND d.updated_at >= ?${campaign}`).get(...values).total;
}

function contactKey({ contact, sourceUrl, name } = {}) {
  const contactValue = normalize(contact).toLowerCase();
  if (contactValue) return `contact:${contactValue}`;
  return `source:${normalize(sourceUrl).toLowerCase()}|name:${normalize(name).toLowerCase()}`;
}

// Only bare email addresses and simple mailto aliases share an identity.
// Keep historical keys readable without rewriting their events or receipts.
function emailContactKeys(contact) {
  const value = normalize(contact).toLowerCase().replace(/^mailto:/i, '');
  if (!/^[^\s@?#:]+@[^\s@?#:]+\.[^\s@?#:]+$/.test(value)) return null;
  return [contactKey({ contact: value }), contactKey({ contact: 'mailto:' + value })];
}

function lookupContactKeys(db, keys) {
  const rows = db.prepare(`SELECT * FROM prospects WHERE contact_key IN (${keys.map(() => '?').join(',')}) LIMIT 2`).all(...keys);
  if (rows.length > 1) throw new Error('Ambiguous prospect contact; reconciliation required');
  return rows[0] || null;
}

function getProspect(db, id) {
  return db.prepare('SELECT * FROM prospects WHERE id = ?').get(id) || null;
}

function createProspect(db, input = {}) {
  const now = new Date().toISOString();
  const keys = emailContactKeys(input.contact) || [contactKey(input)];
  const key = keys[0];
  const existing = lookupContactKeys(db, keys);
  if (existing) return { prospect: existing, created: false };
  const prospect = {
    id: normalize(input.id) || randomUUID(), contact_key: key, name: normalize(input.name) || 'Unknown',
    source_url: normalize(input.sourceUrl), contact: normalize(input.contact), state: 'prospect',
    campaign_id: normalize(input.campaignId), created_at: now, updated_at: now,
  };
  // Concurrent discovery/import can insert the same contact after our read.
  // Resolve only the contact-key conflict; never overwrite the winning row or
  // swallow an unrelated ID collision or other integrity failure.
  const inserted = db.prepare(`INSERT INTO prospects (id, contact_key, name, source_url, contact, state, campaign_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(contact_key) DO NOTHING`).run(...Object.values(prospect));
  if (!inserted.changes) {
    const winner = lookupContactKeys(db, keys);
    if (!winner) throw new Error('Concurrent prospect no longer available');
    return { prospect: winner, created: false };
  }
  return { prospect, created: true };
}

function transitionProspect(db, input = {}) {
  const id = normalize(input.prospectId);
  const toState = normalize(input.toState);
  const idempotencyKey = normalize(input.idempotencyKey);
  if (!id || !STATES.has(toState) || !idempotencyKey) throw new Error('prospectId, valid toState, and idempotencyKey are required');
  const type = normalize(input.type) || 'state_transition';
  const payloadJson = JSON.stringify(input.payload || {});
  const guarded = input.expectedFromState !== undefined;
  if (guarded && !STATES.has(input.expectedFromState)) throw new Error('Invalid expected source state');
  // Serialize replay validation, source-state validation and the outbox write.
  // Reading before BEGIN IMMEDIATE could let a stale draft overwrite a newer state.
  db.exec('BEGIN IMMEDIATE');
  try {
    const replay = db.prepare('SELECT * FROM revenue_events WHERE idempotency_key = ?').get(idempotencyKey);
    const prospect = getProspect(db, id);
    if (!prospect) throw new Error(`Unknown prospect: ${id}`);
    if (input.expectedSourceUrl !== undefined && prospect.source_url !== input.expectedSourceUrl) {
      throw new Error('Verified prospect binding required');
    }
    if (replay) {
      if (replay.prospect_id !== id || replay.to_state !== toState || replay.type !== type
          || (guarded && (replay.from_state !== input.expectedFromState || replay.payload_json !== payloadJson))) {
        throw new Error('Revenue event idempotency conflict');
      }
      db.exec('COMMIT');
      return { event: replay, replayed: true, prospect };
    }
    if (guarded && prospect.state !== input.expectedFromState) throw new Error('Prospect expected state changed');
    if (!TRANSITIONS[prospect.state].has(toState)) throw new Error(`Invalid transition: ${prospect.state} -> ${toState}`);
    const now = new Date().toISOString();
    const event = { id: randomUUID(), idempotency_key: idempotencyKey, prospect_id: id, type, from_state: prospect.state, to_state: toState, payload_json: payloadJson, created_at: now };
    db.prepare('UPDATE prospects SET state = ?, updated_at = ? WHERE id = ?').run(toState, now, id);
    db.prepare(`INSERT INTO revenue_events (id, idempotency_key, prospect_id, type, from_state, to_state, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(...Object.values(event));
    db.prepare(`INSERT INTO projection_outbox (id, idempotency_key, prospect_id, event_id, destination, payload_json, status, attempts, last_error, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'crm', ?, 'pending', 0, '', ?, ?)`)
      .run(randomUUID(), `crm:${idempotencyKey}`, id, event.id, JSON.stringify({ prospectId: id, state: toState, eventId: event.id }), now, now);
    const updated = getProspect(db, id);
    db.exec('COMMIT');
    return { event, replayed: false, prospect: updated };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function startRun(db, { triggerId, releaseSha } = {}) {
  const trigger = normalize(triggerId);
  if (!trigger) throw new Error('triggerId is required');
  const run = { id: randomUUID(), trigger_id: trigger, release_sha: normalize(releaseSha) || 'unknown', status: 'running', started_at: new Date().toISOString(), finished_at: '', summary_json: '{}' };
  // Claim the trigger atomically across processes. A competing or restarted
  // worker gets the existing receipt, never permission to execute it again.
  const result = db.prepare(`INSERT INTO revenue_runs
    (id, trigger_id, release_sha, status, started_at, finished_at, summary_json)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(trigger_id) DO NOTHING`).run(...Object.values(run));
  if (result.changes) return { run, replayed: false };
  const replay = db.prepare('SELECT * FROM revenue_runs WHERE trigger_id = ?').get(trigger);
  if (!replay) throw new Error('Existing run receipt unavailable');
  return { run: replay, replayed: true };
}

function finishRun(db, { runId, status, summary } = {}) {
  if (!['succeeded', 'failed'].includes(status)) throw new Error('status must be succeeded or failed');
  const result = db.prepare('UPDATE revenue_runs SET status = ?, finished_at = ?, summary_json = ? WHERE id = ? AND status = ?')
    .run(status, new Date().toISOString(), JSON.stringify(summary || {}), normalize(runId), 'running');
  if (!result.changes) throw new Error('Run was not active or does not exist');
  return db.prepare('SELECT * FROM revenue_runs WHERE id = ?').get(normalize(runId));
}

function findProspectByContact(db, contact) {
  const value = normalize(contact);
  if (!value) return null;
  return lookupContactKeys(db, emailContactKeys(value) || [contactKey({ contact: value })]);
}

function pendingProjections(db, limit = 100) {
  return db.prepare("SELECT * FROM projection_outbox WHERE status IN ('pending','failed') ORDER BY created_at, id LIMIT ?")
    .all(Math.max(1, Number(limit) || 100));
}

function finishProjection(db, { id, status, error = '' } = {}) {
  if (!['succeeded', 'failed'].includes(status)) throw new Error('projection status must be succeeded or failed');
  const result = db.prepare(`UPDATE projection_outbox
    SET status = ?, attempts = attempts + 1, last_error = ?, updated_at = ? WHERE id = ?`)
    .run(status, normalize(error), new Date().toISOString(), normalize(id));
  if (!result.changes) throw new Error('Projection does not exist');
  return db.prepare('SELECT * FROM projection_outbox WHERE id = ?').get(normalize(id));
}

// Imports are an auditable backfill, not normal lifecycle transitions. A legacy
// CSV only tells us its current outcome; it must not invent historical events.
function importProspectState(db, input = {}) {
  const id = normalize(input.prospectId);
  const toState = normalize(input.toState);
  const idempotencyKey = normalize(input.idempotencyKey);
  if (!id || !STATES.has(toState) || !idempotencyKey) throw new Error('prospectId, valid toState, and idempotencyKey are required');
  // The legacy backfill must not overwrite a newer authoritative state.
  // Acquire the writer reservation before reading either replay or prospect.
  db.exec('BEGIN IMMEDIATE');
  try {
    const replay = db.prepare('SELECT * FROM revenue_events WHERE idempotency_key = ?').get(idempotencyKey);
    const prospect = getProspect(db, id);
    if (!prospect) throw new Error(`Unknown prospect: ${id}`);
    if (replay) {
      if (replay.prospect_id !== id || replay.to_state !== toState || replay.type !== 'legacy_import') {
        throw new Error('Revenue event idempotency conflict');
      }
      db.exec('COMMIT');
      return { event: replay, replayed: true, prospect };
    }
    if (prospect.state !== 'prospect' && prospect.state !== toState) throw new Error(`Cannot import ${toState} over existing ${prospect.state} state`);
    if (prospect.state === toState) {
      db.exec('COMMIT');
      return { event: null, replayed: true, prospect };
    }
    const now = new Date().toISOString();
    const event = { id: randomUUID(), idempotency_key: idempotencyKey, prospect_id: id, type: 'legacy_import', from_state: prospect.state, to_state: toState, payload_json: JSON.stringify(input.payload || {}), created_at: now };
    db.prepare('UPDATE prospects SET state = ?, updated_at = ? WHERE id = ?').run(toState, now, id);
    db.prepare(`INSERT INTO revenue_events (id, idempotency_key, prospect_id, type, from_state, to_state, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(...Object.values(event));
    db.prepare(`INSERT INTO projection_outbox (id, idempotency_key, prospect_id, event_id, destination, payload_json, status, attempts, last_error, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'crm', ?, 'pending', 0, '', ?, ?)`)
      .run(randomUUID(), `crm:${idempotencyKey}`, id, event.id, JSON.stringify({ prospectId: id, state: toState, eventId: event.id, source: 'legacy_import' }), now, now);
    const updated = getProspect(db, id);
    db.exec('COMMIT');
    return { event, replayed: false, prospect: updated };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

module.exports = { STATES, TRANSITIONS, acknowledgedDeliveryCount, contactKey, createProspect, findProspectByContact, finishDeliveryAttempt, finishProjection, finishRun, getProspect, importProspectState, openLedger, pendingProjections, reserveDeliveryAttempt, resolveLedgerPath, startRun, transitionProspect };
