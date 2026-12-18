// Store for one-click sample sites: one JSON file holding every generated
// sample, kept alongside the names registry in the durable state area so
// samples survive portal releases (they are state, not release content).
//
// Path resolution mirrors src/names/registry.js (first hit wins):
//   1. SAMPLE_SITES_PATH env var.
//   2. /opt/3dvr-portal-production/state/sample-sites.json for production
//      self-host releases (PORTAL_RELEASE_SHA set).
//   3. A file in the OS temp dir for local development.
//
// Writes are atomic (temp file, then rename) and serialized in-process,
// the same discipline as the names registry.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fqdnForName, normalizeName } from '../names/validation.js';

export function resolveSampleSitesPath(config = process.env) {
  const configured = String(config?.SAMPLE_SITES_PATH || '').trim();
  if (configured) return configured;
  if (String(config?.PORTAL_RELEASE_SHA || '').trim()) {
    return '/opt/3dvr-portal-production/state/sample-sites.json';
  }
  return join(tmpdir(), '3dvr-sample-sites.json');
}

function emptyStore() {
  return { version: 1, samples: {} };
}

export function createSampleStore(options = {}) {
  const storePath = options.path || resolveSampleSitesPath(options.config || process.env);
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  let queue = Promise.resolve();
  const enqueue = (job) => {
    const run = queue.then(job, job);
    queue = run.catch(() => {});
    return run;
  };

  async function load() {
    try {
      const parsed = JSON.parse(await readFile(storePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.samples && typeof parsed.samples === 'object') {
        return { version: 1, samples: parsed.samples };
      }
    } catch {
      // A missing or unreadable store reads as empty; creations recreate it.
    }
    return emptyStore();
  }

  async function save(data) {
    await mkdir(dirname(storePath), { recursive: true });
    const tempPath = `${storePath}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tempPath, storePath);
  }

  const snapshot = record => (record ? { ...record } : null);

  async function get(name) {
    const data = await load();
    return snapshot(data.samples[normalizeName(name)] || null);
  }

  async function create(record = {}) {
    return enqueue(async () => {
      const name = normalizeName(record.name);
      if (!name) return null;
      const data = await load();
      if (data.samples[name]) return snapshot(data.samples[name]);
      const stored = {
        ...record,
        name,
        fqdn: fqdnForName(name),
        createdAt: record.createdAt || now().toISOString()
      };
      data.samples[name] = stored;
      await save(data);
      return snapshot(stored);
    });
  }

  async function listByCreator(creatorPub) {
    if (!creatorPub) return [];
    const data = await load();
    return Object.values(data.samples)
      .filter(record => record.creatorPub === creatorPub)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(snapshot);
  }

  return { path: storePath, get, create, listByCreator };
}
