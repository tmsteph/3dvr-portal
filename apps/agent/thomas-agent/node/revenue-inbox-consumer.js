const fs = require('node:fs');
const { inboxState, projectInboxMessage } = require('./revenue-inbox-projection');

function consumeInboxState(db, filePath) {
  if (!filePath) return { scanned: 0, matched: 0, unmatched: 0, ignoredNotices: 0, ambiguousLegacyNotices: 0, errors: [] };
  const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!state || typeof state !== 'object' || Array.isArray(state)
      || !state.messages || typeof state.messages !== 'object' || Array.isArray(state.messages)) {
    throw new Error('Invalid inbox snapshot');
  }
  // Validate the whole snapshot before applying any CRM transitions.
  const records = Object.entries(state.messages).map(([messageId, message]) => {
    if (!messageId.trim() || !message || typeof message !== 'object' || Array.isArray(message)
        || (message.optOut !== undefined && typeof message.optOut !== 'boolean')
        || (message.deliveryNotice !== undefined && typeof message.deliveryNotice !== 'boolean')
        || (message.bounceEmails !== undefined && !Array.isArray(message.bounceEmails))) {
      throw new Error('Invalid inbox message record');
    }
    const contacts = message.bounceEmails?.length
      ? message.bounceEmails
      : message.deliveryNotice === true ? [] : [message.prospectEmail || message.fromEmail];
    if (!contacts.every((contact) => typeof contact === 'string' && contact.trim()
        && /^(?:mailto:)?[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(contact.trim()))) {
      throw new Error('Invalid inbox message contact');
    }
    // Older snapshots did not record deliveryNotice or extracted recipients.
    // Never attribute an inferred bounce to the From address. In particular,
    // an old delivery-system message may contain a quoted opt-out.
    const legacyDeliverySender = message.deliveryNotice === undefined
      && /^(?:mailto:)?(?:mailer-daemon|postmaster)@/i.test(String(message.fromEmail || '').trim());
    const inferredBounceWithoutRecipient = !message.prospectEmail
      && inboxState(message) === 'bounced';
    const ignored = !message.bounceEmails?.length
      && (legacyDeliverySender || inferredBounceWithoutRecipient);
    // The inbox producer retains Reply-To only for explicit opt-outs. Mirror
    // its contact-wide suppression in the canonical ledger, never for replies
    // or delivery notices. Validate aliases before any CRM transition.
    if (!ignored && !message.deliveryNotice && !message.bounceEmails?.length
        && message.optOut === true && message.replyToEmail !== undefined) {
      const alias = message.replyToEmail;
      if (typeof alias !== 'string' || !/^(?:mailto:)?[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(alias.trim())) {
        throw new Error('Invalid inbox opt-out reply contact');
      }
      const identity = value => value.trim().replace(/^mailto:/i, '').toLowerCase();
      if (!contacts.some(contact => identity(contact) === identity(alias))) contacts.push(alias);
    }
    return { messageId, message, contacts: ignored ? [] : contacts,
      ignoredReason: contacts.length && !ignored ? null
        : message.deliveryNotice === true ? 'classified' : 'ambiguousLegacy' };
  });
  const result = { scanned: 0, matched: 0, unmatched: 0, ignoredNotices: 0, ambiguousLegacyNotices: 0, errors: [] };
  for (const { messageId, message, contacts, ignoredReason } of records) {
    // Count skipped records, not recipients, without retaining identifiers.
    if (ignoredReason === 'classified') result.ignoredNotices += 1;
    if (ignoredReason === 'ambiguousLegacy') result.ambiguousLegacyNotices += 1;
    for (const contact of contacts) {
      result.scanned += 1;
      try {
        const projected = projectInboxMessage(db, { ...message, messageId, prospectEmail: contact });
        if (projected.matched) result.matched += 1;
        else result.unmatched += 1;
      } catch {
        // Receipts are persisted; never include message IDs or exception text.
        result.errors.push('inbox_projection_failed');
      }
    }
  }
  return result;
}

module.exports = { consumeInboxState };
