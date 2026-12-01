import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFreeSiteIntakeStore, sendFreeSiteIntake } from '../src/outreach/free-site-intake-store.js';
const fixture = t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = createFreeSiteIntakeStore(db);
  const input = { clientKey: randomUUID(), name: 'Example', email: 'a+b@example.invalid', offer: 'Synthetic site', owner: 'owner@example.invalid' };
  const accept = async mail => ({ messageId: mail.messageId, accepted: [mail.to], rejected: [] });
  const send = (requestId, sendMail = accept) => sendFreeSiteIntake({ store, requestId, transport: { sendMail }, ownerMail: { subject: 'Owner' }, confirmationMail: { subject: 'Confirmation' } });
  return { db, store, input, send, accept };
};
test('both envelopes reserved atomically with distinct IDs before owner SMTP', async t => {
  const {store,input,send,accept} = fixture(t);
  const {requestId} = store.reserve(input);
  let calls = 0;
  assert.equal((await send(requestId, async mail => {
    if (++calls === 1) {
      assert.equal(store.owners.get(requestId).state, 'sending');
      assert.equal(store.confirmations.get(requestId).state, 'reserved');
      assert.notEqual(store.owners.get(requestId).messageId, store.confirmations.get(requestId).messageId);
    }
    return accept(mail);
  })).outcome, 'accepted');
  assert.equal(calls, 2);
});
test('replay is stable; modified payload is rejected', t => {
  const {store,input} = fixture(t);
  const first = store.reserve(input);
  assert.deepEqual(store.reserve(input), {outcome:'existing', requestId:first.requestId});
  for (const [key,value] of Object.entries({name:'Other',email:'other@example.invalid',offer:'Different',owner:'other@example.invalid'}))
    assert.deepEqual(store.reserve({...input,[key]:value}),{outcome:'conflict'});
});
test('distinct emails do not collide; repeat email keeps opaque lead identity', t => {
  const {store,input} = fixture(t);
  const one = store.confirmations.get(store.reserve(input).requestId);
  const two = store.confirmations.get(store.reserve({...input,clientKey:randomUUID(),email:'a.b@example.invalid'}).requestId);
  const three = store.confirmations.get(store.reserve({...input,clientKey:randomUUID()}).requestId);
  assert.notEqual(one.leadId,two.leadId);
  assert.equal(one.leadId,three.leadId);
  assert.notEqual(one.requestId,three.requestId);
});
test('failed confirmation insert rolls back owner and lead reservations', t => {
  const {db,store,input} = fixture(t);
  db.exec("CREATE TRIGGER reject_confirmation BEFORE INSERT ON free_site_confirmations BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;");
  assert.throws(()=>store.reserve(input));
  assert.equal(db.prepare('SELECT count(*) AS n FROM free_site_intakes').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM free_site_lead_identity').get().n,0);
  db.exec('DROP TRIGGER reject_confirmation');
  assert.equal(store.reserve(input).outcome,'reserved');
});
test('concurrent calls and repeat completed requests never send twice', async t => {
  const {store,input,send,accept} = fixture(t);
  const {requestId} = store.reserve(input);
  const calls=[];
  const transport=async mail=>{calls.push(mail.messageId);await Promise.resolve();return accept(mail);};
  await Promise.all([send(requestId,transport),send(requestId,transport)]);
  assert.equal((await send(requestId,transport)).outcome,'accepted');
  assert.equal(calls.length,2);
  assert.equal(new Set(calls).size,2);
});
test('ambiguous owner send stops confirmation and stays blocked after reopening store', async t => {
  const {db,store,input,send} = fixture(t);
  const {requestId} = store.reserve(input);
  let calls=0;
  assert.equal((await send(requestId,async()=>{calls++;throw Error('synthetic timeout');})).outcome,'owner-pending');
  const reopened=createFreeSiteIntakeStore(db);
  assert.equal(reopened.owners.get(requestId).state,'uncertain');
  assert.equal(reopened.confirmations.get(requestId).state,'reserved');
  assert.equal((await send(requestId,async()=>{calls++;})).outcome,'owner-pending');
  assert.equal(calls,1);
});
test('accepted owner is never repeated after ambiguous confirmation', async t => {
  const {store,input,send,accept} = fixture(t);
  const {requestId} = store.reserve(input);
  let calls=0;
  const transport=async mail=>{if(++calls===2)throw Error('synthetic timeout');return accept(mail);};
  assert.equal((await send(requestId,transport)).outcome,'confirmation-pending');
  assert.equal((await send(requestId,transport)).outcome,'confirmation-pending');
  assert.equal(calls,2);
});
test('interrupted sending owner cannot be automatically reclaimed', async t => {
  const {store,input,send} = fixture(t);
  const {requestId} = store.reserve(input);
  assert.equal(store.owners.begin(requestId),true);
  let calls=0;
  assert.equal((await send(requestId,async()=>{calls++;})).outcome,'owner-pending');
  assert.equal(calls,0);
});

test('disk-backed restart preserves accepted, reserved and interrupted claims', async t => {
  const dir = mkdtempSync(join(tmpdir(), '3dvr-free-site-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'intake.sqlite');
  const input = {clientKey:randomUUID(),name:'Example',email:'recovery@example.invalid',offer:'Synthetic site',owner:'owner@example.invalid'};
  const other = {...input,clientKey:randomUUID()};
  const third = {...input,clientKey:randomUUID()};
  const calls = [];
  const transport = {sendMail:async mail => {
    calls.push(mail.messageId);
    return {messageId:mail.messageId,accepted:[mail.to],rejected:[]};
  }};
  const send = (store, requestId) => sendFreeSiteIntake({store,requestId,transport,ownerMail:{subject:'Owner'},confirmationMail:{subject:'Confirmation'}});
  let db = new DatabaseSync(path);
  let ids;
  try {
    const store = createFreeSiteIntakeStore(db);
    ids = [input,other,third].map(item=>store.reserve(item).requestId);
    assert.equal((await send(store,ids[0])).outcome,'accepted');
    assert.equal(store.owners.begin(ids[1]),true);
    assert.equal(calls.length,2);
  } finally { db.close(); }
  db = new DatabaseSync(path);
  try {
    const reopened = createFreeSiteIntakeStore(db);
    assert.equal(reopened.replayStatus(input),'accepted');
    assert.equal(reopened.replayStatus(other),'pending');
    assert.equal(reopened.replayStatus(third),'requires-send');
    assert.equal(reopened.reserve(input).requestId,ids[0]);
    assert.equal(reopened.reserve({...input,offer:'Changed'}).outcome,'conflict');
    assert.equal((await send(reopened,ids[0])).outcome,'accepted');
    assert.equal((await send(reopened,ids[1])).outcome,'owner-pending');
    assert.equal(calls.length,2);
    assert.equal((await send(reopened,ids[2])).outcome,'accepted');
    assert.equal(calls.length,4);
    assert.equal(new Set(calls).size,4);
  } finally { db.close(); }
});

test('private startup refuses missing, relative, release-local and non-private paths; preserves reservations across reopen', async t => {
  const { mkdirSync, writeFileSync, chmodSync, symlinkSync, realpathSync } = await import('node:fs');
  const { openPrivateFreeSiteStore } = await import('../src/outreach/free-site-private-store.js');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'free-site-private-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const releaseRoot = join(root, 'release');
  const privateDir = join(root, 'private');
  mkdirSync(releaseRoot, { mode: 0o700 });
  mkdirSync(privateDir, { mode: 0o700 });
  const databasePath = join(privateDir, 'intake.sqlite');
  const open = (path = databasePath) => openPrivateFreeSiteStore({ databasePath: path, releaseRoot });
  assert.throws(() => open('relative.sqlite'));
  assert.throws(() => open());
  const inRelease = join(releaseRoot, 'intake.sqlite');
  writeFileSync(inRelease, '', { mode: 0o600 });
  assert.throws(() => open(inRelease));
  writeFileSync(databasePath, '', { mode: 0o600 });
  chmodSync(databasePath, 0o400);
  assert.throws(() => open());
  chmodSync(databasePath, 0o600);
  chmodSync(privateDir, 0o755);
  assert.throws(() => open());
  chmodSync(privateDir, 0o700);
  const link = join(privateDir, 'link.sqlite');
  symlinkSync(databasePath, link);
  assert.throws(() => open(link));
  const input = { clientKey: randomUUID(), name: 'Example', email: 'synthetic@example.invalid', offer: 'Synthetic site', owner: 'owner@example.invalid' };
  const first = open();
  let requestId;
  try {
    requestId = first.store.reserve(input).requestId;
  } finally {
    first.close();
  }
  const second = open();
  try {
    assert.deepEqual(second.store.reserve(input), { outcome: 'existing', requestId });
  } finally {
    second.close();
  }
});
