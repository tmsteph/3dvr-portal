import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

async function walk(directory) {
  const files = [];
  let entries = [];
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return files; throw error; }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(target));
    else files.push(target);
  }
  return files;
}

export function parseEmbeddedJson(text = '') {
  const source = String(text);
  for (let index = source.indexOf('{'); index >= 0; index = source.indexOf('{', index + 1)) {
    try { return JSON.parse(source.slice(index)); } catch { /* skip command chatter */ }
  }
  return null;
}

export function parseCsv(text = '') {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = String(text).replace(/\r\n/g, '\n');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '"' && quoted && source[index + 1] === '"') { field += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { row.push(field); field = ''; }
    else if (char === '\n' && !quoted) { row.push(field); rows.push(row); row = []; field = ''; }
    else field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [headers = [], ...body] = rows.filter(item => item.some(value => value !== ''));
  return body.map(values => Object.fromEntries(headers.map((header, index) => [header, values[index] || ''])));
}

function cents(value) {
  // The tracker is USD; accept complete nonnegative dollar amounts, not text
  // that merely contains digits (e.g. "unpaid 500" or "invoice 123").
  if (typeof value !== 'string' && typeof value !== 'number') return 0;
  const raw = String(value).trim();
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)) return 0;
  const normalized = raw.replace(/[$,]/g, '');
  const [whole, fraction = ''] = normalized.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : 0;
}

function outreachSignals(queue, outcomes) {
  // Webhook acceptance is not delivery, and free-text states are not receipts.
  // Count only unique prospects with a recorded, plausible contact date.
  const contacted = new Set();
  let unidentifiedRows = 0;
  const now = Date.now();
  for (const item of [...queue, ...outcomes]) {
    if (!item || typeof item !== 'object') continue;
    const dates = [item.lastContactedAt, item.contactedAt];
    const valid = dates.some(value => {
      if (typeof value !== 'string') return false;
      const date = value.trim();
      if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(date)) return false;
      const day = Date.parse(date.slice(0, 10));
      if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date.slice(0, 10)) return false;
      const time = Date.parse(date);
      return Number.isFinite(time) && time <= now;
    });
    if (!valid) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) { unidentifiedRows += 1; continue; }
    contacted.add(id);
  }
  return { recordedContacts: contacted.size, unidentifiedRows };
}

function engagementSignals(outcomes) {
  // Count explicit tracker states, never free-text notes or a subscription state.
  // Multiple snapshots for one prospect must agree on each metric.
  const byId = new Map();
  const legacy = [];
  for (const item of outcomes) {
    const status = String(item.replyStatus || '').trim().toLowerCase();
    const call = /^(booked|scheduled|call booked|call scheduled)$/.test(status);
    const reply = call || /^(positive|qualified|interested|replied)$/.test(status);
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) { legacy.push({ reply, call }); continue; }
    if (!byId.has(id)) byId.set(id, { reply, call, replyConflict: false, callConflict: false });
    else {
      const entry = byId.get(id);
      if (entry.reply !== reply) entry.replyConflict = true;
      if (entry.call !== call) entry.callConflict = true;
    }
  }
  const rows = [...legacy, ...byId.values()];
  return {
    replies: rows.filter(row => row.reply && !row.replyConflict).length,
    calls: rows.filter(row => row.call && !row.callConflict).length,
    conflictingIds: [...byId.values()].filter(row => row.replyConflict || row.callConflict).length,
    unidentifiedRows: legacy.length
  };
}

function slug(value = '') {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 54) || 'market-opportunity';
}

function fingerprint(value = '') {
  let hash = 2166136261;
  for (const char of String(value)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function classifyRevenueProvenance(outcome = {}) {
  const explicit = [
    outcome.revenueProvenance,
    outcome.revenue_provenance,
    outcome.customerRelationship,
    outcome.customer_relationship,
    outcome.relationship,
    outcome.buyerType,
    outcome.buyer_type,
    outcome.customerType,
    outcome.customer_type
  ].map(value => String(value || '').trim().toLowerCase()).find(Boolean) || '';

  if (['founder', 'owner', 'self', 'internal'].includes(explicit)) return 'founder';
  if (['friend', 'family', 'personal-network'].includes(explicit)) return 'friend';
  if (['stranger', 'unrelated', 'independent', 'cold-market'].includes(explicit)) return 'stranger';
  return 'unattributed';
}

function isPayingOutcome(item = {}) {
  // A reply, subscription state or free-text decision is not a cash receipt.
  return cents(item.revenue) > 0;
}

// The outcome tracker is one snapshot per prospect ID, not a transaction log.
// Repeated identical monetary evidence counts once; conflicting snapshots are
// quarantined rather than guessing which one is newer. Legacy rows without IDs
// are retained for compatibility, but cannot be deduplicated reliably.
function uniqueRevenueOutcomes(outcomes) {
  const byId = new Map();
  const legacy = [];
  let duplicateRows = 0;
  for (const item of outcomes) {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) { legacy.push(item); continue; }
    const signature = JSON.stringify([cents(item.revenue), classifyRevenueProvenance(item)]);
    if (!byId.has(id)) byId.set(id, { item, signature, conflict: false });
    else {
      duplicateRows += 1;
      const entry = byId.get(id);
      if (entry.signature !== signature) entry.conflict = true;
    }
  }
  const entries = [...byId.values()];
  return {
    rows: [...legacy, ...entries.filter(entry => !entry.conflict).map(entry => entry.item)],
    duplicateRows,
    conflictingIds: entries.filter(entry => entry.conflict).length,
    unidentifiedRows: legacy.length
  };
}

function provenanceSignals(outcomes = []) {
  const totals = {
    founder_customers: 0,
    friend_customers: 0,
    stranger_customers: 0,
    founder_revenue_cents: 0,
    friend_revenue_cents: 0,
    stranger_revenue_cents: 0
  };

  for (const item of outcomes) {
    const provenance = classifyRevenueProvenance(item);
    if (provenance === 'unattributed') continue;
    if (isPayingOutcome(item)) totals[`${provenance}_customers`] += 1;
    totals[`${provenance}_revenue_cents`] += cents(item.revenue);
  }
  return totals;
}

// Match the offer selection freshness policy. Imported artifacts are not trusted
// merely because they have an enabled flag; all totals must be safe integers.
function validatedStripeEvidence(revenue, now) {
  const observed = typeof revenue?.generatedAt === 'string' ? Date.parse(revenue.generatedAt) : NaN;
  const current = now instanceof Date ? now.getTime() : NaN;
  const age = current - observed;
  const count = value => Number.isSafeInteger(value) && value >= 0;
  if (revenue?.enabled !== true || !Number.isFinite(age) || age < 0 || age > 24 * 60 * 60 * 1000
      || new Date(observed).toISOString() !== revenue.generatedAt
      || !Array.isArray(revenue.byOffer) || !count(revenue.monthlyRecurringRevenueCents)) return null;
  const seen = new Set();
  let revenueCents = 0;
  let checkouts = 0;
  for (const row of revenue.byOffer) {
    const offer = typeof row?.offer === 'string' ? row.offer.trim() : '';
    if (!offer || seen.has(offer) || !count(row.grossRevenueCents) || !count(row.paidCheckouts)) return null;
    seen.add(offer);
    revenueCents += row.grossRevenueCents;
    checkouts += row.paidCheckouts;
    if (!count(revenueCents) || !count(checkouts)) return null;
  }
  return { revenueCents, checkouts, mrr: revenue.monthlyRecurringRevenueCents };
}

export function deriveEvidence({ autopilot = null, outbound = null, outcomes = [], marketPulse = null, now = new Date() } = {}) {
  const queue = Array.isArray(outbound?.queue) ? outbound.queue : [];
  const outreach = outreachSignals(queue, outcomes);
  const dispatchCount = outbound?.dispatch?.sentCount;
  const reportedDispatchCount = Number.isSafeInteger(dispatchCount) && dispatchCount >= 0 ? dispatchCount : null;
  const engagement = engagementSignals(outcomes);
  const revenueOutcomes = uniqueRevenueOutcomes(outcomes);
  const customers = revenueOutcomes.rows.filter(item => isPayingOutcome(item)).length;
  const revenueCents = revenueOutcomes.rows.reduce((sum, item) => sum + cents(item.revenue), 0);
  const provenance = provenanceSignals(revenueOutcomes.rows);
  const stripeRevenue = autopilot?.revenue || outbound?.revenue || null;
  const stripeEvidence = validatedStripeEvidence(stripeRevenue, now);
  const stripeRevenueAvailable = stripeEvidence !== null;
  const stripeAttributedRevenueCents = stripeEvidence?.revenueCents ?? 0;
  const stripeAttributedCheckouts = stripeEvidence?.checkouts ?? 0;
  const analyticsSource = autopilot?.analytics || outbound?.analytics || null;
  const analyticsAvailable = Boolean(analyticsSource?.enabled && Number.isFinite(Number(analyticsSource?.sessions)));
  const researchAvailable = Boolean(marketPulse?.runId);

  const signals = {
    ...(analyticsAvailable ? { visits: Number(analyticsSource.sessions) } : {}),
    outreach_sent: outreach.recordedContacts,
    qualified_replies: engagement.replies,
    calls_booked: engagement.calls,
    customers,
    revenue_cents: revenueCents,
    ...provenance,
    ...(stripeRevenueAvailable ? {
      stripe_attributed_checkouts: stripeAttributedCheckouts,
      stripe_attributed_revenue_cents: stripeAttributedRevenueCents,
      stripe_mrr_cents: stripeEvidence.mrr
    } : {})
  };
  const researchCore = researchAvailable ? {
    market: marketPulse.market || marketPulse.profile?.market || '',
    search_mode: marketPulse.searchMode || marketPulse.profile?.searchMode || 'portfolio',
    signals_analyzed: Number(marketPulse.signalsAnalyzed || 0),
    fit_score: Number(marketPulse.marketFit?.score || 0),
    verdict: marketPulse.marketFit?.verdict || '',
    strongest_channel: marketPulse.marketFit?.strongestChannel || '',
    opportunity: marketPulse.topOpportunity || {},
    opportunity_scores: marketPulse.topOpportunity ? {
      overall: Number(marketPulse.topOpportunity.score || 0),
      profit: Number(marketPulse.topOpportunity.profitScore || 0),
      alignment: Number(marketPulse.topOpportunity.alignmentScore || 0),
      fulfillment: Number(marketPulse.topOpportunity.fulfillmentScore || 0)
    } : {},
    next_action: marketPulse.marketFit?.nextAction || '',
    warnings: Array.isArray(marketPulse.warnings) ? marketPulse.warnings.slice(0, 8) : []
  } : null;
  const research = researchCore ? {
    latest_run_id: marketPulse.runId,
    observed_at: marketPulse.generatedAt || '',
    fingerprint: fingerprint(JSON.stringify(researchCore)),
    ...researchCore
  } : null;
  const experiment = research?.opportunity?.title ? {
    id: `market-${slug(research.opportunity.title)}`,
    title: research.opportunity.title,
    hypothesis: research.opportunity.problem || `Market Pulse found a ${research.verdict || 'promising'} demand signal.`,
    metric: 'qualified_replies',
    confidence: Math.min(1, Math.max(0, research.fit_score / 100)),
    effort: 2,
    risk: 'GREEN',
    status: 'research',
    evidence_run_id: research.latest_run_id
  } : null;

  return {
    source: 'github-actions-evidence',
    observed_at: marketPulse?.generatedAt || outbound?.generatedAt || autopilot?.generatedAt || new Date().toISOString(),
    signals,
    research,
    experiment,
    sources: {
      analytics: {
        available: analyticsAvailable,
        run_id: autopilot?.runId || '',
        reason: analyticsAvailable
          ? `${autopilot.analytics.source || 'analytics'} session count imported`
          : 'analytics source or session count unavailable'
      },
      outbound: {
        available: Boolean(outbound), run_id: outbound?.autopilotRunId || '', queue_size: queue.length,
        outreach_recorded_contacts: outreach.recordedContacts,
        outreach_unidentified_rows: outreach.unidentifiedRows,
        dispatch_reported_count: reportedDispatchCount,
        outreach_delivery_verified: false,
        engagement_conflicting_ids: engagement.conflictingIds,
        engagement_unidentified_rows: engagement.unidentifiedRows
      },
      revenue: {
        available: outcomes.length > 0 || stripeRevenueAvailable,
        rows: outcomes.length,
        duplicate_rows: revenueOutcomes.duplicateRows,
        conflicting_ids: revenueOutcomes.conflictingIds,
        unidentified_rows: revenueOutcomes.unidentifiedRows,
        stripe_evidence_valid: stripeRevenueAvailable,
        stripe_attributed_checkouts: stripeAttributedCheckouts,
        stripe_attributed_revenue_cents: stripeAttributedRevenueCents,
        provenance_rows: {
          founder: provenance.founder_customers,
          friend: provenance.friend_customers,
          stranger: provenance.stranger_customers,
          unattributed: revenueOutcomes.rows.filter(item => isPayingOutcome(item) && classifyRevenueProvenance(item) === 'unattributed').length
        },
        reason: stripeRevenueAvailable
          ? 'Stripe attributed revenue imported; explicit outcome provenance kept separate from unattributed Stripe revenue'
          : outcomes.length ? 'outbound outcome tracker imported with explicit revenue provenance when supplied' : 'revenue evidence unavailable'
      },
      research: { available: researchAvailable, run_id: marketPulse?.runId || '', signals_analyzed: Number(marketPulse?.signalsAnalyzed || 0) }
    }
  };
}

export async function collectLearningEvidence(evidenceDir) {
  if (!evidenceDir) return null;
  const files = await walk(evidenceDir);
  let autopilot = null;
  let outbound = null;
  let marketPulse = null;
  let outcomes = [];
  for (const file of files) {
    const basename = path.basename(file);
    const content = await readFile(file, 'utf8');
    if (basename === 'outcome-tracker.csv') outcomes = parseCsv(content);
    if (basename !== 'latest.json') continue;
    const parsed = parseEmbeddedJson(content);
    if (!parsed) continue;
    if (parsed.runId?.startsWith('market-pulse-')) marketPulse = parsed;
    else if (Array.isArray(parsed.queue) && parsed.dispatch) outbound = parsed;
    else if (parsed.runId?.startsWith('money-')) autopilot = parsed;
  }
  return deriveEvidence({ autopilot, outbound, outcomes, marketPulse });
}
