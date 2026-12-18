// HTTP handler for one-click sample sites, wired into the self-host server
// as /api/samples/create.
//
// One POST, no form: the server generates a readable random name, registers
// it in the names registry with targetType 'sample' (so member claims can
// never take it and it can never take a member name), stores the sample
// content in the durable state area, kicks off the same best-effort DNS
// step member claims use, and answers with the live URL.
//
// Identity is a cosmetic hint, on purpose: the free page may pass the
// signed-in visitor's public key and alias so the sample can carry their
// name. A public key is public, and the hint grants nothing — claiming a
// real name still goes through the signed names flow. Creation is rate
// limited per source and globally through the shared public-request
// protection, and every creation is audit-logged like the free-site intake.

import { addNameDnsRecord } from '../names/dns.js';
import { createNameRegistry } from '../names/registry.js';
import { fqdnForName } from '../names/validation.js';
import { buildSampleContent, generateSampleName, pickTrade, sanitizeDisplayName, tradeById } from './content.js';
import { createSampleStore } from './store.js';

function routeFromRequest(req) {
  const routed = typeof req?.query?.route === 'string' ? req.query.route.trim() : '';
  if (routed) return routed;
  try {
    const pathname = new URL(req?.url || '/', 'http://localhost').pathname;
    return pathname.split('/').filter(Boolean).at(-1) || '';
  } catch {
    return '';
  }
}

function sanitizePub(value) {
  const pub = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9._-]{20,200}$/.test(pub) ? pub : '';
}

export function createSampleSitesHandler(options = {}) {
  const config = options.config || process.env;
  const registry = options.registry || createNameRegistry({ config });
  const store = options.store || createSampleStore({ config });
  const protection = options.protection || null;
  const sourceFor = typeof options.sourceFor === 'function' ? options.sourceFor : () => 'unknown';
  const addDns = options.addDns || addNameDnsRecord;
  const audit = typeof options.audit === 'function' ? options.audit : () => {};
  const random = typeof options.random === 'function' ? options.random : Math.random;

  async function handleCreate(req, res) {
    if (protection) {
      let retryAfter = 0;
      try {
        retryAfter = protection.consume([
          { key: `sample-create:ip:${sourceFor(req)}`, limit: 5, windowMs: 600_000 },
          { key: 'sample-create:global', limit: 240, windowMs: 3_600_000 }
        ]);
      } catch {
        return res.status(503).json({ ok: false, error: 'The sample builder is having a moment. Try again shortly.' });
      }
      if (retryAfter) {
        if (typeof res.setHeader === 'function') res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({ ok: false, error: 'So many samples are being built right now. Give it a minute and tap again.' });
      }
    }

    const body = req?.body && typeof req.body === 'object' ? req.body : {};
    const pub = sanitizePub(body.pub);
    const displayName = sanitizeDisplayName(typeof body.alias === 'string' ? body.alias : '');
    const trade = tradeById(typeof body.trade === 'string' ? body.trade : '') || pickTrade(random);

    let claimed = null;
    let name = '';
    for (let attempt = 0; attempt < 10 && !claimed; attempt += 1) {
      name = generateSampleName(random);
      const verdict = await registry.check(name);
      if (verdict.status !== 'available') continue;
      const result = await registry.claim({
        name,
        ownerPub: pub || 'sample-anonymous',
        ownerAlias: displayName,
        targetType: 'sample',
        dnsStatus: 'pending'
      });
      if (result.ok) claimed = result.record;
    }
    if (!claimed) {
      return res.status(503).json({ ok: false, error: 'We could not find a free address just now. Try again in a moment.' });
    }

    const content = buildSampleContent({ name, trade, displayName });
    await store.create({ ...content, name, creatorPub: pub, creatorAlias: displayName });

    // DNS is best-effort, exactly like a member claim: without a DNS token
    // the name stays 'pending' and catches up later instead of failing.
    let dnsStatus = 'pending';
    try {
      dnsStatus = await addDns({ name, config });
    } catch {
      dnsStatus = 'pending';
    }
    if (dnsStatus === 'active') {
      await registry.updateDnsStatus(name, 'active').catch(() => {});
    }

    audit({ event: 'sample-site-create', name, trade: trade.id, signedIn: Boolean(pub), dnsStatus });
    const fqdn = fqdnForName(name);
    return res.status(201).json({
      ok: true,
      name,
      fqdn,
      url: `https://${fqdn}/`,
      trade: trade.id,
      businessName: content.businessName,
      dnsStatus
    });
  }

  return async function sampleSitesHandler(req, res) {
    const route = routeFromRequest(req);
    if (route === 'create') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
      return handleCreate(req, res);
    }
    return res.status(404).json({ ok: false, error: 'Unknown samples route.' });
  };
}
