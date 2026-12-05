const { findProspectByContact, transitionProspect } = require('./revenue-ledger');

function text(value) { return String(value || '').trim(); }
function lower(value) { return text(value).toLowerCase(); }

function inboxState(message = {}) {
  const haystack = `${message.from || ''} ${message.subject || ''} ${message.preview || ''}`.toLowerCase();
  // A producer-classified delivery notice is not a reply from its sender.
  // Do not interpret quoted opt-outs as belonging to a failed recipient.
  if (message.deliveryNotice === true) return message.bounceEmails?.length ? 'bounced' : 'ignored';
  if (message.optOut === true) return 'suppressed';
  // The validated snapshot recipient list is explicit bounce evidence. Do not
  // infer a reply or opt-out from the quoted original message in a DSN.
  if (Array.isArray(message.bounceEmails) && message.bounceEmails.length) return 'bounced';
  // Match the producer's standalone STOP rule: ordinary project language
  // such as "stop by" or "stop the workflow" is not an unsubscribe.
  const optOutText = `${message.subject || ''} ${message.preview || ''}`;
  if (/\bunsubscribe\b|\bremove me\b|\bdo not contact\b|\bdon['’]?t contact\b/i.test(optOutText)
      || /^\s*stop[.!\s]*$/i.test(optOutText)
      || /^\s*stop[.!\s]*$/i.test(message.preview || '')) return 'suppressed';
  if (/mailer-daemon|postmaster|delivery status notification|undeliver|delivery failure|\bbounce/.test(haystack)) return 'bounced';
  return 'replied';
}

function projectInboxMessage(db, message = {}) {
  if (inboxState(message) === 'ignored') return { matched: false, state: 'ignored' };
  const contact = lower(message.prospectEmail || message.recipient || message.originalRecipient || message.fromEmail);
  const messageId = text(message.messageId || message.uid);
  if (!contact || !messageId) throw new Error('Inbox projection requires contact and messageId');
  const prospect = findProspectByContact(db, contact);
  if (!prospect) return { matched: false, state: inboxState(message) };
  const state = inboxState(message);
  if (prospect.state === state || prospect.state === 'suppressed') return { matched: true, replayed: true, prospect };
  if (!['sent', 'replied'].includes(prospect.state) && state !== 'suppressed') {
    throw new Error(`Inbox event ${state} is invalid for ${prospect.state} prospect`);
  }
  return { matched: true, ...transitionProspect(db, {
    prospectId: prospect.id,
    toState: state,
    type: `inbox_${state}`,
    // A single DSN can report multiple recipients. Keep each prospect's
    // event distinct while preserving replay safety for that recipient.
    idempotencyKey: `inbox-prospect:${JSON.stringify([messageId, state, prospect.id])}`,
    payload: { messageId, uid: text(message.uid), subject: text(message.subject) },
  }) };
}

module.exports = { inboxState, projectInboxMessage };
