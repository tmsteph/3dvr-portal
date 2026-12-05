import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const page = await readFile(new URL('../os/index.html', import.meta.url), 'utf8');

test('OS launcher carries Thomas\u2019s framing: a portal into our world', () => {
  assert.match(page, /<title>3DVR OS \u2014 A portal into our world<\/title>/);
  assert.match(page, /A portal into our world/);
});

test('OS launcher is only apps and navigation: every tile is a real app surface', () => {
  const expectedHrefs = [
    'https://operator.3dvr.tech/',
    'https://helm.3dvr.tech/',
    'https://portal.3dvr.tech/3dvr-os/',
    'https://portal.3dvr.tech/calendar/',
    'https://portal.3dvr.tech/finance/dashboard.html',
    'https://portal.3dvr.tech/contacts/',
    'https://portal.3dvr.tech/3dvr-world/',
    'https://portal.3dvr.tech/encore/',
    'https://portal.3dvr.tech/system/desk/',
  ];
  for (const href of expectedHrefs) {
    assert.match(page, new RegExp(`href="${href.replaceAll('/', '\\/')}"`), `missing tile for ${href}`);
  }
  // Nine tiles, no more: nothing fake and nothing competing with the tiles.
  // The 3DVR Girl tile was removed 2026-12-04 at Thomas's direction (her
  // surface is private for now); her pages are untouched, only the
  // launcher entry is gone.
  assert.equal((page.match(/class="tile"/g) || []).length, 9);
  assert.doesNotMatch(page, /3DVR Girl/);
});

test('OS launcher uses each app\u2019s own icon, large', () => {
  for (const icon of [
    '/icons/operator-512.png',
    '/icons/helm-512.png',
    '/icons/icon-512.png',
    '/calendar/icons/icon-512.png',
    '/contacts/icons/icon-512.png',
  ]) {
    assert.match(page, new RegExp(`src="${icon.replaceAll('/', '\\/')}"`), `missing icon ${icon}`);
  }
});

test('OS launcher has no external dependencies and works signed out', () => {
  assert.doesNotMatch(page, /<script[^>]+src=/i);
  assert.doesNotMatch(page, /<link[^>]+rel="stylesheet"/i);
  assert.doesNotMatch(page, /fonts\.googleapis\.com/i);
  assert.match(page, /<link rel="manifest" href="\/manifest\.webmanifest">/);
});

test('OS launcher on phones: the monogram fits its art box and cannot bury the app name', () => {
  // Regression for the 2026-12-04 overlap: at phone widths the rows are
  // short, so the monogram is sized by the art height, not by width alone.
  assert.match(page, /@media \(max-width: 699px\) \{\s*\.mono \{ width: auto; height: 100%/);
});
