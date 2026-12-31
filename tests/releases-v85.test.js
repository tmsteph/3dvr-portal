import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);

describe('release v0.0.85: career pathways dead end fixed', () => {
  it('shows v0.0.85 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');
    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*?href="v0\.0\.85\.html">v0\.0\.85/);
    assert.match(index, /December 31, 2026/);
    assert.match(index, /Career pathways dead end fixed/);
  });

  it('ships the v0.0.85 page with a coherent nav chain', async () => {
    const html = await readFile(new URL('v0.0.85.html', releasesDir), 'utf8');
    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 31, 2026/);
    assert.match(html, /href="v0\.0\.84\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    const prev = await readFile(new URL('v0.0.84.html', releasesDir), 'utf8');
    assert.match(prev, /href="v0\.0\.85\.html">Next release<\/a>/);
  });

  it('names the fixed dead end and its live targets', async () => {
    const html = await readFile(new URL('v0.0.85.html', releasesDir), 'utf8');
    assert.match(html, /\/career-pathways\//);
    assert.match(html, /href="\/career-launch\/"/);
    assert.match(html, /href="\/opportunity-builder\/"/);
    assert.match(html, /1 filtered document request/);
  });

  it('ships a career-pathways landing page linking both pathways', async () => {
    const landing = await readFile(new URL('../career-pathways/index.html', import.meta.url), 'utf8');
    assert.match(landing, /<title>Career Pathways \| 3DVR Portal<\/title>/);
    assert.match(landing, /href="\.\.\/career-launch\/"/);
    assert.match(landing, /href="\.\.\/opportunity-builder\/"/);
    assert.doesNotMatch(landing, /encore-200/);
  });
});
