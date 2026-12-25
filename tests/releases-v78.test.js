import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);

describe('release v0.0.78: three stale-link dead ends fixed', () => {
  it('shows v0.0.78 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');
    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*?href="v0\.0\.78\.html">v0\.0\.78/);
    assert.match(index, /December 25, 2026/);
    assert.match(index, /Three more stale-link dead ends fixed/);
  });

  it('ships the v0.0.78 page with a coherent nav chain', async () => {
    const html = await readFile(new URL('v0.0.78.html', releasesDir), 'utf8');
    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 25, 2026/);
    assert.match(html, /href="v0\.0\.77\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    const prev = await readFile(new URL('v0.0.77.html', releasesDir), 'utf8');
    assert.match(prev, /href="v0\.0\.78\.html">Next release<\/a>/);
  });

  it('names the three fixed dead ends and their live targets', async () => {
    const html = await readFile(new URL('v0.0.78.html', releasesDir), 'utf8');
    assert.match(html, /\/services/);
    assert.match(html, /href="\/services\/"/);
    assert.match(html, /\/demo\/cleaning\.html/);
    assert.match(html, /href="\/free-page\/demo\/cleaning\.html"/);
    assert.match(html, /\/freelance\/workspace\.html/);
    assert.match(html, /href="\/freelance\/"/);
    assert.match(html, /5 filtered document requests/);
  });
});
