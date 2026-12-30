// 3DVR Core: Thomas's own agent engine for Helm. It uses DeepInfra by
// default or an explicitly configured loopback OpenAI-compatible local model.
// The reply comes back in the Helm result shape
// ({ ok, reply, engine, session }). The DeepInfra key is never configured
// here: it is resolved at runtime through the secrets broker (alias
// deepinfra.api) and held only in process memory.
//
// History is server-side, one file per conversation under the Helm state
// dir. The history key is the handler-built session name, which already
// embeds a digest of the account's public key, so histories are
// partitioned by account by construction and never mix with the gateway
// engines' own session stores.
//
// Failure is explicit, never silent: broker, network, and provider
// failures return { ok: false, error } with the reason, which Helm shows
// the user verbatim. Nothing here throws for an upstream problem.
//
// Usage is metered per turn from the provider's own usage block
// (including estimated_cost) and appended to core-usage.jsonl in the
// state dir, plus one log line, so spend stays auditable.
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveBrokerSecret } from './broker.js';

export const CORE_ENGINE_LABEL = '3DVR Core';
export const DEFAULT_CORE_MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1017';
export const DEFAULT_CORE_API_URL = 'https://api.deepinfra.com/v1/openai/chat/completions';
export const CORE_KEY_ALIAS = 'deepinfra.api';
export const LOCAL_CORE_API_URL = 'http://127.0.0.1:11434/v1/chat/completions';

// Only the server operator selects this mode. A turn cannot override it.
export function coreRoute(config = process.env) {
  const provider = config.THREEDVR_CORE_PROVIDER || 'deepinfra';
  if (provider === 'deepinfra') return { provider, label: 'DeepInfra', model: coreModel(config), apiUrl: config.THREEDVR_CORE_API_URL || DEFAULT_CORE_API_URL };
  if (provider !== 'local') throw new Error('Unsupported 3DVR Core provider.');
  const model = config.THREEDVR_CORE_MODEL;
  if (typeof model !== 'string' || !model.trim()) throw new Error('Local mode requires THREEDVR_CORE_MODEL.');
  let endpoint;
  try { endpoint = new URL(config.THREEDVR_CORE_API_URL || LOCAL_CORE_API_URL); } catch { throw new Error('Invalid local inference endpoint.'); }
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(endpoint.hostname)
      || !endpoint.port || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || endpoint.pathname !== '/v1/chat/completions') {
    throw new Error('Local inference must use a loopback HTTP /v1/chat/completions endpoint with an explicit port.');
  }
  return { provider, label: 'Local model', model: model.trim(), apiUrl: endpoint.href, modelsUrl: new URL('/v1/models', endpoint).href };
}

const HISTORY_LIMIT = 40;
const KEY_CACHE_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 60000;
const FALLBACK_SYSTEM_PROMPT = 'You are the 3DVR Core agent, Thomas Stephens\' own agent. Work for the user alone, protect his data, and be direct and helpful.';

const digest = value => createHash('sha256').update(value).digest('hex');

export function coreModel(config = process.env) {
  return config.THREEDVR_CORE_MODEL || DEFAULT_CORE_MODEL;
}

function validHistory(entries) {
  return Array.isArray(entries) && entries.every(entry =>
    entry && typeof entry === 'object'
    && (entry.role === 'user' || entry.role === 'assistant')
    && typeof entry.content === 'string' && entry.content.length > 0);
}

function providerError(status, bodyText, label) {
  try {
    const parsed = JSON.parse(bodyText);
    const message = parsed?.error?.message || parsed?.error;
    if (typeof message === 'string' && message) return `${label} error ${status}: ${message.slice(0, 200)}`;
  } catch {}
  return `${label} error ${status}.`;
}

export function createAgentCore(options = {}) {
  const config = options.config || process.env;
  const stateDir = options.stateDir;
  const fetchImpl = options.fetchImpl || fetch;
  const resolveSecret = options.resolveSecret || (alias => resolveBrokerSecret(alias, { config }));
  const now = options.now || Date.now;
  const log = options.log || (line => console.log(line));
  let route;
  let configError;
  try { route = coreRoute(config); } catch (error) { configError = error.message; }
  const { provider, label, model, apiUrl, modelsUrl } = route || {};
  const local = provider === 'local';
  const timeoutMs = Number.parseInt(config.THREEDVR_CORE_TIMEOUT_MS, 10) || DEFAULT_TIMEOUT_MS;

  let keyCache = null;
  let systemPrompt = options.systemPrompt || null;

  async function getKey() {
    if (keyCache && now() - keyCache.at < KEY_CACHE_MS) return keyCache.value;
    const value = await resolveSecret(CORE_KEY_ALIAS);
    keyCache = { value, at: now() };
    return value;
  }

  async function getSystemPrompt() {
    if (systemPrompt) return systemPrompt;
    try {
      systemPrompt = (await readFile(new URL('./system-prompt.md', import.meta.url), 'utf8')).trim();
    } catch {
      systemPrompt = FALLBACK_SYSTEM_PROMPT;
    }
    return systemPrompt;
  }

  function historyPath(session) {
    return join(stateDir, 'core-history', `${digest(local ? `core-local|${session}` : `core|${session}`)}.json`);
  }

  async function loadHistory(session) {
    if (!stateDir || !session) return [];
    try {
      const parsed = JSON.parse(await readFile(historyPath(session), 'utf8'));
      return validHistory(parsed) ? parsed.slice(-HISTORY_LIMIT) : [];
    } catch { return []; }
  }

  async function saveHistory(session, entries) {
    if (!stateDir || !session) return;
    const path = historyPath(session);
    await mkdir(join(stateDir, 'core-history'), { recursive: true, mode: 0o700 });
    const temp = `${path}.tmp-${randomUUID()}`;
    await writeFile(temp, JSON.stringify(entries.slice(-HISTORY_LIMIT)), { mode: 0o600 });
    await rename(temp, path);
  }

  async function meter(session, usage) {
    const entry = {
      at: new Date(now()).toISOString(),
      session: session ? digest(session).slice(0, 16) : null,
      model,
      provider,
      promptTokens: usage?.prompt_tokens ?? null,
      completionTokens: usage?.completion_tokens ?? null,
      totalTokens: usage?.total_tokens ?? null,
      estimatedCost: usage?.estimated_cost ?? null,
    };
    log(`[agent-core] turn model=${entry.model} prompt=${entry.promptTokens} completion=${entry.completionTokens} cost=${entry.estimatedCost}`);
    if (stateDir) {
      try {
        await mkdir(stateDir, { recursive: true, mode: 0o700 });
        await appendFile(join(stateDir, 'core-usage.jsonl'), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      } catch {}
    }
    return entry;
  }

  // Local health checks only fetch model inventory. No chat prompts or
  // provider credentials leave the process; a failed local model stays local.
  // Remote health preserves the existing broker-key check without inference.
  async function status() {
    if (configError) return { ok: false, engine: CORE_ENGINE_LABEL, error: configError };
    if (local) {
      try {
        const response = await fetchImpl(modelsUrl, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok) throw new Error(`model inventory returned HTTP ${response.status}`);
        const data = JSON.parse(await response.text());
        if (!Array.isArray(data?.data) || !data.data.some(entry => entry?.id === model)) throw new Error('configured model is not listed');
        return { ok: true, engine: CORE_ENGINE_LABEL, model, provider };
      } catch (error) {
        return { ok: false, engine: CORE_ENGINE_LABEL, model, provider, error: `Local model is unavailable: ${error.message}` };
      }
    }
    try {
      await getKey();
      return { ok: true, engine: CORE_ENGINE_LABEL, model };
    } catch (error) {
      return { ok: false, engine: CORE_ENGINE_LABEL, model, error: `3DVR Core is unavailable: ${error.message}` };
    }
  }

  async function run(request, runOptions = {}) {
    if (configError) return { ok: false, error: configError };
    let apiKey;
    try {
      if (!local) apiKey = await getKey();
    } catch (error) {
      return { ok: false, error: `3DVR Core could not resolve its DeepInfra key from the secrets broker: ${error.message}` };
    }
    const history = await loadHistory(request.session);
    const messages = [
      { role: 'system', content: await getSystemPrompt() },
      ...history,
      { role: 'user', content: request.message },
    ];
    let response;
    try {
      response = await fetchImpl(apiUrl, {
        method: 'POST',
        headers: local ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(local ? { model, messages } : { model, messages, thinking: { type: 'disabled' } }),
        ...(local ? { redirect: 'error' } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = error?.name === 'TimeoutError' ? `no answer within ${Math.round(timeoutMs / 1000)}s` : error.message;
      return { ok: false, error: `3DVR Core could not reach ${label}: ${reason}` };
    }
    const bodyText = await response.text();
    if (!response.ok) {
      return { ok: false, error: `3DVR Core could not answer: ${providerError(response.status, bodyText, label)}` };
    }
    let data;
    try { data = JSON.parse(bodyText); } catch {
      return { ok: false, error: `3DVR Core received an unreadable reply from ${label}.` };
    }
    const reply = data?.choices?.[0]?.message?.content;
    if (typeof reply !== 'string' || !reply.trim()) {
      return { ok: false, error: `3DVR Core received an empty reply from ${label}.` };
    }
    const usage = await meter(request.session, data.usage);
    await saveHistory(request.session, [...history,
      { role: 'user', content: request.message },
      { role: 'assistant', content: reply }]);
    // v0 answers in one shot rather than token-streaming; the whole reply
    // goes out as a single delta so Helm's streaming renderer shows it the
    // moment it lands.
    runOptions.onDelta?.(reply);
    return { ok: true, reply, engine: CORE_ENGINE_LABEL, session: request.session, usage };
  }

  return { run, status };
}
