// HTTP handler for the private finance dashboard snapshot, wired into the
// self-host server as /api/finance/snapshot.
//
// Privacy model: the snapshot JSON lives OUTSIDE the release/web root, in
// the production state dir alongside the names registry, so the static
// server can never serve it and no URL guess can reach it. This handler is
// the only reader, and it answers only a caller who proves ownership of a
// portal account on the finance access list:
//   - the page builds a proof with
//     createSignedPortalProof('portal-finance', 'finance-snapshot') from
//     operator/forge.js — the portal's existing signed-proof pattern, the
//     same one Names uses — and
//   - this handler verifies it with verifySignedSeaPayload from
//     src/auth/sea.js, then checks the verified account pub against
//     finance-access.json in the state dir.
// Everything fails closed: no access file -> 503, an account that is not
// listed -> 403, no snapshot yet -> 404.

import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSeaAuthMaxAgeMs, verifySignedSeaPayload } from '../auth/sea.js';

export const FINANCE_AUTH_SCOPE = 'portal-finance';
export const FINANCE_ACTION = 'finance-snapshot';

const PROOF_MESSAGES = {
  missing: 'Sign in with your portal account to see the finance dashboard.',
  verifyError: 'Refresh your portal sign-in and try again.',
  invalid: 'Refresh your portal sign-in and try again.',
  wrongScope: 'Finance proof had the wrong scope.',
  wrongPub: 'Finance proof did not match this portal account.',
  missingTimestamp: 'Finance proof was missing a timestamp.',
  expired: 'Finance proof expired. Refresh your sign-in and try again.',
  wrongOrigin: 'Finance proof was issued for a different portal origin.'
};

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function getRequestOrigin(req) {
  const forwardedProto = normalizeText(req?.headers?.['x-forwarded-proto'] || req?.headers?.['X-Forwarded-Proto']);
  const forwardedHost = normalizeText(req?.headers?.['x-forwarded-host'] || req?.headers?.['X-Forwarded-Host']);
  const host = forwardedHost || normalizeText(req?.headers?.host || req?.headers?.Host);
  const protocol = forwardedProto || (host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https');
  return host ? `${protocol}://${host}` : '';
}

export function resolveFinanceSnapshotPath(config = process.env) {
  const configured = String(config?.FINANCE_SNAPSHOT_PATH || '').trim();
  if (configured) return configured;
  if (String(config?.PORTAL_RELEASE_SHA || '').trim()) {
    return '/opt/3dvr-portal-production/state/finance-snapshot.json';
  }
  return join(tmpdir(), '3dvr-finance-snapshot.json');
}

export function resolveFinanceAccessPath(config = process.env) {
  const configured = String(config?.FINANCE_ACCESS_PATH || '').trim();
  if (configured) return configured;
  if (String(config?.PORTAL_RELEASE_SHA || '').trim()) {
    return '/opt/3dvr-portal-production/state/finance-access.json';
  }
  return join(tmpdir(), '3dvr-finance-access.json');
}

export function createFinanceHandler(options = {}) {
  const config = options.config || process.env;
  const verify = options.verify || verifySignedSeaPayload;
  const snapshotPath = options.snapshotPath || resolveFinanceSnapshotPath(config);
  const accessPath = options.accessPath || resolveFinanceAccessPath(config);
  const read = options.readFile || ((path) => readFile(path, 'utf8'));

  return async function financeHandler(req, res) {
    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, error: 'Use POST with a signed portal proof.' });
    }

    const body = req?.body && typeof req.body === 'object' ? req.body : {};
    const auth = await verify(body, {
      scope: FINANCE_AUTH_SCOPE,
      expectedOrigin: normalizeText(body?.origin || getRequestOrigin(req) || config.PORTAL_ORIGIN),
      config,
      maxAgeMs: resolveSeaAuthMaxAgeMs(config),
      messages: PROOF_MESSAGES
    });
    if (!auth?.ok) {
      return res.status(401).json({ ok: false, error: auth?.reason || PROOF_MESSAGES.invalid });
    }
    if (normalizeText(auth.verified?.action) !== FINANCE_ACTION) {
      return res.status(401).json({ ok: false, error: 'Finance proof was made for a different action.' });
    }

    let access;
    try {
      access = JSON.parse(await read(accessPath));
    } catch {
      return res.status(503).json({ ok: false, error: 'Finance dashboard is not configured on this server.' });
    }
    const pubs = Array.isArray(access?.pubs)
      ? access.pubs.map(normalizeText).filter(Boolean)
      : [];
    if (!pubs.includes(normalizeText(auth.identity?.pub))) {
      return res.status(403).json({ ok: false, error: 'This portal account is not on the finance access list.' });
    }

    let raw;
    try {
      raw = await read(snapshotPath);
    } catch {
      return res.status(404).json({ ok: false, error: 'No finance snapshot has been generated yet.' });
    }
    let snapshot;
    try {
      snapshot = JSON.parse(raw);
    } catch {
      return res.status(500).json({ ok: false, error: 'The finance snapshot on this server is unreadable.' });
    }

    if (typeof res.setHeader === 'function') {
      res.setHeader('Cache-Control', 'no-store');
    }
    return res.status(200).json(snapshot);
  };
}
