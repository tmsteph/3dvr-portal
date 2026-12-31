import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { isPrivateStaticPath } from '../scripts/self-host-static-policy.mjs';

const guide = readFileSync(new URL('../agile/index.html', import.meta.url), 'utf8');
const home = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('Agile guide is a freestanding public route with a canonical URL', () => {
  assert.equal(isPrivateStaticPath('/agile/'), false);
  assert.equal(isPrivateStaticPath('/agile/index.html'), false);
  assert.match(guide, /<link rel="canonical" href="https:\/\/portal\.3dvr\.tech\/agile\/"/);
  assert.doesNotMatch(guide, /<script\b|<form\b|localStorage|sessionStorage|sign-in\.html/i);
  assert.match(home, /href="\/agile\/"/);
});

test('Agile guide includes its essential reading sections and official sources', () => {
  const ids = [...guide.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size);
  for (const id of ['main', 'values', 'rhythm', 'example', 'principles']) assert.ok(ids.includes(id), id);
  for (const [, id] of guide.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.includes(id), id);
  assert.match(guide, /https:\/\/agilemanifesto\.org\/principles\.html/);
  assert.match(guide, /https:\/\/agilemanifesto\.org\//);
  assert.match(guide, /<meta name="viewport" content="width=device-width,initial-scale=1"/);
  assert.match(guide, /@media\s*\(max-width:\s*740px\)/);
  assert.match(guide, /<a href="\/" class="mark" aria-label="3DVR portal home"/);
});
