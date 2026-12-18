import test from 'node:test';
import assert from 'node:assert/strict';
import { mountProspectPanel } from '../operator/hosted-pilot/prospect-panel.js';

const id = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
function setup(client) {
  const nodes = new Map();
  const document = { querySelector(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: '', textContent: '', disabled: false,
      addEventListener(type, handler) { this[type] = handler; }
    });
    return nodes.get(selector);
  } };
  const get = name => document.querySelector('#prospect-' + name);
  let keys = 0;
  mountProspectPanel({ document, client, newKey: () => 'key-' + ++keys });
  get('name').value = 'Example';
  get('need').value = 'Public workflow request';
  get('source').value = 'https://example.test/job';
  return { get, submit: () => get('form').submit({ preventDefault() {} }) };
}

test('draft panel reuses uncertain submission key and reads signed task/preview only', async () => {
  const calls = [];
  const ui = setup({
    async submitProspect(snapshot, key) {
      calls.push(['submit', snapshot, key]);
      if (calls.length === 1) throw new Error('network');
      return { id, status: 'queued' };
    },
    async status(taskId) { calls.push(['status', taskId]); return { status: 'completed', result: { draft: '<unsafe>' } }; },
    async previewProspect(taskId) { calls.push(['preview', taskId]); return { status: 'review_required' }; },
    async cancel(taskId) { calls.push(['cancel', taskId]); return { status: 'cancelled' }; }
  });
  await ui.submit();
  assert.match(ui.get('status').textContent, /not confirmed/);
  await ui.submit();
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(JSON.parse(calls[0][1]), { name: 'Example', need: 'Public workflow request', source: 'https://example.test/job' });
  assert.equal(ui.get('task-id').value, id);
  await ui.get('check').click();
  assert.match(ui.get('result').textContent, /<unsafe>/);
  await ui.get('preview').click();
  assert.match(ui.get('status').textContent, /no approval or CRM write/);
  await ui.get('cancel').click();
  assert.deepEqual(calls.slice(2), [['status', id], ['preview', id], ['cancel', id]]);
});

test('draft panel rejects invalid source/id and prevents concurrent submits', async () => {
  let release;
  let calls = 0;
  const ui = setup({
    submitProspect() { calls++; return new Promise(resolve => { release = resolve; }); },
    previewProspect() { assert.fail('invalid task ID must not reach client'); }
  });
  ui.get('source').value = 'https://user:pass@example.test';
  await ui.submit();
  await ui.get('preview').click();
  assert.equal(calls, 0);
  ui.get('source').value = 'https://example.test';
  const first = ui.submit();
  assert.equal(ui.get('submit').disabled, true);
  await ui.submit();
  assert.equal(calls, 1);
  release({ id, status: 'queued' });
  await first;
  assert.equal(ui.get('submit').disabled, false);
});
