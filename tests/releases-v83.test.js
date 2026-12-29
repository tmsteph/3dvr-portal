import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);

describe('release v0.0.83: three stale-link dead ends fixed', () => {
  it('shows v0.0.83 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');
    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*?href="v0\.0\.83\.html">v0\.0\.83/);
    assert.match(index, /December 29, 2026/);
    assert.match(index, /Three stale-link dead ends fixed/);
  });

  it('ships the v0.0.83 page with a coherent nav chain', async () => {
    const html = await readFile(new URL('v0.0.83.html', releasesDir), 'utf8');
    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 29, 2026/);
    assert.match(html, /href="v0\.0\.82\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    const prev = await readFile(new URL('v0.0.82.html', releasesDir), 'utf8');
    assert.match(prev, /href="v0\.0\.83\.html">Next release<\/a>/);
  });

  it('names the fixed dead ends and their live targets', async () => {
    const html = await readFile(new URL('v0.0.83.html', releasesDir), 'utf8');
    assert.match(html, /\/consulting/);
    assert.match(html, /href="\/consulting\/"/);
    assert.match(html, /\/portfolio/);
    assert.match(html, /href="\/portfolio\/"/);
    assert.match(html, /\/sales\/lead-generation\.html/);
    assert.match(html, /href="\/lead-generation\.html"/);
    assert.match(html, /3 filtered document requests/);
  });
});
