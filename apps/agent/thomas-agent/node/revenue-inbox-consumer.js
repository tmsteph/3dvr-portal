const fs = require('node:fs');
const { projectInboxMessage } = require('./revenue-inbox-projection');

function consumeInboxState(db, filePath) {
  if (!filePath) return { scanned: 0, matched: 0, unmatched: 0, errors: [] };
  const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!state || typeof state !== 'object' || Array.isArray(state)
      || !state.messages || typeof state.messages !== 'object' || Array.isArray(state.messages)) {
    throw new Error('Invalid inbox snapshot');
  }
  const result = { scanned: 0, matched: 0, unmatched: 0, errors: [] };
  for (const [messageId, message] of Object.entries(state.messages || {})) {
    const contacts = Array.isArray(message.bounceEmails) && message.bounceEmails.length
      ? message.bounceEmails
      : [message.prospectEmail || message.fromEmail];
    for (const contact of contacts.filter(Boolean)) {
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
