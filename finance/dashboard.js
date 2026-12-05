import { createSignedPortalProof } from '/operator/forge.js';

const $ = (id) => document.getElementById(id);

const money = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
};

const moneyRange = (low, high) => `${money(low)}–${money(high)}`;

function showState(id) {
  for (const el of ['state-loading', 'state-signedout', 'state-error']) {
    $(el).hidden = el !== id;
  }
  $('dashboard').hidden = Boolean(id);
  if (!id) $('dashboard').hidden = false;
}

function line(label, value, note) {
  const li = document.createElement('li');
  const left = document.createElement('span');
  left.className = 'fin-li-label';
  left.textContent = label;
  const right = document.createElement('span');
  right.className = 'fin-li-value';
  right.textContent = value;
  li.append(left, right);
  if (note) {
    const small = document.createElement('span');
    small.className = 'fin-li-note';
    small.textContent = note;
    li.append(small);
  }
  return li;
}

function balanceCard(label, main, sub) {
  const card = document.createElement('div');
  card.className = 'fin-balance';
  const l = document.createElement('span');
  l.className = 'fin-balance-label';
  l.textContent = label;
  const m = document.createElement('span');
  m.className = 'fin-balance-main';
  m.textContent = main;
  const s = document.createElement('span');
  s.className = 'fin-balance-sub';
  s.textContent = sub || '';
  card.append(l, m, s);
  return card;
}

function render(snapshot) {
  const when = new Date(snapshot.generatedAt);
  if (!Number.isNaN(when.getTime())) {
    $('asof-time').textContent = when.toLocaleString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit'
    });
    $('asof').hidden = false;
  }

  // Balances
  const b = snapshot.balances || {};
  const balances = $('balances');
  balances.replaceChildren();
  if (b.checking) {
    balances.append(balanceCard(
      b.checking.name || 'Checking',
      money(b.checking.current),
      `${money(b.checking.available)} available`
    ));
  }
  if (b.brokerage) {
    balances.append(balanceCard(
      b.brokerage.name || 'Brokerage',
      money(b.brokerage.current),
      'investments'
    ));
  }
  if (b.stripe) {
    balances.append(balanceCard(
      'Stripe (3DVR)',
      money(b.stripe.available),
      `${money(b.stripe.pending)} pending`
    ));
  }

  // Cushion: confirmed money only fills the solid bar. Planned amounts are
  // drawn as a lighter extension and listed separately, never counted as saved.
  const c = snapshot.cushion || { goal: 1000, confirmed: 0, confirmedEntries: [], planned: [] };
  const goal = Number(c.goal) || 1000;
  const confirmed = Number(c.confirmed) || 0;
  const plannedTotal = (c.planned || []).reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  $('cushion-line').textContent =
    `${money(confirmed)} of ${money(goal)} confirmed` +
    (plannedTotal ? ` · ${money(plannedTotal)} planned` : '');
  $('cushion-confirmed').style.width = `${Math.min(100, (confirmed / goal) * 100)}%`;
  $('cushion-planned').style.width = `${Math.min(100 - (confirmed / goal) * 100, (plannedTotal / goal) * 100)}%`;
  $('cushion-bar').setAttribute('aria-label',
    `Cushion: ${money(confirmed)} confirmed of ${money(goal)} goal, ${money(plannedTotal)} planned`);
  const cushionEntries = $('cushion-entries');
  cushionEntries.replaceChildren();
  for (const entry of c.confirmedEntries || []) {
    cushionEntries.append(line(entry.label, money(entry.amount), 'confirmed'));
  }
  for (const entry of c.planned || []) {
    cushionEntries.append(line(entry.label, money(entry.amount), entry.note || 'planned'));
  }
  if (!cushionEntries.children.length) {
    cushionEntries.append(line('Nothing yet', money(0), 'the first confirmed sweep lands here'));
  }

  // Income
  const income = snapshot.income || {};
  const deposits = $('deposits');
  deposits.replaceChildren();
  for (const d of income.encoreDeposits || []) {
    deposits.append(line(d.dateLabel || d.date, money(d.amount)));
  }
  const nextChecks = $('next-checks');
  nextChecks.replaceChildren();
  for (const check of income.nextChecks || []) {
    nextChecks.append(line(
      check.payDateLabel || check.payDate,
      moneyRange(check.netLow, check.netHigh),
      check.note || 'estimate'
    ));
  }
  if (income.mrr) {
    $('mrr').textContent =
      `3DVR subscriptions: ${money(income.mrr.total)}/mo total (${money(income.mrr.external)}/mo from customers).`;
  }

  // Fixed costs
  const fixed = snapshot.fixedCosts || {};
  $('fixed-total').textContent = `About ${money(fixed.monthlyTotal)} a month, all in.`;
  const fixedItems = $('fixed-items');
  fixedItems.replaceChildren();
  for (const item of fixed.items || []) {
    const cadenceValue = item.cadence === 'twice a month' ? `${money(item.amount)} ×2/mo` : `${money(item.amount)}/mo`;
    fixedItems.append(line(item.label, cadenceValue));
  }
  const upcoming = $('upcoming');
  upcoming.replaceChildren();
  for (const bill of snapshot.upcomingBills || []) {
    upcoming.append(line(
      bill.label,
      money(bill.amount),
      bill.kind === 'scheduled' ? `scheduled ${bill.dateLabel || bill.date}` : `expected ${bill.dateLabel || bill.date}`
    ));
  }
  if (!upcoming.children.length) {
    upcoming.append(line('Nothing due', '', 'the next 14 days are clear'));
  }

  // Spending
  const s = snapshot.spending || {};
  if (s.lastPaycheck) {
    $('spending-line').textContent =
      `Out in the last ${s.windowDays || 7} days: ${money(s.outTotal)} · last paycheck in: ${money(s.lastPaycheck.amount)} (${s.lastPaycheck.dateLabel || s.lastPaycheck.date}).`;
  } else {
    $('spending-line').textContent = `Out in the last ${s.windowDays || 7} days: ${money(s.outTotal)}.`;
  }
  const cats = $('spending-cats');
  cats.replaceChildren();
  for (const cat of s.topCategories || []) {
    cats.append(line(cat.label, money(cat.amount)));
  }

  const gap = (snapshot.notes || []).find((n) => /plaid/i.test(n) && /card/i.test(n));
  $('gap-note').textContent = gap || '';

  showState(null);
}

async function load() {
  showState('state-loading');
  let proof = null;
  try {
    proof = await createSignedPortalProof('portal-finance', 'finance-snapshot');
  } catch {
    proof = null;
  }
  if (!proof) {
    showState('state-signedout');
    return;
  }
  let response;
  try {
    response = await fetch('/api/finance/snapshot', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(proof)
    });
  } catch {
    $('error-message').textContent = 'The finance service could not be reached.';
    showState('state-error');
    return;
  }
  if (response.status === 401 || response.status === 403) {
    showState('state-signedout');
    return;
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    $('error-message').textContent = payload.error || `The finance service answered ${response.status}.`;
    showState('state-error');
    return;
  }
  const snapshot = await response.json().catch(() => null);
  if (!snapshot) {
    $('error-message').textContent = 'The finance snapshot was unreadable.';
    showState('state-error');
    return;
  }
  render(snapshot);
}

$('retry')?.addEventListener('click', load);
load();
