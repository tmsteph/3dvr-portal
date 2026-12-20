import { createWorkItem, transitionWorkItem } from './work-item.js';

export const BUSINESS_ROLES = Object.freeze([
  Object.freeze({ id: 'business-manager', name: 'Business Manager', mission: 'Choose the next highest-value bounded action and coordinate handoffs.' }),
  Object.freeze({ id: 'research', name: 'Research', mission: 'Find and qualify real opportunities with evidence.' }),
  Object.freeze({ id: 'sales', name: 'Sales', mission: 'Move qualified opportunities toward a clear next step or paid ask.' }),
  Object.freeze({ id: 'marketing', name: 'Marketing', mission: 'Create useful demand signals, offers, and reusable campaign assets.' }),
  Object.freeze({ id: 'operations', name: 'Operations', mission: 'Keep CRM, follow-ups, schedules, evidence, and handoffs clean.' }),
  Object.freeze({ id: 'engineering', name: 'Engineering', mission: 'Build or repair the smallest product/tool needed to complete the loop.' })
]);

export const REVENUE_STAGES = Object.freeze([
  'research',
  'qualify',
  'outreach',
  'waiting_reply',
  'follow_up',
  'proposal',
  'payment',
  'won',
  'lost'
]);

const TRANSITIONS = Object.freeze({
  research: Object.freeze({ research_complete: ['qualify', 'ready'] }),
  qualify: Object.freeze({ qualified: ['outreach', 'ready'], disqualified: ['lost', 'done'] }),
  outreach: Object.freeze({ outreach_sent: ['waiting_reply', 'waiting_external'], closed_lost: ['lost', 'done'] }),
  waiting_reply: Object.freeze({ reply_received: ['proposal', 'ready'], follow_up_due: ['follow_up', 'ready'], closed_lost: ['lost', 'done'] }),
  follow_up: Object.freeze({ follow_up_sent: ['waiting_reply', 'waiting_external'], reply_received: ['proposal', 'ready'], closed_lost: ['lost', 'done'] }),
  proposal: Object.freeze({ proposal_sent: ['payment', 'waiting_external'], closed_lost: ['lost', 'done'] }),
  payment: Object.freeze({ payment_received: ['won', 'done'], closed_lost: ['lost', 'done'] }),
  won: Object.freeze({}),
  lost: Object.freeze({})
});

// Qualification and observed external facts require trusted evidence,
// not an agent's assertion, intent or draft.
const OBSERVED_EVENTS = new Set([
  'qualified', 'outreach_sent', 'follow_up_sent', 'reply_received', 'proposal_sent', 'payment_received'
]);

function normalizeRelationship(value) {
  return ['fresh', 'known', 'unknown'].includes(value) ? value : 'unknown';
}

export function getOutboundDecision({
  relationship = 'unknown',
  channel = 'email',
  localHour,
  sensitiveAction = false,
  campaignAllowed = true
} = {}) {
  if (sensitiveAction) {
    return { decision: 'approval', reason: 'Sensitive actions require a human checkpoint.' };
  }

  const relation = normalizeRelationship(relationship);
  if (relation === 'known') {
    return { decision: 'approval', reason: 'Known contacts stay behind a human send checkpoint.' };
  }
  if (relation === 'unknown') {
    return { decision: 'approval', reason: 'Relationship is unknown; classify it before requesting send approval.' };
  }
  if (channel !== 'email') {
    return { decision: 'approval', reason: 'Non-email outbound requires a human send checkpoint.' };
  }
  if (!campaignAllowed) {
    return { decision: 'defer', reason: 'Campaign caps or policy currently block this send.' };
  }
  if (!Number.isFinite(localHour) || localHour < 8 || localHour >= 18) {
    return { decision: 'defer', reason: 'Fresh-lead email should wait for the 08:00–18:00 local business window.' };
  }

  // A campaign or business-hours check is not approval of a specific message.
  return { decision: 'approval', reason: 'Fresh direct-email lead requires explicit human approval of the exact message.' };
}

export function createRevenueLeadWorkItem(input = {}) {
  const leadName = typeof input.leadName === 'string' ? input.leadName.trim() : '';
  const title = input.title || `Revenue opportunity${leadName ? ` · ${leadName}` : ''}`;
  const now = input.now || new Date().toISOString();

  return createWorkItem({
    id: input.id,
    title,
    intent: input.intent || 'Turn a real customer need into a verified next step or paid result.',
    domain: 'revenue',
    workflow: 'lead-to-sale',
    priority: input.priority || 'normal',
    state: input.state || 'ready',
    risk: input.risk || 'low',
    owner: input.owner || 'revenue-manager',
    dependencies: input.dependencies,
    requiredCapabilities: input.requiredCapabilities || ['crm-read'],
    identityLease: input.identityLease,
    humanCheckpoint: input.humanCheckpoint,
    createdAt: input.createdAt || now,
    updatedAt: input.updatedAt || now,
    evidence: input.evidence,
    result: input.result,
    metadata: {
      ...(input.metadata || {}),
      stage: input.stage || 'research',
      leadName: leadName || null,
      relationship: normalizeRelationship(input.relationship),
      campaign: input.campaign || null,
      nextFollowUpAt: input.nextFollowUpAt || null
    }
  });
}

// Only canonical UTC timestamps from the trusted runtime are accepted.
// Round-trip validation also rejects normalized invalid calendar dates.
function utcTimestamp(value) {
  if (typeof value !== 'string') return NaN;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && new Date(millis).toISOString() === value ? millis : NaN;
}

export function advanceRevenueLead(item, event, options = {}) {
  const stage = item?.metadata?.stage;
  if (!REVENUE_STAGES.includes(stage)) throw new TypeError(`unknown revenue stage: ${stage || 'missing'}`);

  const transition = TRANSITIONS[stage]?.[event];
  if (!transition) throw new TypeError(`event ${event} is not valid from revenue stage ${stage}`);

  // This clock is a runtime input, never a model-supplied task field.
  const now = options.now ?? new Date().toISOString();
  if (event === 'follow_up_due') {
    const dueAt = utcTimestamp(item.metadata?.nextFollowUpAt);
    const checkedAt = utcTimestamp(now);
    if (item.state !== 'waiting_external' || !Number.isFinite(dueAt)
      || !Number.isFinite(checkedAt) || checkedAt < dueAt) {
      throw new TypeError('scheduled follow-up is not due');
    }
  }

  // The trusted runtime must reconcile the receipt with the work item, event
  // and result before advancing. A model-provided ID or amount alone is not
  // verification. This callback must be synchronous and supplied by the
  // receipt authority, never by an untrusted task payload.
  if (OBSERVED_EVENTS.has(event)) {
    const receipt = options.evidence;
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
      || typeof receipt.id !== 'string' || !receipt.id.trim()
      || typeof options.verifyEvidence !== 'function'
      || options.verifyEvidence({ item, event, evidence: receipt, result: options.result }) !== true) {
      throw new TypeError(`verified evidence required for ${event}`);
    }
  }

  const [nextStage, nextState] = transition;
  const evidence = [...(item.evidence || [])];
  if (options.evidence) evidence.push(options.evidence);

  return transitionWorkItem(item, nextState, {
    now,
    evidence,
    result: options.result ?? item.result,
    humanCheckpoint: options.humanCheckpoint ?? item.humanCheckpoint,
    metadata: {
      stage: nextStage,
      lastEvent: event,
      // Closed opportunities must never retain a pending sales reminder.
      // Consume a due reminder once; a new follow-up must be scheduled explicitly.
      // An explicit null cancels a reminder; undefined preserves it.
      nextFollowUpAt: nextStage === 'won' || nextStage === 'lost' || event === 'follow_up_due'
        ? null
        : options.nextFollowUpAt === undefined
          ? item.metadata?.nextFollowUpAt ?? null
          : options.nextFollowUpAt,
      lastTransitionAt: now
    }
  });
}

export function revenueStage(item) {
  return item?.metadata?.stage || null;
}
