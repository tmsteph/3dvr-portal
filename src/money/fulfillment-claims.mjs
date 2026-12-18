import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';

// Caller owns a private, persistent DB path on the single active writer.
// No automatic expiry: a crash after POST can leave the outcome ambiguous.
export function openFulfillmentClaims(path) {
  if (typeof path !== 'string' || !path || path === ':memory:') throw new Error('Persistent claim database required');
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS fulfillment_claims (
      session_key TEXT PRIMARY KEY, token TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','recorded')),
      issue_number INTEGER, updated_at TEXT NOT NULL
    );`);
  const key = session => {
    if (typeof session !== 'string' || !/^cs_[A-Za-z0-9_]+$/.test(session)) throw new Error('Invalid checkout session');
    return createHash('sha256').update(session).digest('hex');
  };
  const get = db.prepare('SELECT status, issue_number FROM fulfillment_claims WHERE session_key=?');
  const insert = db.prepare("INSERT INTO fulfillment_claims VALUES (?, ?, 'pending', NULL, ?) ON CONFLICT(session_key) DO NOTHING");
  const record = db.prepare("UPDATE fulfillment_claims SET status='recorded',issue_number=?,updated_at=? WHERE session_key=? AND token=? AND status='pending'");
  return {
    claim(session) {
      const id = key(session), token = randomUUID();
      if (insert.run(id, token, new Date().toISOString()).changes === 1) return { status: 'acquired', token };
      const row = get.get(id);
      return row.status === 'recorded' ? { status: 'recorded', issueNumber: row.issue_number } : { status: 'reconcile-required' };
    },
    record(session, token, issueNumber) {
      if (!Number.isSafeInteger(issueNumber) || issueNumber <= 0) throw new Error('Invalid issue number');
      if (record.run(issueNumber, new Date().toISOString(), key(session), token).changes !== 1) throw new Error('Claim not owned or already recorded');
    },
    close() { db.close(); }
  };
}
