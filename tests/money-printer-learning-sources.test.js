import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  classifyRevenueProvenance,
  collectLearningEvidence,
  deriveEvidence,
  parseCsv,
  parseEmbeddedJson
} from '../src/money-printer/learningSources.js';

test('parses JSON after npm and runtime chatter', () => {
  const parsed = parseEmbeddedJson('> npm run research\nhello\n{"runId":"market-pulse-1","signalsAnalyzed":4}\n');
  assert.equal(parsed.runId, 'market-pulse-1');
});

test('parses quoted CSV including embedded commas and newlines', () => {
  const rows = parseCsv('id,replyStatus,notes\na,qualified,"useful, specific"\nb,,"two\nlines"\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].notes, 'useful, specific');
  assert.equal(rows[1].notes, 'two\nlines');
});

test('derives measured signals and a guarded research experiment', () => {
  const evidence = deriveEvidence({
    autopilot: { runId: 'money-1', generatedAt: '2026-07-13T00:00:00Z', analytics: { enabled: true, sessions: 42 } },
    outbound: { generatedAt: '2026-07-13T01:00:00Z', autopilotRunId: 'money-2', dispatch: { sentCount: 1 }, queue: [] },
    outcomes: [{ replyStatus: 'qualified', subscriptionStatus: 'active', revenue: '$5.00' }],
    marketPulse: { runId: 'market-pulse-1', generatedAt: '2026-07-13T02:00:00Z', market: 'local services', signalsAnalyzed: 11, marketFit: { score: 82, verdict: 'strong signal', strongestChannel: 'Hacker News', nextAction: 'Interview three buyers.' }, topOpportunity: { title: 'Lead follow-up rescue', problem: 'Leads go cold.' } }
  });
  assert.equal(evidence.signals.visits, 42);
  assert.equal(evidence.signals.outreach_sent, 0);
  assert.equal(evidence.sources.outbound.dispatch_reported_count, 1);
  assert.equal(evidence.signals.qualified_replies, 1);
  assert.equal(evidence.signals.customers, 1);
  assert.equal(evidence.signals.revenue_cents, 500);
  assert.equal(evidence.experiment.risk, 'GREEN');
  assert.equal(evidence.research.fit_score, 82);
  assert.match(evidence.research.fingerprint, /^fnv1a-/);
});

test('only explicit relationship metadata counts toward founder friend or stranger milestones', () => {
  const evidence = deriveEvidence({
    outcomes: [
      { id: 'founder-1', relationship: 'founder', subscriptionStatus: 'active', revenue: '$1.00' },
      { id: 'friend-1', customer_relationship: 'friend', subscriptionStatus: 'active', revenue: '$2.00' },
      { id: 'stranger-1', revenue_provenance: 'stranger', subscriptionStatus: 'active', revenue: '$3.00' },
      { id: 'unknown-1', source: 'reddit', subscriptionStatus: 'active', revenue: '$4.00' }
    ]
  });

  assert.equal(classifyRevenueProvenance({ relationship: 'founder' }), 'founder');
  assert.equal(classifyRevenueProvenance({ source: 'reddit' }), 'unattributed');
  assert.equal(evidence.signals.founder_customers, 1);
  assert.equal(evidence.signals.friend_customers, 1);
  assert.equal(evidence.signals.stranger_customers, 1);
  assert.equal(evidence.signals.founder_revenue_cents, 100);
  assert.equal(evidence.signals.friend_revenue_cents, 200);
  assert.equal(evidence.signals.stranger_revenue_cents, 300);
  assert.equal(evidence.signals.revenue_cents, 1000);
  assert.equal(evidence.sources.revenue.provenance_rows.unattributed, 1);
});

test('derives Stripe-attributed revenue without treating unrelated Stripe payments as offer evidence', () => {
  const evidence = deriveEvidence({
    outbound: {
      generatedAt: '2026-08-28T00:00:00Z',
      autopilotRunId: 'money-paid-1',
      dispatch: { sentCount: 2 },
      queue: [],
      revenue: {
        enabled: true,
        generatedAt: '2026-08-28T00:00:00.000Z',
        grossRevenueCents: 50000,
        monthlyRecurringRevenueCents: 2500,
        byOffer: [
          { offer: 'website-upgrade', paidCheckouts: 2, grossRevenueCents: 19800 }
        ]
      }
    },
    outcomes: [], now: new Date('2026-08-28T00:00:00.000Z')
  });

  assert.equal(evidence.signals.stripe_attributed_checkouts, 2);
  assert.equal(evidence.signals.stripe_attributed_revenue_cents, 19800);
  assert.equal(evidence.signals.stripe_mrr_cents, 2500);
  assert.notEqual(evidence.signals.stripe_attributed_revenue_cents, 50000);
  assert.equal(evidence.signals.stranger_revenue_cents, 0);
  assert.equal(evidence.sources.revenue.available, true);
  assert.match(evidence.sources.revenue.reason, /Stripe attributed revenue/);
});

test('collects the latest workflow evidence from artifact directories', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'money-evidence-'));
  await mkdir(path.join(root, 'autopilot'), { recursive: true });
  await mkdir(path.join(root, 'outbound'), { recursive: true });
  await mkdir(path.join(root, 'pulse'), { recursive: true });
  await writeFile(path.join(root, 'autopilot', 'latest.json'), JSON.stringify({ runId: 'money-1', analytics: { enabled: false } }));
  await writeFile(path.join(root, 'outbound', 'latest.json'), JSON.stringify({ generatedAt: '2026-07-13T01:00:00Z', autopilotRunId: 'money-2', dispatch: { sentCount: 0 }, queue: [] }));
  await writeFile(path.join(root, 'outbound', 'outcome-tracker.csv'), 'id,replyStatus,revenue\na,qualified,5\n');
  await writeFile(path.join(root, 'pulse', 'latest.json'), `npm chatter\n${JSON.stringify({ runId: 'market-pulse-2', searchMode: 'profit', signalsAnalyzed: 3, marketFit: { score: 70 }, topOpportunity: { title: 'Fast intake', score: 76, profitScore: 91, alignmentScore: 22, fulfillmentScore: 80 } })}`);
  const evidence = await collectLearningEvidence(root);
  assert.equal(evidence.research.latest_run_id, 'market-pulse-2');
  assert.equal(evidence.research.search_mode, 'profit');
  assert.equal(evidence.research.opportunity_scores.profit, 91);
  assert.equal(evidence.signals.qualified_replies, 1);
  assert.equal(evidence.signals.revenue_cents, 500);
  assert.equal(evidence.sources.analytics.available, false);
});

test('only positive well-formed recorded USD amounts count as paying outcomes', () => {
  const fixtures = [
    ['unpaid 500', 0], ['invoice 123', 0], ['$1,234.56', 123456],
    ['$0.01', 1], ['5', 500], ['2.345', 0], ['1e3', 0], ['-3', 0],
    ['90071992547410', 0], ['1,00', 0], ['active', 0], ['$0', 0]
  ];
  for (const [revenue, expected] of fixtures) {
    const { signals } = deriveEvidence({ outcomes: [{
      revenue, relationship: 'stranger', subscriptionStatus: 'active',
      keepLiveDecision: 'unpaid'
    }] });
    assert.equal(signals.revenue_cents, expected, revenue);
    assert.equal(signals.stranger_revenue_cents, expected, revenue);
    assert.equal(signals.customers, Number(expected > 0), revenue);
    assert.equal(signals.stranger_customers, Number(expected > 0), revenue);
  }
});

test('non-payment status alone does not establish a paid milestone', () => {
  const outcomes = ['active', 'paid', 'qualified', 'interested', 'unpaid', 'not a customer']
    .map(status => ({ relationship: 'stranger', subscriptionStatus: status, keepLiveDecision: status }));
  const { signals } = deriveEvidence({ outcomes });
  assert.equal(signals.customers, 0);
  assert.equal(signals.stranger_customers, 0);
  assert.equal(signals.stranger_revenue_cents, 0);
});

test('deduplicates prospect revenue snapshots and quarantines contradictory evidence', () => {
  const a = { id: 'p1', revenue: '$5', relationship: 'stranger' };
  const b = { id: 'p2', revenue: '$7', relationship: 'friend' };
  const cases = [
    [[a, a], 500, 1, 1, 0, 0],
    [[a, { ...a, revenue: '5.00', notes: 'updated' }], 500, 1, 1, 0, 0],
    [[a, { ...a, revenue: '6' }], 0, 0, 1, 1, 0],
    [[a, { ...a, revenue: '0' }, a, b], 700, 1, 2, 1, 0],
    [[a, { ...a, relationship: 'founder' }], 0, 0, 1, 1, 0],
    [[a, b], 1200, 2, 0, 0, 0],
    [[a, { ...a, id: ' p1 ' }], 500, 1, 1, 0, 0],
    [[{ revenue: '5' }, { revenue: '7' }], 1200, 2, 0, 0, 2]
  ];
  for (const [outcomes, revenue, customers, duplicates, conflicts, unidentified] of cases) {
    const evidence = deriveEvidence({ outcomes });
    assert.equal(evidence.signals.revenue_cents, revenue);
    assert.equal(evidence.signals.customers, customers);
    assert.equal(evidence.sources.revenue.duplicate_rows, duplicates);
    assert.equal(evidence.sources.revenue.conflicting_ids, conflicts);
    assert.equal(evidence.sources.revenue.unidentified_rows, unidentified);
  }
  const evidence = deriveEvidence({ outcomes: [a, a, b] });
  assert.equal(evidence.signals.stranger_revenue_cents, 500);
  assert.equal(evidence.signals.stranger_customers, 1);
  assert.equal(evidence.signals.friend_revenue_cents, 700);
});

test('counts explicit deduplicated reply and call evidence, not notes or unrelated states', () => {
  const cases = [
    [[{ id: 'p', replyStatus: 'qualified' }, { id: 'p', replyStatus: 'qualified' }], 1, 0, 0, 0],
    [[{ id: 'p', replyStatus: 'not booked' }], 0, 0, 0, 0],
    [[{ id: 'p', notes: 'call scheduled next week' }], 0, 0, 0, 0],
    [[{ id: 'p', replyStatus: 'rescheduled' }], 0, 0, 0, 0],
    [[{ id: 'p', replyStatus: 'active' }, { id: 'q', replyStatus: 'paid' }], 0, 0, 0, 0],
    [[{ id: 'p', replyStatus: 'booked' }, { id: ' p ', replyStatus: 'scheduled' }], 1, 1, 0, 0],
    [[{ id: 'p', replyStatus: 'booked' }, { id: 'p', replyStatus: 'qualified' }], 1, 0, 1, 0],
    [[{ id: 'p', replyStatus: 'qualified' }, { id: 'p', replyStatus: 'not interested' }], 0, 0, 1, 0],
    [[{ id: 'p', replyStatus: 'call booked' }, { id: 'q', replyStatus: 'call scheduled' }], 2, 2, 0, 0],
    [[{ replyStatus: 'qualified' }], 1, 0, 0, 1]
  ];
  for (const [outcomes, replies, calls, conflicts, unidentified] of cases) {
    const evidence = deriveEvidence({ outcomes });
    assert.equal(evidence.signals.qualified_replies, replies, JSON.stringify(outcomes));
    assert.equal(evidence.signals.calls_booked, calls);
    assert.equal(evidence.sources.outbound.engagement_conflicting_ids, conflicts);
    assert.equal(evidence.sources.outbound.engagement_unidentified_rows, unidentified);
  }
});

test('outreach requires unique recorded contact dates, not dispatch acceptance or status text', () => {
  const date = '2026-07-13T01:00:00Z';
  const a = { id: 'a', lastContactedAt: date };
  const cases = [
    [[], [], { sent: true, sentCount: 4 }, 0, 0],
    [[{ id: 'a', status: 'not contacted' }, { id: 'b', status: 'unsent' }], [], {}, 0, 0],
    [[{ id: 'a', status: 'sent' }], [], {}, 0, 0],
    [[a, { ...a, id: ' a ' }], [{ id: 'a', contactedAt: date }], {}, 1, 0],
    [[a], [{ id: 'b', contactedAt: '2026-07-13' }], { sentCount: 5 }, 2, 0],
    [[{ lastContactedAt: date }], [{ contactedAt: date }], {}, 0, 2],
    [[{ id: 'a', lastContactedAt: 'not a date' }, { id: 'b', contactedAt: '2026-02-30' }], [], {}, 0, 0],
    [[{ id: 'a', lastContactedAt: '2999-01-01T00:00:00Z' }], [], {}, 0, 0],
    [[{ id: 'a', lastContactedAt: 'invalid', contactedAt: date }], [], {}, 1, 0],
    [[], [{ id: 'a', contactedAt: '2026-07-13T01:00:00-07:00' }], { sentCount: '2' }, 1, 0]
  ];
  for (const [queue, outcomes, dispatch, count, unidentified] of cases) {
    const { signals, sources } = deriveEvidence({ outbound: { queue, dispatch }, outcomes });
    assert.equal(signals.outreach_sent, count, JSON.stringify({ queue, outcomes, dispatch }));
    assert.equal(sources.outbound.outreach_recorded_contacts, count);
    assert.equal(sources.outbound.outreach_unidentified_rows, unidentified);
    assert.equal(sources.outbound.outreach_delivery_verified, false);
    assert.equal(sources.outbound.dispatch_reported_count, Number.isSafeInteger(dispatch.sentCount) && dispatch.sentCount >= 0 ? dispatch.sentCount : null);
  }
});


test('rejects stale, malformed and duplicate Stripe artifact evidence before learning', () => {
  const now = new Date('2026-12-15T12:00:00.000Z');
  const row = { offer: 'website-upgrade', paidCheckouts: 2, grossRevenueCents: 19800 };
  const base = { enabled: true, generatedAt: now.toISOString(), monthlyRecurringRevenueCents: 2500, byOffer: [row] };
  const cases = [
    [base, true], [{...base, byOffer: [], monthlyRecurringRevenueCents: 0}, true],
    [{...base, generatedAt: '2026-12-14T12:00:00.000Z'}, true],
    [{...base, generatedAt: '2026-12-14T11:59:59.999Z'}, false],
    [{...base, generatedAt: '2026-12-15T12:00:00.001Z'}, false],
    [{...base, generatedAt: 'invalid'}, false], [{...base, generatedAt: undefined}, false],
    [{...base, enabled: 'true'}, false], [{...base, enabled: false}, false],
    [{...base, byOffer: [row, row]}, false],
    [{...base, byOffer: [{...row, paidCheckouts: '2'}]}, false],
    [{...base, byOffer: [{...row, grossRevenueCents: -1}]}, false],
    [{...base, byOffer: [{...row, grossRevenueCents: 1.5}]}, false],
    [{...base, byOffer: [{...row, grossRevenueCents: Number.MAX_SAFE_INTEGER}, {...row, offer: 'other'}]}, false],
    [{...base, monthlyRecurringRevenueCents: Infinity}, false],
    [{...base, byOffer: null}, false], [{...base, byOffer: [null]}, false]
  ];
  for (const [revenue, valid] of cases) {
    const { signals, sources } = deriveEvidence({ autopilot: { revenue }, now });
    assert.equal(Object.hasOwn(signals, 'stripe_attributed_revenue_cents'), valid);
    assert.equal(sources.revenue.stripe_evidence_valid, valid);
    if (valid) {
      assert.equal(signals.stripe_attributed_revenue_cents, revenue.byOffer.reduce((sum, item) => sum + item.grossRevenueCents, 0));
      assert.equal(signals.stripe_mrr_cents, revenue.monthlyRecurringRevenueCents);
    }
  }
});
