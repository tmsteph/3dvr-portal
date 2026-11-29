// HTTP handler for the 3DVR Names API, wired into the self-host server as
// /api/names/{check,claim,release,mine,tls-ask}.
//
// Auth follows the portal's existing signed-proof pattern exactly: the page
// builds a proof with createSignedPortalProof('portal-names', <action>,
// extra) from operator/forge.js, and this handler verifies it with
// verifySignedSeaPayload from src/auth/sea.js — the same verifier behind
// /api/session and operator developer access. The claim details (name,
// target) travel inside the signed proof, not just the request body, so a
// proof can only ever claim exactly what its owner signed.

import { resolveSeaAuthMaxAgeMs, verifySignedSeaPayload } from '../auth/sea.js';
import { addNameDnsRecord, removeNameDnsRecord } from './dns.js';
import { createNameRegistry } from './registry.js';
import {
  fqdnForName,
  nameFromHost,
  normalizeName,
  validateRedirectUrl
} from './validation.js';

export const NAMES_AUTH_SCOPE = 'portal-names';
export const NAMES_ACTIONS = {
  claim: 'names-claim',
  release: 'names-release',
  mine: 'names-mine'
};

const PROOF_MESSAGES = {
  missing: 'Sign in with your portal account to use Names.',
  verifyError: 'Refresh your portal sign-in and try again.',
  invalid: 'Refresh your portal sign-in and try again.',
  wrongScope: 'Names proof had the wrong scope.',
  wrongPub: 'Names proof did not match this portal account.',
  missingTimestamp: 'Names proof was missing a timestamp.',
  expired: 'Names proof expired. Refresh your sign-in and try again.',
  wrongOrigin: 'Names proof was issued for a different portal origin.'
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

function routeFromRequest(req) {
  const routed = normalizeText(req?.query?.route);
  if (routed) return routed;
  try {
    const pathname = new URL(req?.url || '/', 'http://localhost').pathname;
    return pathname.split('/').filter(Boolean).at(-1) || '';
  } catch {
    return '';
  }
}

export function createNamesHandler(options = {}) {
  const config = options.config || process.env;
  const registry = options.registry || createNameRegistry({ config });
  const verify = options.verify || verifySignedSeaPayload;
  const addDns = options.addDns || addNameDnsRecord;
  const removeDns = options.removeDns || removeNameDnsRecord;

  // The registry serializes its own mutations, but DNS changes are external
  // calls that happen after the registry write. Without a per-name lock, a
  // release could still be awaiting DNS cleanup while the same name is
  // re-claimed and gets its A record created; the stale cleanup would then
  // delete the new owner's record (DNS removal matches on name and target,
  // which every claim shares). Serialize the whole claim/release DNS
  // lifecycle per name so a name's lifecycle never overlaps itself.
  const nameChains = new Map();
  function withNameLifecycle(name, job) {
    const key = normalizeName(name);
    const previous = nameChains.get(key) || Promise.resolve();
    const run = previous.then(job, job);
    const tail = run.catch(() => {});
    nameChains.set(key, tail);
    tail.finally(() => {
      if (nameChains.get(key) === tail) nameChains.delete(key);
    });
    return run;
  }

  async function authenticate(req, proof, action) {
    const result = await verify(proof, {
      scope: NAMES_AUTH_SCOPE,
      expectedOrigin: normalizeText(proof?.origin || getRequestOrigin(req) || config.PORTAL_ORIGIN),
      config,
      maxAgeMs: resolveSeaAuthMaxAgeMs(config),
      messages: PROOF_MESSAGES
    });
    if (!result?.ok) return result || { ok: false, reason: PROOF_MESSAGES.invalid };
    if (normalizeText(result.verified?.action) !== action) {
      return { ok: false, reason: 'Names proof was made for a different action.' };
    }
    return result;
  }

  async function handleCheck(req, res) {
    const result = await registry.check(req?.query?.name);
    return res.status(200).json({
      ok: true,
      name: result.name,
      fqdn: result.name ? fqdnForName(result.name) : '',
      status: result.status,
      reason: result.reason || ''
    });
  }

  async function handleTlsAsk(req, res) {
    // Caddy on-demand TLS gate: 200 only for a claimed member name, so a
    // certificate is never issued for a name nobody holds.
    const label = nameFromHost(req?.query?.domain);
    const record = label ? await registry.get(label) : null;
    if (record) return res.status(200).json({ ok: true });
    return res.status(404).json({ ok: false, error: 'Name is not claimed.' });
  }

  async function handleClaim(req, res) {
    const body = req?.body && typeof req.body === 'object' ? req.body : {};
    const auth = await authenticate(req, body, NAMES_ACTIONS.claim);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.reason || PROOF_MESSAGES.invalid });

    const name = normalizeName(auth.verified?.name);
    const targetType = normalizeText(auth.verified?.targetType);
    if (!name || normalizeName(body.name) !== name) {
      return res.status(400).json({ ok: false, error: 'Claim details did not match the signed proof.' });
    }
    if (targetType !== 'space' && targetType !== 'redirect') {
      return res.status(400).json({ ok: false, error: 'Choose where the name should point.' });
    }
    let targetUrl = '';
    if (targetType === 'redirect') {
      const verdict = validateRedirectUrl(auth.verified?.targetUrl);
      if (!verdict.ok) return res.status(400).json({ ok: false, error: verdict.reason });
      targetUrl = verdict.url;
    }

    return withNameLifecycle(name, async () => {
      const claimed = await registry.claim({
        name,
        ownerPub: auth.identity.pub,
        ownerAlias: auth.identity.alias || '',
        targetType,
        targetUrl,
        dnsStatus: 'pending'
      });
      if (!claimed.ok) {
        return res.status(claimed.status === 'claimed' ? 409 : 400)
          .json({ ok: false, status: claimed.status, error: claimed.reason });
      }

      // DNS is best-effort: a failure leaves dnsStatus 'pending' and never
      // fails the claim itself.
      const dnsStatus = await addDns({ name, config });
      let record = claimed.record;
      if (dnsStatus === 'active') {
        record = (await registry.updateDnsStatus(name, 'active')) || { ...record, dnsStatus };
      }
      return res.status(201).json({ ok: true, claim: record });
    });
  }

  async function handleRelease(req, res) {
    const body = req?.body && typeof req.body === 'object' ? req.body : {};
    const auth = await authenticate(req, body, NAMES_ACTIONS.release);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.reason || PROOF_MESSAGES.invalid });

    const name = normalizeName(auth.verified?.name);
    if (!name || normalizeName(body.name) !== name) {
      return res.status(400).json({ ok: false, error: 'Release details did not match the signed proof.' });
    }
    return withNameLifecycle(name, async () => {
      const released = await registry.release({ name, ownerPub: auth.identity.pub });
      if (!released.ok) {
        return res.status(released.status === 'forbidden' ? 403 : 404)
          .json({ ok: false, status: released.status, error: released.reason });
      }
      // Only remove DNS while the name is positively unclaimed. A record
      // present now is a newer claim (this release just removed the old
      // one), possibly made outside this handler's lock, and its A record
      // must survive. If current ownership cannot be verified, fail closed
      // and leave DNS alone; a leftover record is an ops cleanup item.
      let current = null;
      let currentKnown = true;
      try {
        current = await registry.get(name);
      } catch {
        currentKnown = false;
      }
      if (currentKnown && !current) {
        await removeDns({ name, config });
      }
      return res.status(200).json({ ok: true, released: name, fqdn: fqdnForName(name) });
    });
  }

  async function handleMine(req, res) {
    // The page posts the proof in the body; a plain GET may carry it in the
    // query string instead. Both end up in the same verification.
    const proof = req?.method === 'GET'
      ? {
        authProof: req?.query?.authProof,
        authPub: req?.query?.authPub,
        origin: req?.query?.origin
      }
      : (req?.body && typeof req.body === 'object' ? req.body : {});
    const auth = await authenticate(req, proof, NAMES_ACTIONS.mine);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.reason || PROOF_MESSAGES.invalid });
    const names = await registry.listByOwner(auth.identity.pub);
    return res.status(200).json({ ok: true, names });
  }

  return async function namesHandler(req, res) {
    const route = routeFromRequest(req);
    if (route === 'check') {
      if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
      return handleCheck(req, res);
    }
    if (route === 'tls-ask') {
      if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
      return handleTlsAsk(req, res);
    }
    if (route === 'claim') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
      return handleClaim(req, res);
    }
    if (route === 'release') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
      return handleRelease(req, res);
    }
    if (route === 'mine') {
      if (req.method !== 'GET' && req.method !== 'POST') {
        return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
      }
      return handleMine(req, res);
    }
    return res.status(404).json({ ok: false, error: 'Unknown names route.' });
  };
}
