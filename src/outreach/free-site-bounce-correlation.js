// Pure decision helper for already-parsed, trusted delivery status notifications.
// No mailbox reads, CRM writes, SMTP calls, or durable correlation storage.
// Caller must authenticate DSN provenance, persist unique request IDs and outbound
// Message-IDs, and atomically apply the deterministic touch ID with the CRM update.
// Do not use Gmail alias folding or lossy slug matching for delivery correlation.
export function correlateFreeSiteBounce(dsn, confirmations, leads, seenTouchIds = []) {
  const recipient = (v) => {
    if (typeof v !== 'string') return null;
    const m = /^([^\s@<>]+)@([a-z0-9.-]+)$/i.exec(v.trim());
    return m ? `${m[1]}@${m[2].toLowerCase()}` : null;
  };
  const messageId = (v) => typeof v === 'string' && /^<[^<>\s@]+@[^<>\s@]+>$/.test(v.trim()) ? v.trim() : null;
  const id = messageId(dsn?.originalMessageId);
  const email = recipient(dsn?.recipient);
  if (dsn?.action !== 'failed' || !/^5\.\d{1,3}\.\d{1,3}$/.test(dsn?.status ?? '') || !id || !email) return { outcome: 'ignored' };
  if (!Array.isArray(confirmations) || !Array.isArray(leads) || !Array.isArray(seenTouchIds)) return { outcome: 'unresolved' };
  const matches = confirmations.filter(c => messageId(c?.messageId) === id);
  if (matches.length !== 1) return { outcome: 'unresolved' };
  const c = matches[0];
  if (c.purpose !== 'free-site-confirmation' || recipient(c.recipient) !== email || typeof c.leadId !== 'string' || !c.leadId || typeof c.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(c.requestId)) return { outcome: 'unresolved' };
  // A reused request ID would also reuse the idempotency touch key.
  if (confirmations.filter(row => row?.requestId === c.requestId).length !== 1) return { outcome: 'unresolved' };
  const records = leads.filter(l => l?.id === c.leadId);
  if (records.length !== 1 || recipient(records[0].email) !== email) return { outcome: 'unresolved' };
  const touchId = `free-site-bounce-${c.requestId}`;
  if (seenTouchIds.includes(touchId)) return { outcome: 'duplicate', touchId };
  return { outcome: 'flag', leadId: c.leadId, touchId };
}
