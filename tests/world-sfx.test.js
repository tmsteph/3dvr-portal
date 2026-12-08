import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('world sfx: one synthesized module, muted by default, choice persists', async () => {
  const js = await read('world-sfx.js');

  // pure WebAudio synthesis: no audio assets to licence or ship
  assert.match(js, /AudioContext/);
  assert.match(js, /createOscillator/);
  assert.match(js, /createBuffer/);
  assert.doesNotMatch(js, /\.mp3|\.wav|\.ogg|\.m4a/);

  // Thomas's rule (2026-12-08): sound effects are muted by default;
  // the toggle is an enable switch and the choice persists on device
  assert.match(js, /const KEY = 'world\.sfx\.v1'/);
  assert.match(js, /const settings = \{ on: false, vol: 0\.8 \}/);
  assert.match(js, /localStorage\.setItem\(KEY, JSON\.stringify\(settings\)\)/);

  // the full sound vocabulary the world calls by name
  for (const name of ['move', 'select', 'back', 'jump', 'doubleJump', 'land', 'takeoff', 'stall', 'step', 'bounce', 'bonk', 'pickup', 'ring', 'gate']) {
    assert.match(js, new RegExp(`${name}:`), `missing sound: ${name}`);
  }
  // ambience exists but only ever starts on request, never by default
  assert.match(js, /setAmbience/);
  assert.match(js, /ambWanted = false/);
});

test('world shell wires the sfx toggle and menu sounds', async () => {
  const html = await read('3dvr-world/index.html');

  assert.match(html, /<script src="\/world-sfx\.js"><\/script>/);
  // the switch ships in the off state
  assert.match(html, /id="sfxToggle"[^>]*aria-pressed="false"/);
  assert.match(html, /WorldSfx\.bindToggle\(document\.getElementById\('sfxToggle'\)\)/);
  // menu movement rides focus, so keyboard navigation blips too
  assert.match(html, /addEventListener\('focusin'/);
  assert.match(html, /WorldSfx\.play\('move'\)/);
  assert.match(html, /WorldSfx\.play\('select'\)/);
  assert.match(html, /WorldSfx\.play\('back'\)/);
  // ambience belongs to the home view, not the mode frames
  assert.match(html, /WorldSfx\.setAmbience\(key === 'home'\)/);
});

test('preserve inlines the same module and sounds its game events', async () => {
  const html = await read('preserve/index.html');

  // preserve still ships with no external scripts (standing rule)
  assert.doesNotMatch(html, /<script[^>]+src=/);
  // the module rides inline instead, same storage key, same default
  assert.match(html, /const KEY = 'world\.sfx\.v1'/);
  assert.match(html, /const settings = \{ on: false, vol: 0\.8 \}/);
  // its own toggle pill in the HUD, bound the same way
  assert.match(html, /id="sfxBtn"[^>]*aria-pressed="false"/);
  assert.match(html, /WorldSfx\.bindToggle\(document\.getElementById\('sfxBtn'\)\)/);
  assert.match(html, /WorldSfx\.setAmbience\(true\)/);
  // the events Thomas asked for, by name
  for (const name of ['jump', 'land', 'takeoff', 'stall', 'step', 'bounce', 'bonk', 'pickup', 'ring', 'gate', 'select', 'back', 'move']) {
    assert.match(html, new RegExp(`WorldSfx\\.play\\('${name}'\\)`), `preserve missing: ${name}`);
  }
});
