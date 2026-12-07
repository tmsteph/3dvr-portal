// Draft adapter: requires a server-owned, already reserved confirmation identity.
// Never auto-retry an ambiguous SMTP result, and never claim final delivery.
export async function sendReservedFreeSiteConfirmation({ store, requestId, transport, from, replyTo, subject, text }) {
  const row = store.get(requestId);
  if (!row) return { outcome: 'missing' };
  if (row.state !== 'reserved' || !store.begin(requestId)) return { outcome: 'not-claimed' };
  let info;
  try {
    info = await transport.sendMail({ from, replyTo, subject, text, to: row.recipient, messageId: row.messageId });
  } catch {
    store.markUncertain(requestId);
    return { outcome: 'uncertain' };
  }
  // Only the exact reserved recipient and Message-ID count as SMTP acceptance.
  // A malformed or rewritten response requires reconciliation, not another send.
  const normalize = value => typeof value === 'string' ? value.replace(/@([^@]+)$/, (_, domain) => '@' + domain.toLowerCase()) : null;
  if (info?.messageId !== row.messageId || !Array.isArray(info.accepted) || info.accepted.length !== 1
    || normalize(info.accepted[0]) !== normalize(row.recipient)
    || !Array.isArray(info.rejected) || info.rejected.length !== 0) {
    store.markUncertain(requestId);
    return { outcome: 'uncertain' };
  }
  return { outcome: store.markAccepted(requestId) ? 'accepted' : 'uncertain' };
}
