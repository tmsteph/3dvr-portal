import test from 'node:test';
import assert from 'node:assert/strict';
import { selectProactiveNextAction } from '../src/operator-runtime/proactive-next-action.js';

const now = '2026-01-01T04:00:00Z';
const revision = '2026-01-01T03:00:00Z';
const before = '2026-01-01T03:59:00Z';
const after = '2026-01-01T04:30:00Z';
const later = '2026-01-01T05:00:00Z';

function job(id = 'fictional-av-1', { move = {}, ...fields } = {}) {
  return {
    id, state: 'ready', priority: 'normal', risk: 'low',
    title: 'Prepare fictional AV booking card', domain: 'crew', updatedAt: revision,
    dependencies: [], evidence: [], ...fields,
    metadata: {
      sourceRef: 'fixture:' + id,
      nextMove: { action: 'draft', scopeRef: 'fixture:job-card:' + id, ...move },
      ...fields.metadata
    }
  };
}

function grant(item, fields = {}) {
  return {
    taskId: item.id, revision: item.updatedAt, action: item.metadata.nextMove.action,
    scopeRef: item.metadata.nextMove.scopeRef, expiresAt: later, ...fields
  };
}

function select(items, input = {}) {
  return selectProactiveNextAction({ items, now, nextCheckIn: later, ...input });
}

test('a scoped fictional AV draft is proposed with the original reference', () => {
  const item = job('booking');
  const answer = select([item], { grants: [grant(item)] });
  assert.equal(answer.outcome, 'prepare');
  assert.deepEqual(answer.task, { id: 'booking', revision, ref: 'fixture:booking' });
  assert.deepEqual(answer.move, { action: 'draft', scopeRef: 'fixture:job-card:booking' });
  assert.equal(answer.notificationEligible, false);
});

test('a verified overdue deadline outranks higher priority with no earlier deadline', () => {
  const a = job('overdue', { move: { dueAt: before, deadlineEvidenceRef: 'fixture:deadline' } });
  const b = job('b', { priority: 'urgent' });
  const answer = select([b, a], { grants: [grant(a), grant(b)] });
  assert.equal(answer.task.id, 'overdue');
  assert.equal(answer.deadlineEvidenceRef, 'fixture:deadline');
});

test('matching approval does not make sends, purchases, account edits, or deploys executable', () => {
  for (const action of ['send', 'purchase', 'account_change', 'deploy']) {
    const item = job('sensitive', { move: { action } });
    assert.equal(select([item], { grants: [grant(item)] }).outcome, 'wait_for_approval');
    assert.equal(select([item]).outcome, 'wait_for_approval');
  }
  const unsupported = job('unknown', { move: { action: 'arbitrary' } });
  assert.equal(select([unsupported], { grants: [grant(unsupported)] }).outcome, 'blocked');
});

test('missing authority and stale or mismatched grants do not allow preparation', () => {
  const item = job();
  assert.equal(select([item]).outcome, 'wait_for_approval');
  for (const mismatch of [
    { taskId: 'different' }, { action: 'review' }, { scopeRef: 'fixture:other' },
    { revision: before }, { expiresAt: now }, { expiresAt: before }, { expiresAt: 'soon' }
  ]) {
    assert.equal(select([item], { grants: [grant(item, mismatch)] }).outcome, 'wait_for_approval');
  }
});

test('quiet hours permit only opted-in approval notices with a verified deadline before check-in', () => {
  const urgent = job('urgent', { move: { dueAt: after, deadlineEvidenceRef: 'fixture:deadline' } });
  const atCheckIn = job('at-check-in', { move: { dueAt: later, deadlineEvidenceRef: 'fixture:deadline' } });
  const unverified = job('unverified', { move: { dueAt: after } });
  assert.equal(select([urgent]).notificationEligible, false);
  assert.equal(select([urgent], { urgentOptIn: true }).notificationEligible, true);
  assert.equal(select([urgent], { urgentOptIn: true, nextCheckIn: now }).notificationEligible, false);
  assert.equal(select([atCheckIn], { urgentOptIn: true }).notificationEligible, false);
  assert.equal(select([unverified], { urgentOptIn: true }).notificationEligible, false);
  assert.equal(select([unverified], { quietHours: false }).notificationEligible, true);
});

test('rankings are stable, and a processed revision is not emitted again', () => {
  const a = job('a');
  const b = job('b');
  const input = { grants: [grant(a), grant(b)] };
  const first = select([a, b], input);
  assert.deepEqual(first, select([b, a], input));
  assert.equal(first.task.id, 'a');
  assert.equal(select([a, b], { ...input, seen: [first.key] }).task.id, 'b');
  assert.equal(select([a], { ...input, seen: [first.key] }).outcome, 'no_action');
});

test('a completion claim without evidence blocks; only verified references unblock a dependency', () => {
  const claimed = job('a', { state: 'done', metadata: { verificationStatus: 'verified' } });
  const waiting = job('b', { dependencies: ['a'] });
  assert.equal(select([claimed]).outcome, 'blocked');
  assert.equal(select([waiting], { grants: [grant(waiting)] }).outcome, 'blocked');
  const completed = { ...claimed, evidence: [{ ref: 'fixture:verified-proof' }] };
  assert.equal(select([completed, waiting], { grants: [grant(waiting)] }).outcome, 'prepare');
  assert.equal(select([completed]).outcome, 'no_action');
  const review = job('inspect', { evidence: [{ url: 'fixture:existing-evidence' }] });
  assert.deepEqual(select([review]).evidenceRefs, ['fixture:existing-evidence']);
});

test('empty, active, ambiguous, future and invalid-time snapshots do not propose work', () => {
  assert.equal(select([]).outcome, 'no_action');
  assert.equal(select([job('running', { state: 'running' })]).outcome, 'no_action');
  assert.equal(select([job(), job()]).outcome, 'no_action');
  assert.equal(select([job('future', { updatedAt: after })]).outcome, 'no_action');
  assert.equal(select([job()], { now: '2026-01-01T04:00:00' }).outcome, 'no_action');
  assert.equal(select([job('blocked', { state: 'blocked' })]).outcome, 'blocked');
});
