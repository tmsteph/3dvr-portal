import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// Shareable schedule behind an unguessable link (Google-Docs style).
// The page shell carries no schedule data. This handler only returns the
// schedule JSON (stored outside the repo on the server) after the caller's
// key hashes to the configured SHA-256. Only the hash lives in server env;
// the key itself is never stored server-side or logged here.

const DEFAULT_DATA_FILE = '/home/debian/.3dvr/schedule-share/schedule.json';

function sha256Hex(value) {
  return createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

export function keyMatches(providedKey, expectedHashHex) {
  const expected = String(expectedHashHex || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) return false;
  const actual = Buffer.from(sha256Hex(providedKey), 'hex');
  const wanted = Buffer.from(expected, 'hex');
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.end(JSON.stringify(payload));
}

export function createScheduleShareHandler({
  tokenHash = process.env.SCHEDULE_SHARE_TOKEN_HASH,
  dataFile = process.env.SCHEDULE_SHARE_DATA_FILE || DEFAULT_DATA_FILE,
  readDataFile = readFile
} = {}) {
  return async function scheduleShareHandler(req, res) {
    if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }
    const providedKey = req.headers?.['x-schedule-key'] || '';
    if (!keyMatches(providedKey, tokenHash)) {
      // Generic locked response: reveals nothing about the schedule.
      return sendJson(res, 404, { error: 'Not found' });
    }
    try {
      const raw = await readDataFile(dataFile, 'utf8');
      const data = JSON.parse(raw);
      return sendJson(res, 200, data);
    } catch {
      return sendJson(res, 503, { error: 'Schedule unavailable' });
    }
  };
}

export default createScheduleShareHandler();
