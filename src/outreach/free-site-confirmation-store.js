// Draft persistence primitive. Caller owns a private, durable SQLite database,
// server-generated IDs, exact SMTP recipient/CRM identity, and retry policy.
// No SMTP, mailbox, filesystem configuration, or CRM side effects here.
export function createFreeSiteConfirmationStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS free_site_confirmations (
      request_id TEXT PRIMARY KEY NOT NULL,
      message_id TEXT UNIQUE NOT NULL,
      recipient TEXT NOT NULL,
      lead_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('reserved','sending','accepted','uncertain'))
    )
  `);
  const insert = db.prepare(
    "INSERT INTO free_site_confirmations VALUES (?, ?, ?, ?, 'reserved')"
  );
  const lookup = db.prepare(`
    SELECT request_id AS requestId, message_id AS messageId,
      recipient, lead_id AS leadId, state
    FROM free_site_confirmations WHERE request_id = ?
  `);
  const change = db.prepare(
    'UPDATE free_site_confirmations SET state = ? WHERE request_id = ? AND state = ?'
  );
  const transition = (id, from, to) => Number(change.run(to, id, from).changes) === 1;

  return {
    reserve({ requestId, messageId, recipient, leadId }) {
      if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId)
        || typeof messageId !== 'string' || !/^<[^<>\s@]+@[^<>\s@]+>$/.test(messageId)
        || typeof recipient !== 'string' || !/^[^\s@<>]+@[a-z0-9.-]+$/i.test(recipient)
        || typeof leadId !== 'string' || !leadId.trim() || leadId.length > 256) {
        throw new TypeError('Invalid confirmation correlation');
      }
      // A constraint violation must stop the send; never replace a reservation.
      insert.run(requestId, messageId, recipient, leadId);
      return requestId;
    },
    get(requestId) {
      const row = lookup.get(requestId);
      return row ? { ...row, purpose: 'free-site-confirmation' } : null;
    },
    // Only the caller winning this conditional update may invoke SMTP.
    begin(requestId) { return transition(requestId, 'reserved', 'sending'); },
    // SMTP acceptance is not delivery. A crash leaves 'sending'; do not retry it
    // automatically. Explicit uncertain state covers transport exceptions.
    markAccepted(requestId) { return transition(requestId, 'sending', 'accepted'); },
    markUncertain(requestId) { return transition(requestId, 'sending', 'uncertain'); }
  };
}
