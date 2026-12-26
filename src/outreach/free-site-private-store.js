import { accessSync, constants, lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createFreeSiteIntakeStore } from './free-site-intake-store.js';

// Draft startup primitive. Deployment must pre-provision a private directory
// and regular database file under the service account, outside all release trees.
// Never create a missing file or fall back to an in-memory database.
export function openPrivateFreeSiteStore({ databasePath, releaseRoot }) {
  if (typeof databasePath !== 'string' || !isAbsolute(databasePath)
    || typeof releaseRoot !== 'string' || !isAbsolute(releaseRoot)
    || typeof process.getuid !== 'function') {
    throw new Error('Private free-site storage configuration is required');
  }
  const path = resolve(databasePath);
  const root = realpathSync(releaseRoot);
  const rel = relative(root, path);
  if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))) {
    throw new Error('Free-site storage must be outside the release tree');
  }
  const parent = dirname(path);
  // Require canonical paths and refuse final-component or ancestor symlinks.
  if (realpathSync(path) !== path || realpathSync(parent) !== parent) {
    throw new Error('Free-site storage path must be canonical');
  }
  const dir = lstatSync(parent);
  const file = lstatSync(path);
  const uid = process.getuid();
  if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o777) !== 0o700
    || !file.isFile() || file.uid !== uid || (file.mode & 0o777) !== 0o600 || file.nlink !== 1) {
    throw new Error('Free-site storage must be private and service-owned');
  }
  accessSync(parent, constants.R_OK | constants.W_OK | constants.X_OK);
  accessSync(path, constants.R_OK | constants.W_OK);
  // SQLite may consume or remove recovery files when the connection opens.
  // Inspect them first, without following links or modifying existing files.
  for (const suffix of ['-journal', '-wal', '-shm']) {
    let sidecar;
    try {
      sidecar = lstatSync(path + suffix);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!sidecar.isFile() || sidecar.uid !== uid || (sidecar.mode & 0o777) !== 0o600
      || sidecar.nlink !== 1) {
      throw new Error('Free-site SQLite recovery files must be private and service-owned');
    }
  }
  const db = new DatabaseSync(path);
  try {
    // Force a write transaction before accepting requests; leave no probe table.
    db.exec('BEGIN IMMEDIATE');
    try {
      const probe = 'free_site_startup_probe_' + randomUUID().replace(/-/g, '');
      db.exec('CREATE TABLE ' + probe + ' (value INTEGER)');
      db.exec('INSERT INTO ' + probe + ' VALUES (1)');
    } finally {
      db.exec('ROLLBACK');
    }
    const store = createFreeSiteIntakeStore(db);
    return { store, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
