const ACTIVE_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing', 'past_due']);

const OFFER_OPPORTUNITY_IDS = Object.freeze({
  'free-page-starter': '3dvr-free-page-starter',
  'website-upgrade': '3dvr-website-upgrade',
  'microbusiness-launch-sprint': '3dvr-microbusiness-launch-sprint'
});

function normalizeText(value) {
  return String(value || '').trim();
}

export function normalizeOfferKey(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function opportunityIdForOfferProfile(value = '') {
  const key = normalizeOfferKey(value);
  return Object.hasOwn(OFFER_OPPORTUNITY_IDS, key) ? OFFER_OPPORTUNITY_IDS[key] : '';
}

export function parseAutopilotReferenceId(value = '') {
  const normalized = normalizeText(value);
  if (!normalized.includes('__')) {
    return { runId: '', offerProfile: '' };
  }
  const [runId = '', offerProfile = ''] = normalized.split('__', 2);
  const normalizedRunId = normalizeText(runId);
  const normalizedOffer = normalizeOfferKey(offerProfile);
  if (!/^money-[a-z0-9_-]+$/i.test(normalizedRunId) || !normalizedOffer) {
    return { runId: '', offerProfile: '' };
  }
  return {
    runId: normalizedRunId,
    offerProfile: normalizedOffer
  };
}

function paymentLinkId(session = {}) {
  return typeof session.payment_link === 'string'
    ? session.payment_link
    : normalizeText(session.payment_link?.id);
}

function offerKeyFromPaymentLink(link = {}) {
  const metadata = link.metadata && typeof link.metadata === 'object' ? link.metadata : {};
  return normalizeOfferKey(
    metadata.offer
    || metadata['3dvr_offer']
    || metadata.offer_id
    || metadata.plan
    || ''
  );
}

// Revenue hints are USD checkout/subscription samples, not a cash ledger.
function newEvidence(seen, id, fingerprint, kind) {
  const key = normalizeText(id);
  if (!key) throw new Error('Missing Stripe ' + kind + ' identity.');
  const value = JSON.stringify(fingerprint);
  if (seen.has(key)) {
    if (seen.get(key) !== value) throw new Error('Conflicting Stripe ' + kind + ' evidence.');
    return false;
  }
  seen.set(key, value);
  return true;
}

function checkedCentsSum(left, right) {
  const sum = left + right;
  if (!Number.isSafeInteger(sum) || sum < 0) {
    throw new Error('Stripe revenue exceeds safe integer cents.');
  }
  return sum;
}

function recordStatus(seen, row, status, kind) {
  // Non-contributing legacy fixtures may lack an ID. Contributing rows are
  // still required to have one by newEvidence.
  const id = normalizeText(row?.id);
  if (id) newEvidence(seen, id, [status], kind + ' status');
}

function monthlyCentsForItem(item = {}) {
  const price = item.price || {};
  const recurring = price.recurring || {};
  const rawAmount = price.unit_amount ?? price.unit_amount_decimal;
  const amount = Number(rawAmount);
  const quantity = item.quantity;
  const intervalCount = recurring.interval_count;
  if (
    price.currency !== 'usd'
    || rawAmount == null || rawAmount === ''
    || !Number.isFinite(amount) || amount < 0
    || !Number.isSafeInteger(quantity) || quantity < 1
    || !Number.isSafeInteger(intervalCount) || intervalCount < 1
    || !['month', 'year', 'week', 'day'].includes(recurring.interval)
    || recurring.usage_type === 'metered'
  ) throw new Error('Unsupported Stripe recurring price evidence.');

  const gross = amount * quantity;
  if (!Number.isFinite(gross) || gross > Number.MAX_SAFE_INTEGER) {
    throw new Error('Stripe recurring price exceeds safe integer cents.');
  }
  let monthly = 0;
  if (recurring.interval === 'month') monthly = Math.round(gross / intervalCount);
  if (recurring.interval === 'year') monthly = Math.round((gross / intervalCount) / 12);
  if (recurring.interval === 'week') monthly = Math.round((gross / intervalCount) * (52 / 12));
  if (recurring.interval === 'day') monthly = Math.round((gross / intervalCount) * 30);
  return checkedCentsSum(0, monthly);
}

function addOfferRevenue(groups, offer, session, link) {
  if (!offer) return;
  const current = groups.get(offer) || {
    offer,
    paidCheckouts: 0,
    grossRevenueCents: 0,
    checkoutUrl: normalizeText(link?.url),
    lastPaidAt: null
  };
  current.paidCheckouts += 1;
  current.grossRevenueCents += Number(session.amount_total || 0);
  const created = Number(session.created || 0);
  if (created && (!current.lastPaidAt || created > current.lastPaidAt)) current.lastPaidAt = created;
  if (!current.checkoutUrl && link?.url) current.checkoutUrl = normalizeText(link.url);
  groups.set(offer, current);
}

function addOpportunityRevenue(groups, opportunityId, offer, reference, session, link) {
  if (!opportunityId) return;
  const current = groups.get(opportunityId) || {
    opportunityId,
    offer,
    paidCheckouts: 0,
    grossRevenueCents: 0,
    checkoutUrl: normalizeText(link?.url),
    lastCheckoutSessionCreatedAt: null,
    runIds: []
  };
  current.paidCheckouts += 1;
  current.grossRevenueCents += Number(session.amount_total || 0);
  const sessionCreated = Number(session.created || 0);
  if (
    sessionCreated
    && (!current.lastCheckoutSessionCreatedAt || sessionCreated > current.lastCheckoutSessionCreatedAt)
  ) {
    current.lastCheckoutSessionCreatedAt = sessionCreated;
  }
  if (!current.checkoutUrl && link?.url) current.checkoutUrl = normalizeText(link.url);
  if (reference.runId && !current.runIds.includes(reference.runId)) current.runIds.push(reference.runId);
  groups.set(opportunityId, current);
}

export function summarizeStripeRevenue({ sessions = [], paymentLinks = [], subscriptions = [] } = {}) {
  const links = new Map();
  const seenLinks = new Map();
  for (const link of paymentLinks) {
    if (newEvidence(seenLinks, link?.id, [offerKeyFromPaymentLink(link), normalizeText(link?.url)], 'payment link')) {
      links.set(normalizeText(link.id), link);
    }
  }
  const groups = new Map();
  const opportunityGroups = new Map();
  let paidCheckouts = 0;
  let grossRevenueCents = 0;
  let attributedPaidCheckouts = 0;
  const seenSessions = new Map();
  const checkoutStatuses = new Map();

  for (const session of sessions) {
    const status = normalizeText(session?.payment_status).toLowerCase();
    recordStatus(checkoutStatuses, session, status, 'checkout');
    if (status !== 'paid') continue;
    if (session.currency !== 'usd' || !Number.isSafeInteger(session.amount_total) || session.amount_total < 0) {
      throw new Error('Unsupported Stripe checkout amount or currency.');
    }
    if (!newEvidence(seenSessions, session.id, [
      session.amount_total, session.currency, paymentLinkId(session),
      normalizeText(session.client_reference_id), Number(session.created || 0)
    ], 'checkout')) continue;
    paidCheckouts += 1;
    grossRevenueCents = checkedCentsSum(grossRevenueCents, session.amount_total);

    const reference = parseAutopilotReferenceId(session?.client_reference_id);
    const link = links.get(paymentLinkId(session));
    const offer = reference.offerProfile || offerKeyFromPaymentLink(link);
    const opportunityId = opportunityIdForOfferProfile(offer);
    if (reference.runId || offer) attributedPaidCheckouts += 1;
    addOfferRevenue(groups, offer, session, link);
    addOpportunityRevenue(opportunityGroups, opportunityId, offer, reference, session, link);
  }

  let monthlyRecurringRevenueCents = 0;
  let activeSubscribers = 0;
  const seenSubscriptions = new Map();
  const subscriptionStatuses = new Map();
  const itemOwners = new Map();
  for (const subscription of subscriptions) {
    const status = normalizeText(subscription?.status).toLowerCase();
    recordStatus(subscriptionStatuses, subscription, status, 'subscription');
    if (!ACTIVE_SUBSCRIPTION_STATUSES.has(status)) continue;
    if (!Array.isArray(subscription.items?.data) || subscription.items.has_more) {
      throw new Error('Incomplete Stripe subscription item evidence.');
    }
    const seenItems = new Map();
    let subscriptionMrr = 0;
    for (const item of subscription.items.data) {
      const monthlyCents = monthlyCentsForItem(item);
      const price = item.price;
      if (!newEvidence(seenItems, item.id, [
        price.currency, Number(price.unit_amount ?? price.unit_amount_decimal), item.quantity,
        price.recurring.interval, price.recurring.interval_count, monthlyCents
      ], 'subscription item')) continue;
      const itemId = normalizeText(item.id);
      const owner = normalizeText(subscription.id);
      if (itemOwners.has(itemId) && itemOwners.get(itemId) !== owner) {
        throw new Error('Conflicting Stripe subscription item owner.');
      }
      itemOwners.set(itemId, owner);
      subscriptionMrr = checkedCentsSum(subscriptionMrr, monthlyCents);
    }
    const fingerprint = [...seenItems.entries()].sort(([a], [b]) => a.localeCompare(b));
    if (!newEvidence(seenSubscriptions, subscription.id, [status, fingerprint], 'subscription')) continue;
    activeSubscribers += 1;
    monthlyRecurringRevenueCents = checkedCentsSum(monthlyRecurringRevenueCents, subscriptionMrr);
  }

  return {
    enabled: true,
    paidCheckouts,
    attributedPaidCheckouts,
    unattributedPaidCheckouts: Math.max(0, paidCheckouts - attributedPaidCheckouts),
    grossRevenueCents,
    activeSubscribers,
    monthlyRecurringRevenueCents,
    byOffer: [...groups.values()].sort((a, b) => (
      b.grossRevenueCents - a.grossRevenueCents || b.paidCheckouts - a.paidCheckouts
    )),
    byOpportunity: [...opportunityGroups.values()].sort((a, b) => (
      b.grossRevenueCents - a.grossRevenueCents || b.paidCheckouts - a.paidCheckouts
    ))
  };
}

// Bound work per endpoint. A cursor that does not advance or an exhausted
// page budget makes the whole observation unavailable, never a partial total.
const MAX_REVENUE_PAGES = 3;

async function readRevenuePages(list, params, name) {
  const rows = [];
  const cursors = new Set();
  let cursor;
  for (let page = 0; page < MAX_REVENUE_PAGES; page += 1) {
    const result = await list(cursor ? { ...params, starting_after: cursor } : params);
    if (!Array.isArray(result?.data) || typeof result.has_more !== 'boolean'
      || result.data.length > params.limit) {
      throw new Error('Incomplete Stripe revenue evidence: ' + name + '.');
    }
    rows.push(...result.data);
    if (!result.has_more) return rows;
    cursor = result.data.at(-1)?.id;
    if (typeof cursor !== 'string' || !cursor.trim() || cursors.has(cursor)) {
      throw new Error('Incomplete Stripe revenue evidence: ' + name + ' cursor.');
    }
    cursors.add(cursor);
  }
  throw new Error('Incomplete Stripe revenue evidence: ' + name + ' page budget.');
}

export async function collectStripeRevenueHints({ stripeClient, limit = 100 } = {}) {
  if (!stripeClient?.checkout?.sessions?.list) {
    return {
      enabled: false,
      reason: 'Stripe Checkout session access is unavailable.',
      paidCheckouts: 0,
      attributedPaidCheckouts: 0,
      unattributedPaidCheckouts: 0,
      grossRevenueCents: 0,
      activeSubscribers: 0,
      monthlyRecurringRevenueCents: 0,
      byOffer: [],
      byOpportunity: []
    };
  }

  const boundedLimit = Math.max(10, Math.min(Math.floor(Number(limit)) || 100, 100));
  if (!stripeClient.paymentLinks?.list || !stripeClient.subscriptions?.list) {
    throw new Error('Incomplete Stripe revenue evidence: payment link or subscription access unavailable.');
  }
  const [sessions, paymentLinks, subscriptions] = await Promise.all([
    readRevenuePages(params => stripeClient.checkout.sessions.list(params), { limit: boundedLimit }, 'checkout sessions'),
    readRevenuePages(params => stripeClient.paymentLinks.list(params), { limit: boundedLimit }, 'payment links'),
    readRevenuePages(params => stripeClient.subscriptions.list(params), { status: 'all', limit: boundedLimit }, 'subscriptions')
  ]);

  return {
    ...summarizeStripeRevenue({ sessions, paymentLinks, subscriptions }),
    generatedAt: new Date().toISOString(),
    sampleLimit: boundedLimit
  };
}
