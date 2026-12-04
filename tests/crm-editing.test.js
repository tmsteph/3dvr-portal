import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCrmEditingManager,
  CRM_STATUS_OPTIONS,
  CRM_MARKET_SEGMENT_OPTIONS,
  CRM_PAIN_SEVERITY_OPTIONS,
  CRM_PILOT_STATUS_OPTIONS,
  CRM_WARMTH_OPTIONS,
  CRM_FIT_OPTIONS,
  CRM_URGENCY_OPTIONS,
  CRM_RECORD_TYPE_OPTIONS,
  CRM_CONVERSATION_PLAN_OPTIONS,
  buildConversationCaptureRecord,
  buildGunConversationCapturePayload,
  normalizeCrmRecordType,
  normalizeCrmWarmth,
  normalizeConversationCaptureList,
  parseCrmList,
  sanitizeConversationCaptureRecord,
  sanitizeCrmRecord,
  isCrmSalesClosed,
  buildCrmRelationshipBoard,
} from '../crm/crm-editing.js';

describe('crm editing manager', () => {
  it('tracks editing ids with stable set semantics', () => {
    const manager = createCrmEditingManager();
    assert.equal(manager.count(), 0);

    assert.equal(manager.enter('abc'), true);
    assert.equal(manager.enter('abc'), false, 'duplicate entry should not change state');
    assert.equal(manager.isEditing('abc'), true);
    assert.deepEqual(manager.list(), ['abc']);
    assert.equal(manager.count(), 1);

    assert.equal(manager.exit('abc'), true);
    assert.equal(manager.isEditing('abc'), false);
    assert.equal(manager.count(), 0);
  });

  it('marks records for rendering without mutating inputs', () => {
    const recordA = { id: 'a' };
    const recordB = { id: 'b' };
    const manager = createCrmEditingManager(['b']);

    const marked = manager.markRecords([recordA, recordB]);
    assert.deepEqual(marked, [
      { record: recordA, editing: false },
      { record: recordB, editing: true },
    ]);
    assert.equal(marked[1].record, recordB);
  });

  it('clears all editing ids when requested', () => {
    const manager = createCrmEditingManager(['x', 'y']);
    assert.equal(manager.count(), 2);
    assert.equal(manager.clear(), true);
    assert.equal(manager.count(), 0);
    assert.deepEqual(manager.list(), []);
  });
});

describe('crm option sets', () => {
  it('provides the default CRM status labels', () => {
    assert.deepEqual(Array.from(CRM_STATUS_OPTIONS), ['', 'Warm - Awareness', 'Warm - Discovery', 'Warm - Invited', 'Warm - Follow-up', 'Lead', 'Prospect', 'Active', 'Negotiating', 'Won', 'Lost']);
  });

  it('provides the market segment, pain severity, pilot status, and record type labels', () => {
    assert.deepEqual(Array.from(CRM_MARKET_SEGMENT_OPTIONS), [
      '',
      'Professional services',
      'Local services',
      'Support team or community org',
      'Owner-led service business',
      'Creative studio or agency',
      'Event or AV operator',
      'Educator or community org',
      'Independent builder or side-hustle',
    ]);
    assert.deepEqual(Array.from(CRM_PAIN_SEVERITY_OPTIONS), ['', 'Low', 'Medium', 'High', 'Critical']);
    assert.deepEqual(Array.from(CRM_PILOT_STATUS_OPTIONS), ['', 'Watching', 'Warm', 'Pilot candidate', 'Pilot active', 'Customer', 'Not a fit']);
    assert.deepEqual(Array.from(CRM_WARMTH_OPTIONS), [
      { value: '', label: 'Warmth' },
      { value: 'cold', label: 'Cold' },
      { value: 'warm', label: 'Warm' },
      { value: 'hot', label: 'Hot' },
    ]);
    assert.deepEqual(Array.from(CRM_FIT_OPTIONS), [
      { value: '', label: 'Fit' },
      { value: 'website', label: 'Website' },
      { value: 'branding', label: 'Branding' },
      { value: 'app', label: 'App' },
      { value: 'support', label: 'Support' },
      { value: 'consulting', label: 'Consulting' },
    ]);
    assert.deepEqual(Array.from(CRM_URGENCY_OPTIONS), [
      { value: '', label: 'Urgency' },
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
    ]);
    assert.deepEqual(Array.from(CRM_RECORD_TYPE_OPTIONS), [
      { value: 'person', label: 'Person / lead' },
      { value: 'group', label: 'Group / account' },
      { value: 'problem', label: 'Problem / pain' },
    ]);
  });
});

describe('crm conversation capture helpers', () => {
  it('normalizes structured mobile discovery captures', () => {
    assert.deepEqual(Array.from(CRM_CONVERSATION_PLAN_OPTIONS), [
      'Free',
      '$5/mo',
      '$20/mo',
      '$50/mo',
      'Custom',
      'Not interested yet',
    ]);
    assert.deepEqual(normalizeConversationCaptureList({
      1: 'Needs design',
      0: 'No website',
      _: 'gun metadata',
    }), ['No website', 'Needs design']);

    const record = buildConversationCaptureRecord({
      personId: 'person-1',
      name: 'Max',
      relationship: 'coworker',
      contactMethod: 'in person only',
      projectType: 'art/music',
      projectDescription: 'Aspiring audio engineer learning Dante and networking.',
      painPoints: ['No website', 'No website', 'Needs design'],
      exactWords: 'I want to learn more general computer knowledge.',
      interestedPlan: '$20/mo',
      signupTrigger: 'A clear AV learning path.',
      interestLevel: 'Interested',
      nextAction: 'Send example site',
      followUpDate: '2026-06-08',
    }, { id: 'guest-1', label: 'Thomas' }, {
      idFactory: () => 'capture-1',
      now: new Date('2026-06-04T20:00:00.000Z'),
    });

    assert.deepEqual(record, {
      id: 'capture-1',
      personId: 'person-1',
      name: 'Max',
      relationship: 'Coworker',
      contactMethod: 'In person only',
      contactDetail: '',
      projectType: 'Art/music',
      projectDescription: 'Aspiring audio engineer learning Dante and networking.',
      painPoints: ['No website', 'Needs design'],
      exactWords: 'I want to learn more general computer knowledge.',
      interestedPlan: '$20/mo',
      signupTrigger: 'A clear AV learning path.',
      interestLevel: 'Interested',
      nextAction: 'Send example site',
      followUpDate: '2026-06-08',
      createdAt: '2026-06-04T20:00:00.000Z',
      updatedAt: '2026-06-04T20:00:00.000Z',
      source: 'mobile-conversation',
      capturedBy: 'guest-1',
      capturedByLabel: 'Thomas',
    });
  });

  it('sanitizes captures without losing optional incomplete fields', () => {
    assert.deepEqual(sanitizeConversationCaptureRecord({
      id: 'capture-2',
      name: 'Sean',
      painPoints: 'No website, Needs booking/forms',
      interestedPlan: 'custom',
      nextAction: 'send pricing',
      source: '',
    }), {
      id: 'capture-2',
      personId: '',
      name: 'Sean',
      relationship: '',
      contactMethod: '',
      contactDetail: '',
      projectType: '',
      projectDescription: '',
      painPoints: ['No website', 'Needs booking/forms'],
      exactWords: '',
      interestedPlan: 'Custom',
      signupTrigger: '',
      interestLevel: '',
      nextAction: 'Send pricing',
      followUpDate: '',
      createdAt: '',
      updatedAt: '',
      source: 'mobile-conversation',
    });
  });

  it('serializes captures into a Gun-safe payload without losing readable pain points', () => {
    const payload = buildGunConversationCapturePayload({
      id: 'capture-3',
      name: 'Rae',
      painPoints: ['No website', 'No website', 'Needs booking/forms'],
      interestedPlan: '$50/mo',
    });

    assert.equal(Array.isArray(payload.painPoints), false);
    assert.equal(payload.painPoints, 'No website\nNeeds booking/forms');
    assert.deepEqual(sanitizeConversationCaptureRecord(payload).painPoints, [
      'No website',
      'Needs booking/forms',
    ]);
  });
});

describe('crm relationship helpers', () => {
  it('normalizes record types and list fields', () => {
    assert.equal(normalizeCrmRecordType('GROUP'), 'group');
    assert.equal(normalizeCrmRecordType('problem'), 'problem');
    assert.equal(normalizeCrmRecordType('anything-else'), 'person');
    assert.equal(normalizeCrmWarmth('', 'Warm - Discovery'), 'warm');
    assert.equal(normalizeCrmWarmth('', 'Negotiating'), 'hot');
    assert.deepEqual(parseCrmList('alpha, beta\nalpha'), ['alpha', 'beta']);
    assert.deepEqual(sanitizeCrmRecord({
      id: 'p-1',
      recordType: 'Person',
      groupId: '  g-1  ',
      linkedGroupIds: ['g-1', 'g-1', 'g-2'],
      linkedPersonIds: 'p-1, p-2',
      status: 'Warm - Awareness',
      fit: 'APP',
      urgency: 'HIGH',
      nextFollowup: '2026-04-10',
      nextExperiment: 'Send a proposal',
      objection: 'Timing is messy',
    }), {
      id: 'p-1',
      recordType: 'person',
      groupId: 'g-1',
      linkedGroupIds: 'g-1, g-2',
      linkedPersonIds: 'p-1, p-2',
      status: 'Warm - Awareness',
      fit: 'app',
      urgency: 'high',
      nextFollowUp: '2026-04-10',
      nextExperiment: 'Send a proposal',
      nextBestAction: 'Send a proposal',
      objection: 'Timing is messy',
      warmth: 'warm',
      lastContacted: '',
    });
  });

  it('builds group, people, and problem relationships for the CRM pipeline', () => {
    const board = buildCrmRelationshipBoard([
      { id: 'group-a', recordType: 'group', name: 'Acme Studio', updated: '2026-03-24T10:00:00.000Z' },
      { id: 'person-a', recordType: 'person', name: 'Ava', groupId: 'group-a', updated: '2026-03-24T11:00:00.000Z' },
      { id: 'person-b', recordType: 'person', name: 'Ben', updated: '2026-03-24T09:00:00.000Z' },
      { id: 'problem-a', recordType: 'problem', name: 'Missed follow-up', linkedGroupIds: 'group-a', linkedPersonIds: 'person-a', updated: '2026-03-24T12:00:00.000Z' },
      { id: 'problem-b', recordType: 'problem', name: 'Weak homepage', linkedPersonIds: 'person-b', updated: '2026-03-24T08:00:00.000Z' },
    ]);

    assert.equal(board.groups.length, 1);
    assert.equal(board.groups[0].group.id, 'group-a');
    assert.deepEqual(board.groups[0].members.map(record => record.id), ['person-a']);
    assert.deepEqual(board.groups[0].linkedProblems.map(record => record.id), ['problem-a']);
    assert.deepEqual(board.standalonePeople.map(record => record.id), ['person-b']);
    assert.deepEqual(board.linkedProblemsByPersonId['person-a'].map(record => record.id), ['problem-a']);
    assert.deepEqual(board.linkedProblemsByPersonId['person-b'].map(record => record.id), ['problem-b']);
    assert.deepEqual(board.standaloneProblems.map(record => record.id), []);
  });
});


describe('CRM acquisition exclusions', () => {
  it('keeps canonical opt-outs and historical payments out of sales moves after a stale legacy overwrite', () => {
    const legacy = { id: 'fixture', status: 'Lead', nextFollowUp: '2026-01-01', nextBestAction: 'Send opener' };
    const records = [
      { ...legacy, canonicalState: 'suppressed' },
      { ...legacy, canonicalState: 'bounced' },
      { ...legacy, canonicalState: 'drafted', lastPaymentAmountCents: 30000 },
      { ...legacy, status: 'Closed' },
      { ...legacy, status: 'Paid Customer' },
      { ...legacy, status: 'Won' },
      { ...legacy, status: 'Lost' },
    ];
    for (const record of records) assert.equal(isCrmSalesClosed(sanitizeCrmRecord(record)), true);
    for (const record of [legacy, { ...legacy, lastPaymentAmountCents: 0 }, { ...legacy, lastPaymentAmountCents: -1 }, { ...legacy, lastPaymentAmountCents: true }]) {
      assert.equal(isCrmSalesClosed(sanitizeCrmRecord(record)), false);
    }
    assert.equal(legacy.status, 'Lead');
  });
});
