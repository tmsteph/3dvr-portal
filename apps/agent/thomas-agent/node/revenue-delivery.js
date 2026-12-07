const { finishDeliveryAttempt, getProspect, reserveDeliveryAttempt, transitionProspect } = require('./revenue-ledger');

async function deliverProspect(db, input = {}, send) {
  if (typeof send !== 'function') throw new Error('send function is required');
  const attemptId = String(input.attemptId || '').trim();
  if (!attemptId) throw new Error('attemptId is required');
  const reserved = reserveDeliveryAttempt(db, { attemptId, prospectId: input.prospectId });
  if (reserved.replayed) {
    const error = reserved.attempt.status === 'in_flight'
      ? 'Delivery attempt is ambiguous after interruption; refusing to resend'
      : reserved.attempt.error;
    return {
      prospect: getProspect(db, input.prospectId),
      replayed: true,
      error,
      deliveryUncertain: reserved.attempt.status === 'in_flight',
      attempt: reserved.attempt,
    };
  }
  let receipt;
  try {
    receipt = await send();
    if (!receipt || receipt.acknowledged !== true) throw new Error('Sender did not return an acknowledgement');
  } catch {
    // A timeout, exception or missing acknowledgement is not proof that the
    // provider rejected delivery. Keep the durable reservation in flight.
    // No current sender supplies independently verified non-delivery evidence.
    return {
      prospect: getProspect(db, input.prospectId),
      replayed: false,
      deliveryUncertain: true,
      error: 'Delivery acknowledgement uncertain; reconciliation required',
      attempt: reserved.attempt,
    };
  }
  try {
    const sent = transitionProspect(db, {
      prospectId: input.prospectId,
      toState: 'sent',
      type: 'delivery_acknowledged',
      idempotencyKey: `delivery:${attemptId}:sent`,
      payload: { messageId: String(receipt.messageId || ''), transport: String(receipt.transport || '') },
    });
    finishDeliveryAttempt(db, {
      attemptId,
      status: 'acknowledged',
      messageId: receipt.messageId,
      transport: receipt.transport,
    });
    return { ...sent, attempt: reserved.attempt };
  } catch {
    return {
      prospect: getProspect(db, input.prospectId),
      replayed: false,
      deliveryUncertain: true,
      error: 'Sender acknowledged but ledger finalization failed; reconciliation required',
      attempt: reserved.attempt,
    };
  }
}

module.exports = { deliverProspect };
