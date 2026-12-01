import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFreeSiteRequestEmailHandler, createUnifiedEmailHandler } from '../api/calendar/reminder-email.js';
import { createFreeSiteIntakeStore } from '../src/outreach/free-site-intake-store.js';
import { createPublicRequestProtection } from '../src/security/public-request-protection.js';

function fixture(t, sendOverride, realLimits = false, existingDb) {
  const db = existingDb ?? new DatabaseSync(':memory:');
  if (!existingDb) t.after(() => db.close());
  const intakeStore = createFreeSiteIntakeStore(db);
  const calls = [];
  const buckets = [];
  const accept = mail => ({messageId:mail.messageId,accepted:[mail.to],rejected:[]});
  const handler = createFreeSiteRequestEmailHandler({
    config: { GMAIL_USER:'owner@example.invalid' }, intakeStore,
    mailTransport: { async sendMail(mail) {
      calls.push(mail);
      return sendOverride ? sendOverride(mail,calls.length,accept) : accept(mail);
    }},
    sourceFor: ()=>'synthetic',
    protection: realLimits ? createPublicRequestProtection({now:()=>1_000_000}) : { consume(value) { buckets.push(value); return 0; }, fingerprint:()=> 'synthetic' }
  });
  const key = randomUUID();
  async function request(overrides={}, retryKey=key) {
    const response = { code:0, payload:null, setHeader(){}, status(code){this.code=code;return this;}, json(payload){this.payload=payload;return this;} };
    await handler({method:'POST',headers:{'idempotency-key':retryKey},body:{name:'Synthetic',email:'a+b@example.invalid',offer:'Synthetic test website',...overrides}},response);
    return response;
  }
  return { request, calls, buckets, db, intakeStore };
}
test('actual HTTP handler replays identical request without a second SMTP send', async t=>{
  const {request,calls,buckets}=fixture(t);
  const first=await request();
  assert.equal(first.code,200);
  assert.equal(first.payload.confirmationSent,true);
  assert.equal((await request()).code,200);
  assert.equal(calls.length,2);
  assert.equal(new Set(calls.map(m=>m.messageId)).size,2);
  assert.equal(calls[0].to,'owner@example.invalid');
  assert.equal(calls[1].to,'a+b@example.invalid');
  assert.ok(buckets.some(group=>group.some(bucket=>bucket.key.startsWith('free-site:recipient:'))));
  assert.equal((await request({offer:'Changed description'})).code,409);
  assert.equal(calls.length,2);
});
test('actual handler validates retry key before any SMTP', async t=>{
  const {request,calls}=fixture(t);
  assert.equal((await request({},'bad')).code,400);
  assert.equal(calls.length,0);
});
test('concurrent handler retries cannot claim the same envelope twice', async t=>{
  const {request,calls}=fixture(t,async(mail,n,accept)=>{await Promise.resolve();return accept(mail);});
  const results=await Promise.all([request(),request()]);
  assert.ok(results.some(r=>r.code===200));
  assert.ok(results.every(r=>[200,503].includes(r.code)));
  assert.equal((await request()).code,200);
  assert.equal(calls.length,2);
});
test('ambiguous owner send stays blocked on retry', async t=>{
  const {request,calls}=fixture(t,async()=>{throw Error('synthetic timeout');});
  assert.equal((await request()).code,503);
  assert.equal((await request()).code,503);
  assert.equal(calls.length,1);
});
test('ambiguous confirmation does not replay either envelope', async t=>{
  const {request,calls}=fixture(t,async(mail,n,accept)=>{if(n===2)throw Error('synthetic timeout');return accept(mail);});
  assert.equal((await request()).code,503);
  assert.equal((await request()).code,503);
  assert.equal(calls.length,2);
});

test('real limiter: accepted exact replay is read-only; fresh keys still consume recipient allowance', async t=>{
  const {request,calls}=fixture(t,undefined,true);
  assert.equal((await request()).code,200);
  assert.equal((await request({},randomUUID())).code,200);
  assert.equal((await request()).code,200);
  assert.equal((await request({offer:'Changed description'})).code,409);
  assert.equal((await request({},randomUUID())).code,429);
  assert.equal(calls.length,4);
});
test('real limiter: ambiguous exact replay remains pending after recipient allowance is exhausted', async t=>{
  const {request,calls}=fixture(t,async()=>{throw Error('synthetic timeout');},true);
  assert.equal((await request()).code,503);
  assert.equal((await request({},randomUUID())).code,503);
  assert.equal((await request()).code,503);
  assert.equal((await request({},randomUUID())).code,429);
  assert.equal(calls.length,2);
});
test('real limiter: even accepted read-only replays remain IP limited', async t=>{
  const {request,calls}=fixture(t,undefined,true);
  for(let i=0;i<8;i++) assert.equal((await request()).code,200);
  assert.equal((await request()).code,429);
  assert.equal(calls.length,2);
});

test('real limiter: a reserved replay that could send mail still needs send allowance', async t=>{
  const {request,calls,intakeStore}=fixture(t,undefined,true);
  const key=randomUUID();
  const {requestId}=intakeStore.reserve({clientKey:key,name:'Synthetic',email:'a+b@example.invalid',offer:'Synthetic test website',owner:'owner@example.invalid'});
  assert.equal((await request()).code,200);
  assert.equal((await request({},randomUUID())).code,200);
  assert.equal((await request({},key)).code,429);
  assert.equal(intakeStore.owners.get(requestId).state,'reserved');
  assert.equal(intakeStore.confirmations.get(requestId).state,'reserved');
  assert.equal(calls.length,4);
  assert.equal(intakeStore.owners.begin(requestId),true);
  assert.equal(intakeStore.owners.markAccepted(requestId),true);
  assert.equal((await request({},key)).code,429);
  assert.equal(intakeStore.confirmations.get(requestId).state,'reserved');
  assert.equal(calls.length,4);
});

test('durable lookup failure returns unavailable without calling SMTP', async t=>{
  const {request,calls,intakeStore}=fixture(t);
  intakeStore.replayStatus=()=>{throw Error('synthetic storage unavailable');};
  const response=await request();
  assert.equal(response.code,503);
  assert.equal(calls.length,0);
});

test('durable reservation write failure rolls back both envelopes before SMTP', async t=>{
  const {request,calls,db}=fixture(t);
  db.exec("CREATE TRIGGER synthetic_storage_failure BEFORE INSERT ON free_site_confirmations BEGIN SELECT RAISE(ABORT, 'synthetic storage write failure'); END;");
  assert.equal((await request()).code,500);
  assert.equal(calls.length,0);
  for(const table of ['free_site_intakes','free_site_lead_identity','free_site_confirmations']) {
    assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
  }
});

test('read-only durable database after restart permits exact accepted replay but never new SMTP', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'3dvr-free-site-http-restart-'));
  const path=join(dir,'intake.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const acceptedKey=randomUUID(), newKey=randomUUID();
  let db=new DatabaseSync(path);
  try {
    const first=fixture(t,undefined,false,db);
    assert.equal((await first.request({},acceptedKey)).code,200);
    assert.equal(first.calls.length,2);
  } finally {db.close();}
  db=new DatabaseSync(path,{readOnly:true});
  try {
    const readOnly=fixture(t,undefined,false,db);
    assert.equal((await readOnly.request({},acceptedKey)).code,200);
    assert.equal((await readOnly.request({},newKey)).code,500);
    assert.equal(readOnly.calls.length,0);
    for(const table of ['free_site_intakes','free_site_lead_identity','free_site_confirmations']) {
      assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,1);
    }
  } finally {db.close();}
  db=new DatabaseSync(path);
  try {
    const recovered=fixture(t,undefined,false,db);
    assert.equal((await recovered.request({},acceptedKey)).code,200);
    assert.equal(recovered.calls.length,0);
    assert.equal((await recovered.request({},newKey)).code,200);
    assert.equal(recovered.calls.length,2);
    assert.equal((await recovered.request({},newKey)).code,200);
    assert.equal(recovered.calls.length,2);
  } finally {db.close();}
});

test('owned unified handler refuses free-site mail when durable startup is unavailable', async () => {
  const calls = [];
  const handler = createUnifiedEmailHandler({
    config: { GMAIL_USER: 'owner@example.invalid' },
    mailTransport: { async sendMail(mail) { calls.push(mail); } },
    freeSite: {
      requireIntakeStore: true,
      sourceFor: () => 'synthetic',
      protection: { consume: () => 0, fingerprint: () => 'synthetic' }
    }
  });
  const response = () => ({
    code: 0, payload: null, setHeader() {},
    status(code) { this.code = code; return this; },
    json(payload) { this.payload = payload; return this; },
    end() { return this; }
  });
  const req = { method: 'POST', headers: { 'idempotency-key': randomUUID() },
    body: { mode: 'free-site-request', name: 'Synthetic', email: 'a@example.invalid', offer: 'Synthetic website' } };
  const failed = response();
  await handler(req, failed);
  assert.equal(failed.code, 503);
  assert.equal(calls.length, 0);
  const other = response();
  await handler({ method: 'POST', headers: {}, body: { mode: 'operator-alert' } }, other);
  assert.equal(other.code, 401);
  assert.equal(calls.length, 0);
  const preflight = response();
  await handler({ method: 'OPTIONS', headers: {} }, preflight);
  assert.equal(preflight.code, 200);
});
