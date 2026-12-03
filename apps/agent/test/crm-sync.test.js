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


test('writeCrmSync rejects missing and negative Gun acknowledgements', async () => {
  const root = ack => ({ get: () => ({ put: (_payload, cb) => cb(ack) }) });
  const payload = { records: [{ id: 'fixture' }], touches: [{ id: 'fixture-touch' }] };
  for (const ack of [undefined, {}, { ok: false }, { ok: 0 }, { ok: {} }, { ok: { '': 0 } }, { ok: 1, err: 'rejected' }]) {
    const result = await writeCrmSync(payload, { crmRoot: root(ack), touchRoot: root(ack), timeoutMs: 100 });
    assert.equal(result.records, 0);
    assert.equal(result.touches, 0);
    assert.equal(result.errors.length, 2);
  }
  for (const ack of [{ ok: true }, { ok: 1 }, { ok: { '': 1 } }]) {
    const result = await writeCrmSync(payload, { crmRoot: root(ack), touchRoot: root(ack), timeoutMs: 100 });
    assert.deepEqual(result, { records: 1, touches: 1, errors: [] });
  }
  const partial = await writeCrmSync(payload, { crmRoot: root({ ok: 1 }), touchRoot: root(undefined), timeoutMs: 100 });
  assert.equal(partial.records, 1);
  assert.equal(partial.touches, 0);
  assert.equal(partial.errors.length, 1);
});


// Use fresh processes and a temporary local Gun store. Never load gun-db,
// the portal relay, customer data, or outbound transport in this test.
test('writeCrmSync acknowledges a local Gun write and survives an independent process readback', async () => {
  const { spawnSync } = require('node:child_process');
  const tmp = await mkdtemp(path.join(os.tmpdir(), '3dvr-crm-gun-readback-'));
  try {
    const gunPath = require.resolve('gun');
    const syncPath = require.resolve('../thomas-agent/node/crm-sync');
    const fixture = { records: [{ id: 'fixture', name: 'Synthetic fixture', status: 'Closed', nextBestAction: 'Do not contact.', lastPaymentAmountCents: 30000 }], touches: [{ id: 'fixture-touch', recordId: 'fixture', type: 'note' }] };
    const shared = [
      // node -e top-level lexical Gun shadows the dependency’s typeof Gun probe.
      "const createGun = require(" + JSON.stringify(gunPath) + ");",
      "const assert = require('node:assert/strict');",
      "const fixture = " + JSON.stringify(fixture) + ";",
      "const gun = createGun({ peers: [], axe: false, multicast: false, localStorage: false, stats: false, file: 'fixture-data' });",
      "const crmRoot = gun.get('isolated-crm'); const touchRoot = gun.get('isolated-touch');",
      "const watchdog = setTimeout(() => { console.error('fixture timed out'); process.exit(1); }, 15000);",
      "function done(err) { clearTimeout(watchdog); if (err) { console.error(err); process.exit(1); } process.exit(0); }",
    ].join('\n');
    const write = shared + '\n' + [
      "const { writeCrmSync } = require(" + JSON.stringify(syncPath) + ");",
      "writeCrmSync(fixture, { crmRoot, touchRoot, timeoutMs: 5000 }).then(result => { assert.deepEqual(result, { records: 1, touches: 1, errors: [] }); done(); }).catch(done);",
    ].join('\n');
    const read = shared + '\n' + [
      "function readExpected(root, expected) { return new Promise(resolve => { root.get(expected.id).on(data => { if (data && Object.entries(expected).every(([key, value]) => data[key] === value)) resolve(); }); }); }",
      "Promise.all([readExpected(crmRoot, fixture.records[0]), readExpected(touchRoot, fixture.touches[0])]).then(() => done()).catch(done);",
    ].join('\n');
    for (const [phase, script] of [['write', write], ['independent readback', read]]) {
      const child = spawnSync(process.execPath, ['-e', script], { cwd: tmp, encoding: 'utf8', timeout: 20000, env: { PATH: process.env.PATH || '', NODE_ENV: 'test' } });
      assert.equal(child.status, 0, phase + ': ' + (child.error || '') + '\n' + child.stdout + '\n' + child.stderr);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});


test('legacy CRM CLI refuses live writes and permits isolated preview', async () => {
  const { spawnSync } = require('node:child_process');
  const tmp = await mkdtemp(path.join(os.tmpdir(), '3dvr-crm-preview-'));
  try {
    const script = require.resolve('../thomas-agent/node/crm-sync');
    const leadsFile = path.join(tmp, 'leads.csv');
    await writeFile(leadsFile, 'name,link,contact,status,date,variant\nSynthetic fixture,https://fixture.example,owner@fixture.example,new,,route=email\n');
    const options = { cwd: tmp, encoding: 'utf8', timeout: 10000,
      env: { PATH: process.env.PATH || '', NODE_ENV: 'test' } };
    const args = ['--leads-file', leadsFile, '--no-outreach-log'];
    for (const flags of [[], ['--include-all']]) {
      const blocked = spawnSync(process.execPath, [script, ...args, ...flags], options);
      assert.equal(blocked.status, 1, blocked.stderr);
      assert.match(blocked.stderr, /Legacy CRM sync is preview-only/);
      assert.doesNotMatch(blocked.stdout, /CRM sync preview/);
    }
    const preview = spawnSync(process.execPath, [script, ...args, '--dry-run'], options);
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /records=1/);
    assert.match(preview.stdout, /CRM sync dry-run only/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('legacy sales loop rejects live mode before invoking autopilot', () => {
  const { spawnSync } = require('node:child_process');
  const script = path.join(__dirname, '..', 'thomas-agent', 'scripts', 'ask-sales');
  const result = spawnSync('bash', [script, 'loop'], {
    encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH || '', NODE_ENV: 'test' },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Legacy sales loop is preview-only/);
});
