import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { verifySignedSeaPayload } from '../auth/sea.js';
import { resolveOperatorDeveloperPolicy } from '../operator/developer-access.js';
import { findForksForIdentity, isForkActive, resolveForkPermissions } from '../agents/fork-contract.js';
import { openClawSshCommand } from '../openclaw/handler.js';
import { buildOperatorDelegatedTask } from '../../operator/delegate-task.js';

// The existing managed SQLite worker is authoritative. No relay, new worker,
// credential copy, or historical queue replay is involved in this transport.
export const REMOTE_QUEUE_SCRIPT = `set -euo pipefail
if [ -f "$HOME/.3dvr/config/env" ]; then set -a; . "$HOME/.3dvr/config/env"; set +a; fi
export THREEDVR_AGENT_QUEUE_GUN_SYNC=0
cd "$HOME/.3dvr/portal/apps/agent"
/opt/node-v22/bin/node - "$1" <<'QUEUE_NODE'
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { homedir } = require('node:os');
const { join } = require('node:path');
const input = JSON.parse(Buffer.from(process.argv[2], 'base64url').toString());
if (process.env.THREEDVR_AGENT_QUEUE_STORE !== 'sqlite' || process.env.THREEDVR_AGENT_OWNER_ALIAS !== '3dvr-managed') throw Error('Managed queue configuration mismatch');
const capabilities = (process.env.THREEDVR_AGENT_WORKER_CAPABILITIES || '').split(',');
if (!capabilities.includes('codex') && !capabilities.includes('local-plan')) throw Error('No private worker is configured');
const db = new DatabaseSync(process.env.THREEDVR_AGENT_QUEUE_DB || join(homedir(), '.3dvr', 'task-queue.sqlite'));
db.exec('PRAGMA busy_timeout=5000');
try {
  db.exec('BEGIN IMMEDIATE');
  const owner = '3dvr-managed';
  let row = db.prepare('SELECT status,record_json,source FROM tasks WHERE owner_alias=? AND id=?').get(owner,input.id);
  if (row && row.source !== 'operator-http') throw Error('Task identity provenance conflict');
  if (input.action === 'enqueue') {
    const backend = input.record.backend || 'codex';
    if (!['codex','local-plan'].includes(backend) || !capabilities.includes(backend)) throw Error('Requested backend is not configured');
    if (backend === 'local-plan' && process.env.THREEDVR_OPERATOR_LOCAL_PLAN_ENABLED !== '1') throw Error('Local planning is disabled');
    db.exec('CREATE TABLE IF NOT EXISTS operator_draft_grants (task_id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL, source_url TEXT NOT NULL, task_digest TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT) WITHOUT ROWID');
    const grant = input.draftGrant;
    if (grant && (backend !== 'local-plan' || grant.taskId !== input.id || grant.capability !== 'revenue.draft'
        || typeof grant.prospectId !== 'string' || !grant.prospectId || typeof grant.sourceUrl !== 'string'
        || !/^https?:\\/\\//.test(grant.sourceUrl) || grant.taskDigest !== createHash('sha256').update(input.record.task).digest('hex'))) {
      throw Error('Invalid server draft grant');
    }
    if (row && grant) {
      const priorGrant = db.prepare('SELECT * FROM operator_draft_grants WHERE task_id=?').get(input.id);
      if (!priorGrant || priorGrant.revoked_at || priorGrant.prospect_id !== grant.prospectId
          || priorGrant.source_url !== grant.sourceUrl || priorGrant.task_digest !== grant.taskDigest) {
        throw Error('Draft grant identity conflict');
      }
    }
    if (row) {
      const prior = JSON.parse(row.record_json);
      if (prior.task !== input.record.task || (prior.backend || 'codex') !== backend) throw Error('Task identity conflict');
    }
    if (!row) {
      const count = db.prepare("SELECT count(*) AS n FROM tasks WHERE owner_alias=? AND id LIKE ? AND status IN ('queued','running')").get(owner,input.prefix+'%').n;
      if (count >= 5) throw Error('Five tasks are already pending; wait for a result');
      const record = input.record;
      db.prepare('INSERT INTO tasks (owner_alias,id,status,updated_at,record_json,source) VALUES (?,?,?,?,?,?)').run(owner,input.id,'queued',record.updatedAt,JSON.stringify(record),'operator-http');
      if (grant) db.prepare('INSERT INTO operator_draft_grants (task_id,prospect_id,source_url,task_digest,created_at) VALUES (?,?,?,?,?)')
        .run(input.id,grant.prospectId,grant.sourceUrl,grant.taskDigest,record.createdAt);
      row = { status:'queued', record_json:JSON.stringify(record) };
    }
  }
  db.exec('COMMIT');
  if (!row) console.log(JSON.stringify({ok:false,missing:true,error:'Task not found.'}));
  else {
    const record = JSON.parse(row.record_json);
    console.log(JSON.stringify({ok:true,record:{id:input.id,status:row.status,createdAt:record.createdAt,startedAt:record.startedAt,updatedAt:record.updatedAt,resultSummary:record.resultSummary || '',resultText:String(record.resultText || '').slice(0,24000),resultSummaryTruncated:record.resultSummaryTruncated === true,resultTruncated:record.resultTruncated === true,error:record.error || '',workerDeviceId:record.workerDeviceId || ''}}));
  }
} finally { db.close(); }
QUEUE_NODE
`;

export function runManagedQueue(input, options = {}) {
  const config = options.config || process.env;
  const { command, prefix } = openClawSshCommand(config, options.uid ?? process.getuid?.());
  const encoded = Buffer.from(JSON.stringify(input)).toString('base64url');
  return new Promise((resolve, reject) => {
    const child = (options.spawn || spawn)(command, [...prefix, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
      config.THREEDVR_OPERATOR_TASK_SSH_HOST || '3dvr-do', 'bash', '-s', '--', encoded], { stdio:['pipe','pipe','pipe'] });
    let output = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('Task service timed out.')); }, 20000);
    child.stdout.on('data', chunk => {
      output += chunk;
      if (Buffer.byteLength(output) > 256000) child.kill('SIGTERM');
    });
    child.stderr.on('data', () => {});
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      try {
        if (code !== 0 || Buffer.byteLength(output) > 256000) throw Error('transport');
        resolve(JSON.parse(output));
      } catch { reject(new Error('Task service unavailable.')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(REMOTE_QUEUE_SCRIPT);
  });
}

export function createOperatorDispatchHandler(options = {}) {
  const config = options.config || process.env;
  const run = options.run || (input => runManagedQueue(input, options));
  const verify = options.verify || verifySignedSeaPayload;
  const reply = (res, status, value) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(JSON.stringify(value));
  };
  return async (req, res) => {
    if (req.method !== 'POST') return reply(res, 405, {ok:false,error:'Use a signed POST request.'});
    const body = req.body || {};
    if (Buffer.byteLength(JSON.stringify(body)) > 24000) return reply(res, 400, {ok:false,error:'Request too large.'});
    const {action, requestId, text, title} = body;
    const enqueue = action === 'enqueue' || action === 'enqueue_local_plan';
    if (!['enqueue','enqueue_local_plan','status'].includes(action) || !/^[a-zA-Z0-9_-]{12,100}$/.test(requestId || '')
      || (enqueue && (typeof text !== 'string' || !text.trim() || text.length > 6000 || typeof title !== 'string' || title.length > 160))) {
      return reply(res, 400, {ok:false,error:'Invalid task request.'});
    }
    const origin = req.headers?.origin || '';
    if (!['https://portal.3dvr.tech','https://operator.3dvr.tech'].includes(origin)) return reply(res, 403, {ok:false,error:'Operator origin is not allowed.'});
    const auth = await verify(body, {scope:'operator-runtime-task',expectedOrigin:origin,maxAgeMs:120000});
    if (!auth.ok) return reply(res, 401, {ok:false,error:'Sign in again to send this task.'});
    // Owner or a bound admin identity (an agent's own forked account) may
    // submit and track tasks. The signer is revalidated here, server-side,
    // against the binding maps: admin status grants task submission only,
    // never secret access or privileged worker operations, and R2 approvals
    // stay with the owner inside the planner and policy layers.
    const policy = resolveOperatorDeveloperPolicy(config);
    const aliasForPub = (bindings) => {
      for (const [alias, pub] of bindings) if (pub === auth.identity.pub) return alias;
      return null;
    };
    const ownerAlias = aliasForPub(policy.ownerBindings);
    const adminAlias = ownerAlias ? null : aliasForPub(policy.adminBindings);
    if (!ownerAlias && !adminAlias) {
      return reply(res, 403, {ok:false,error:'Task execution is not authorized for this identity.'});
    }
    // Fork lifecycle takes precedence over the binding ladder, mirroring
    // resolveOperatorDeveloperAccess: when a fork record matches this
    // identity, a revoked fork loses dispatch access at once, with no code
    // change or redeploy, and a forked admin keeps access only while its
    // record still grants the admin permission. A downgrade fails closed.
    // Identities with no fork record are untouched and follow the bindings.
    const matchedAlias = ownerAlias || adminAlias;
    const identityForks = findForksForIdentity(policy.forks, { alias: matchedAlias, pub: auth.identity.pub });
    if (identityForks.length) {
      if (!identityForks.some(isForkActive)) {
        return reply(res, 403, {ok:false,error:'This forked account has been revoked by its parent account.'});
      }
      if (!ownerAlias
        && !resolveForkPermissions(identityForks, { alias: matchedAlias, pub: auth.identity.pub }).includes('admin')) {
        return reply(res, 403, {ok:false,error:'This forked account is not approved for operator task submission.'});
      }
    }
    const signed = auth.verified;
    if (signed.action !== action || signed.requestId !== requestId
      || (enqueue && (signed.text !== text || signed.title !== title))) {
      return reply(res, 403, {ok:false,error:'Task does not match its signature.'});
    }
    const prefix = `operator-http-${createHash('sha256').update(auth.identity.pub).digest('hex').slice(0,24)}-`;
    const id = prefix + requestId;
    const localPlan = action === 'enqueue_local_plan';
    if (localPlan && config.THREEDVR_OPERATOR_LOCAL_PLAN_ENABLED !== '1') {
      return reply(res, 503, {ok:false,error:'Local planning is disabled.'});
    }
    const input = {action:enqueue ? 'enqueue' : action,id,prefix};
    if (enqueue) {
      const built = buildOperatorDelegatedTask({text,title}, {id,tenantAlias:ownerAlias ? 'operator-owner' : adminAlias});
      const backend = localPlan ? 'local-plan' : 'codex';
      input.record = {...built.record, backend, requiredCapabilities:backend, unsafe:false};
      // Exact, server-configured admission grant: owner only, local proposal
      // only, bound to the canonical task text. Request/model fields cannot
      // supply a grant; ordinary signed tasks remain unprivileged.
      if (ownerAlias && localPlan && config.THREEDVR_OPERATOR_DRAFT_GRANTS) {
        try {
          const grants = JSON.parse(config.THREEDVR_OPERATOR_DRAFT_GRANTS);
          if (!grants || typeof grants !== 'object' || Array.isArray(grants)) throw Error('invalid grant configuration');
          if (Object.hasOwn(grants, id)) {
            const grant = grants[id];
            if (!grant || typeof grant.prospectId !== 'string' || !grant.prospectId
                || typeof grant.sourceUrl !== 'string' || !['http:', 'https:'].includes(new URL(grant.sourceUrl).protocol)
                || grant.taskDigest !== createHash('sha256').update(input.record.task).digest('hex')) throw Error('grant mismatch');
            input.draftGrant = { capability:'revenue.draft', taskId:id, prospectId:grant.prospectId,
              sourceUrl:grant.sourceUrl, taskDigest:grant.taskDigest };
          }
        } catch {
          return reply(res, 403, {ok:false,error:'Server draft grant does not match this task.'});
        }
      }
    }
    try {
      const result = await run(input);
      return reply(res, result.ok ? enqueue ? 202 : 200 : result.missing ? 404 : 503, {...result,requestId});
    } catch {
      return reply(res, 503, {ok:false,requestId,error:'Task delivery is not confirmed. Check this task before submitting it again.'});
    }
  };
}
