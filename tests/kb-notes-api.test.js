import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createKbNotesHandler } from '../kb-notes-handler.js';

function mockRes() {
  return {
    status: null, body: '',
    writeHead(s) { this.status = s; },
    end(b) { this.body = b || ''; },
  };
}
async function call(handler, method, url, identity) {
  const req = { method, url, headers: {} };
  handler.__identity = identity;
  const res = mockRes();
  await handler(req, res);
  return { status: res.status, json: JSON.parse(res.body || '{}') };
}

test('kb-notes A1: session gate, manifest gate, list/read', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kbnotes-'));
  try {
    const text = '# Grab list\n\n- [ ] milk\n- [x] eggs\n';
    await writeFile(path.join(dir, 'alpha.md'), text);
    await writeFile(path.join(dir, 'beta.md'), '# Beta\n');
    const md5 = createHash('md5').update(text).digest('hex');
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ entries: [{ slug: 'alpha', md5 }] }));
    let current = null;
    const handler = createKbNotesHandler({ dir, readIdentity: () => current });

    let r = await call(handler, 'GET', '/api/kb-notes', null);
    assert.equal(r.status, 401);
    current = { signedIn: true };
    r = await call(handler, 'GET', '/api/kb-notes', current);
    assert.equal(r.status, 200);
    assert.equal(r.json.length, 1);
    assert.equal(r.json[0].slug, 'alpha');
    assert.equal(r.json[0].checkboxes.length, 2);
    r = await call(handler, 'GET', '/api/kb-notes/alpha', current);
    assert.equal(r.status, 200);
    assert.equal(r.json.title, 'Grab list');
    r = await call(handler, 'GET', '/api/kb-notes/beta', current);
    assert.equal(r.status, 404, 'unmanifested note must not be served');
    r = await call(handler, 'PATCH', '/api/kb-notes/alpha', current);
    assert.equal(r.status, 405);
    r = await call(handler, 'GET', '/api/kb-notes/Bad_Slug', current);
    assert.equal(r.status, 400);
    await rm(path.join(dir, 'manifest.json'));
    r = await call(handler, 'GET', '/api/kb-notes', current);
    assert.equal(r.status, 503, 'no manifest fails closed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
