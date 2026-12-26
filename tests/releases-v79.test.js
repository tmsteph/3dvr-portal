import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);

describe('release v0.0.79: portal home clean', () => {
  it('shows v0.0.79 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');
    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*?href="v0\.0\.79\.html">v0\.0\.79/);
    assert.match(index, /December 26, 2026/);
    assert.match(index, /Portal home cleaned/);
  });

  it('ships the v0.0.79 page with a coherent nav chain', async () => {
    const html = await readFile(new URL('v0.0.79.html', releasesDir), 'utf8');
    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 26, 2026/);
    assert.match(html, /href="v0\.0\.78\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    const prev = await readFile(new URL('v0.0.78.html', releasesDir), 'utf8');
    assert.match(prev, /href="v0\.0\.79\.html">Next release<\/a>/);
  });

  it('describes the portal home clean changes', async () => {
    const html = await readFile(new URL('v0.0.79.html', releasesDir), 'utf8');
    assert.match(html, /gold headline.*gray paragraph removed/);
    assert.match(html, /positioning div.*lines 797-800/);
    assert.match(html, /CSS.*lines 357-359/);
    assert.match(html, /Mission copy remains intact/);
    assert.match(html, /\/make-money\//);
  });
});