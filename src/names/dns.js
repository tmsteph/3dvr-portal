// Best-effort DNS for claimed names, kept small and separate on purpose.
//
// 3DVR's DNS for 3dvr.tech lives at Vercel today, so claiming a name means
// creating one A record: <name>.3dvr.tech -> the self-host edge. This only
// runs when VERCEL_API_TOKEN is set in the server environment. Without a
// token, or on any API failure, the caller keeps dnsStatus 'pending' and the
// claim still succeeds; DNS catches up later instead of blocking the member.

export const NAMES_DNS_TARGET = '40.160.137.41';
export const NAMES_DNS_BASE_DOMAIN = '3dvr.tech';
const VERCEL_API_BASE = 'https://api.vercel.com';

export function namesDnsConfigured(config = process.env) {
  return Boolean(String(config?.VERCEL_API_TOKEN || '').trim());
}

function teamScope(config) {
  const teamId = String(config?.VERCEL_TEAM_ID || '').trim();
  return teamId ? `?teamId=${encodeURIComponent(teamId)}` : '';
}

function authHeaders(config) {
  return {
    Authorization: ['Bearer', String(config.VERCEL_API_TOKEN || '').trim()].join(' '),
    'Content-Type': 'application/json'
  };
}

// Returns 'active' when the record is in place, 'pending' otherwise.
// Never throws: DNS trouble must not fail a claim.
export async function addNameDnsRecord({ name, config = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!namesDnsConfigured(config) || typeof fetchImpl !== 'function') return 'pending';
  try {
    const response = await fetchImpl(
      `${VERCEL_API_BASE}/v3/domains/${NAMES_DNS_BASE_DOMAIN}/records${teamScope(config)}`,
      {
        method: 'POST',
        headers: authHeaders(config),
        body: JSON.stringify({ name, type: 'A', value: NAMES_DNS_TARGET, ttl: 60 })
      }
    );
    // 409 means the record already exists, which is the state we want.
    if (response.ok || response.status === 409) return 'active';
    return 'pending';
  } catch {
    return 'pending';
  }
}

// Removes the A record for a released name. Returns true when no matching
// record remains. Never throws; a leftover record is an ops cleanup item,
// not a reason to keep someone's name hostage.
export async function removeNameDnsRecord({ name, config = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!namesDnsConfigured(config) || typeof fetchImpl !== 'function') return false;
  try {
    const listResponse = await fetchImpl(
      `${VERCEL_API_BASE}/v3/domains/${NAMES_DNS_BASE_DOMAIN}/records${teamScope(config)}`,
      { headers: authHeaders(config) }
    );
    if (!listResponse.ok) return false;
    const payload = await listResponse.json().catch(() => null);
    const records = Array.isArray(payload?.records) ? payload.records : [];
    const match = records.find(record =>
      String(record?.name || '').toLowerCase() === name
      && String(record?.type || '').toUpperCase() === 'A'
      && String(record?.value || '') === NAMES_DNS_TARGET
    );
    if (!match?.id) return true;
    const deleteResponse = await fetchImpl(
      `${VERCEL_API_BASE}/v2/domains/${NAMES_DNS_BASE_DOMAIN}/records/${encodeURIComponent(match.id)}${teamScope(config)}`,
      { method: 'DELETE', headers: authHeaders(config) }
    );
    return deleteResponse.ok;
  } catch {
    return false;
  }
}
