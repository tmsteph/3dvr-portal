import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  applyEvidence,
  applyMeasurement,
  classifyMilestone,
  createLearningLedger
} from '../src/money-printer/learningLedger.js';
import { updateLearningLedger } from '../src/money-printer/learningRuntime.js';

test('treats founder and friend dollars as tests, not stranger validation', () => {
  assert.equal(classifyMilestone({ founder_customers: 1, founder_revenue_cents: 100 }), 'founder-dollar');
  assert.equal(classifyMilestone({ friend_customers: 1, friend_revenue_cents: 100 }), 'friend-dollar');
  assert.equal(classifyMilestone({ stranger_customers: 1, stranger_revenue_cents: 100 }), 'stranger-dollar');
});

test('requires ten unrelated customers for repeatable demand', () => {
  assert.equal(classifyMilestone({ stranger_customers: 9, stranger_revenue_cents: 900 }), 'stranger-dollar');
  assert.equal(classifyMilestone({ stranger_customers: 10, stranger_revenue_cents: 1000 }), 'repeatable-demand');
});

test('tracks economics separately from demand validation', () => {
  const first = applyMeasurement(createLearningLedger(), {
    signals: {
      stranger_customers: 1,
      stranger_revenue_cents: 100,
      revenue_cents: 100,
      agent_cost_cents: 75
    }
  });
  assert.equal(first.ledger.progress.milestone, 'stranger-dollar');
  assert.equal(first.ledger.progress.economics.self_sustaining, true);
  assert.equal(first.ledger.progress.economics.net_cents, 25);
  assert.equal(first.ledger.progress.autonomy.level, 2);
});

test('repeatable demand keeps level two autonomy until economics earn level three', () => {
  const result = applyMeasurement(createLearningLedger(), {
    signals: {
      stranger_customers: 10,
      stranger_revenue_cents: 1000,
      revenue_cents: 1000
    }
  });
  assert.equal(result.ledger.progress.milestone, 'repeatable-demand');
  assert.equal(result.ledger.progress.autonomy.level, 2);
  assert.equal(result.ledger.progress.economics.self_sustaining, false);
});

test('empty wake cycles become evidence and trigger adaptation', () => {
  let ledger = createLearningLedger();
  for (let cycle = 0; cycle < 3; cycle += 1) {
    ledger = applyMeasurement(ledger, {
      source: 'daemon',
      record_observation: true,
      note: `wake ${cycle + 1}`
    }).ledger;
  }
  assert.equal(ledger.progress.stalled_cycles, 3);
  assert.equal(ledger.decision.should_adapt, true);
  assert.equal(ledger.decision.change_dimension, 'distribution');
  assert.equal(ledger.outcomes.length, 3);
});

test('qualified leads reset the stall counter when they are the active success metric', () => {
  let ledger = createLearningLedger();
  ledger = applyMeasurement(ledger, { record_observation: true }).ledger;
  ledger = applyMeasurement(ledger, { record_observation: true }).ledger;
  assert.equal(ledger.progress.stalled_cycles, 2);
  ledger = applyMeasurement(ledger, {
    signals: { visits: 20, qualified_leads: 1 },
    record_observation: true
  }).ledger;
  assert.equal(ledger.progress.stalled_cycles, 0);
  assert.equal(ledger.decision.should_adapt, false);
});

test('qualified interest with no customers changes the offer, not everything', () => {
  let ledger = createLearningLedger();
  ledger = applyMeasurement(ledger, {
    signals: { visits: 50, qualified_leads: 4 },
    record_observation: true
  }).ledger;
  ledger = applyMeasurement(ledger, { record_observation: true }).ledger;
  ledger = applyMeasurement(ledger, { record_observation: true }).ledger;
  ledger = applyMeasurement(ledger, { record_observation: true }).ledger;
  assert.equal(ledger.decision.change_dimension, 'offer');
  assert.match(ledger.decision.one_variable_rule, /one meaningful variable/i);
});

test('budget exhaustion forces a cost experiment', () => {
  const result = applyMeasurement(createLearningLedger(), {
    signals: { agent_cost_cents: 15000 },
    record_observation: true
  });
  assert.equal(result.ledger.progress.economics.budget_exhausted, true);
  assert.equal(result.ledger.decision.change_dimension, 'cost');
});

test('runtime persists wake cycles so learning survives process restarts', async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'money-learning-loop-'));
  const first = await updateLearningLedger({
    rootDir,
    measurement: { source: 'test-daemon' },
    recordObservation: true
  });
  const second = await updateLearningLedger({
    rootDir,
    measurement: { source: 'test-daemon' },
    recordObservation: true
  });
  const persisted = JSON.parse(await readFile(second.ledgerPath, 'utf8'));
  assert.equal(first.summary.stalledCycles, 1);
  assert.equal(second.summary.stalledCycles, 2);
  assert.equal(persisted.outcomes.length, 2);
});

test('explicit zero and malformed weekly budget caps fail closed', () => {
  for (const cap of [0, -1, null, '500', 0.5, Number.MAX_SAFE_INTEGER + 1, NaN]) {
    const ledger = createLearningLedger();
    ledger.budget.weekly_budget_cents = cap;
    const result = applyMeasurement(ledger, { record_observation: true });
    const economics = result.ledger.progress.economics;
    assert.equal(economics.weekly_budget_cents, 0);
    assert.equal(economics.budget_remaining_cents, 0);
    assert.equal(economics.budget_exhausted, true);
    assert.equal(result.ledger.decision.change_dimension, 'cost');
  }
});

test('cap edits refresh the persisted budget without inventing observations', () => {
  const ledger = createLearningLedger();
  ledger.budget.weekly_budget_cents = 0;
  ledger.sources = { stripe: { verified: true } };
  const result = applyEvidence(ledger, {});
  assert.equal(result.changed, true);
  assert.equal(result.observationRecorded, false);
  assert.equal(result.ledger.progress.economics.weekly_budget_cents, 0);
  assert.equal(result.ledger.progress.economics.budget_exhausted, true);
  assert.equal(result.ledger.decision.change_dimension, 'cost');
  assert.equal(result.ledger.outcomes.length, 0);
  assert.equal(result.ledger.progress.stalled_cycles, 0);
  assert.deepEqual(result.ledger.sources, ledger.sources);
  assert.equal(applyMeasurement(result.ledger).changed, false);
  result.ledger.budget.weekly_budget_cents = 500;
  const reopened = applyMeasurement(result.ledger).ledger;
  assert.equal(reopened.progress.economics.weekly_budget_cents, 500);
  assert.equal(reopened.progress.economics.budget_exhausted, false);
});

test('missing cap preserves default and exact positive cap still exhausts budget', () => {
  const ledger = createLearningLedger();
  delete ledger.budget.weekly_budget_cents;
  const defaultResult = applyMeasurement(ledger, { record_observation: true }).ledger;
  assert.equal(defaultResult.progress.economics.weekly_budget_cents, 15000);
  assert.equal(defaultResult.progress.economics.budget_exhausted, false);
  ledger.budget.weekly_budget_cents = 500;
  const below = applyMeasurement(ledger, { signals: { agent_cost_cents: 499 } }).ledger;
  assert.equal(below.progress.economics.budget_remaining_cents, 1);
  assert.equal(below.progress.economics.budget_exhausted, false);
  const equal = applyMeasurement(below, { signals: { agent_cost_cents: 500 } }).ledger;
  assert.equal(equal.progress.economics.budget_exhausted, true);
});


test('malformed cost evidence cannot restore an exhausted budget', () => {
  const exhausted = applyMeasurement(createLearningLedger(), { signals: { agent_cost_cents: 15000 } }).ledger;
  for (const raw of [null, -1, 0.5, '0', false, {}, [], undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => applyMeasurement(exhausted, { signals: { agent_cost_cents: raw } }), /invalid_agent_cost_cents/);
  }
  assert.throws(() => applyEvidence(exhausted, { signals: { agent_cost_cents: null } }), /invalid_agent_cost_cents/);
  assert.equal(exhausted.progress.economics.budget_exhausted, true);
  assert.equal(applyMeasurement(exhausted, { signals: { visits: 1 } }).ledger.progress.economics.budget_exhausted, true);
  assert.throws(() => applyMeasurement(exhausted, { signals: { agent_cost_cents: 0 } }), /agent_cost_cents_decreased/);
});

test('malformed persisted cost requires explicit valid correction', () => {
  const ledger = createLearningLedger();
  ledger.current_signals.agent_cost_cents = null;
  assert.throws(() => applyMeasurement(ledger), /invalid_agent_cost_cents/);
  assert.equal(applyMeasurement(ledger, { signals: { agent_cost_cents: 15000 } }).ledger.progress.economics.budget_exhausted, true);
});


test('replayed lower cumulative cost cannot replenish spending authority', () => {
  const exhausted = applyMeasurement(createLearningLedger(), { signals: { agent_cost_cents: 15000 } }).ledger;
  for (const raw of [0, 1, 14999]) {
    assert.throws(() => applyMeasurement(exhausted, { signals: { agent_cost_cents: raw } }), /agent_cost_cents_decreased/);
  }
  assert.throws(() => applyEvidence(exhausted, { signals: { agent_cost_cents: 0 } }), /agent_cost_cents_decreased/);
  assert.equal(exhausted.progress.economics.budget_remaining_cents, 0);
  assert.equal(applyMeasurement(exhausted, { signals: { agent_cost_cents: 15000 } }).changed, false);
  assert.equal(applyMeasurement(exhausted, { signals: { visits: 1 } }).ledger.progress.economics.budget_exhausted, true);
  const increased = applyMeasurement(exhausted, { signals: { agent_cost_cents: 15001 } }).ledger;
  assert.equal(increased.current_signals.agent_cost_cents, 15001);
  assert.equal(increased.progress.economics.budget_exhausted, true);
});
