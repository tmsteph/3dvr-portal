import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createKbClient, renderKbNote } from '../notes/kb-space-client.js';

test('notes page ships the knowledge base space wired to the bridge client', async () => {
  const html = await readFile(new URL('../notes/index.html', import.meta.url), 'utf8');

  assert.match(html, /id="kb-space"/);
  assert.match(html, /id="kb-notes-list"/);
  assert.match(html, /id="kb-capture-input"/);
  assert.match(html, /id="kb-status"/);
  assert.match(html, /id="kb-note-view"/);
  assert.match(html, /id="kb-note-lines"/);
  assert.match(html, /from '\.\/kb-space-client\.js'/);
  assert.match(html, /createKbClient\(/);
  assert.match(html, /kbClient\.toggle\(note\.slug, line\.index\)/);
  assert.match(html, /kbClient\.capture\(text\)/);
});

test('kb client talks to the bridge endpoints and renders checkbox indexes', async () => {
  const calls = [];
  const note = {
    slug: 'rosarito-grab-list',
    title: 'Rosarito grab list',
    body: 'Bring back:',
    checkboxes: [
      { label: 'Spray', checked: false },
      { label: 'Batteries', checked: true },
    ],
  };
  const fetchFn = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body || null });
    const payload = url.endsWith('/kb-notes') && !options.method ? [note] : note;
    return { ok: true, json: async () => payload };
  };
  const client = createKbClient('http://bridge.test/', fetchFn);

  const notes = await client.list();
  assert.equal(notes[0].slug, 'rosarito-grab-list');

  const lines = renderKbNote(note);
  assert.deepEqual(lines.map((l) => l.kind), ['title', 'body', 'checkbox', 'checkbox']);
  assert.equal(lines[2].index, 0);
  assert.equal(lines[3].checked, true);

  await client.toggle('rosarito-grab-list', 1);
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.equal(patch.url, 'http://bridge.test/kb-notes/rosarito-grab-list');
  assert.deepEqual(JSON.parse(patch.body), { toggle: 1 });

  await client.capture('eggs');
  const post = calls.find((c) => c.method === 'POST');
  assert.equal(post.url, 'http://bridge.test/kb-notes/capture');
  assert.deepEqual(JSON.parse(post.body), { text: 'eggs' });
});
