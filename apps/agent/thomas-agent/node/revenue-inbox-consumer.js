const fs = require('node:fs');
const { projectInboxMessage } = require('./revenue-inbox-projection');

function consumeInboxState(db, filePath) {
  if (!filePath) return { scanned: 0, matched: 0, unmatched: 0, errors: [] };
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
    return { messageId, message, contacts };
  });
  const result = { scanned: 0, matched: 0, unmatched: 0, errors: [] };
  for (const { messageId, message, contacts } of records) {
    for (const contact of contacts) {
      result.scanned += 1;
      try {
        const projected = projectInboxMessage(db, { ...message, messageId, prospectEmail: contact });
        if (projected.matched) result.matched += 1;
        else result.unmatched += 1;
      } catch (error) {
        result.errors.push(`${messageId}: ${error?.message || error}`);
      }
    }
  }
  return result;
}

module.exports = { consumeInboxState };
