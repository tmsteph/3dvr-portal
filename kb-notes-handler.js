// KB Notes — Stage 11 Phase A1 handler DRAFT (Goal 51) — NOT deployed.
// Prepared 2026-12-17 (goal-progress tick) for the portal self-host dispatch:
// a new api/ file whose default export is one (req, res) handler, dispatched
// by pathname /api/kb-notes and /api/kb-notes/<slug>.
// GET routes ONLY (Phase A is read-only). Writes stay Phase B.
// Manifest gate (added 2026-12-17, per the Stage 11 design): the handler
// serves only files present in the last completed manifest (manifest.json
// in the notes dir, written by kb-notes-manifest.mjs) whose current md5
// still equals the manifest entry. No manifest -> 503, fail closed.
// Session gate: every route, including list, requires a signed-in identity.
// The default identity reader mirrors the Stage 11 design note for
// api/session.js readSessionIdentity(): parse the `portalIdentity` cookie,
// return null when absent, unparseable, or signedIn === false. At deploy
// time the handler should be wired to the portal's own readSessionIdentity
// import instead of this local mirror; createKbNotesHandler accepts an
// injected readIdentity so tests and that wiring use the exact same code.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { listNotes, readNote, NOTES_DIR } from './kb-notes-core.js';

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

// Load the last completed manifest as a slug -> md5 map.
// Returns null when the manifest is missing or unparseable (fail closed).
export async function loadManifestMap(manifestPath) {
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (!manifest || !Array.isArray(manifest.entries)) return null;
    const map = new Map();
    for (const e of manifest.entries) {
      if (e && typeof e.slug === 'string' && typeof e.md5 === 'string') map.set(e.slug, e.md5);
    }
    return map;
  } catch { return null; }
}

async function fileMd5(dir, slug) {
  const buf = await readFile(path.join(dir, slug + '.md'));
  return createHash('md5').update(buf).digest('hex');
}

export function readPortalIdentity(req) {
  const header = req && req.headers && req.headers.cookie;
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== 'portalIdentity') continue;
    try {
      const value = JSON.parse(decodeURIComponent(part.slice(eq + 1).trim()));
      if (!value || value.signedIn === false) return null;
      return value;
    } catch { return null; }
  }
  return null;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

export function createKbNotesHandler({ readIdentity = readPortalIdentity, dir = NOTES_DIR, manifestPath = null } = {}) {
  const manifestFile = manifestPath || path.join(dir, 'manifest.json');
  return async function kbNotesHandler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const viaSession = url.pathname === '/api/session' && url.searchParams.get('route') === 'kb-notes';
      const sessionSlug = viaSession ? url.searchParams.get('slug') : null;
      const isList = url.pathname === '/api/kb-notes' || url.pathname === '/api/kb-notes/' || (viaSession && !sessionSlug);
      const m = url.pathname.match(/^\/api\/kb-notes\/([^/]+)$/) || (sessionSlug ? [null, sessionSlug] : null);
      if (!isList && !m) return sendJson(res, 404, { error: 'not found' });
      // Gate first, before any method or slug handling: guests get nothing.
      if (!readIdentity(req)) return sendJson(res, 401, { error: 'signed-in identity required' });
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
      // Manifest gate: no completed manifest, nothing served.
      const manifest = await loadManifestMap(manifestFile);
      if (!manifest) return sendJson(res, 503, { error: 'manifest unavailable' });
      if (isList) {
        const notes = await listNotes(dir);
        const served = [];
        for (const note of notes) {
          if (!manifest.has(note.slug)) continue;
          try {
            if (await fileMd5(dir, note.slug) === manifest.get(note.slug)) served.push(note);
          } catch { /* file vanished mid-list: skip it */ }
        }
        return sendJson(res, 200, served);
      }
      const slug = decodeURIComponent(m[1]);
      if (!SLUG_RE.test(slug)) return sendJson(res, 400, { error: 'invalid slug' });
      if (!manifest.has(slug)) return sendJson(res, 404, { error: 'note not in manifest' });
      let md5;
      try { md5 = await fileMd5(dir, slug); }
      catch { return sendJson(res, 404, { error: 'note not in manifest' }); }
      if (md5 !== manifest.get(slug)) return sendJson(res, 404, { error: 'note content does not match manifest' });
      try {
        return sendJson(res, 200, await readNote(slug, dir));
      } catch (e) {
        return sendJson(res, e.message === 'invalid slug' ? 400 : 404, { error: e.message });
      }
    } catch (e) {
      return sendJson(res, 500, { error: String((e && e.message) || e) });
    }
  };
}

export default createKbNotesHandler();
