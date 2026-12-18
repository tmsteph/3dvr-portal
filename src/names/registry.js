// Registry store for 3DVR Names: one JSON file holding every claimed name.
//
// Path resolution (first hit wins):
//   1. NAMES_REGISTRY_PATH env var.
//   2. /opt/3dvr-portal-production/state/names-registry.json when running a
//      production self-host release (PORTAL_RELEASE_SHA set), alongside the
//      other durable server state such as the rate-limit database. This is
//      deliberately outside the release directory so deploys never replace
//      the registry and the static server never serves it.
//   3. A file in the OS temp dir for local development.
//
// Writes are atomic (write a temp file, then rename over the registry) and
// serialized in-process, so a crash mid-write can never tear the file.
//
// Loads fail closed: only a missing file means "no claims yet". A registry
// that exists but cannot be read or parsed raises an error instead of
// reading as empty, because treating it as empty would let the next claim
// save over every existing ownership record.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fqdnForName, normalizeName, validateName } from './validation.js';

export function resolveNamesRegistryPath(config = process.env) {
  const configured = String(config?.NAMES_REGISTRY_PATH || '').trim();
  if (configured) return configured;
  if (String(config?.PORTAL_RELEASE_SHA || '').trim()) {
    return '/opt/3dvr-portal-production/state/names-registry.json';
  }
  return join(tmpdir(), '3dvr-names-registry.json');
}

function emptyRegistry() {
  return { version: 1, names: {} };
}

export function createNameRegistry(options = {}) {
  const registryPath = options.path || resolveNamesRegistryPath(options.config || process.env);
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  let queue = Promise.resolve();
  const enqueue = (job) => {
    const run = queue.then(job, job);
    queue = run.catch(() => {});
    return run;
  };

  function loadError(problem, cause) {
    const error = new Error(
      `Names registry at ${registryPath} ${problem}; refusing to use it so existing claims are not lost.`
    );
    error.code = 'NAMES_REGISTRY_LOAD_FAILED';
    error.statusCode = 503;
    if (cause) error.cause = cause;
    return error;
  }

  async function load() {
    let raw;
    try {
      raw = await readFile(registryPath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return emptyRegistry();
      throw loadError('could not be read', error);
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw loadError('does not contain valid JSON', error);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || !parsed.names || typeof parsed.names !== 'object' || Array.isArray(parsed.names)) {
      throw loadError('does not match the expected { names: { ... } } shape');
    }
    return { version: 1, names: parsed.names };
  }

  async function save(data) {
    await mkdir(dirname(registryPath), { recursive: true });
    const tempPath = `${registryPath}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tempPath, registryPath);
  }

  const snapshot = record => (record ? { ...record } : null);

  async function get(name) {
    const data = await load();
    return snapshot(data.names[normalizeName(name)] || null);
  }

  // status: 'available' | 'reserved' | 'claimed' | 'invalid'
  async function check(name) {
    const verdict = validateName(name);
    if (!verdict.ok) {
      return { name: verdict.name, status: verdict.status, reason: verdict.reason, record: null };
    }
    const record = await get(verdict.name);
    if (record) {
      return { name: verdict.name, status: 'claimed', reason: 'That name already has a home.', record };
    }
    return { name: verdict.name, status: 'available', reason: '', record: null };
  }

  async function claim({ name, ownerPub, ownerAlias = '', targetType, targetUrl = '', dnsStatus = 'pending' } = {}) {
    return enqueue(async () => {
      const verdict = validateName(name);
      if (!verdict.ok) return { ok: false, status: verdict.status, reason: verdict.reason, record: null };
      if (!ownerPub) return { ok: false, status: 'invalid', reason: 'A claim needs an owner.', record: null };
      // 'sample' is reserved for server-created one-click sample sites
      // (src/samples/handler.js); the member-facing names handler still
      // only accepts 'space' and 'redirect' from signed claims.
      if (targetType !== 'space' && targetType !== 'redirect' && targetType !== 'sample') {
        return { ok: false, status: 'invalid', reason: 'Choose where the name should point.', record: null };
      }
      const data = await load();
      const existing = data.names[verdict.name];
      if (existing) {
        return { ok: false, status: 'claimed', reason: 'That name was just claimed by someone else.', record: snapshot(existing) };
      }
      const stamp = now().toISOString();
      const record = {
        name: verdict.name,
        fqdn: fqdnForName(verdict.name),
        ownerPub,
        ownerAlias,
        targetType,
        ...(targetType === 'redirect' ? { targetUrl } : {}),
        dnsStatus,
        createdAt: stamp,
        updatedAt: stamp
      };
      data.names[verdict.name] = record;
      await save(data);
      return { ok: true, status: 'claimed', reason: '', record: snapshot(record) };
    });
  }

  async function updateDnsStatus(name, dnsStatus) {
    return enqueue(async () => {
      const data = await load();
      const record = data.names[normalizeName(name)];
      if (!record) return null;
      record.dnsStatus = dnsStatus;
      record.updatedAt = now().toISOString();
      await save(data);
      return snapshot(record);
    });
  }

  async function release({ name, ownerPub } = {}) {
    return enqueue(async () => {
      const key = normalizeName(name);
      const data = await load();
      const existing = data.names[key];
      if (!existing) return { ok: false, status: 'not-found', reason: 'That name is not claimed.', record: null };
      if (existing.ownerPub !== ownerPub) {
        return { ok: false, status: 'forbidden', reason: 'Only the person who claimed this name can release it.', record: null };
      }
      delete data.names[key];
      await save(data);
      return { ok: true, status: 'released', reason: '', record: snapshot(existing) };
    });
  }

  async function listByOwner(ownerPub) {
    const data = await load();
    return Object.values(data.names)
      .filter(record => record.ownerPub === ownerPub)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(snapshot);
  }

  return { path: registryPath, get, check, claim, release, listByOwner, updateDnsStatus };
}
