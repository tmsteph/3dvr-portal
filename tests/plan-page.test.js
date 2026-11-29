import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('plan page greets an unplanned day warmly instead of warning about verification', async () => {
  const app = await read('plan/app.js');
  assert.match(app, /title: 'Today is open'/);
  assert.match(app, /A clear day counts too/);
  assert.doesNotMatch(app, /Calendar availability not verified/);
  assert.doesNotMatch(app, /No plan entry for today/);
  assert.doesNotMatch(app, /'Unverified'/);
});

test('plan data is well formed and covers the near term', async () => {
  const plan = JSON.parse(await read('plan/plan.json'));
  assert.ok(Array.isArray(plan.calendar) && plan.calendar.length >= 7);
  const dates = plan.calendar.map(item => item.date);
  assert.deepEqual(dates, [...dates].sort());
  assert.ok(plan.next30.length >= 1 && plan.next90.length >= 1);
  for (const item of [...plan.next30, ...plan.next90]) {
    assert.ok(item.title && (item.sharedDetail || item.detail), `direction item needs a title and a line of copy: ${item.title}`);
  }
});
