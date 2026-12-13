const { finishDeliveryAttempt, getProspect, reserveDeliveryAttempt, transitionProspect } = require('./revenue-ledger');

async function deliverProspect(db, input = {}, send) {
  if (typeof send !== 'function') throw new Error('send function is required');
  const attemptId = String(input.attemptId || '').trim();
  if (!attemptId) throw new Error('attemptId is required');
  const reserved = reserveDeliveryAttempt(db, { attemptId, prospectId: input.prospectId, quota: input.quota });
  if (reserved.blocked) return { ...reserved, prospect: getProspect(db, input.prospectId) };
  if (reserved.replayed) {
    const error = reserved.attempt.status === 'in_flight'
      ? 'Delivery attempt is ambiguous after interruption; refusing to resend'
      : reserved.attempt.error;
    return {
      prospect: getProspect(db, input.prospectId),
      replayed: true,
      error,
      attempt: reserved.attempt,
    };
  }
  let receipt;
  try {
    receipt = await send();
    if (!receipt || receipt.acknowledged !== true) throw new Error('Sender did not return an acknowledgement');
  } catch (error) {
    // Once the sender has been invoked, an exception or missing acknowledgement
    // cannot prove that dispatch never happened. Keep the existing in-flight
    // reservation so a different worker or attempt key cannot resend.
    return {
      prospect: getProspect(db, input.prospectId),
      replayed: false,
      error: 'Delivery outcome ambiguous after sender error or timeout; refusing to resend',
      attempt: reserved.attempt,
    };
  }
  // An acknowledgement without an attributable receipt is an uncertain send,
  // not a successful delivery or a safe retry. Keep the reservation in flight
  // so the same attempt key cannot dispatch again.
  if (typeof receipt.messageId !== 'string' || !receipt.messageId.trim() ||
      typeof receipt.transport !== 'string' || !receipt.transport.trim()) {
    return {
      prospect: getProspect(db, input.prospectId),
      replayed: false,
      error: 'Delivery acknowledgement lacks an attributable receipt; attempt remains ambiguous',
      attempt: reserved.attempt,
    };
  }
  try {
    let finalized;
    const sent = transitionProspect(db, {
      prospectId: input.prospectId,
      toState: 'sent',
      type: 'delivery_acknowledged',
      idempotencyKey: `delivery:${attemptId}:sent`,
      payload: { messageId: String(receipt.messageId || ''), transport: String(receipt.transport || '') },
    }, () => {
      // Commit the receipt, lifecycle state and CRM outbox together.
      finalized = finishDeliveryAttempt(db, {
        attemptId,
        status: 'acknowledged',
        messageId: receipt.messageId,
        transport: receipt.transport,
      });
    });
    if (!finalized) throw new Error('Delivery receipt was not finalized');
    return { ...sent, attempt: finalized };
  } catch (error) {
    return {
      prospect: getProspect(db, input.prospectId),
      replayed: false,
      error: `Sender acknowledged but ledger finalization failed: ${error?.message || error}`,
      attempt: reserved.attempt,
    };
  }
}

module.exports = { deliverProspect };
