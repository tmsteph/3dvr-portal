import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const pageUrl = new URL('../family-week/index.html', import.meta.url);
const weekUrl = new URL('../family-week/week.json', import.meta.url);

test('family week page is one simple noindex screen', async () => {
  const html = await readFile(pageUrl, 'utf8');
  assert.match(html, /<title>Our week<\/title>/);
  assert.match(html, /name="robots" content="noindex, nofollow"/);
  assert.match(html, /One screen\. No calendar layers\./);
  assert.match(html, /fetch\('week\.json'/);
  assert.doesNotMatch(html, /href=/);
});

test('week.json holds seven work/home days and no private detail', async () => {
  const raw = await readFile(weekUrl, 'utf8');
  const week = JSON.parse(raw);
  assert.equal(week.days.length, 7);
  for (const day of week.days) {
    assert.match(day.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(['home', 'work'].includes(day.status), day.date);
    assert.ok(day.label && day.headline, day.date);
  }
  const dates = week.days.map((day) => day.date);
  assert.deepEqual(dates, [...dates].sort());
  assert.doesNotMatch(raw, /therapy|FHCSD|rent|money|client|private/i);
});
