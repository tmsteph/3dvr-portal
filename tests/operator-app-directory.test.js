import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OPERATOR_APP_DIRECTORY, normalizeOperatorAppUrl, buildOperatorAppDirectoryInstruction } from '../src/operator/app-directory.js';

test('catalog routes are unique and discoverable', () => {
  assert.equal(new Set(OPERATOR_APP_DIRECTORY.map(app => app.url)).size, OPERATOR_APP_DIRECTORY.length);
  for (const url of ['/life/', '/calendar/', '/freelance/', '/show-control/', '/games.html', '/helm/', '/sky-room/', '/growth-desk/funnel.html']) {
    assert.equal(normalizeOperatorAppUrl(url), url);
    assert.ok(buildOperatorAppDirectoryInstruction().includes(url));
  }
});
test('navigation is exact, first-party, and does not grant action permission', () => {
  for (const url of ['https://example.org/', '/unlisted/', '/admin/', '/calendar/?share=1', '//example.org/']) assert.equal(normalizeOperatorAppUrl(url), '');
  assert.ok(buildOperatorAppDirectoryInstruction().includes('action must stay none'));
});
