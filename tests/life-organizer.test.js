import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const page = await readFile(new URL('../life-organizer/index.html', import.meta.url), 'utf8');

test('Life Organizer shell has all one-screen sections', () => {
  for (const section of [
    'Today', 'Money', 'Clients', 'Gigs', 'Goals',
    'Experiments', 'Family / Health', 'Decisions waiting', 'Access',
  ]) {
    assert.match(page, new RegExp(`<h2>${section.replace('/', '\\/')}</h2>`));
  }
});

test('Life Organizer shell embeds no personal data', () => {
  // No currency amounts, no account-style numbers, no stored credentials.
  assert.doesNotMatch(page, /\$\s?\d/);
  assert.doesNotMatch(page, /localStorage|sessionStorage/);
  assert.match(page, /noindex,nofollow/);
  assert.match(page, /never embedded in this page/i);
});

test('Life Organizer shell routes data behind sign-in', () => {
  assert.match(page, /href="\/auth\/sign-in\.html"/);
  assert.match(page, /Sign in to load your organizer/);
});
