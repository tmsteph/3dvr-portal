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
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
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

function reserveDeliveryAttempt(db, { attemptId, prospectId, quota } = {}) {
  const key = normalize(attemptId);
  const prospect = normalize(prospectId);
  if (!key || !prospect) throw new Error('attemptId and prospectId are required');
  // Serialize the lookup and reservation across worker connections. An uncertain
  // send is quarantined by prospect, not just by the caller's attempt key.
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('SELECT * FROM delivery_attempts WHERE attempt_key = ?').get(key);
    if (existing && existing.prospect_id !== prospect) throw new Error('Delivery attempt key conflict');
    const pending = existing || db.prepare("SELECT * FROM delivery_attempts WHERE prospect_id = ? AND status = 'in_flight' ORDER BY created_at, id LIMIT 1").get(prospect);
    if (pending) {
      db.exec('COMMIT');
      return { attempt: pending, replayed: true };
    }
    // Check eligibility under the same write lock as the reservation, before
    // invoking any sender. Existing keys remain readable for reconciliation.
    const current = db.prepare('SELECT state, campaign_id FROM prospects WHERE id = ?').get(prospect);
    if (!current || current.state !== 'eligible') throw new Error('Prospect is not eligible for delivery');
    // Pending or ambiguous deliveries consume capacity until reconciled, even
    // across UTC midnight. Check both limits under the reservation write lock.
    if (quota !== undefined) {
      const { dailyLimit, campaignLimit } = quota;
      if (![dailyLimit, campaignLimit].every(n => Number.isSafeInteger(n) && n >= 0)) {
        throw new Error('Invalid delivery quota');
      }
      const day = new Date();
      day.setUTCHours(0, 0, 0, 0);
      const dailyUsed = db.prepare("SELECT COUNT(*) AS total FROM delivery_attempts WHERE status = 'in_flight' OR (status = 'acknowledged' AND updated_at >= ?)").get(day.toISOString()).total;
      const campaignUsed = db.prepare("SELECT COUNT(*) AS total FROM delivery_attempts d JOIN prospects p ON p.id = d.prospect_id WHERE p.campaign_id = ? AND d.status IN ('in_flight','acknowledged')").get(current.campaign_id).total;
      if (dailyUsed >= dailyLimit || campaignUsed >= campaignLimit) {
        db.exec('COMMIT');
        return { blocked: true, reason: 'quota exhausted', dailyUsed, campaignUsed };
      }
    }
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
  } catch (error) { db.exec('ROLLBACK'); throw error; }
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

function getProspect(db, id) {
  return db.prepare('SELECT * FROM prospects WHERE id = ?').get(id) || null;
}

function createProspect(db, input = {}) {
  const now = new Date().toISOString();
  const key = contactKey(input);
  // Preserve existing contact keys, but recognize the bare-email/mailto alias
  // before inserting another prospect for the same address.
  const existing = db.prepare('SELECT * FROM prospects WHERE contact_key = ?').get(key)
    || (normalize(input.contact) ? findProspectByContact(db, input.contact) : null);
  if (existing) return { prospect: existing, created: false };
  const prospect = {
    id: normalize(input.id) || randomUUID(), contact_key: key, name: normalize(input.name) || 'Unknown',
    source_url: normalize(input.sourceUrl), contact: normalize(input.contact), state: 'prospect',
    campaign_id: normalize(input.campaignId), created_at: now, updated_at: now,
  };
  db.prepare(`INSERT INTO prospects (id, contact_key, name, source_url, contact, state, campaign_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...Object.values(prospect));
  return { prospect, created: true };
}

function transitionProspect(db, input = {}, beforeCommit) {
  const id = normalize(input.prospectId);
  const toState = normalize(input.toState);
  const idempotencyKey = normalize(input.idempotencyKey);
  if (!id || !STATES.has(toState) || !idempotencyKey) throw new Error('prospectId, valid toState, and idempotencyKey are required');
  const replay = db.prepare('SELECT * FROM revenue_events WHERE idempotency_key = ?').get(idempotencyKey);
  if (replay) {
    if (replay.prospect_id !== id || replay.to_state !== toState ||
        replay.type !== (normalize(input.type) || 'state_transition')) {
      throw new Error('Revenue event idempotency key conflict');
    }
    return { event: replay, replayed: true, prospect: getProspect(db, id) };
  }
  const prospect = getProspect(db, id);
  if (!prospect) throw new Error(`Unknown prospect: ${id}`);
  if (!TRANSITIONS[prospect.state].has(toState)) throw new Error(`Invalid transition: ${prospect.state} -> ${toState}`);
  const now = new Date().toISOString();
  const event = { id: randomUUID(), idempotency_key: idempotencyKey, prospect_id: id, type: normalize(input.type) || 'state_transition', from_state: prospect.state, to_state: toState, payload_json: JSON.stringify(input.payload || {}), created_at: now };
  db.exec('BEGIN IMMEDIATE');
  try {
    const changed = db.prepare('UPDATE prospects SET state = ?, updated_at = ? WHERE id = ? AND state = ?').run(toState, now, id, prospect.state);
    if (changed.changes !== 1) throw new Error('Prospect state changed concurrently; re-read before retrying');
    db.prepare(`INSERT INTO revenue_events (id, idempotency_key, prospect_id, type, from_state, to_state, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(...Object.values(event));
    db.prepare(`INSERT INTO projection_outbox (id, idempotency_key, prospect_id, event_id, destination, payload_json, status, attempts, last_error, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'crm', ?, 'pending', 0, '', ?, ?)`)
      .run(randomUUID(), `crm:${idempotencyKey}`, id, event.id, JSON.stringify({ prospectId: id, state: toState, eventId: event.id }), now, now);
    if (beforeCommit) beforeCommit();
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { event, replayed: false, prospect: getProspect(db, id) };
}

function startRun(db, { triggerId, releaseSha } = {}) {
  const trigger = normalize(triggerId);
  if (!trigger) throw new Error('triggerId is required');
  const replay = db.prepare('SELECT * FROM revenue_runs WHERE trigger_id = ?').get(trigger);
  if (replay) return { run: replay, replayed: true };
  const run = { id: randomUUID(), trigger_id: trigger, release_sha: normalize(releaseSha) || 'unknown', status: 'running', started_at: new Date().toISOString(), finished_at: '', summary_json: '{}' };
  db.prepare('INSERT INTO revenue_runs (id, trigger_id, release_sha, status, started_at, finished_at, summary_json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(...Object.values(run));
  return { run, replayed: false };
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
  const keys = [contactKey({ contact: value })];
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) keys.push(contactKey({ contact: `mailto:${value}` }));
  if (/^mailto:/i.test(value)) keys.push(contactKey({ contact: value.replace(/^mailto:/i, '') }));
  return db.prepare(`SELECT * FROM prospects WHERE contact_key IN (${keys.map(() => '?').join(',')}) LIMIT 1`).get(...new Set(keys)) || null;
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
  const replay = db.prepare('SELECT * FROM revenue_events WHERE idempotency_key = ?').get(idempotencyKey);
  if (replay) {
    if (replay.prospect_id !== id || replay.to_state !== toState || replay.type !== 'legacy_import') {
      throw new Error('Revenue event idempotency key conflict');
    }
    return { event: replay, replayed: true, prospect: getProspect(db, id) };
  }
  const prospect = getProspect(db, id);
  if (!prospect) throw new Error(`Unknown prospect: ${id}`);
  if (prospect.state !== 'prospect' && prospect.state !== toState) throw new Error(`Cannot import ${toState} over existing ${prospect.state} state`);
  if (prospect.state === toState) return { event: null, replayed: true, prospect };
  const now = new Date().toISOString();
  const event = { id: randomUUID(), idempotency_key: idempotencyKey, prospect_id: id, type: 'legacy_import', from_state: prospect.state, to_state: toState, payload_json: JSON.stringify(input.payload || {}), created_at: now };
  db.exec('BEGIN IMMEDIATE');
  try {
    const changed = db.prepare('UPDATE prospects SET state = ?, updated_at = ? WHERE id = ? AND state = ?').run(toState, now, id, prospect.state);
    if (changed.changes !== 1) throw new Error('Prospect state changed concurrently; re-read before retrying');
    db.prepare(`INSERT INTO revenue_events (id, idempotency_key, prospect_id, type, from_state, to_state, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(...Object.values(event));
    db.prepare(`INSERT INTO projection_outbox (id, idempotency_key, prospect_id, event_id, destination, payload_json, status, attempts, last_error, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'crm', ?, 'pending', 0, '', ?, ?)`)
      .run(randomUUID(), `crm:${idempotencyKey}`, id, event.id, JSON.stringify({ prospectId: id, state: toState, eventId: event.id, source: 'legacy_import' }), now, now);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { event, replayed: false, prospect: getProspect(db, id) };
}

// Dry-run only: the caller must supply the authenticated tenant from the
// server verifier and a separately configured owner for this single-owner ledger.
// A signed candidate is not a verified source or authorization to contact.
async function previewHostedProspectImport(db, { store, tenantId, ledgerOwnerTenantId, taskId } = {}) {
  if (typeof tenantId !== 'string' || !tenantId.startsWith('sea:') ||
      tenantId.length <= 4 || tenantId !== ledgerOwnerTenantId ||
      !store || typeof store.get !== 'function') return { status: 'unauthorized' };
  if (typeof taskId !== 'string' || !/^[a-f0-9-]{36}$/.test(taskId)) return { status: 'unavailable' };
  const task = await store.get(tenantId, taskId);
  if (!task || task.tenantId !== tenantId || task.id !== taskId ||
      task.kind !== 'prospect-review' || task.status !== 'completed') return { status: 'unavailable' };
  let candidate, result;
  try { candidate = JSON.parse(task.prospect); result = JSON.parse(task.result); }
  catch { return { status: 'invalid_receipt' }; }
  const item = result?.workItem;
  const meta = item?.metadata;
  if (result?.kind !== 'prospect-review' || result.qualified !== false || result.sent !== false ||
      result.approvalRequired !== true || item?.id !== taskId || item?.state !== 'waiting_human' ||
      item?.humanCheckpoint?.status !== 'required' || meta?.stage !== 'research' ||
      meta.sourceVerified !== false || meta.sent !== false || meta.approvalRequired !== true ||
      meta.nextFollowUpAt !== null || !Array.isArray(item.evidence) || item.evidence.length !== 0 ||
      !candidate || typeof candidate.name !== 'string' || typeof candidate.source !== 'string' ||
      candidate.name.trim() !== meta.leadName || candidate.source.trim() !== meta.candidateSource) {
    return { status: 'invalid_receipt' };
  }
  const canonicalSource = value => {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password) return '';
      url.hash = '';
      for (const key of [...url.searchParams.keys()]) {
        if (/^utm_/i.test(key) || ['fbclid', 'gclid'].includes(key.toLowerCase())) url.searchParams.delete(key);
      }
      url.searchParams.sort();
      return url.href;
    } catch { return ''; }
  };
  const sourceUrl = canonicalSource(candidate.source);
  const name = candidate.name.trim();
  if (!sourceUrl || !name) return { status: 'invalid_receipt' };
  // Existing contact-key dedup alone misses candidates with no contact route.
  // Hold ambiguous matches rather than overwrite an existing lead or paid history.
  const matched = db.prepare('SELECT id, name, source_url FROM prospects').all().some(row =>
    canonicalSource(row.source_url) === sourceUrl || normalize(row.name).toLowerCase() === name.toLowerCase());
  if (matched) return { status: 'duplicate_or_review' };
  return { status: 'review_required', candidate: { name, sourceUrl }, taskId,
    sourceVerified: false, qualified: false, sent: false, approvalRequired: true };
}

module.exports = { previewHostedProspectImport, STATES, TRANSITIONS, acknowledgedDeliveryCount, contactKey, createProspect, findProspectByContact, finishDeliveryAttempt, finishProjection, finishRun, getProspect, importProspectState, openLedger, pendingProjections, reserveDeliveryAttempt, resolveLedgerPath, startRun, transitionProspect };
