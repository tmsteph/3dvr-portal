const STORAGE_KEY = '3dvr.growthOperator.items.v1';
const TOKEN_STORAGE_KEY = '3dvr.growthOperator.operatorEmailToken.v1';
const PROJECT_LEAD_BRIEF_KEY = '3dvr.growthOperator.project-lead-brief.v1';
const ROOT_KEY = '3dvr-portal';
const OPERATOR_NODE = 'growthOperator';
const AGENT_OWNER_ALIAS = '3dvr-managed';
const DEFAULT_PEERS = [
  'wss://relay.3dvr.tech/gun',
  'wss://portal.3dvr.tech/gun-relay'
];

const AUDIENCE_LEAD_SOURCES = Object.freeze([
  {
    key: 'forge-revenue-sprint',
    offer: '$300 Forge Revenue Sprint',
    nextStep: 'Review the messy brief and draft the first paid-offer reply.'
  },
  {
    key: 'lead-rescue-sprint',
    offer: '$300 Lead Rescue Sprint',
    nextStep: 'Review the lead leak and draft a short rescue-sprint reply.'
  },
  {
    key: 'freelance-portfolio-validation-sprint',
    offer: '$500 Freelance Portfolio Validation Sprint',
    nextStep: 'Review the portfolio gap and draft a paid pilot validation reply.'
  },
  {
    key: 'client-onboarding-sprint',
    offer: '$300 Client Onboarding Sprint',
    nextStep: 'Review the onboarding break and draft a fit-check reply.'
  },
  {
    key: 'offer-audit',
    offer: '48-Hour Offer Audit',
    nextStep: 'Review the offer and draft the smallest paid audit next step.'
  },
  {
    key: 'ai-leverage',
    offer: 'AI leverage sprint',
    nextStep: 'Review the workflow pain and draft a simple leverage sprint reply.'
  },
  {
    key: 'freedom-from-work',
    offer: 'Project-shaping sprint',
    nextStep: 'Review the stuck-at-work context and draft a low-pressure project reply.'
  }
]);

const LANE_LABELS = Object.freeze({
  lead: 'Lead',
  support: 'Support',
  delivery: 'Delivery'
});

const STAGE_LABELS = Object.freeze({
  new: 'New',
  drafted: 'Drafted',
  approved: 'Approved',
  sent: 'Sent',
  working: 'Working',
  done: 'Done'
});

const state = {
  items: loadItems(),
  sendingId: '',
  queueing: false,
  projectLeadBrief: null
};

const gun = typeof Gun === 'function' ? Gun(window.__GUN_PEERS__ || DEFAULT_PEERS) : null;
const portalRoot = gun ? gun.get(ROOT_KEY) : null;
const operatorRoot = portalRoot ? portalRoot.get(OPERATOR_NODE) : null;
const itemsRoot = operatorRoot ? operatorRoot.get('items') : null;
const crmRoot = gun ? gun.get('3dvr-crm') : null;
const touchRoot = portalRoot ? portalRoot.get('crm-touch-log') : null;
const projectUpdatesRoot = portalRoot ? portalRoot.get('projectLaunchpad').get('updates') : null;
// The worker writes its health state under the server-side agent root. Reading
// it here makes a dead/stale worker visible even when the CRM queue is empty.
const autopilotStateRoot = gun ? gun.get('3dvr').get('ops').get('autopilot').get('state') : null;
const audienceRoot = gun ? gun.get('3dvr-audience-tests').get('v1') : null;
const agentQueueRoot = portalRoot
  ? portalRoot.get('agentOps').get(AGENT_OWNER_ALIAS).get('taskQueue')
  : null;

const els = {
  syncStatus: document.getElementById('syncStatus'),
  autopilotStatus: document.getElementById('autopilotStatus'),
  form: document.getElementById('operatorForm'),
  itemName: document.getElementById('itemName'),
  itemEmail: document.getElementById('itemEmail'),
  itemLane: document.getElementById('itemLane'),
  itemOffer: document.getElementById('itemOffer'),
  itemContext: document.getElementById('itemContext'),
  operatorEmailToken: document.getElementById('operatorEmailToken'),
  findLeadsButton: document.getElementById('findLeadsButton'),
  supportTriageButton: document.getElementById('supportTriageButton'),
  deliveryPassButton: document.getElementById('deliveryPassButton'),
  draftAllButton: document.getElementById('draftAllButton'),
  queue: document.getElementById('operatorQueue'),
  leadQueueCount: document.getElementById('leadQueueCount'),
  readyEmailCount: document.getElementById('readyEmailCount'),
  supportQueueCount: document.getElementById('supportQueueCount'),
  deliveryQueueCount: document.getElementById('deliveryQueueCount'),
  mobileActions: Array.from(document.querySelectorAll('[data-mobile-action]'))
};

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeEmail(value) {
  return normalizeText(value).toLowerCase();
}

function slug(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'item';
}

function makeId(prefix, seed = '') {
  return `${prefix}-${slug(seed)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function safe(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function loadJson(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_error) {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn('Growth Operator local save failed.', error);
  }
}

function readStorageText(key) {
  try {
    return normalizeText(window.localStorage.getItem(key));
  } catch (_error) {
    return '';
  }
}

function hydrateProjectLeadBrief() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('from') !== 'project') return;

  try {
    const raw = window.sessionStorage.getItem(PROJECT_LEAD_BRIEF_KEY);
    if (!raw) return;
    const brief = JSON.parse(raw);
    const projectName = normalizeText(brief?.projectName);
    if (!projectName) return;

    state.projectLeadBrief = {
      projectName,
      projectSlug: normalizeText(brief.projectSlug),
      mission: normalizeText(brief.mission),
      category: normalizeText(brief.category),
      offer: normalizeText(brief.offer),
      needs: Array.isArray(brief.needs) ? brief.needs.map(normalizeText).filter(Boolean).slice(0, 8) : [],
      support: normalizeText(brief.support)
    };
    window.sessionStorage.removeItem(PROJECT_LEAD_BRIEF_KEY);

    if (els.itemOffer && state.projectLeadBrief.offer) {
      els.itemOffer.value = state.projectLeadBrief.offer;
    }
    if (els.itemContext) {
      els.itemContext.value = [
        `Project: ${state.projectLeadBrief.projectName}`,
        state.projectLeadBrief.mission,
        state.projectLeadBrief.category ? `Audience/category: ${state.projectLeadBrief.category}` : ''
      ].filter(Boolean).join('\n');
    }
    updateStatus(`Loaded ${projectName}. Review the target, then use Find leads when you want research queued.`);
  } catch (_error) {
    updateStatus('Project people brief could not be loaded. Nothing was queued or sent.');
  }
}

function loadItems() {
  const stored = loadJson(STORAGE_KEY, []);
  if (!Array.isArray(stored)) return {};
  return stored.reduce((output, item) => {
    const clean = normalizeItem(item);
    if (clean?.id) output[clean.id] = clean;
    return output;
  }, {});
}

function persistLocalItems() {
  saveJson(STORAGE_KEY, getItems().slice(0, 100));
}

function normalizeLane(value) {
  const lane = normalizeText(value).toLowerCase();
  return LANE_LABELS[lane] ? lane : 'lead';
}

function normalizeStage(value) {
  const stage = normalizeText(value).toLowerCase();
  return STAGE_LABELS[stage] ? stage : 'new';
}

// Local UI consistency only: this snapshot is not a trusted server approval.
function approvalPayload(item) {
  return JSON.stringify([item.id, item.email, `3dvr.tech next step for ${item.name}`, item.draft]);
}

function hasCurrentApproval(item) {
  return Boolean(item.stage === 'approved' && item.email && item.draft && item.approvedAt
    && item.approvedPayload === approvalPayload(item));
}

function normalizeItem(value) {
  if (!value || typeof value !== 'object') return null;
  const name = normalizeText(value.name || value.business || value.title);
  const id = normalizeText(value.id);
  if (!id || !name) return null;
  const item = {
    id,
    name,
    email: normalizeEmail(value.email),
    lane: normalizeLane(value.lane || value.type),
    stage: normalizeStage(value.stage),
    offer: normalizeText(value.offer),
    context: normalizeText(value.context || value.notes || value.summary),
    draft: normalizeText(value.draft),
    nextStep: normalizeText(value.nextStep),
    source: normalizeText(value.source) || 'growth-operator',
    projectSlug: normalizeText(value.projectSlug),
    projectName: normalizeText(value.projectName),
    approvedAt: normalizeText(value.approvedAt),
    approvedPayload: normalizeText(value.approvedPayload),
    sentAt: normalizeText(value.sentAt),
    createdAt: normalizeText(value.createdAt),
    updatedAt: normalizeText(value.updatedAt)
  };
  if (!hasCurrentApproval(item)) {
    if (item.stage === 'approved') item.stage = 'drafted';
    item.approvedAt = '';
    item.approvedPayload = '';
  }
  return item;
}

function stageFromCrm(record) {
  const status = normalizeText(record.status || '').toLowerCase();
  if (status.includes('lost') || status.includes('won')) return 'done';
  if (status.includes('reply') || status.includes('discovery')) return 'working';
  if (record.lastDeliveryStatus === 'sent' || record.lastMessage) return 'sent';
  return record.email ? 'drafted' : 'new';
}

function itemFromCrmRecord(record, id) {
  if (!record || typeof record !== 'object') return null;
  const recordId = normalizeText(record.id || id);
  const name = normalizeText(record.name || record.company);
  if (!recordId || !name) return null;
  const item = normalizeItem({
    id: `crm-${recordId}`,
    name,
    email: record.email,
    lane: 'lead',
    stage: stageFromCrm(record),
    offer: record.offerAmount || record.lastCampaign || '',
    context: record.lastMessage || record.lastSignal || record.primaryPain || '',
    draft: record.lastMessage || '',
    nextStep: record.nextBestAction || 'Review the latest CRM activity and decide the next useful action.',
    source: `crm:${recordId}`,
    createdAt: record.created || new Date().toISOString(),
    updatedAt: record.updated || record.lastContacted || new Date().toISOString()
  });
  return item;
}

function getItems() {
  return Object.values(state.items)
    .map(normalizeItem)
    .filter(Boolean)
    .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
}

function updateStatus(message) {
  if (els.syncStatus) {
    els.syncStatus.textContent = message;
  }
}

function updateAutopilotStatus(state = {}) {
  if (!els.autopilotStatus) return;
  const lastRun = normalizeText(state.lastRunAt || state.ranAt);
  const campaign = state.campaign || {};
  if (!lastRun) {
    els.autopilotStatus.textContent = 'No worker run has reached the portal yet. Research and sends may be offline.';
    return;
  }
  const blocked = normalizeText(campaign.sendBlockedReason);
  els.autopilotStatus.textContent = `Last worker run: ${lastRun}${blocked ? ` · Sends paused: ${blocked}` : ' · Worker state received.'}`;
}

function putGun(node, payload) {
  return new Promise((resolve, reject) => {
    if (!node || typeof node.put !== 'function') {
      reject(new Error('Gun is unavailable.'));
      return;
    }
    const timer = window.setTimeout(() => resolve({ timedOut: true }), 6000);
    node.put(payload, (ack) => {
      window.clearTimeout(timer);
      if (ack?.err) {
        reject(new Error(String(ack.err)));
      } else {
        resolve(ack || {});
      }
    });
  });
}

function cleanGunRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const { _, ...clean } = record;
  return clean;
}

function firstName(value) {
  return normalizeText(value).split(/\s+/)[0] || 'there';
}

function planFromOffer(offer) {
  const text = normalizeText(offer).toLowerCase();
  if (text.includes('200') || text.includes('embedded') || text.includes('enterprise')) return 'embedded';
  if (text.includes('50') || text.includes('builder')) return 'builder';
  if (text.includes('20') || text.includes('launch') || text.includes('founder')) return 'pro';
  if (text.includes('5') || text.includes('starter') || text.includes('friend')) return 'starter';
  return '';
}

function billingPlanUrl(offer) {
  const plan = planFromOffer(offer);
  return plan ? `${window.location.origin}/billing/?plan=${encodeURIComponent(plan)}` : '';
}

function buildDraft(item) {
  const name = firstName(item.name);
  if (item.lane === 'support') {
    return [
      `Hey ${name}, I saw this and I am checking it now.`,
      '',
      item.context || 'I am going to confirm what changed, what account or workflow it affects, and the next fix.',
      '',
      'I will keep the next step clear so this does not get lost.'
    ].join('\n');
  }

  if (item.lane === 'delivery') {
    return [
      `Hey ${name}, quick delivery update from 3dvr.tech.`,
      '',
      item.context || 'I am turning this into the next visible result and will keep the scope small enough to finish.',
      '',
      'The next useful update will be a link, screenshot, or checklist item you can react to.'
    ].join('\n');
  }

  const billingUrl = billingPlanUrl(item.offer);
  return [
    `Hey ${name}, quick 3dvr.tech thought.`,
    '',
    item.context || 'I think there is a simple way to help with your site, tech setup, or follow-up flow without making it complicated.',
    item.offer ? `The smallest useful lane looks like ${item.offer}.` : 'The first step can stay small.',
    '',
    billingUrl ? `Start here if you want to make it official: ${billingUrl}` : 'Want me to send the simplest next step?'
  ].filter(Boolean).join('\n');
}

function audienceLeadId(sourceKey, lead) {
  const sourceId = normalizeText(lead?.id) || `${normalizeEmail(lead?.email)}-${normalizeText(lead?.createdAt)}`;
  return `audience-${sourceKey}-${slug(sourceId)}`;
}

function normalizeAudienceLead(source, lead) {
  if (!source || !lead || typeof lead !== 'object') return null;
  const name = normalizeText(lead.name || lead.company || lead.business);
  const email = normalizeEmail(lead.email);
  if (!name || !email) return null;

  const promptLabel = normalizeText(lead.promptLabel) || 'Fit-check note';
  const prompt = normalizeText(lead.prompt);
  const audienceLabel = normalizeText(lead.audienceLabel) || source.key;
  const sourceLabel = normalizeText(lead.source) || 'Audience fit check';
  const createdAt = normalizeText(lead.createdAt) || new Date().toISOString();
  const context = [
    `${audienceLabel} fit-check from ${sourceLabel}.`,
    prompt ? `${promptLabel}: ${prompt}` : '',
    normalizeText(lead.referrer) ? `Referrer: ${normalizeText(lead.referrer)}` : ''
  ].filter(Boolean).join('\n\n');

  const item = {
    id: audienceLeadId(source.key, lead),
    name,
    email,
    lane: 'lead',
    stage: 'drafted',
    offer: source.offer,
    context,
    draft: '',
    nextStep: source.nextStep,
    source: `audience:${source.key}`,
    approvedAt: '',
    sentAt: '',
    createdAt,
    updatedAt: new Date().toISOString()
  };
  item.draft = buildDraft(item);
  return normalizeItem(item);
}

function buildItemFromForm() {
  const name = normalizeText(els.itemName.value);
  if (!name) {
    throw new Error('Add a name or business first.');
  }

  const now = new Date().toISOString();
  const lane = normalizeLane(els.itemLane.value);
  const item = {
    id: makeId('growth', name),
    name,
    email: normalizeEmail(els.itemEmail.value),
    lane,
    stage: 'new',
    offer: normalizeText(els.itemOffer.value),
    context: normalizeText(els.itemContext.value),
    draft: '',
    nextStep: lane === 'lead' ? 'Draft one specific outreach note.' : 'Clarify the next customer-visible step.',
    source: state.projectLeadBrief?.projectSlug ? `project:${state.projectLeadBrief.projectSlug}` : 'growth-operator',
    projectSlug: state.projectLeadBrief?.projectSlug || '',
    projectName: state.projectLeadBrief?.projectName || '',
    approvedAt: '',
    sentAt: '',
    createdAt: now,
    updatedAt: now
  };
  item.draft = buildDraft(item);
  item.stage = lane === 'lead' ? 'drafted' : 'working';
  return item;
}

async function saveItem(item, statusMessage = '') {
  const clean = normalizeItem(item);
  if (!clean) return;
  state.items[clean.id] = clean;
  persistLocalItems();
  render();

  try {
    await putGun(itemsRoot.get(clean.id), clean);
    updateStatus(statusMessage || `Saved ${clean.name} to 3dvr-portal/growthOperator/items.`);
  } catch (error) {
    updateStatus(`${statusMessage || `Saved ${clean.name} locally.`} ${error.message || 'Gun sync failed.'}`);
  }
}

async function addItem(event) {
  event.preventDefault();
  let item;
  try {
    item = buildItemFromForm();
  } catch (error) {
    updateStatus(error.message);
    return;
  }

  await saveItem(item, `Added ${item.name} to the ${LANE_LABELS[item.lane]} lane.`);
  els.form.reset();
}

function buildAgentTask(kind, item = null) {
  const now = new Date().toISOString();
  const taskId = makeId(`growth-${kind}`, item?.name || kind);
  const taskLines = [
    `Run the 3DVR Growth Operator task: ${kind}.`,
    '',
    'Use these source paths first:',
    '- 3dvr-portal/growthOperator/items',
    '- 3dvr-portal/money-ai/opportunities',
    '- 3dvr-portal/proposals',
    '- 3dvr-portal/memoryCapture/captures',
    '- 3dvr-crm',
    '- 3dvr-portal/emailOperator/operators',
    '- 3dvr-portal/finance/stripe/metrics/latest',
    '',
    'Rules:',
    '- Do not mass email.',
    '- Prefer warm, relevant, publicly contactable leads.',
    '- Prepare short personal drafts and wait for approval before sending.',
    '- If doing support or delivery, create the next visible customer result.',
    '',
    item ? `Target item: ${JSON.stringify(item)}` : '',
    '',
    'Return practical output: records to add, drafts to review, support issues, delivery tasks, and one recommended next action.'
  ];

  if (kind === 'find-leads') {
    const project = state.projectLeadBrief;
    if (project) {
      taskLines.push(
        '',
        `Target project: ${project.projectName}${project.projectSlug ? ` (${project.projectSlug})` : ''}`,
        project.mission ? `Project mission: ${project.mission}` : '',
        project.category ? `Audience/category: ${project.category}` : '',
        project.offer ? `First offer or invitation: ${project.offer}` : '',
        project.needs.length ? `Current needs: ${project.needs.join('; ')}` : '',
        project.support ? `Project/support page: ${project.support}` : '',
        'Find 10 likely-fit people or organizations for this project from public sources, existing CRM gaps, market research, and referral context. Prefer plausible first customers, collaborators, or introducers. Do not contact them; return candidates and draft next steps for review.',
        `When adding Growth Operator lead records for this search, preserve projectSlug=${project.projectSlug || 'unknown'} and projectName=${project.projectName}; use source=project:${project.projectSlug || 'unknown'} so wins can flow back to the project.`
      );
    } else {
      taskLines.push('Find 10 likely-fit 3dvr.tech leads from public sources, existing CRM gaps, market research, and referral context.');
    }
  }
  if (kind === 'draft-outreach') {
    taskLines.push('Draft the next approved outreach note for each lead with an email or clear contact path.');
  }
  if (kind === 'support-triage') {
    taskLines.push('Review customer service issues, billing confusion, account problems, and unanswered replies. Draft replies, do not send.');
  }
  if (kind === 'delivery-pass') {
    taskLines.push('Review paid or promising customers and create delivery steps that produce visible progress this week.');
  }

  return {
    id: taskId,
    task: taskLines.filter(Boolean).join('\n'),
    tenantId: 'portal:growth-operator',
    tenantAlias: readStorageText('alias') || readStorageText('username') || 'growth-operator',
    tenantPlan: 'builder',
    backend: 'codex',
    repo: 'tmsteph/3dvr-portal',
    model: '',
    thinking: 'high',
    unsafe: false,
    riskClass: 'workspace_write',
    approvalStatus: 'not_required',
    requiredCapabilities: 'codex,crm,email,gun,stripe',
    maxRuntimeMs: 0,
    status: 'queued',
    requestedBy: 'growth-operator',
    createdAt: now,
    updatedAt: now,
    resultSummary: '',
    error: '',
    workerDeviceId: ''
  };
}

async function queueAgentTask(kind, item = null) {
  if (state.queueing) return;
  state.queueing = true;
  const task = buildAgentTask(kind, item);
  try {
    await putGun(agentQueueRoot.get(task.id), task);
    await putGun(agentQueueRoot.get('latest'), { id: task.id, kind, updatedAt: task.updatedAt });
    updateStatus(`Queued agent task: ${kind}.`);
  } catch (error) {
    updateStatus(`Agent task not queued. ${error.message || 'Gun sync failed.'}`);
  } finally {
    state.queueing = false;
  }
}

async function updateItem(id, patch) {
  const existing = normalizeItem(state.items[id]);
  if (!existing) return;
  const updated = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString()
  };
  await saveItem(updated);
}

async function draftAll() {
  const targets = getItems().filter(item => item.lane === 'lead' && item.stage !== 'sent' && item.stage !== 'done');
  for (const item of targets) {
    await updateItem(item.id, {
      draft: buildDraft(item),
      stage: item.stage === 'approved' ? 'approved' : 'drafted'
    });
  }
  await queueAgentTask('draft-outreach');
}

function readOperatorToken() {
  return normalizeText(els.operatorEmailToken?.value) || readStorageText(TOKEN_STORAGE_KEY);
}

function persistOperatorToken() {
  try {
    const token = normalizeText(els.operatorEmailToken?.value);
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch (_error) {
    // Ignore private mode storage failures.
  }
}

function deliveryItemFromCustomer(item) {
  const now = new Date().toISOString();
  const projectLabel = item.projectName || item.projectSlug || 'this customer';
  const delivery = normalizeItem({
    id: `delivery-${item.id}`,
    name: item.name,
    email: item.email,
    lane: 'delivery',
    stage: 'working',
    offer: item.offer,
    context: `First delivery for ${projectLabel}. Confirm the promised outcome, ship the smallest useful result, and record what changed for the customer.`,
    draft: '',
    nextStep: 'Confirm the first deliverable, produce one visible result, then mark delivered when the customer has received it.',
    source: `customer:${item.id}`,
    projectSlug: item.projectSlug,
    projectName: item.projectName,
    createdAt: now,
    updatedAt: now
  });
  if (delivery) delivery.draft = buildDraft(delivery);
  return delivery;
}

async function markCustomer(item) {
  if (!item || item.lane !== 'lead') return;
  const confirmed = window.confirm(`Mark ${item.name} as a customer? This records a win; it does not charge them or send a message.`);
  if (!confirmed) return;

  const now = new Date().toISOString();
  await updateItem(item.id, {
    stage: 'done',
    nextStep: 'Customer won. First delivery item created.'
  });

  const deliveryItem = deliveryItemFromCustomer(item);
  if (deliveryItem) {
    await saveItem(deliveryItem, `Customer won. Added first delivery for ${item.name}.`);
  }

  if (item.projectSlug && projectUpdatesRoot) {
    const updateId = makeId('customer', `${item.projectSlug}-${item.name}`);
    const projectUpdate = {
      id: updateId,
      projectId: item.projectSlug,
      projectSlug: item.projectSlug,
      title: `First customer: ${item.name}`,
      body: `${item.name} was marked as a customer from Growth Operator. Next step: start delivery and learn from the first real use.`,
      createdAt: Date.now()
    };
    try {
      await putGun(projectUpdatesRoot.get(updateId), projectUpdate);
    } catch (error) {
      updateStatus(`Customer marked, but the project update did not sync. ${error.message || 'Gun sync failed.'}`);
      return;
    }
  }

  updateStatus(`${item.name} marked as a customer${item.projectName ? ` for ${item.projectName}` : ''}.`);
}

async function markDelivered(item) {
  if (!item || item.lane !== 'delivery') return;
  const confirmed = window.confirm(`Mark delivery to ${item.name} complete? This records the outcome; it does not send a message.`);
  if (!confirmed) return;

  await updateItem(item.id, {
    stage: 'done',
    nextStep: 'Delivery completed. Capture the outcome and ask for feedback or a referral only if the customer is happy.'
  });

  if (item.projectSlug && projectUpdatesRoot) {
    const updateId = makeId('delivery', `${item.projectSlug}-${item.name}`);
    const projectUpdate = {
      id: updateId,
      projectId: item.projectSlug,
      projectSlug: item.projectSlug,
      title: `First delivery completed: ${item.name}`,
      body: `${item.name} received the first delivery. Next: capture what changed, turn the result into proof, and ask for feedback or a referral only if it feels earned.`,
      createdAt: Date.now()
    };
    try {
      await putGun(projectUpdatesRoot.get(updateId), projectUpdate);
    } catch (error) {
      updateStatus(`Delivery marked complete, but the project proof update did not sync. ${error.message || 'Gun sync failed.'}`);
      return;
    }
  }

  updateStatus(`Delivery to ${item.name} marked complete. Capture the outcome before moving on.`);
}

async function sendApprovedEmail(item) {
  if (!item.email) {
    updateStatus(`Add an email before sending to ${item.name}.`);
    return;
  }
  if (!hasCurrentApproval(item)) {
    updateStatus(`Approve ${item.name}'s draft before sending.`);
    return;
  }

  const token = readOperatorToken();
  if (!token) {
    updateStatus('Add the operator email token before using direct send.');
    return;
  }

  state.sendingId = item.id;
  render();
  try {
    const response = await fetch('/api/calendar/reminder-email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        mode: 'lead-outreach',
        to: [item.email],
        subject: `3dvr.tech next step for ${item.name}`,
        headline: 'Quick note from 3DVR',
        text: item.draft,
        senderName: 'Thomas @ 3DVR',
        senderEmail: '3dvr.tech@gmail.com'
      })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload?.error || `Email route responded with ${response.status}`);
    }
    await updateItem(item.id, {
      stage: 'sent',
      sentAt: new Date().toISOString(),
      nextStep: 'Watch for reply and log the next real response.'
    });
    updateStatus(`Sent approved email to ${item.name}.`);
  } catch (error) {
    updateStatus(`Email not sent. ${error.message || 'Check mail configuration.'}`);
  } finally {
    state.sendingId = '';
    render();
  }
}

function renderMetrics() {
  const items = getItems();
  els.leadQueueCount.textContent = String(items.filter(item => item.lane === 'lead' && item.stage !== 'done').length);
  els.readyEmailCount.textContent = String(items.filter(item => item.stage === 'approved').length);
  els.supportQueueCount.textContent = String(items.filter(item => item.lane === 'support' && item.stage !== 'done').length);
  els.deliveryQueueCount.textContent = String(items.filter(item => item.lane === 'delivery' && item.stage !== 'done').length);
}

function renderQueue() {
  const items = getItems();
  if (!items.length) {
    els.queue.innerHTML = '<p class="empty">No operator items yet.</p>';
    return;
  }

  els.queue.innerHTML = items.map(item => {
    const isSending = state.sendingId === item.id;
    return `
      <article class="queue-item" data-item-id="${safe(item.id)}" data-lane="${safe(item.lane)}">
        <div class="queue-top">
          <div>
            <small>${safe(LANE_LABELS[item.lane])} / ${safe(STAGE_LABELS[item.stage])}</small>
            <strong>${safe(item.name)}</strong>
            <p>${safe(item.context || item.nextStep || 'No context yet.')}</p>
          </div>
          <div class="queue-meta">
            ${item.email ? `<span>${safe(item.email)}</span>` : '<span>No email</span>'}
            ${item.offer ? `<span>${safe(item.offer)}</span>` : ''}
            ${item.projectName ? `<span>Project: ${safe(item.projectName)}</span>` : ''}
          </div>
        </div>
        <div class="draft-box">${safe(item.draft || buildDraft(item))}</div>
        <div class="item-actions">
          <button type="button" data-action="draft" data-item-id="${safe(item.id)}">Draft</button>
          <button type="button" data-action="approve" data-item-id="${safe(item.id)}">Approve</button>
          <button type="button" data-action="send" data-item-id="${safe(item.id)}" ${isSending ? 'disabled' : ''}>${isSending ? 'Sending...' : 'Send approved'}</button>
          ${item.lane === 'lead' && item.stage !== 'done' ? `<button type="button" data-action="customer" data-item-id="${safe(item.id)}">Mark customer</button>` : ''}
          ${item.lane === 'delivery' && item.stage !== 'done' ? `<button type="button" data-action="delivered" data-item-id="${safe(item.id)}">Mark delivered</button>` : ''}
          <button type="button" data-action="queue-agent" data-item-id="${safe(item.id)}">Queue agent</button>
          ${item.lane !== 'delivery' ? `<button type="button" data-action="done" data-item-id="${safe(item.id)}">Done</button>` : ''}
        </div>
      </article>
    `;
  }).join('');
}

function render() {
  renderMetrics();
  renderQueue();
}

function subscribeGun() {
  if (!itemsRoot) {
    updateStatus('Gun unavailable. Growth Operator is using local storage only.');
    return;
  }

  itemsRoot.map().on((item) => {
    const clean = normalizeItem(cleanGunRecord(item));
    if (!clean?.id) return;
    state.items[clean.id] = clean;
    persistLocalItems();
    render();
  });

  updateStatus('Connected. Loading CRM contacts and outreach history.');
}

function subscribeAutopilotState() {
  if (!autopilotStateRoot) return;
  autopilotStateRoot.on((state) => updateAutopilotStatus(cleanGunRecord(state)));
  window.setTimeout(() => {
    if (!Object.keys(state.items).length && els.autopilotStatus?.textContent.includes('Checking')) {
      els.autopilotStatus.textContent = 'No CRM records arrived yet. Check the worker sync/relay before assuming outreach is running.';
    }
  }, 8000);
}

function mergeCrmTouch(recordId, touch) {
  const itemId = `crm-${recordId}`;
  const item = normalizeItem(state.items[itemId]);
  if (!item || !touch) return;
  const touchTime = normalizeText(touch.created || touch.updated);
  const current = normalizeText(item.updatedAt);
  if (touchTime && current && touchTime < current) return;
  const next = normalizeItem({
    ...item,
    context: touch.message || touch.summary || item.context,
    draft: touch.message || item.draft,
    stage: touch.touchType === 'reply-received' ? 'working' : touch.deliveryStatus === 'sent' ? 'sent' : item.stage,
    updatedAt: touchTime || new Date().toISOString()
  });
  if (next) {
    state.items[itemId] = next;
    persistLocalItems();
    render();
  }
}

function subscribeCrm() {
  if (!crmRoot) return;
  crmRoot.map().on((record, id) => {
    const item = itemFromCrmRecord(record, id);
    if (!item) return;
    const existing = normalizeItem(state.items[item.id]);
    // CRM is canonical. Refresh the operator view whenever the CRM record changes,
    // while preserving a manually edited draft when it is newer.
    if (!existing || String(item.updatedAt) >= String(existing.updatedAt || '')) {
      state.items[item.id] = item;
      persistLocalItems();
      render();
    }
  });
  touchRoot?.map().on((touch) => {
    if (!touch?.recordId && !touch?.crmRecordId) return;
    mergeCrmTouch(touch.recordId || touch.crmRecordId, touch);
  });
}

function subscribeAudienceLeads() {
  if (!audienceRoot || !itemsRoot) {
    return;
  }

  AUDIENCE_LEAD_SOURCES.forEach(source => {
    audienceRoot.get(source.key).get('signups').map().on(async (record) => {
      const lead = normalizeAudienceLead(source, cleanGunRecord(record));
      if (!lead?.id) return;

      const existing = normalizeItem(state.items[lead.id]);
      if (existing) return;

      state.items[lead.id] = lead;
      persistLocalItems();
      render();

      try {
        await putGun(itemsRoot.get(lead.id), lead);
        updateStatus(`Imported ${lead.name} from ${source.offer} fit-checks.`);
      } catch (error) {
        updateStatus(`Imported ${lead.name} locally. ${error.message || 'Gun sync failed.'}`);
      }
    });
  });
}

function bindEvents() {
  els.form?.addEventListener('submit', addItem);
  els.operatorEmailToken?.addEventListener('input', persistOperatorToken);
  els.findLeadsButton?.addEventListener('click', () => queueAgentTask('find-leads'));
  els.supportTriageButton?.addEventListener('click', () => queueAgentTask('support-triage'));
  els.deliveryPassButton?.addEventListener('click', () => queueAgentTask('delivery-pass'));
  els.draftAllButton?.addEventListener('click', draftAll);
  els.mobileActions.forEach(button => {
    button.addEventListener('click', () => {
      const action = button.dataset.mobileAction;
      if (action === 'find-leads') queueAgentTask('find-leads');
      if (action === 'draft-all') draftAll();
      if (action === 'support') queueAgentTask('support-triage');
      if (action === 'delivery') queueAgentTask('delivery-pass');
    });
  });

  els.queue?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action][data-item-id]');
    if (!button) return;
    const item = normalizeItem(state.items[button.dataset.itemId]);
    if (!item) return;
    const action = button.dataset.action;
    if (action === 'draft') {
      await updateItem(item.id, { draft: buildDraft(item), stage: item.stage === 'approved' ? 'approved' : 'drafted' });
    }
    if (action === 'approve') {
      const draft = normalizeText(item.draft || buildDraft(item));
      if (!item.email || !draft) {
        updateStatus('A recipient and nonempty draft are required for approval.');
        return;
      }
      await updateItem(item.id, { draft, stage: 'approved', approvedAt: new Date().toISOString(),
        approvedPayload: approvalPayload({ ...item, draft }) });
    }
    if (action === 'send') {
      await sendApprovedEmail(item);
    }
    if (action === 'customer') {
      await markCustomer(item);
    }
    if (action === 'delivered') {
      await markDelivered(item);
    }
    if (action === 'queue-agent') {
      await queueAgentTask(item.lane === 'support' ? 'support-triage' : item.lane === 'delivery' ? 'delivery-pass' : 'draft-outreach', item);
    }
    if (action === 'done') {
      await updateItem(item.id, { stage: 'done', nextStep: 'Done for now.' });
    }
  });
}

function init() {
  const storedToken = readStorageText(TOKEN_STORAGE_KEY);
  if (els.operatorEmailToken && storedToken) {
    els.operatorEmailToken.value = storedToken;
  }
  bindEvents();
  render();
  hydrateProjectLeadBrief();
  subscribeGun();
  subscribeAutopilotState();
  subscribeCrm();
  subscribeAudienceLeads();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('DOMContentLoaded', init);
}
