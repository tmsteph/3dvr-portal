const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  buildCrmRecord,
  buildCrmSyncPayload,
  buildLeadId,
  normalizeEmail,
  parseArgs,
  readLeads,
  shouldSyncLeadToCrm,
  writeCrmSync,
} = require('../thomas-agent/node/crm-sync');

function fakeGunRoot(writes, namespace) {
  return {
    get(id) {
      return {
        put(payload, cb) {
          writes.push({ namespace, id, payload });
          cb({ ok: true });
        },
      };
    },
  };
}

test('buildCrmRecord maps an agent lead into the portal CRM shape', () => {
  const lead = {
    name: 'Point Loma Estate Planning Law APC',
    link: 'https://example-law.test',
    contact: 'mailto:Owner@Example-Law.test',
    status: 'contacted',
    date: '2026-05-27',
    variant: 'route=email',
  };

  const record = buildCrmRecord(lead, { now: '2026-05-27T12:00:00.000Z' });

  assert.equal(record.id, buildLeadId(lead));
  assert.equal(record.recordType, 'person');
  assert.equal(record.email, 'owner@example-law.test');
  assert.equal(record.status, 'Warm - Follow-up');
  assert.equal(record.warmth, 'warm');
  assert.equal(record.marketSegment, 'Professional services');
  assert.equal(record.lastContacted, '2026-05-27');
  assert.equal(record.nextFollowUp, '');
  assert.match(record.tags, /source\/3dvr-agent/);
  assert.match(record.tags, /route\/email/);
  assert.match(record.nextBestAction, /Wait for a reply; stay quiet/);
  assert.match(record.notes, /Synced from 3dvr-agent leads\.csv/);
});

test('buildCrmSyncPayload creates records and stable touch log entries', () => {
  const leads = [
    {
      name: 'Gloss the Salon',
      link: 'https://gloss.example',
      contact: 'https://gloss.example/contact',
      status: 'new',
      date: '2026-05-27',
      variant: 'route=form',
    },
    {
      name: 'Finest City Home and Loans',
      link: 'https://loans.example',
      contact: 'mailto:team@loans.example',
      status: 'contacted',
      date: '2026-05-27',
      variant: 'route=email',
    },
  ];
  const outreach = [
    {
      timestamp: '2026-05-27T09:00:00.000Z',
      kind: 'email',
      status: 'sent',
      name: 'Finest City Home and Loans',
      route: 'email',
      subject: 'Question for Finest City Home and Loans',
    },
    {
      timestamp: '2026-05-27T10:00:00.000Z',
      kind: 'email',
      status: 'sent',
      name: 'Unmatched Lead',
      route: 'email',
    },
  ];

  const payload = buildCrmSyncPayload({
    leads,
    outreach,
    now: '2026-05-27T12:00:00.000Z',
  });

  assert.equal(payload.records.length, 2);
  assert.equal(payload.touches.length, 3);
  assert.equal(payload.touches.filter((touch) => touch.source === '3dvr-agent/leads.csv').length, 2);
  assert.equal(payload.touches.filter((touch) => touch.source === '3dvr-agent/outreach-log').length, 1);
  assert.equal(payload.touches[2].recordId, payload.records[1].id);
  assert.match(payload.touches[2].summary, /Question for Finest City Home and Loans/);
});

test('buildCrmSyncPayload makes outreach the canonical contact and message history', () => {
  const payload = buildCrmSyncPayload({
    leads: [],
    outreach: [{
      timestamp: '2026-07-24T06:00:00.000Z',
      kind: 'email',
      status: 'sent',
      name: 'New Campaign Lead',
      site: 'https://new-lead.example',
      contact: 'mailto:owner@new-lead.example',
      route: 'email',
      subject: 'A practical idea for your business',
      body: 'Here is the exact message that was sent.',
      experiment: '2026-07-new-business-launch',
      variant: 'founder-opener',
      deliveryStatus: 'sent',
      nextFollowUp: '2026-07-31',
    }],
    now: '2026-07-24T06:01:00.000Z',
  });

  assert.equal(payload.records.length, 1);
  assert.equal(payload.records[0].status, 'Warm - Follow-up');
  assert.equal(payload.records[0].lastCampaign, '2026-07-new-business-launch');
  assert.equal(payload.records[0].lastVariant, 'founder-opener');
  assert.equal(payload.records[0].lastMessage, 'Here is the exact message that was sent.');
  assert.equal(payload.records[0].nextFollowUp, '2026-07-31');
  assert.equal(payload.touches.length, 2);
  const messageTouch = payload.touches.find(touch => touch.source === '3dvr-agent/outreach-log');
  assert.equal(messageTouch.message, 'Here is the exact message that was sent.');
  assert.equal(messageTouch.campaignId, '2026-07-new-business-launch');
  assert.equal(messageTouch.touchType, 'outreach-sent');
});

test('buildCrmSyncPayload deduplicates a lead and its outreach by email', () => {
  const payload = buildCrmSyncPayload({
    leads: [{ name: 'Known Lead', link: 'https://known.example', contact: 'mailto:owner@known.example', status: 'new' }],
    outreach: [{ name: 'Known Lead', contact: 'mailto:owner@known.example', status: 'replied', timestamp: '2026-07-24T06:00:00.000Z', body: 'Reply received.' }],
    now: '2026-07-24T06:01:00.000Z',
  });

  assert.equal(payload.records.length, 1);
  assert.equal(payload.records[0].status, 'Warm - Discovery');
  assert.equal(payload.records[0].replyCount, 1);
  assert.equal(payload.touches.length, 2);
  assert.equal(payload.touches.find(touch => touch.source === '3dvr-agent/outreach-log').touchType, 'reply-received');
});

test('shouldSyncLeadToCrm keeps the default CRM import focused on useful leads', () => {
  assert.equal(shouldSyncLeadToCrm({
    name: 'Starbucks',
    link: 'https://www.starbucks.com/store-locator/store/123/example',
    contact: 'mailto:investorrelations@starbucks.com',
    status: 'contacted',
    variant: 'route=email',
  }), false);
  assert.equal(shouldSyncLeadToCrm({
    name: 'Thomas Stephens Test',
    link: 'https://tmsteph.com',
    contact: 'mailto:tmsteph@example.com',
    status: 'contacted',
    variant: 'test-auto-reply',
  }), false);
  assert.equal(shouldSyncLeadToCrm({
    name: 'Finest City Home and Loans',
    link: 'https://finestcityliving.com/',
    contact: 'https://finestcityliving.com/contact',
    status: 'new',
    variant: 'route=form',
  }), true);
  assert.equal(shouldSyncLeadToCrm({
    name: 'Starbucks',
    link: 'https://www.starbucks.com/store-locator/store/123/example',
    contact: 'mailto:investorrelations@starbucks.com',
    status: 'contacted',
    variant: 'route=email',
  }, { includeAll: true }), true);
});

test('readLeads and parseArgs support previewing scoped sync runs', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), '3dvr-crm-sync-'));
  const leadsFile = path.join(tmp, 'leads.csv');

  try {
    await writeFile(leadsFile, [
      'name,link,contact,status,date,variant',
      'First Lead,https://first.example,mailto:first@example.com,new,2026-05-27,route=email',
      'Second Lead,https://second.example,https://second.example/contact,contacted,2026-05-26,route=form',
      '',
    ].join('\n'));

    const args = parseArgs(['--dry-run', '--limit', '1', '--leads-file', leadsFile, '--no-outreach-log', '--include-all']);
    const leads = readLeads(args.leadsFile);
    const payload = buildCrmSyncPayload({ leads, limit: args.limit, now: '2026-05-27T12:00:00.000Z' });

    assert.equal(args.dryRun, true);
    assert.equal(args.noOutreachLog, true);
    assert.equal(args.includeAll, true);
    assert.equal(payload.records.length, 1);
    assert.equal(payload.records[0].name, 'First Lead');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('writeCrmSync writes records and touches through provided Gun roots', async () => {
  const writes = [];
  const payload = buildCrmSyncPayload({
    leads: [{
      name: 'Ballast Point',
      link: 'https://ballast.example',
      contact: 'https://ballast.example/contact',
      status: 'new',
      date: '2026-05-27',
      variant: 'route=form',
    }],
    outreach: [],
    now: '2026-05-27T12:00:00.000Z',
  });

  const result = await writeCrmSync(payload, {
    crmRoot: fakeGunRoot(writes, 'crm'),
    touchRoot: fakeGunRoot(writes, 'touch'),
    timeoutMs: 100,
  });

  assert.deepEqual(result, { records: 1, touches: 1, errors: [] });
  assert.equal(writes.length, 2);
  assert.equal(writes[0].namespace, 'crm');
  assert.equal(writes[0].id, payload.records[0].id);
  assert.equal(writes[1].namespace, 'touch');
  assert.equal(writes[1].id, payload.touches[0].id);
});

test('normalizeEmail strips mailto and rejects non-email contacts', () => {
  assert.equal(normalizeEmail('mailto:Owner@Example.com'), 'owner@example.com');
  assert.equal(normalizeEmail('https://example.com/contact'), '');
});

test('writeCrmSync fails closed on absent, negative, or errored Gun acknowledgements', async () => {
  const payload = { records: [{ id: 'synthetic-record' }], touches: [{ id: 'synthetic-touch' }] };
  const ackCases = [
    { name: 'missing', ack: undefined },
    { name: 'null', ack: null },
    { name: 'empty object', ack: {} },
    { name: 'local-only ok 0', ack: { ok: 0 } },
    { name: 'explicit false', ack: { ok: false } },
    { name: 'relay error', ack: { err: 'relay unavailable' } },
  ];
  for (const scenario of ackCases) {
    const root = { get() { return { put(_record, callback) { callback(scenario.ack); } }; } };
    const result = await writeCrmSync(payload, { crmRoot: root, touchRoot: root, timeoutMs: 30 });
    assert.equal(result.records, 0, scenario.name + ': no CRM record may be counted');
    assert.equal(result.touches, 0, scenario.name + ': no touch may be counted');
    assert.equal(result.errors.length, 2, scenario.name + ': each missing receipt is an error');
  }
});

test('writeCrmSync rejects a silent Gun transport instead of claiming persistence', async () => {
  const silentRoot = { get() { return { put() {} }; } };
  const result = await writeCrmSync(
    { records: [{ id: 'synthetic-record' }], touches: [{ id: 'synthetic-touch' }] },
    { crmRoot: silentRoot, touchRoot: silentRoot, timeoutMs: 15 }
  );
  assert.deepEqual(result, {
    records: 0,
    touches: 0,
    errors: ['record synthetic-record: crm sync write timeout', 'touch synthetic-touch: crm sync write timeout']
  });
});

test('outreach-only history consumes one CRM record slot per normalized email', () => {
  const first = {
    name: 'Synthetic Studio', contact: 'mailto:Owner@studio.example',
    site: 'https://studio.example', status: 'sent', timestamp: '2026-12-10T00:00:00Z',
  };
  const reply = { ...first, contact: 'owner@studio.example', status: 'replied', timestamp: '2026-12-11T00:00:00Z' };
  const second = {
    name: 'Second Studio', contact: 'other@second.example',
    site: 'https://second.example', status: 'sent', timestamp: '2026-12-12T00:00:00Z',
  };
  const now = '2026-12-13T00:00:00Z';
  const one = buildCrmSyncPayload({ outreach: [first, reply], now });
  assert.equal(one.records.length, 1);
  assert.equal(one.records[0].status, 'Warm - Discovery');
  assert.equal(one.records[0].replyCount, 1);
  assert.equal(one.touches.length, 3);
  assert.equal(new Set(one.touches.map(touch => touch.id)).size, 3);
  const two = buildCrmSyncPayload({ outreach: [first, reply, second], limit: 2, now });
  assert.equal(two.records.length, 2);
  assert.equal(two.records[1].email, second.contact);
  assert.equal(two.touches.length, 5);
  const failedFirst = buildCrmSyncPayload({ outreach: [{ ...first, status: 'failed' }, reply], now });
  assert.equal(failedFirst.records.length, 1);
  assert.equal(failedFirst.records[0].status, 'Warm - Discovery');
  assert.equal(failedFirst.touches.length, 3);
});

test('different explicit emails with the same display name do not share CRM replies or touches', () => {
  const first = { name: 'Shared Studio', link: 'https://one.example', contact: 'first@one.example', status: 'new' };
  const second = { name: first.name, site: 'https://two.example', contact: 'second@two.example', status: 'replied', timestamp: '2026-12-13T00:00:00Z', body: 'second only' };
  const now = '2026-12-13T00:00:00Z';
  const payload = buildCrmSyncPayload({ leads: [first], outreach: [second], now });
  assert.equal(payload.records.length, 2);
  assert.equal(payload.records[0].status, 'Lead');
  assert.equal(payload.records[0].replyCount, undefined);
  assert.equal(payload.records[1].replyCount, 1);
  assert.equal(payload.touches.find(t => t.touchType === 'reply-received').recordId, payload.records[1].id);
  const limited = buildCrmSyncPayload({ leads: [first], outreach: [second], limit: 1, now });
  assert.equal(limited.touches.length, 1);
  assert.equal(limited.records[0].replyCount, undefined);
  const same = buildCrmSyncPayload({ leads: [first], outreach: [{ ...second, contact: 'mailto:FIRST@one.example' }], now });
  assert.equal(same.records.length, 1);
  assert.equal(same.records[0].replyCount, 1);
  const legacy = buildCrmSyncPayload({ leads: [first], outreach: [{ ...second, contact: '', site: '' }], now });
  assert.equal(legacy.records[0].replyCount, 1);
});

test('CRM contact dates use successful sends and newest replies, not failed retries or input order', () => {
  const contact = { name: 'Synthetic Studio', contact: 'owner@studio.example' };
  const now = '2026-12-13T12:00:00Z';
  const event = (status, timestamp) => ({ ...contact, status, timestamp });
  const record = (outreach, leads = []) => buildCrmSyncPayload({ outreach, leads, now }).records[0];
  assert.equal(record([
    event('sent', '2026-12-09T12:00:00Z'), event('failed', '2026-12-12T12:00:00Z'),
  ]).lastContacted, '2026-12-09');
  assert.equal(record([
    event('replied', '2026-12-12T12:00:00Z'), event('replied', '2026-12-10T12:00:00Z'),
  ]).lastReplyAt, '2026-12-12T12:00:00Z');
  assert.equal(record([
    event('sent', '2026-12-12T01:00:00+08:00'), event('sent', '2026-12-11T23:00:00Z'),
  ]).lastContacted, '2026-12-11');
  assert.equal(record([event('failed', '2026-12-12T12:00:00Z')], [{ ...contact, status: 'new' }]).lastTouchType, 'outreach-failed');
  assert.equal(record([event('sent', '2026-12-09T12:00:00Z')]).lastTouchType, 'outreach-sent');
  assert.equal(record([event('replied', '2026-12-10T12:00:00Z')]).lastTouchType, 'reply-received');
});

test('CRM latest outreach metadata uses real chronological order and excludes invalid dates', () => {
  const base = { name: 'Synthetic Studio', contact: 'owner@studio.example', status: 'sent' };
  const older = { ...base, timestamp: '2026-12-12T01:00:00+08:00', subject: 'older', nextFollowUp: '2026-12-15', variant: 'older' };
  const newer = { ...base, timestamp: '2026-12-11T23:00:00Z', subject: 'newer', nextFollowUp: '2026-12-16', variant: 'newer' };
  const invalid = { ...base, timestamp: 'not-a-date', subject: 'invalid', nextFollowUp: '2026-12-30', variant: 'invalid' };
  const record = outreach => buildCrmSyncPayload({ outreach, now: '2026-12-13T12:00:00Z' }).records[0];
  const mixed = record([older, newer, invalid]);
  assert.equal(mixed.lastMessageSubject, 'newer');
  assert.equal(mixed.nextFollowUp, '2026-12-16');
  assert.equal(mixed.lastVariant, 'newer');
  assert.equal(record([newer, older]).lastMessageSubject, 'newer');
  assert.equal(record([invalid]).lastMessageSubject, undefined);
  assert.equal(record([invalid]).nextFollowUp, '');
});

test('ambiguous name-only outreach never updates either contact even with a preview limit', () => {
  const one = { name: 'Shared Studio', contact: 'one@one.example', status: 'new' };
  const two = { ...one, contact: 'two@two.example' };
  const reply = { name: one.name, status: 'replied', timestamp: '2026-12-13T00:00:00Z' };
  const now = '2026-12-13T01:00:00Z';
  const full = buildCrmSyncPayload({ leads: [one, two], outreach: [reply], now });
  assert.equal(full.records.length, 2);
  assert.ok(full.records.every(record => record.status === 'Lead' && record.replyCount === undefined));
  assert.equal(full.touches.length, 2);
  const limited = buildCrmSyncPayload({ leads: [one, two], outreach: [reply], limit: 1, now });
  assert.equal(limited.records[0].status, 'Lead');
  assert.equal(limited.touches.length, 1);
  const unique = buildCrmSyncPayload({ leads: [one], outreach: [reply], now });
  assert.equal(unique.records[0].replyCount, 1);
  const explicit = buildCrmSyncPayload({ leads: [one, two], outreach: [reply, { ...reply, contact: two.contact }], now });
  assert.equal(explicit.records[0].replyCount, undefined);
  assert.equal(explicit.records[1].replyCount, 1);
  assert.equal(explicit.touches.filter(touch => touch.touchType === 'reply-received').length, 1);
  const outreachOnly = buildCrmSyncPayload({ outreach: [
    { ...one, status: 'sent', timestamp: '2026-12-12T00:00:00Z' },
    { ...two, status: 'sent', timestamp: '2026-12-12T00:00:00Z' },
    reply,
  ], now });
  assert.equal(outreachOnly.records.length, 2);
  assert.ok(outreachOnly.records.every(record => record.replyCount === 0));
  assert.equal(outreachOnly.touches.filter(touch => touch.touchType === 'reply-received').length, 0);
});

test('outreach-only form history uses one CRM slot per site before applying the preview limit', () => {
  const first = {
    name: 'Synthetic Studio', site: 'https://studio.example',
    contact: 'https://studio.example/contact', variant: 'route=form',
    status: 'submitted', timestamp: '2026-12-10T00:00:00Z',
  };
  const reply = { ...first, status: 'replied', timestamp: '2026-12-11T00:00:00Z' };
  const other = { ...first, name: 'Other Studio', site: 'https://other.example',
    contact: 'https://other.example/contact', timestamp: '2026-12-12T00:00:00Z' };
  const now = '2026-12-14T00:00:00Z';
  const payload = buildCrmSyncPayload({ outreach: [first, reply, other], now, limit: 2 });
  assert.equal(payload.records.length, 2);
  assert.equal(payload.records[1].name, 'Other Studio');
  assert.equal(new Set(payload.records.map(record => record.id)).size, 2);
  assert.equal(payload.touches.length, 5);
  assert.equal(new Set(payload.touches.map(touch => touch.id)).size, 5);
  assert.equal(payload.records[0].replyCount, 1);
  const failedFirst = buildCrmSyncPayload({ outreach: [{ ...first, status: 'failed' }, reply, other], now, limit: 2 });
  assert.equal(failedFirst.records[1].name, 'Other Studio');
});

test('explicit different sites with a shared name never inherit another prospect reply', () => {
  const first = { name: 'Shared Studio', link: 'https://one.example', contact: 'https://one.example/contact', variant: 'route=form', status: 'new' };
  const reply = { name: first.name, site: 'https://two.example', contact: 'https://two.example/contact', variant: 'route=form', status: 'replied', timestamp: '2026-12-14T00:00:00Z' };
  const now = '2026-12-14T01:00:00Z';
  const full = buildCrmSyncPayload({ leads: [first], outreach: [reply], now });
  assert.equal(full.records.length, 2);
  assert.equal(full.records[0].status, 'Lead');
  assert.equal(full.records[0].replyCount, undefined);
  assert.equal(full.records[1].replyCount, 1);
  const replyTouches = full.touches.filter(touch => touch.touchType === 'reply-received');
  assert.equal(replyTouches.length, 1);
  assert.equal(replyTouches[0].recordId, full.records[1].id);
  const limited = buildCrmSyncPayload({ leads: [first], outreach: [reply], now, limit: 1 });
  assert.equal(limited.touches.length, 1);
  assert.equal(limited.records[0].replyCount, undefined);
  const same = buildCrmSyncPayload({ leads: [first], outreach: [{ ...reply, site: first.link, contact: first.contact }], now });
  assert.equal(same.records.length, 1);
  assert.equal(same.records[0].replyCount, 1);
  const legacy = buildCrmSyncPayload({ leads: [first], outreach: [{ ...reply, site: '', contact: '' }], now });
  assert.equal(legacy.records[0].replyCount, 1);
  const email = buildCrmSyncPayload({ leads: [{ ...first, contact: 'first@one.example' }], outreach: [reply], now });
  assert.equal(email.records.length, 2);
  assert.equal(email.records[0].replyCount, undefined);
});
