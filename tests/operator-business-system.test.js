import assert from 'node:assert/strict';
import test from 'node:test';

import { createWorkItem, transitionWorkItem } from '../src/operator-runtime/work-item.js';
import { createWorker, findEligibleWorkers } from '../src/operator-runtime/worker-registry.js';
import {
  BUSINESS_ROLES,
  advanceRevenueLead,
  createRevenueLeadWorkItem,
  getOutboundDecision,
  revenueStage
} from '../src/operator-runtime/revenue-workflow.js';

test('work item implements the shared operator contract', () => {
  const item = createWorkItem({
    id: 'work-1',
    title: 'Qualify ACME',
    domain: 'revenue',
    state: 'ready',
    risk: 'medium',
    priority: 'high',
    requiredCapabilities: ['crm-read', 'web-research', 'crm-read'],
    now: '2026-09-12T18:00:00.000Z'
  });

  assert.equal(item.id, 'work-1');
  assert.equal(item.intent, 'Qualify ACME');
  assert.equal(item.state, 'ready');
  assert.deepEqual(item.requiredCapabilities, ['crm-read', 'web-research']);
  assert.deepEqual(item.evidence, []);
  assert.equal(item.kernelPolicy.positiveSumEligible, true);
  assert.equal(item.createdAt, '2026-09-12T18:00:00.000Z');

  const running = transitionWorkItem(item, 'running', { now: '2026-09-12T18:01:00.000Z' });
  assert.equal(running.state, 'running');
  assert.equal(running.createdAt, item.createdAt);
  assert.equal(running.updatedAt, '2026-09-12T18:01:00.000Z');
  assert.equal(running.kernelPolicy.positiveSumEligible, true);
});

test('worker registry selects only workers with capacity and capabilities', () => {
  const item = createWorkItem({
    id: 'work-2',
    title: 'Research lead',
    domain: 'revenue',
    state: 'ready',
    requiredCapabilities: ['crm-read', 'web-research'],
    now: '2026-09-12T18:00:00.000Z'
  });

  const workers = [
    createWorker({ id: 'research-1', name: 'Research 1', class: 'read', capabilities: ['crm-read', 'web-research'] }),
    createWorker({ id: 'sales-1', name: 'Sales 1', class: 'action', capabilities: ['crm-read', 'email-send'] }),
    createWorker({ id: 'busy-1', name: 'Busy', class: 'read', capabilities: ['crm-read', 'web-research'], activeCount: 1, maxConcurrent: 1 })
  ];

  assert.deepEqual(findEligibleWorkers(workers, item).map(worker => worker.id), ['research-1']);
});

test('worker registry refuses only explicitly blocked kernel-policy work', () => {
  const worker = createWorker({
    id: 'action-1',
    name: 'Action 1',
    class: 'action',
    capabilities: ['project-update']
  });
  const ordinary = createWorkItem({
    id: 'work-safe',
    title: 'Update project notes',
    domain: 'projects',
    state: 'ready',
    requiredCapabilities: ['project-update']
  });
  const blocked = createWorkItem({
    id: 'work-blocked',
    title: 'Exploit users with a coercive flow',
    domain: 'projects',
    state: 'ready',
    requiredCapabilities: ['project-update'],
    positiveSum: {
      agencyScore: 10,
      sharedValueScore: 5,
      opennessScore: 5,
      harmRiskScore: 90,
      lockInRiskScore: 100
    }
  });

  assert.deepEqual(findEligibleWorkers([worker], ordinary).map(item => item.id), ['action-1']);
  assert.equal(blocked.kernelPolicy.positiveSumEligible, false);
  assert.deepEqual(blocked.kernelPolicy.blockedReasons, ['harm-risk', 'agency-loss', 'extreme-lock-in']);
  assert.deepEqual(findEligibleWorkers([worker], blocked), []);
});

test('all outbound requires explicit human approval; fresh email outside policy is deferred', () => {
  assert.equal(getOutboundDecision({ relationship: 'fresh', channel: 'email', localHour: 10 }).decision, 'approval');
  assert.equal(getOutboundDecision({ relationship: 'fresh', channel: 'email', localHour: 10, campaignAllowed: true }).decision, 'approval');
  assert.equal(getOutboundDecision({ relationship: 'fresh', channel: 'email', localHour: 10, campaignAllowed: false }).decision, 'defer');
  assert.equal(getOutboundDecision({ relationship: 'fresh', channel: 'email', localHour: 8 }).decision, 'approval');
  assert.equal(getOutboundDecision({ relationship: 'fresh', channel: 'email', localHour: 18 }).decision, 'defer');
  assert.equal(getOutboundDecision({ relationship: 'fresh', channel: 'email' }).decision, 'defer');
  assert.equal(getOutboundDecision({ relationship: 'fresh', channel: 'email', localHour: 22 }).decision, 'defer');
  assert.equal(getOutboundDecision({ relationship: 'known', channel: 'email', localHour: 10 }).decision, 'approval');
  assert.equal(getOutboundDecision({ relationship: 'unknown', channel: 'email', localHour: 10 }).decision, 'approval');
  assert.equal(getOutboundDecision({ relationship: 'fresh', channel: 'sms', localHour: 10 }).decision, 'approval');
});

test('revenue workflow carries a lead from research to verified payment', () => {
  let item = createRevenueLeadWorkItem({
    id: 'lead-1',
    leadName: 'ACME',
    relationship: 'fresh',
    now: '2026-09-12T18:00:00.000Z'
  });

  const receipts = new Map([
    ['qualification-1', 'qualified'],
    ['msg-1', 'outreach_sent'],
    ['msg-2', 'reply_received'],
    ['proposal-1', 'proposal_sent'],
    ['payment-1', 'payment_received']
  ]);
  const verifyEvidence = ({ item, event, evidence, result }) =>
    item.id === 'lead-1' && receipts.get(evidence.id) === event &&
    (event !== 'payment_received' || result?.amount === 1200);

  assert.equal(revenueStage(item), 'research');
  item = advanceRevenueLead(item, 'research_complete', { now: '2026-09-12T18:01:00.000Z' });
  assert.equal(revenueStage(item), 'qualify');
  item = advanceRevenueLead(item, 'qualified', { now: '2026-09-12T18:02:00.000Z', evidence: { id: 'qualification-1' }, verifyEvidence });
  assert.equal(revenueStage(item), 'outreach');
  item = advanceRevenueLead(item, 'outreach_sent', { now: '2026-09-12T18:03:00.000Z', evidence: { type: 'email', id: 'msg-1' }, verifyEvidence });
  assert.equal(revenueStage(item), 'waiting_reply');
  assert.equal(item.state, 'waiting_external');
  item = advanceRevenueLead(item, 'reply_received', { now: '2026-09-12T18:04:00.000Z', evidence: { id: 'msg-2' }, verifyEvidence });
  assert.equal(revenueStage(item), 'proposal');
  item = advanceRevenueLead(item, 'proposal_sent', { now: '2026-09-12T18:05:00.000Z', evidence: { id: 'proposal-1' }, verifyEvidence });
  assert.equal(revenueStage(item), 'payment');
  item = advanceRevenueLead(item, 'payment_received', { now: '2026-09-12T18:06:00.000Z', result: { amount: 1200 }, evidence: { id: 'payment-1' }, verifyEvidence });
  assert.equal(revenueStage(item), 'won');
  assert.equal(item.state, 'done');
  assert.equal(item.result.amount, 1200);
  assert.equal(item.evidence.length, 5);
});

test('business team keeps one manager plus bounded functional roles', () => {
  assert.deepEqual(BUSINESS_ROLES.map(role => role.id), [
    'business-manager',
    'research',
    'sales',
    'marketing',
    'operations',
    'engineering'
  ]);
});

test('qualification and external revenue transitions fail closed without independently verified receipts', () => {
  const cases = [
    ['qualify', 'qualified', 'outreach'],
    ['outreach', 'outreach_sent', 'waiting_reply'],
    ['follow_up', 'follow_up_sent', 'waiting_reply'],
    ['waiting_reply', 'reply_received', 'proposal'],
    ['proposal', 'proposal_sent', 'payment'],
    ['payment', 'payment_received', 'won']
  ];
  for (const [stage, event, nextStage] of cases) {
    const item = createRevenueLeadWorkItem({ id: 'synthetic-lead', stage });
    const result = { amount: 1200 };
    const evidence = { id: 'receipt-' + event };
    const verifyEvidence = ({ item, event: observed, evidence, result }) =>
      item.id === 'synthetic-lead' && observed === event &&
      evidence.id === 'receipt-' + event && result?.amount === 1200;
    assert.throws(() => advanceRevenueLead(item, event, { result }), /verified evidence required/);
    assert.throws(() => advanceRevenueLead(item, event, { result, evidence }), /verified evidence required/);
    assert.throws(() => advanceRevenueLead(item, event, { result, evidence: { id: 'other' }, verifyEvidence }), /verified evidence required/);
    assert.throws(() => advanceRevenueLead(item, event, { result: { amount: 9999 }, evidence, verifyEvidence }), /verified evidence required/);
    assert.throws(() => advanceRevenueLead(item, event, { result, evidence, verifyEvidence: async () => true }), /verified evidence required/);
    assert.throws(() => advanceRevenueLead(item, event, { result, evidence, verifyEvidence: () => { throw new Error('authority unavailable'); } }), /authority unavailable/);
    assert.equal(revenueStage(item), stage);
    assert.deepEqual(item.evidence, []);
    const advanced = advanceRevenueLead(item, event, { result, evidence, verifyEvidence });
    assert.equal(revenueStage(advanced), nextStage);
    assert.deepEqual(advanced.evidence, [evidence]);
  }
});

test('revenue reminders can be cancelled and cannot survive a terminal outcome', () => {
  const due = '2026-12-12T12:00:00.000Z';
  const later = '2026-12-13T12:00:00.000Z';
  const lead = createRevenueLeadWorkItem({ id: 'reminder-test', stage: 'outreach', nextFollowUpAt: due });
  const receipt = { evidence: { id: 'synthetic-delivery' }, verifyEvidence: ({ item, event, evidence }) =>
    item.id === 'reminder-test' && event === 'outreach_sent' && evidence.id === 'synthetic-delivery' };
  assert.equal(advanceRevenueLead(lead, 'outreach_sent', receipt).metadata.nextFollowUpAt, due);
  assert.equal(advanceRevenueLead(lead, 'outreach_sent', { ...receipt, nextFollowUpAt: null }).metadata.nextFollowUpAt, null);
  assert.equal(advanceRevenueLead(lead, 'outreach_sent', { ...receipt, nextFollowUpAt: later }).metadata.nextFollowUpAt, later);
  assert.equal(lead.metadata.nextFollowUpAt, due);
  for (const stage of ['outreach', 'waiting_reply', 'follow_up', 'proposal', 'payment']) {
    const open = createRevenueLeadWorkItem({ stage, nextFollowUpAt: due });
    const lost = advanceRevenueLead(open, 'closed_lost', { nextFollowUpAt: later });
    assert.equal(lost.metadata.nextFollowUpAt, null);
    assert.equal(lost.state, 'done');
  }
  const payment = createRevenueLeadWorkItem({ id: 'paid-test', stage: 'payment', nextFollowUpAt: due });
  const won = advanceRevenueLead(payment, 'payment_received', {
    nextFollowUpAt: later,
    evidence: { id: 'synthetic-payment' },
    verifyEvidence: ({ item, event, evidence }) => item.id === 'paid-test' && event === 'payment_received' && evidence.id === 'synthetic-payment'
  });
  assert.equal(won.metadata.nextFollowUpAt, null);
  assert.equal(won.state, 'done');
});

test('scheduled follow-ups fail closed until due and consume the reminder', () => {
  const due = '2026-12-12T12:00:00.000Z';
  const early = '2026-12-12T11:59:59.999Z';
  const after = '2026-12-12T12:00:00.001Z';
  const lead = createRevenueLeadWorkItem({
    id: 'scheduled-lead', stage: 'waiting_reply', state: 'waiting_external', nextFollowUpAt: due
  });
  assert.throws(() => advanceRevenueLead(lead, 'follow_up_due', { now: early, nextFollowUpAt: early }), /not due/);
  for (const invalid of [null, '', 'invalid', '2026-02-30T12:00:00.000Z', '2026-12-12', 0]) {
    const unscheduled = createRevenueLeadWorkItem({ stage: 'waiting_reply', state: 'waiting_external', nextFollowUpAt: invalid });
    assert.throws(() => advanceRevenueLead(unscheduled, 'follow_up_due', { now: after }), /not due/);
  }
  assert.throws(() => advanceRevenueLead(lead, 'follow_up_due', { now: 'invalid' }), /not due/);
  assert.throws(() => advanceRevenueLead({ ...lead, state: 'cancelled' }, 'follow_up_due', { now: after }), /not due/);
  for (const now of [due, after]) {
    const advanced = advanceRevenueLead(lead, 'follow_up_due', { now, nextFollowUpAt: after });
    assert.equal(revenueStage(advanced), 'follow_up');
    assert.equal(advanced.state, 'ready');
    assert.equal(advanced.metadata.nextFollowUpAt, null);
    assert.equal(advanced.metadata.lastTransitionAt, now);
    assert.throws(() => advanceRevenueLead(advanced, 'follow_up_due', { now }), /not valid/);
    const sent = advanceRevenueLead(advanced, 'follow_up_sent', {
      now, evidence: { id: 'synthetic-follow-up' }, verifyEvidence: ({ item, event, evidence }) =>
        item.id === 'scheduled-lead' && event === 'follow_up_sent' && evidence.id === 'synthetic-follow-up'
    });
    assert.equal(sent.metadata.nextFollowUpAt, null);
    assert.throws(() => advanceRevenueLead(sent, 'follow_up_due', { now: after }), /not due/);
  }
  assert.equal(lead.metadata.nextFollowUpAt, due);
  assert.equal(lead.state, 'waiting_external');
});
