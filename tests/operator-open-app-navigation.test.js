import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { operatorAppTitle } from '../src/operator/app-directory.js';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('app directory resolves display titles for openable apps', () => {
  assert.equal(operatorAppTitle('/little-fish/'), 'Little Fish');
  assert.equal(operatorAppTitle('/games.html'), 'Games');
  assert.equal(operatorAppTitle('/unlisted/'), '');
  assert.equal(operatorAppTitle(''), '');
});

test('open_app outcome carries a navigate directive and names the destination', async () => {
  const actions = await read('operator/actions.js');
  assert.match(actions, /operatorAppTitle/);
  assert.match(actions, /navigate:true/);
  assert.match(actions, /Opening \$\{label\}/);
  assert.doesNotMatch(actions, /Ready to open\./);
});

test('homepage Operator actually navigates when an open_app action completes', async () => {
  const client = await read('home-operator.js');
  assert.match(client, /outcome\?\.navigate && outcome\.url/);
  assert.match(client, /window\.location\.assign\(outcome\.url\)/);
  assert.match(client, /data\.action\?\.type === 'open_app' \? \(outcome\?\.label \|\| ''\)/);
});

test('full Operator navigates and labels open_app with the app title', async () => {
  const client = await read('operator/app.js');
  assert.match(client, /outcome\?\.navigate&&outcome\.url/);
  assert.match(client, /window\.location\.assign\(outcome\.url\)/);
  assert.match(client, /data\.action\?\.type==='open_app'\?\(outcome\?\.label\|\|'workspace'\)/);
});

test('app directory module is public to browser Operator imports on self-host', async () => {
  const policy = await read('scripts/self-host-static-policy.mjs');
  assert.match(policy, /'\/src\/operator\/app-directory\.js'/);
});
