const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  extractBounceEmails,
  looksLikeBounce,
  classifyInboxMessages,
  printInboxTriage,
  updateLeadStatusByEmail,
  buildBounceAlert,
  isPublicAgentMessage,
  isFreeDesignMessage,
  extractRequestedWebsite,
  extractRequestedConcept,
  looksLikeAutomatedSender,
  subjectMatchesPublicAgentGate,
  subjectMatchesFreeDesignGate,
  recordLeadReplyFeedback,
} = require('../thomas-agent/node/inbox-monitor');

test('detects bounce mail and extracts candidate addresses', () => {
  const message = {
    from: 'Mail Delivery Subsystem <mailer-daemon@gmail.com>',
    subject: 'Delivery Status Notification (Failure)',
    preview: 'Delivery to the following recipient failed permanently: hello@example.com',
    replyTo: '',
  };

  assert.equal(looksLikeBounce(message), true);
  assert.deepEqual(extractBounceEmails(message), ['hello@example.com']);
});

test('triages subject-gated free web design requests and extracts a safe website', () => {
  const request = {
    messageId: 'design-1',
    from: 'Avery Owner <avery@example.com>',
    fromEmail: 'avery@example.com',
    replyToEmail: '',
    subject: 'Free web design for my business',
    preview: 'Please redesign https://www.acme-studio.com/services for us.',
  };

  const triage = classifyInboxMessages([request], new Map());
  assert.equal(subjectMatchesFreeDesignGate(request), true);
  assert.equal(isFreeDesignMessage(request), true);
  assert.equal(extractRequestedWebsite(request), 'https://www.acme-studio.com/services');
  assert.equal(triage.freeDesignCandidates.length, 1);
  assert.equal(triage.publicAgentCandidates.length, 0);
  assert.equal(triage.otherUnread.length, 0);
});

test('free web design intake ignores automated senders and the 3dvr.tech site', () => {
  const automated = {
    from: 'Notifications <notifications@example.com>',
    fromEmail: 'notifications@example.com',
    subject: 'Free web design',
    preview: 'https://example.com',
  };
  const ownSite = {
    from: 'Owner <owner@example.com>',
    fromEmail: 'owner@example.com',
    subject: 'Free web design',
    preview: 'I saw this at https://portal.3dvr.tech/free-page/',
  };

  assert.equal(isFreeDesignMessage(automated), false);
  assert.equal(extractRequestedWebsite(ownSite), '');
});

test('extracts a specific new-site concept but rejects generic intake copy', () => {
  assert.equal(extractRequestedConcept({ preview: 'Make me a website about robots!' }), 'robots');
  assert.equal(extractRequestedConcept({ preview: 'Please create a landing page for a neighborhood flower exchange.' }), 'a neighborhood flower exchange');
  assert.equal(extractRequestedConcept({ preview: 'Can you make one for my business?' }), '');
  assert.equal(extractRequestedConcept({ preview: 'I would like a free website.' }), '');
});

test('builds a bounce alert for the operator', () => {
  const alert = buildBounceAlert({
    from: 'MAILER-DAEMON <mailer-daemon@googlemail.com>',
    subject: 'Undeliverable: outreach',
    preview: 'Recipient address rejected: bad@example.com',
    replyTo: '',
  }, ['bad@example.com']);

  assert.match(alert.subject, /delivery failure/i);
  assert.match(alert.text, /bad@example\.com/);
  assert.match(alert.text, /ask-track view/);
});

test('marks a lead failed by email address', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), '3dvr-bounce-'));
  const leads = path.join(tmp, 'leads.csv');
  await writeFile(
    leads,
    'name,link,contact,status,date,variant\nBad Lead,https://bad.example,mailto:bad@example.com,contacted,2026-05-03,opener\n',
  );

  try {
    const changed = updateLeadStatusByEmail(leads, 'bad@example.com', 'failed');
    const text = await readFile(leads, 'utf8');

    assert.equal(changed, true);
    assert.match(text, /Bad Lead,https:\/\/bad\.example,mailto:bad@example\.com,failed,2026-05-03,opener/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('records a reply once and attributes it to the outbound experiment variant', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), '3dvr-reply-feedback-'));
  const leads = path.join(tmp, 'leads.csv');
  const log = path.join(tmp, 'outreach.ndjson');
  await writeFile(
    leads,
    'name,link,contact,status,date,variant\nAcme,https://acme.example,mailto:lead@example.com,contacted,2026-07-15,route=email\n',
  );
  const state = { messages: { 'reply-1': {} } };
  const message = {
    messageId: 'reply-1',
    fromEmail: 'lead@example.com',
    replyToEmail: 'lead@example.com',
    subject: 'Re: A free one-page website for Acme',
  };
  const lead = { name: 'Acme', link: 'https://acme.example', contact: 'mailto:lead@example.com', variant: 'route=email' };
  const entries = [{
    experiment: 'campaign', variant: 'b', status: 'sent', name: 'Acme', contact: 'mailto:lead@example.com',
  }];

  try {
    const first = recordLeadReplyFeedback(message, lead, state, {
      entries,
      leadsFile: leads,
      logOptions: { filePath: log },
    });
    const second = recordLeadReplyFeedback(message, lead, state, {
      entries,
      leadsFile: leads,
      logOptions: { filePath: log },
    });
    const leadText = await readFile(leads, 'utf8');
    const logLines = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);

    assert.equal(first.recorded, true);
    assert.equal(first.feedback.experiment, 'campaign');
    assert.equal(first.feedback.variant, 'b');
    assert.equal(second.recorded, false);
    assert.match(leadText, /mailto:lead@example\.com,replied/);
    assert.equal(logLines.length, 1);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('triages contacted replies separately from delivery noise', () => {
  const leadMap = new Map([
    ['lead@example.com', { name: 'Acme Studio', contact: 'mailto:lead@example.com' }],
  ]);
  const messages = [
    {
      messageId: 'reply-1',
      from: 'Jordan Lead <lead@example.com>',
      fromEmail: 'lead@example.com',
      replyToEmail: 'lead@example.com',
      subject: 'Re: website question',
      preview: 'Can you take a look at the homepage?',
    },
    {
      messageId: 'bounce-1',
      from: 'Mail Delivery Subsystem <mailer-daemon@gmail.com>',
      fromEmail: 'mailer-daemon@gmail.com',
      replyToEmail: '',
      subject: 'Delivery Status Notification (Failure)',
      preview: 'Recipient address rejected: bad@example.com',
    },
    {
      messageId: 'other-1',
      from: 'Random Reader <reader@example.com>',
      fromEmail: 'reader@example.com',
      replyToEmail: '',
      subject: 'Hello there',
      preview: 'Just saying hi.',
    },
  ];
  const output = [];
  const originalLog = console.log;

  try {
    console.log = (...args) => {
      output.push(args.join(' '));
    };

    const triage = classifyInboxMessages(messages, leadMap);
    printInboxTriage(messages, leadMap);

    assert.equal(triage.replyCandidates.length, 1);
    assert.equal(triage.bounceCandidates.length, 1);
    assert.equal(triage.otherUnread.length, 1);
    assert.match(output.join('\n'), /Inbox triage/);
    assert.match(output.join('\n'), /contacted replies: 1/);
    assert.match(output.join('\n'), /delivery failures: 1/);
    assert.match(output.join('\n'), /other unread: 1/);
    assert.match(output.join('\n'), /Contacted-lead replies:/);
    assert.match(output.join('\n'), /Delivery noise:/);
    assert.match(output.join('\n'), /Other unread:/);
  } finally {
    console.log = originalLog;
  }
});

test('triages subject-gated public 3dvr-agent requests separately', () => {
  const messages = [
    {
      messageId: 'public-1',
      from: 'New Sender <new@example.com>',
      fromEmail: 'new@example.com',
      replyToEmail: '',
      subject: 'Need help from 3dvr-agent',
      preview: 'Can you look at my site?',
    },
    {
      messageId: 'other-1',
      from: 'Random Reader <reader@example.com>',
      fromEmail: 'reader@example.com',
      replyToEmail: '',
      subject: 'Hello there',
      preview: 'Just saying hi.',
    },
    {
      messageId: 'auto-1',
      from: 'Notifications <notifications@example.com>',
      fromEmail: 'notifications@example.com',
      replyToEmail: '',
      subject: '3dvr-agent system notice',
      preview: 'Automated mail.',
    },
  ];
  const output = [];
  const originalLog = console.log;

  try {
    console.log = (...args) => {
      output.push(args.join(' '));
    };

    const triage = classifyInboxMessages(messages, new Map());
    printInboxTriage(messages, new Map());

    assert.equal(subjectMatchesPublicAgentGate(messages[0]), true);
    assert.equal(isPublicAgentMessage(messages[0]), true);
    assert.equal(looksLikeAutomatedSender(messages[2]), true);
    assert.equal(isPublicAgentMessage(messages[2]), false);
    assert.equal(triage.publicAgentCandidates.length, 1);
    assert.equal(triage.otherUnread.length, 2);
    assert.match(output.join('\n'), /public 3dvr-agent requests: 1/);
    assert.match(output.join('\n'), /Public 3dvr-agent requests:/);
  } finally {
    console.log = originalLog;
  }
});


test('inbox snapshot publication replaces only complete files and preserves previous state on failure', async (t) => {
  const fs = require('node:fs');
  const { saveState } = require('../thomas-agent/node/inbox-monitor');
  const dir = await mkdtemp(path.join(os.tmpdir(), '3dvr-inbox-atomic-'));
  try {
    const file = path.join(dir, 'snapshot.json');
    const original = { messages: { first: { fromEmail: 'first@example.invalid' } } };
    const next = { messages: { second: { fromEmail: 'second@example.invalid' } } };
    saveState(original, file);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    fs.chmodSync(file, 0o640);
    const rename = fs.renameSync;
    let inspected = 0;
    const mock = t.mock.method(fs, 'renameSync', (src, dst) => {
      inspected++;
      assert.equal(dst, file);
      assert.equal(path.dirname(src), dir);
      assert.deepEqual(JSON.parse(fs.readFileSync(dst, 'utf8')), original);
      assert.deepEqual(JSON.parse(fs.readFileSync(src, 'utf8')), next);
      throw new Error('synthetic publish failure');
    });
    assert.throws(() => saveState(next, file), /synthetic publish failure/);
    mock.mock.restore();
    assert.equal(inspected, 1);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), original);
    assert.deepEqual(fs.readdirSync(dir), ['snapshot.json']);
    saveState(next, file);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), next);
    assert.equal(fs.statSync(file).mode & 0o777, 0o640);
    assert.deepEqual(fs.readdirSync(dir), ['snapshot.json']);
    const circular = {}; circular.self = circular;
    assert.throws(() => saveState(circular, file), /circular/i);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), next);
    assert.deepEqual(fs.readdirSync(dir), ['snapshot.json']);
    assert.equal(fs.renameSync, rename);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('dry run uses read-only inbox and preserves state for an empty inbox', async (t) => {
  const { main } = require('../thomas-agent/node/inbox-monitor');
  const state = { messages: {}, seen: {}, lastAlertAt: '' };
  const before = JSON.stringify(state);
  const calls = [];
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('network not allowed'); });
  await main(['--dry-run', '--limit', '3'], {
    loadState: () => state,
    loadUnreadMessages: async (...args) => { calls.push(args); return []; },
    loadContactedLeadMap: () => new Map(),
  });
  assert.deepEqual(calls, [[3, { readOnly: true }]]);
  assert.equal(JSON.stringify(state), before);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('dry run previews lead replies and bounces without writing state or calling models', async (t) => {
  const { main } = require('../thomas-agent/node/inbox-monitor');
  const state = { messages: {}, seen: {}, lastAlertAt: '' };
  const before = JSON.stringify(state);
  const lead = { name: 'Synthetic Lead', link: 'https://example.com', contact: 'mailto:lead@example.com' };
  const messages = [
    { messageId: 'reply-1', from: 'Synthetic Lead', fromEmail: 'lead@example.com', subject: 'Re: Website', preview: 'Tell me more', replyToEmail: '' },
    { messageId: 'bounce-1', from: 'Mailer Daemon', fromEmail: 'mailer-daemon@example.com', subject: 'Undeliverable: Website', preview: 'Recipient address rejected: lead@example.com', replyToEmail: '' },
  ];
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('network not allowed'); });
  const logMock = t.mock.method(console, 'log', () => {});
  await main(['--dry-run', '--reply-preview'], {
    loadState: () => state,
    loadUnreadMessages: async (limit, options) => { assert.equal(options.readOnly, true); return messages; },
    loadContactedLeadMap: () => new Map([['lead@example.com', lead]]),
  });
  assert.equal(JSON.stringify(state), before);
  assert.equal(fetchMock.mock.callCount(), 0);
  const logs = logMock.mock.calls.map(call => call.arguments.join(' ')).join('\n');
  assert.match(logs, /Reply source: template/);
  assert.match(logs, /delivery failures: 1/);
});


test('inbox state reads preserve deduplication history and fail closed on corruption', async (t) => {
  const fs = require('node:fs');
  const { loadState, main } = require('../thomas-agent/node/inbox-monitor');
  const dir = await mkdtemp(path.join(os.tmpdir(), '3dvr-inbox-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const missingDir = path.join(dir, 'absent');
  assert.deepEqual(loadState(path.join(missingDir, 'state.json')), {
    version: 2, seen: {}, messages: {}, lastAlertAt: '', lastAutoReplyAt: '',
  });
  assert.equal(fs.existsSync(missingDir), false);
  const file = path.join(dir, 'state.json');
  const original = { version: 2, seen: { fixture: true },
    messages: { fixture: { autoRepliedAt: '2026-01-01T00:00:00Z' } },
    lastAlertAt: '', lastAutoReplyAt: '2026-01-01T00:00:00Z' };
  await writeFile(file, JSON.stringify(original));
  assert.deepEqual(loadState(file), original);
  let polls = 0;
  for (const raw of ['{', 'null', '[]', '{}', '{"seen":null,"messages":{}}',
    '{"seen":{},"messages":[]}', '{"seen":[],"messages":{}}']) {
    await writeFile(file, raw);
    assert.throws(() => loadState(file));
    await assert.rejects(main(['--dry-run'], {
      loadState: () => loadState(file),
      loadUnreadMessages: async () => { polls++; return []; },
      loadContactedLeadMap: () => new Map(),
    }));
    assert.equal(await readFile(file, 'utf8'), raw);
  }
  assert.equal(polls, 0);
  assert.throws(() => loadState(dir), /EISDIR/);
});


test('contact opt-outs survive pruning and block all legacy auto-reply candidate paths', () => {
  const { spawnSync } = require('node:child_process');
  const script = require.resolve('../thomas-agent/node/inbox-monitor');
  const fixture = [
    "const assert = require('node:assert/strict');",
    "const m = require(process.argv[1]);",
    "const state = {messages:{}, seen:{}};",
    "const lead = {name:'Synthetic lead', contact:'owner@example.invalid'};",
    "const opt = {messageId:'opt', fromEmail:'owner@example.invalid', replyToEmail:'ALIAS@example.invalid', subject:'Re: inquiry', preview:'Please remove me'};",
    "const dueAt = '2000-01-01T00:00:00Z';",
    "const ordinary = {messageId:'ordinary', fromEmail:'owner@example.invalid', subject:'Re: inquiry'};",
    "const publicRequest = {messageId:'public', fromEmail:'alias@example.invalid', subject:'Need help from 3dvr-agent'};",
    "const design = {messageId:'design', fromEmail:'other@example.invalid', replyToEmail:'alias@example.invalid', subject:'Free web design'};",
    "const unrelated = {messageId:'unrelated', fromEmail:'fresh@example.invalid', subject:'Need help from 3dvr-agent'};",
    "const leads = new Map([[ordinary.fromEmail,lead]]);",
    "for (const msg of [ordinary,publicRequest,design,unrelated]) state.messages[msg.messageId] = {fromEmail:msg.fromEmail,dueAt};",
    "assert.equal(m.pickAutoReplyCandidates([ordinary],leads,state).length,1);",
    "assert.equal(m.pickPublicAgentAutoReplyCandidates([publicRequest,unrelated],leads,state).length,2);",
    "assert.equal(m.pickFreeDesignAutoReplyCandidates([design],leads,state).length,1);",
    "const optMeta=m.upsertMessageState(state,opt,lead);",
    "assert.equal(optMeta.optOut,true); assert.equal(optMeta.replyToEmail,'alias@example.invalid');",
    "assert.equal(m.pickAutoReplyCandidates([ordinary],leads,state).length,0);",
    "assert.deepEqual(m.pickPublicAgentAutoReplyCandidates([publicRequest,unrelated],leads,state).map(x=>x.message.messageId),['unrelated']);",
    "assert.equal(m.pickFreeDesignAutoReplyCandidates([design],leads,state).length,0);",
    "const another={...ordinary,messageId:'later',preview:'Hello'};",
    "assert.equal(m.upsertMessageState(state,another,lead).dueAt,undefined);",
    "m.backfillPendingAutoReplies(state,leads); assert.equal(state.messages.later.dueAt,undefined);",
    "optMeta.firstSeenAt='2000-01-01T00:00:00Z';",
    "for(let i=0;i<501;i++) state.messages['recent-'+i]={firstSeenAt:'2026-01-01T00:00:00Z'};",
    "state.messages=m.pruneMessageState(state.messages,500);",
    "assert.equal(Object.keys(state.messages).length,501);",
    "assert.equal(state.messages.opt.optOut,true);",
    "state.messages.public={dueAt}; state.messages.design={dueAt}; state.messages.ordinary={dueAt};",
    "assert.equal(m.pickAutoReplyCandidates([ordinary],leads,state).length,0);",
    "assert.equal(m.pickPublicAgentAutoReplyCandidates([publicRequest],leads,state).length,0);",
    "assert.equal(m.pickFreeDesignAutoReplyCandidates([design],leads,state).length,0);",
  ].join('\n');
  const result = spawnSync(process.execPath, ['-e',fixture,script], {
    encoding:'utf8', timeout:10000,
    env:{PATH:process.env.PATH || '', NODE_ENV:'test',
      THREEDVR_INBOX_AUTO_REPLY:'1', THREEDVR_INBOX_PUBLIC_AUTO_REPLY:'1',
      THREEDVR_INBOX_FREE_DESIGN_AUTO_REPLY:'1', THREEDVR_INBOX_PUBLIC_AUTO_REPLY_LIMIT:'2'},
  });
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr+result.stdout);
});

test('delivery notices never become legacy reply candidates or campaign replies', () => {
  const { spawnSync } = require('node:child_process');
  const script = require.resolve('../thomas-agent/node/inbox-monitor');
  const fixture = [
    "const assert = require('node:assert/strict');",
    "const m = require(process.argv[1]);",
    "const lead = {name:'Fixture',contact:'lead@example.invalid'};",
    "const leads = new Map([['lead@example.invalid',lead]]);",
    "const bounce = {messageId:'bounce',from:'Mailer Daemon',fromEmail:'mailer-daemon@example.invalid',replyToEmail:'lead@example.invalid',subject:'Delivery failed',preview:'Recipient address rejected'};",
    "const publicBounce = {...bounce,messageId:'public',from:'Person',fromEmail:'other@example.invalid',replyToEmail:'',subject:'Need help from 3dvr-agent'};",
    "const designBounce = {...publicBounce,messageId:'design',subject:'Free web design'};",
    "const reply = {messageId:'reply',fromEmail:'lead@example.invalid',subject:'Re: inquiry'};",
    "const state = {messages:{},seen:{}};",
    "const dueAt = '2000-01-01T00:00:00Z';",
    "for(const msg of [bounce,publicBounce,designBounce,reply]) state.messages[msg.messageId]={fromEmail:msg.fromEmail,dueAt};",
    "assert.deepEqual(m.classifyInboxMessages([bounce,publicBounce,designBounce,reply],leads).bounceCandidates.map(x=>x.messageId),['bounce','public','design']);",
    "assert.deepEqual(m.pickReplyPreviewCandidates([bounce,reply],leads).map(x=>x.message.messageId),['reply']);",
    "assert.deepEqual(m.pickAutoReplyCandidates([bounce,reply],leads,state).map(x=>x.message.messageId),['reply']);",
    "assert.equal(m.pickPublicAgentAutoReplyCandidates([publicBounce],leads,state).length,0);",
    "assert.equal(m.pickFreeDesignAutoReplyCandidates([designBounce],leads,state).length,0);",
    "assert.equal(m.recordLeadReplyFeedback(bounce,lead,state).recorded,false);",
    "delete state.messages.bounce.dueAt;",
    "assert.equal(m.upsertMessageState(state,bounce,lead).deliveryNotice,true);",
    "assert.equal(state.messages.bounce.dueAt,undefined);",
    "state.messages.bounce.fromEmail='lead@example.invalid';",
    "m.backfillPendingAutoReplies(state,leads);",
    "assert.equal(state.messages.bounce.dueAt,undefined);",
    "state.messages.bounce.dueAt=dueAt;",
    "assert.equal(m.pickAutoReplyCandidates([{...reply,messageId:'bounce'}],leads,state).length,0);",
  ].join('\n');
  const result = spawnSync(process.execPath,['-e',fixture,script],{
    encoding:'utf8',timeout:10000,env:{PATH:process.env.PATH || '',NODE_ENV:'test',
      THREEDVR_INBOX_AUTO_REPLY:'1',THREEDVR_INBOX_PUBLIC_AUTO_REPLY:'1',
      THREEDVR_INBOX_FREE_DESIGN_AUTO_REPLY:'1',THREEDVR_INBOX_AUTO_REPLY_LIMIT:'2'},
  });
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr+result.stdout);
});


test('only explicit permanent delivery failures can mark a lead failed', () => {
  const { extractPermanentBounceEmails } = require('../thomas-agent/node/inbox-monitor');
  const cases = [
  [
    {
      "from": "Mail Delivery Subsystem <mailer-daemon@example.invalid>",
      "subject": "Delivery Status Notification (Failure)",
      "preview": "Delivery to the following recipient failed permanently: lead@example.invalid. Original sender other@example.invalid"
    },
    [
      "lead@example.invalid"
    ]
  ],
  [
    {
      "from": "mailer-daemon@example.invalid",
      "subject": "Delivery Status Notification (Delay)",
      "preview": "Recipient address rejected: lead@example.invalid"
    },
    []
  ],
  [
    {
      "from": "no-reply@example.invalid",
      "subject": "Account notification",
      "preview": "Recipient address rejected: lead@example.invalid"
    },
    []
  ],
  [
    {
      "from": "mailer-daemon@example.invalid",
      "subject": "Delivery failed",
      "preview": "Contact support@example.invalid for help"
    },
    []
  ],
  [
    {
      "from": "postmaster@example.invalid",
      "subject": "Undeliverable",
      "preview": "Recipient address rejected: lead@example.invalid; user unknown: second@example.invalid"
    },
    [
      "lead@example.invalid",
      "second@example.invalid"
    ]
  ],
  [
    {
      "from": "postmaster@example.invalid",
      "subject": "Undeliverable",
      "preview": "Temporary failure: recipient address rejected: lead@example.invalid"
    },
    []
  ],
  [
    {
      "from": "person@example.invalid",
      "subject": "Delivery failed",
      "preview": "failed permanently: lead@example.invalid"
    },
    []
  ]
];
  for (const [message, expected] of cases) assert.deepEqual(extractPermanentBounceEmails(message), expected);
});
