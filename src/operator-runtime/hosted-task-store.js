import { mkdirSync, existsSync, readFileSync, chmodSync, openSync, closeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { admitHostedTask, taskVisibleToTenant } from './hosted-task-admission.js';

const cents = value => Number.isSafeInteger(value) && value >= 0;
// Only newly admitted, server-classified deterministic prospect reviews qualify.
// Any future network/model-backed review needs a different cost policy/task kind.
const localOnly = task => task.kind === 'prospect-review' && task.costPolicy === 'local_only_v1';

// Trusted, manually reviewed price snapshots only. Never source rates or limits
// from request data. Reserve for the entire documented maximum billable input
// context, not a tokenizer guess. Rates are integer cents per million tokens,
// rounded UP by provisioning; no discounts, tools, or paid add-ons assumed.
// A snapshot must cover the actual pinned provider model and all applicable
// token tiers. Unknown/unsupported requests fail closed. No live rates bundled.
export function createModelCeilingPolicy(snapshots) {
  const positive = n => Number.isSafeInteger(n) && n > 0;
  if (!Array.isArray(snapshots)) throw new Error('invalid_model_price_snapshots');
  const prices = new Map();
  for (const snapshot of snapshots) {
    if (!snapshot || typeof snapshot.model !== 'string' || !snapshot.model.trim()
      || prices.has(snapshot.model) || !positive(snapshot.maxBillableInputTokens)
      || !positive(snapshot.inputCentsPerMillion) || !positive(snapshot.outputCentsPerMillion)
      || !positive(snapshot.maxOutputTokens)) throw new Error('invalid_model_price_snapshot');
    prices.set(snapshot.model, Object.freeze({ ...snapshot }));
  }
  const allowed = new Set(['model', 'instructions', 'input', 'store', 'max_output_tokens', 'temperature', 'text']);
  return ({ model, requestBody } = {}) => {
    const price = prices.get(model);
    if (!price || typeof requestBody !== 'string') return null;
    let req;
    try { req = JSON.parse(requestBody); } catch { return null; }
    if (!req || Array.isArray(req) || req.model !== model || req.store !== false
      || Object.keys(req).some(key => !allowed.has(key))
      || typeof req.input !== 'string' || typeof req.instructions !== 'string'
      || !positive(req.max_output_tokens) || req.max_output_tokens < 16
      || req.max_output_tokens > 32768 || req.max_output_tokens > price.maxOutputTokens
      || ('temperature' in req && (!Number.isFinite(req.temperature) || req.temperature < 0 || req.temperature > 2))) return null;
    if ('text' in req) {
      const format = req.text?.format;
      if (!format || Object.keys(req.text).some(key => key !== 'format')
        || format.type !== 'json_schema' || typeof format.name !== 'string'
        || !format.schema || typeof format.schema !== 'object' || Array.isArray(format.schema)
        || format.strict !== false
        || Object.keys(format).some(key => !['type','name','schema','strict'].includes(key))) return null;
    }
    const numerator = BigInt(price.maxBillableInputTokens) * BigInt(price.inputCentsPerMillion)
      + BigInt(req.max_output_tokens) * BigInt(price.outputCentsPerMillion);
    const ceiling = (numerator + 999999n) / 1000000n;
    return ceiling > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(ceiling);
  };
}


// Tasks and spending reservations commit together. SQLite owns the process lock:
// a killed writer rolls back without deleting another writer's lock by age.
export class HostedTaskStore {
  constructor(path) { this.path = path; this.databasePath = path + '.sqlite'; }
  database() {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    try { closeSync(openSync(this.databasePath, 'wx', 0o600)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const db = new DatabaseSync(this.databasePath);
    try {
      chmodSync(this.databasePath, 0o600);
      db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, tenant TEXT NOT NULL, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS budgets (tenant TEXT PRIMARY KEY, allowance INTEGER NOT NULL,
          reserved INTEGER NOT NULL DEFAULT 0, accounted INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS model_reservations (
          id TEXT PRIMARY KEY, tenant TEXT NOT NULL, ceiling INTEGER NOT NULL,
          state TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
      return db;
    } catch (error) { db.close(); throw error; }
  }
  transaction(fn) {
    const db = this.database();
    try {
      db.exec('BEGIN IMMEDIATE');
      if (!db.prepare("SELECT value FROM metadata WHERE key='json-imported'").get()) {
        // Never migrate underneath an old JSON writer, or discard an unknown lock.
        if (existsSync(this.path + '.lock')) throw new Error('legacy_task_store_locked');
        const legacy = existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : [];
        if (!Array.isArray(legacy)) throw new Error('invalid_legacy_task_store');
        // Cutover of nonempty legacy stores requires an explicit offline migration.
        // Default startup must not silently fork an active JSON writer's state.
        if (legacy.length) throw new Error('legacy_migration_required');
        db.prepare('INSERT INTO metadata VALUES (?, ?)').run('json-imported', 'true');
      }
      const result = fn(db);
      if (result && typeof result.then === 'function') throw new Error('async_transaction_not_supported');
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    } finally { db.close(); }
  }
  save(db, task) {
    db.prepare('INSERT INTO tasks VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
      .run(task.id, task.tenantId, JSON.stringify(task));
  }
  async read() {
    return this.transaction(db => db.prepare('SELECT body FROM tasks').all().map(row => JSON.parse(row.body)));
  }
  // Trusted operator provisioning only. No HTTP endpoint or client field can fund a budget.
  async setBudget(tenantId, allowanceCents) {
    if (typeof tenantId !== 'string' || !/^[a-zA-Z0-9:._-]{1,256}$/.test(tenantId) || !cents(allowanceCents)) {
      throw new Error('invalid_budget');
    }
    return this.transaction(db => {
      const prior = db.prepare('SELECT * FROM budgets WHERE tenant=?').get(tenantId);
      if (prior && allowanceCents < prior.reserved + prior.accounted) throw new Error('budget_below_committed');
      db.prepare('INSERT INTO budgets (tenant, allowance) VALUES (?, ?) '
        + 'ON CONFLICT(tenant) DO UPDATE SET allowance=excluded.allowance').run(tenantId, allowanceCents);
      return this.budgetIn(db, tenantId);
    });
  }
  budgetIn(db, tenantId) {
    const row = db.prepare('SELECT * FROM budgets WHERE tenant=?').get(tenantId);
    return row ? { allowanceCents: row.allowance, reservedCents: row.reserved,
      accountedCents: row.accounted, remainingCents: row.allowance - row.reserved - row.accounted } : null;
  }
  async budget(tenantId) { return this.transaction(db => this.budgetIn(db, tenantId)); }
  // Server-only adapter for the model provider's reserve/account contract.
  // Bind the authenticated tenant in trusted worker code, never from a model
  // request or client field. Pricing must be supplied by a trusted server policy
  // for the exact serialized request; unknown pricing must deny the request.
  // Hosted workers must bind the claimed task lease as well as the tenant.
  // The lease is checked inside the same transaction that reserves money.
  modelCostAuthorityForTenant(tenantId, estimateCeilingCents, lease = null) {
    if (typeof tenantId !== 'string' || !/^[a-zA-Z0-9:._-]{1,256}$/.test(tenantId)
      || typeof estimateCeilingCents !== 'function') throw new Error('invalid_model_cost_authority');
    if (lease !== null && (!lease || typeof lease.taskId !== 'string' || !lease.taskId
      || typeof lease.leaseToken !== 'string' || !lease.leaseToken)) throw new Error('invalid_model_task_lease');
    const boundLease = lease === null ? null : Object.freeze({ taskId: lease.taskId, leaseToken: lease.leaseToken });
    return Object.freeze({
      reserve: async ({ model, requestBody } = {}) => {
        if (typeof model !== 'string' || !model.trim() || typeof requestBody !== 'string') return null;
        let request;
        try { request = JSON.parse(requestBody); } catch { return null; }
        if (!request || request.model !== model || !Number.isSafeInteger(request.max_output_tokens)
          || request.max_output_tokens < 16 || request.max_output_tokens > 32768) return null;
        const ceilingCents = await estimateCeilingCents({ model, requestBody });
        return this.reserveModelRequest(tenantId, ceilingCents, boundLease);
      },
      account: async ({ id } = {}) => this.accountModelRequest(tenantId, id)
    });
  }
  // Internal trusted worker boundary only: the caller must authenticate the tenant
  // and compute a conservative ceiling for the exact request from trusted pricing.
  // Every attempt needs a fresh reservation; never fund from a client snapshot.
  async reserveModelRequest(tenantId, ceilingCents, lease = null) {
    if (typeof tenantId !== 'string' || !/^[a-zA-Z0-9:._-]{1,256}$/.test(tenantId)
      || !cents(ceilingCents) || ceilingCents < 1) return null;
    return this.transaction(db => {
      if (lease !== null) {
        const row = db.prepare('SELECT body FROM tasks WHERE id=? AND tenant=?').get(lease.taskId, tenantId);
        const task = row ? JSON.parse(row.body) : null;
        if (!task || task.status !== 'running' || task.accountingState !== 'reserved'
          || task.kind === 'prospect-review' || !lease.leaseToken || task.leaseToken !== lease.leaseToken
          || !(Date.parse(task.leaseUntil) > Date.now())) return null;
      }
      const budget = this.budgetIn(db, tenantId);
      if (!budget || !cents(budget.remainingCents) || ceilingCents > budget.remainingCents) return null;
      const id = randomUUID();
      db.prepare('INSERT INTO model_reservations VALUES (?, ?, ?, ?)').run(id, tenantId, ceilingCents, 'reserved');
      db.prepare('UPDATE budgets SET reserved=reserved+? WHERE tenant=?').run(ceilingCents, tenantId);
      return { id, reservedCents: ceilingCents };
    });
  }
  // Idempotent settlement at the reserved upper bound, not measured usage.
  // Uncertain or abandoned requests remain reserved pending explicit reconciliation.
  async accountModelRequest(tenantId, id) {
    if (typeof tenantId !== 'string' || typeof id !== 'string' || !id) return false;
    return this.transaction(db => {
      const row = db.prepare('SELECT * FROM model_reservations WHERE id=? AND tenant=?').get(id, tenantId);
      if (!row) return false;
      if (row.state === 'accounted_upper_bound') return true;
      if (row.state !== 'reserved' || !cents(row.ceiling) || row.ceiling < 1) return false;
      const budget = this.budgetIn(db, tenantId);
      if (!budget || budget.reservedCents < row.ceiling) return false;
      db.prepare('UPDATE budgets SET reserved=reserved-?, accounted=accounted+? WHERE tenant=?')
        .run(row.ceiling, row.ceiling, tenantId);
      db.prepare('UPDATE model_reservations SET state=? WHERE id=? AND tenant=?')
        .run('accounted_upper_bound', id, tenantId);
      return true;
    });
  }
  async submit(tenantId, request, limits = {}) {
    if (typeof tenantId !== 'string') return { ok: false, reason: 'unauthenticated' };
    return this.transaction(db => {
      const tasks = db.prepare('SELECT body FROM tasks WHERE tenant=?').all(tenantId).map(row => JSON.parse(row.body));
      const budget = this.budgetIn(db, tenantId);
      const reservationCents = limits.reservationCents;
      // Caller snapshots and request fields never establish or refill the durable allowance.
      const result = admitHostedTask({ tenantId, request, existing: tasks,
        limits: { maxActive: limits.maxActive, remainingCents: budget?.remainingCents || 0,
          allowProspectReview: limits.allowProspectReview === true } });
      if (!result.ok || result.duplicate) return result;
      if (!cents(reservationCents) || reservationCents < 1) return { ok: false, reason: 'invalid_reservation' };
      if (reservationCents > budget.remainingCents) return { ok: false, reason: 'budget_exhausted' };
      const now = new Date().toISOString();
      const task = { ...result.task, id: randomUUID(), createdAt: now, updatedAt: now, attempts: 0,
        reservationCents, accountingState: 'reserved',
        ...(result.task.kind === 'prospect-review' ? { costPolicy: 'local_only_v1' } : {}) };
      db.prepare('UPDATE budgets SET reserved=reserved+? WHERE tenant=?').run(reservationCents, tenantId);
      this.save(db, task);
      return { ok: true, duplicate: false, task };
    });
  }
  async get(tenantId, id) {
    return this.transaction(db => {
      const row = db.prepare('SELECT body FROM tasks WHERE id=? AND tenant=?').get(id, tenantId);
      const task = row ? JSON.parse(row.body) : null;
      return taskVisibleToTenant(task, tenantId) ? task : null;
    });
  }
  async cancel(tenantId, id) {
    return this.transaction(db => {
      const row = db.prepare('SELECT body FROM tasks WHERE id=? AND tenant=?').get(id, tenantId);
      const task = row ? JSON.parse(row.body) : null;
      if (!taskVisibleToTenant(task, tenantId)) return { ok: false, reason: 'not_found' };
      if (task.status === 'cancelled') return { ok: true, task, duplicate: true };
      if (!['queued', 'running'].includes(task.status)) return { ok: false, reason: 'task_terminal' };
      // Recovered paid/legacy tasks may already have incurred cost on an earlier attempt.
      if (task.accountingState === 'reserved' && localOnly(task)) {
        this.releaseLocalReservation(db, task);
      } else if (task.status === 'queued' && task.attempts === 0 && task.accountingState === 'reserved') {
        db.prepare('UPDATE budgets SET reserved=reserved-? WHERE tenant=?').run(task.reservationCents, tenantId);
        task.accountingState = 'released_unstarted';
      }
      task.status = 'cancelled';
      task.leaseUntil = null;
      task.leaseToken = null;
      task.updatedAt = new Date().toISOString();
      this.save(db, task);
      return { ok: true, task, duplicate: false };
    });
  }
  async claim(id, leaseMs = 60_000) {
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || leaseMs > 60_000) throw new Error('invalid_lease');
    return this.transaction(db => {
      const row = db.prepare('SELECT body FROM tasks WHERE id=?').get(id);
      const task = row ? JSON.parse(row.body) : null;
      // Legacy unbudgeted work cannot execute until explicitly reconciled by an operator.
      if (!task || task.status !== 'queued' || task.accountingState !== 'reserved') return null;
      task.status = 'running'; task.attempts += 1; task.leaseToken = randomUUID();
      task.leaseUntil = new Date(Date.now() + leaseMs).toISOString(); task.updatedAt = new Date().toISOString();
      this.save(db, task);
      return { ...task };
    });
  }
  // Called inside the task transaction only; never refund previously accounted work.
  releaseLocalReservation(db, task) {
    if (!localOnly(task) || task.accountingState !== 'reserved' || !cents(task.reservationCents) || task.reservationCents < 1) throw new Error('invalid_local_reservation');
    const updated = db.prepare('UPDATE budgets SET reserved=reserved-? WHERE tenant=? AND reserved>=?')
      .run(task.reservationCents, task.tenantId, task.reservationCents);
    if (updated.changes !== 1) throw new Error('local_reservation_missing');
    task.accountingState = 'released_local_only';
    task.usage = { accountedCents: 0, costBasis: 'local_only_v1' };
  }
  async complete(id, result, leaseToken) {
    return this.transaction(db => {
      const row = db.prepare('SELECT body FROM tasks WHERE id=?').get(id);
      const task = row ? JSON.parse(row.body) : null;
      if (!task || task.status !== 'running' || !leaseToken || task.leaseToken !== leaseToken
        || Date.parse(task.leaseUntil) <= Date.now() || task.accountingState !== 'reserved') return false;
      if (localOnly(task)) {
        this.releaseLocalReservation(db, task);
      } else {
        // Conservatively account the full ceiling, never label it measured provider usage.
        db.prepare('UPDATE budgets SET reserved=reserved-?, accounted=accounted+? WHERE tenant=?')
          .run(task.reservationCents, task.reservationCents, task.tenantId);
        task.accountingState = 'accounted_upper_bound';
        task.usage = { accountedCents: task.reservationCents, costBasis: 'reserved_upper_bound' };
      }
      task.status = 'completed'; task.result = String(result).slice(0, 4000);
      task.leaseUntil = null; task.leaseToken = null; task.updatedAt = new Date().toISOString();
      this.save(db, task);
      return true;
    });
  }
  async recoverExpired(now = Date.now()) {
    return this.transaction(db => {
      let recovered = 0;
      for (const row of db.prepare('SELECT body FROM tasks').all()) {
        const task = JSON.parse(row.body);
        if (task.status === 'running' && Date.parse(task.leaseUntil) <= now) {
          task.status = task.attempts >= 3 ? 'failed' : 'queued';
          task.leaseUntil = null; task.leaseToken = null; task.updatedAt = new Date(now).toISOString();
          // Keep capacity reserved during retries. Unknown cost stays reserved even on failure.
          if (task.status === 'failed' && localOnly(task) && task.accountingState === 'reserved') this.releaseLocalReservation(db, task);
          this.save(db, task); recovered++;
        }
      }
      return recovered;
    });
  }
}
