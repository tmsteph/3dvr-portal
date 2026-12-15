import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('spinner page loads the shared Operator embed', async () => {
  const page = await read('spinner/index.html');

  assert.match(page, /<script src="\/operator-embed\.js" defer><\/script>/);
});

test('embed leaves pages that already carry the panel alone', async () => {
  const embed = await read('operator-embed.js');

  assert.match(embed, /if \(document\.getElementById\('homeOperatorForm'\)\) return;/);
  assert.match(embed, /if \(document\.getElementById\('operatorEmbedToggle'\)\) return;/);
});

test('embed injects the exact panel IDs home-operator.js queries', async () => {
  const embed = await read('operator-embed.js');

  for (const id of [
    'homeOperatorResult',
    'homeOperatorReply',
    'homeOperatorFollowUps',
    'homeOperatorAction',
    'homeOperatorForm',
    'homeOperatorInput',
    'homeOperatorSubmit',
    'homeOperatorStatus'
  ]) {
    assert.match(embed, new RegExp(`id="${id}"`), `missing #${id}`);
  }
});

test('embed opens in place and loads the shared Operator module lazily', async () => {
  const embed = await read('operator-embed.js');

  assert.match(embed, /panel\.hidden = !opening;/);
  assert.match(embed, /import\('\/home-operator\.js'\)/);
  assert.doesNotMatch(embed, /location\.(href|assign|replace)/);
});

test('embed toggle and panel clear the spinner topbar layer', async () => {
  const embed = await read('operator-embed.js');

  assert.match(embed, /\.operator-embed-toggle \{\s*position: fixed;\s*z-index: 40;/);
  assert.match(embed, /\.operator-embed-panel \{\s*position: fixed;\s*z-index: 40;/);
});
