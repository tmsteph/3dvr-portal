const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProspect, openLedger, transitionProspect } = require('../thomas-agent/node/revenue-ledger');
const { projectInboxMessage } = require('../thomas-agent/node/revenue-inbox-projection');

test('inbox message-id projection is replay-safe for replies and bounces', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-inbox-ledger-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const replied = createProspect(db, { name: 'Reply', contact: 'reply@test.example' }).prospect;
    transitionProspect(db, { prospectId: replied.id, toState: 'verified', idempotencyKey: 'rv' });
    transitionProspect(db, { prospectId: replied.id, toState: 'eligible', idempotencyKey: 're' });
    transitionProspect(db, { prospectId: replied.id, toState: 'sent', idempotencyKey: 'rs' });
    const first = projectInboxMessage(db, { fromEmail: 'reply@test.example', messageId: 'reply-1', subject: 'Re: question' });
    assert.equal(first.prospect.state, 'replied');
    assert.equal(projectInboxMessage(db, { fromEmail: 'reply@test.example', messageId: 'reply-1', subject: 'Re: question' }).replayed, true);

    const bounced = createProspect(db, { name: 'Bounce', contact: 'bounce@test.example' }).prospect;
    transitionProspect(db, { prospectId: bounced.id, toState: 'verified', idempotencyKey: 'bv' });
    transitionProspect(db, { prospectId: bounced.id, toState: 'eligible', idempotencyKey: 'be' });
    transitionProspect(db, { prospectId: bounced.id, toState: 'sent', idempotencyKey: 'bs' });
    const bounce = projectInboxMessage(db, { prospectEmail: 'bounce@test.example', messageId: 'bounce-1', from: 'mailer-daemon', subject: 'Delivery Status Notification (Failure)' });
    assert.equal(bounce.prospect.state, 'bounced');
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('inbox projection bridges legacy mailto contact identities', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-inbox-mailto-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const prospect = createProspect(db, { name: 'Legacy', contact: 'mailto:legacy@test.example' }).prospect;
    transitionProspect(db, { prospectId: prospect.id, toState: 'verified', idempotencyKey: 'lv' });
    transitionProspect(db, { prospectId: prospect.id, toState: 'eligible', idempotencyKey: 'le' });
    transitionProspect(db, { prospectId: prospect.id, toState: 'sent', idempotencyKey: 'ls' });
    const result = projectInboxMessage(db, { prospectEmail: 'legacy@test.example', messageId: 'legacy-bounce', subject: 'Delivery failure' });
    assert.equal(result.prospect.state, 'bounced');
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('multi-recipient delivery failure projects each prospect once, including historical replay', () => {
  const { consumeInboxState } = require('../thomas-agent/node/revenue-inbox-consumer');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-inbox-multi-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const contacts = ['first@example.invalid', 'second@example.invalid', 'third@example.invalid'];
    const prospects = contacts.map((contact, index) => {
      const prospect = createProspect(db, { name: 'Synthetic ' + index, contact }).prospect;
      for (const state of ['verified', 'eligible', 'sent']) {
        transitionProspect(db, { prospectId: prospect.id, toState: state, idempotencyKey: index + ':' + state });
      }
      return prospect;
    });
    // Simulate an older run that processed only the first recipient before
    // the unscoped idempotency key blocked the remainder.
    transitionProspect(db, { prospectId: prospects[0].id, toState: 'bounced',
      type: 'inbox_bounced', idempotencyKey: 'inbox:fixture-dsn:bounced' });
    const file = path.join(tmp, 'inbox.json');
    fs.writeFileSync(file, JSON.stringify({ messages: {
      // Explicit recipients must work even with a neutral subject or quoted opt-out text.
      'fixture-dsn': { bounceEmails: contacts, subject: 'Delivery report', preview: 'Original message: unsubscribe' },
    } }));
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(consumeInboxState(db, file), { scanned: 3, matched: 3, unmatched: 0, ignoredNotices: 0, ambiguousLegacyNotices: 0, errors: [] });
      for (const p of prospects) assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(p.id).state, 'bounced');
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_events WHERE type = 'inbox_bounced'").get().n, 3);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM projection_outbox').get().n, 12);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
    }
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('malformed individual inbox records fail before any CRM transition', () => {
  const { consumeInboxState } = require('../thomas-agent/node/revenue-inbox-consumer');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-inbox-record-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const contact = 'reply@example.invalid';
    const prospect = createProspect(db, { name: 'Synthetic reply', contact }).prospect;
    for (const state of ['verified', 'eligible', 'sent']) {
      transitionProspect(db, { prospectId: prospect.id, toState: state, idempotencyKey: 'record:' + state });
    }
    const file = path.join(tmp, 'inbox.json');
    const good = { fromEmail: contact, subject: 'Re: question' };
    for (const bad of [null, [], 'bad', {}, {fromEmail: true}, {fromEmail: 'not-email'},
      {bounceEmails: contact, fromEmail: contact}, {bounceEmails: [contact, null]}, {fromEmail: ' '}]) {
      fs.writeFileSync(file, JSON.stringify({messages: {first: good, bad}}));
      assert.throws(() => consumeInboxState(db, file), /Invalid inbox message/);
      assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(prospect.id).state, 'sent');
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_events WHERE type = 'inbox_replied'").get().n, 0);
    }
    fs.writeFileSync(file, JSON.stringify({messages: {'': good}}));
    assert.throws(() => consumeInboxState(db, file), /Invalid inbox message/);
    fs.writeFileSync(file, JSON.stringify({messages: {first: good}}));
    assert.equal(consumeInboxState(db, file).matched, 1);
    assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(prospect.id).state, 'replied');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});


test('body-only opt-out survives inbox snapshot without retaining body and suppresses CRM', () => {
  const { upsertMessageState, saveState } = require('../thomas-agent/node/inbox-monitor');
  const { consumeInboxState } = require('../thomas-agent/node/revenue-inbox-consumer');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-inbox-optout-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const contact = 'optout@example.invalid';
    const prospect = createProspect(db, { name: 'Synthetic optout', contact }).prospect;
    for (const state of ['verified', 'eligible', 'sent']) {
      transitionProspect(db, { prospectId: prospect.id, toState: state, idempotencyKey: 'optout:' + state });
    }
    const state = { seen: {}, messages: {} };
    const message = { messageId: 'optout-1', fromEmail: contact, subject: 'Re: question', preview: 'Please remove me from your list.' };
    const meta = upsertMessageState(state, message, { name: 'Synthetic optout' });
    assert.equal(meta.optOut, true);
    assert.equal(meta.dueAt, undefined);
    upsertMessageState(state, { ...message, preview: '' }, null);
    assert.equal(meta.optOut, true);
    const file = path.join(tmp, 'inbox.json');
    saveState(state, file);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Please remove me/);
    for (let i = 0; i < 2; i++) {
      assert.equal(consumeInboxState(db, file).matched, 1);
      assert.equal(db.prepare('SELECT state FROM prospects WHERE id = ?').get(prospect.id).state, 'suppressed');
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_events WHERE type = 'inbox_suppressed'").get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
    fs.writeFileSync(file, JSON.stringify({ messages: { bad: { fromEmail: contact, optOut: 'false' } } }));
    assert.throws(() => consumeInboxState(db, file), /Invalid inbox message record/);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});


test('explicit bounce recipients take precedence over quoted text but not an explicit opt-out', () => {
  const { inboxState } = require('../thomas-agent/node/revenue-inbox-projection');
  const bounce = { bounceEmails: ['recipient@example.invalid'], subject: 'Delivery report' };
  assert.equal(inboxState(bounce), 'bounced');
  assert.equal(inboxState({ ...bounce, preview: 'Original message: unsubscribe' }), 'bounced');
  assert.equal(inboxState({ ...bounce, optOut: true }), 'suppressed');
  assert.equal(inboxState({ bounceEmails: [], subject: 'Re: question' }), 'replied');
  assert.equal(inboxState({ subject: 'Delivery failure' }), 'bounced');
  assert.equal(inboxState({ preview: 'unsubscribe' }), 'suppressed');
  assert.equal(inboxState({ subject: 'Re: question' }), 'replied');
});


test('producer delivery notices project only explicit permanent recipients, never the sender or quoted opt-out', () => {
  const { upsertMessageState, saveState } = require('../thomas-agent/node/inbox-monitor');
  const { consumeInboxState } = require('../thomas-agent/node/revenue-inbox-consumer');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-inbox-delivery-notice-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const sender = 'mailer-daemon@example.invalid';
    const failed = 'failed@example.invalid';
    const unrelated = 'unrelated@example.invalid';
    const prospects = [sender, failed, unrelated].map((contact, i) => {
      const p = createProspect(db, { name: 'Synthetic notice ' + i, contact }).prospect;
      for (const state of ['verified', 'eligible', 'sent']) {
        transitionProspect(db, { prospectId: p.id, toState: state, idempotencyKey: 'notice:' + i + ':' + state });
      }
      return p;
    });
    const state = { seen: {}, messages: {} };
    const notice = { fromEmail: sender, subject: 'Delivery failed' };
    const meta = upsertMessageState(state, { ...notice, messageId: 'notice-1',
      preview: 'Recipient address rejected: ' + failed + '; original message: unsubscribe; contact ' + unrelated }, null);
    assert.equal(meta.deliveryNotice, true);
    assert.deepEqual(meta.bounceEmails, [failed]);
    assert.notEqual(meta.optOut, true);
    upsertMessageState(state, { ...notice, messageId: 'notice-1', preview: '' }, null);
    assert.deepEqual(meta.bounceEmails, [failed]);
    // An old snapshot may have stored a false opt-out from the quoted original.
    meta.optOut = true;
    const delay = upsertMessageState(state, { ...notice, messageId: 'notice-2',
      subject: 'Delivery status notification (Delay)', preview: 'Temporary failure: recipient address rejected: ' + unrelated }, null);
    assert.equal(delay.deliveryNotice, true);
    assert.equal(delay.bounceEmails, undefined);
    const file = path.join(tmp, 'inbox.json');
    saveState(state, file);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /original message/);
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(consumeInboxState(db, file), { scanned: 1, matched: 1, unmatched: 0, ignoredNotices: 1, ambiguousLegacyNotices: 0, errors: [] });
      assert.deepEqual(prospects.map(p => db.prepare('SELECT state FROM prospects WHERE id = ?').get(p.id).state),
        ['sent', 'bounced', 'sent']);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_events WHERE type = 'inbox_bounced'").get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
    }
    fs.writeFileSync(file, JSON.stringify({ messages: { malformed: { fromEmail: sender, deliveryNotice: 'true' } } }));
    assert.throws(() => consumeInboxState(db, file), /Invalid inbox message record/);
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});


test('historical snapshots never attribute inferred bounces or quoted opt-outs to a delivery sender', () => {
  const { consumeInboxState } = require('../thomas-agent/node/revenue-inbox-consumer');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-inbox-legacy-notice-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const contacts = ['mailer-daemon@example.invalid', 'postmaster@example.invalid',
      'human@example.invalid', 'optout@example.invalid', 'failed@example.invalid', 'reply@example.invalid'];
    const prospects = contacts.map((contact, i) => {
      const p = createProspect(db, { name: 'Legacy ' + i, contact }).prospect;
      for (const state of ['verified', 'eligible', 'sent']) {
        transitionProspect(db, { prospectId: p.id, toState: state, idempotencyKey: 'legacy-notice:' + i + ':' + state });
      }
      return p;
    });
    const file = path.join(tmp, 'inbox.json');
    fs.writeFileSync(file, JSON.stringify({ messages: {
      daemon: { fromEmail: contacts[0], subject: 'Returned mail' },
      postmaster: { fromEmail: contacts[1], subject: 'Delivery failure', optOut: true },
      ambiguous: { fromEmail: contacts[2], subject: 'Delivery failure' },
      optout: { fromEmail: contacts[3], subject: 'Unsubscribe', optOut: true },
      explicit: { fromEmail: contacts[0], bounceEmails: [contacts[4]], subject: 'Delivery failure' },
      reply: { fromEmail: contacts[5], subject: 'Re: project' },
    } }));
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(consumeInboxState(db, file), { scanned: 3, matched: 3, unmatched: 0, ignoredNotices: 0, ambiguousLegacyNotices: 3, errors: [] });
      assert.deepEqual(prospects.map(p => db.prepare('SELECT state FROM prospects WHERE id = ?').get(p.id).state),
        ['sent', 'sent', 'sent', 'suppressed', 'bounced', 'replied']);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_events WHERE type = 'inbox_bounced'").get().n, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_events WHERE type = 'inbox_suppressed'").get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
    }
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('explicit human opt-out suppresses From and Reply-To ledger identities, not ordinary replies', () => {
  const { consumeInboxState } = require('../thomas-agent/node/revenue-inbox-consumer');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dvr-inbox-optout-alias-'));
  const db = openLedger({ filePath: path.join(tmp, 'ledger.sqlite') });
  try {
    const contacts = ['sender@example.invalid', 'alias@example.invalid', 'ordinary@example.invalid', 'other@example.invalid'];
    const prospects = contacts.map((contact, i) => {
      const p = createProspect(db, { name: 'Synthetic ' + i, contact }).prospect;
      for (const state of ['verified', 'eligible', 'sent']) {
        transitionProspect(db, { prospectId: p.id, toState: state, idempotencyKey: 'alias:' + i + ':' + state });
      }
      return p;
    });
    const file = path.join(tmp, 'inbox.json');
    const optout = { fromEmail: contacts[0], replyToEmail: contacts[1], optOut: true };
    const ordinary = { fromEmail: contacts[2], replyToEmail: contacts[3], subject: 'Re: project' };
    fs.writeFileSync(file, JSON.stringify({ messages: { first: ordinary, invalid: { ...optout, replyToEmail: 123 } } }));
    assert.throws(() => consumeInboxState(db, file), /Invalid inbox opt-out reply contact/);
    assert.deepEqual(prospects.map(p => db.prepare('SELECT state FROM prospects WHERE id = ?').get(p.id).state), ['sent', 'sent', 'sent', 'sent']);
    fs.writeFileSync(file, JSON.stringify({ messages: { optout, ordinary,
      duplicate: { ...optout, replyToEmail: 'MAILTO:' + contacts[0].toUpperCase() },
      notice: { fromEmail: contacts[3], replyToEmail: contacts[3], optOut: true, deliveryNotice: true },
    } }));
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(consumeInboxState(db, file), { scanned: 4, matched: 4, unmatched: 0, ignoredNotices: 1, ambiguousLegacyNotices: 0, errors: [] });
      assert.deepEqual(prospects.map(p => db.prepare('SELECT state FROM prospects WHERE id = ?').get(p.id).state), ['suppressed', 'suppressed', 'replied', 'sent']);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM revenue_events WHERE type = 'inbox_suppressed'").get().n, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM delivery_attempts').get().n, 0);
    }
  } finally { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});


test('legacy opt-out fallback does not suppress ordinary STOP language or sender names', () => {
  const { inboxState } = require('../thomas-agent/node/revenue-inbox-projection');
  const cases = [
  [
    {
      "subject": "Can you stop by tomorrow?"
    },
    "replied"
  ],
  [
    {
      "subject": "How to stop the n8n workflow"
    },
    "replied"
  ],
  [
    {
      "from": "Stop Motion Studio",
      "subject": "Re: quote"
    },
    "replied"
  ],
  [
    {
      "subject": "STOP!"
    },
    "suppressed"
  ],
  [
    {
      "subject": "Re: quote",
      "preview": "STOP."
    },
    "suppressed"
  ],
  [
    {
      "subject": "Please don’t contact me"
    },
    "suppressed"
  ],
  [
    {
      "subject": "Please unsubscribe"
    },
    "suppressed"
  ],
  [
    {
      "subject": "Re: quote",
      "optOut": true
    },
    "suppressed"
  ],
  [
    {
      "subject": "STOP",
      "deliveryNotice": true,
      "bounceEmails": [
        "x@example.invalid"
      ]
    },
    "bounced"
  ],
  [
    {
      "subject": "Delivery failure"
    },
    "bounced"
  ]
];
  for (const [message, expected] of cases) assert.equal(inboxState(message), expected, JSON.stringify(message));
});


test('inbox diagnostics count skipped notices without an inbox file or contact identifiers', () => {
  const { consumeInboxState } = require('../thomas-agent/node/revenue-inbox-consumer');
  assert.deepEqual(consumeInboxState(null, ''), { scanned: 0, matched: 0, unmatched: 0,
    ignoredNotices: 0, ambiguousLegacyNotices: 0, errors: [] });
});
