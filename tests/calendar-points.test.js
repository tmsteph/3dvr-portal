import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const pointsScript = page => {
  const match = page.match(/\/\* Calendar shows the shared spinner points total[\s\S]*?<\/script>/);
  assert.ok(match, 'calendar points script block exists');
  return match[0];
};

test('calendar shows the shared spinner points total', async () => {
  const page = await read('calendar/index.html');

  assert.match(page, /id="pointsPill"/);
  assert.match(page, /spinner\.points\.v1/);
  assert.match(pointsScript(page), /localStorage\.getItem\(POINTS_KEY\)/);
});

test('calendar points pill is display-only and never writes the key', async () => {
  const page = await read('calendar/index.html');
  const script = pointsScript(page);

  assert.doesNotMatch(script, /localStorage\.setItem/);
  assert.doesNotMatch(script, /awardPoint/);
});

test('calendar points pill labels singular and plural and hides on storage failure', async () => {
  const page = await read('calendar/index.html');
  const script = pointsScript(page);

  assert.match(script, /points === 1 \? '1 point' : points \+ ' points'/);
  assert.match(script, /pointsPill\.hidden = true/);
  assert.match(script, /addEventListener\('focus', renderPoints\)/);
  assert.match(script, /visibilitychange/);
});

test('calendar points pill is styled and hides when the hidden attribute is set', async () => {
  const css = await read('calendar/calendar-v2.css');

  assert.match(css, /\.points-pill \{/);
  assert.match(css, /\.points-pill\[hidden\] \{\s*display: none;/);
});
