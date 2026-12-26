import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);

describe('release v0.0.80: freelance desk dead ends fixed', () => {
  it('shows v0.0.80 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');
    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*?href="v0\.0\.80\.html">v0\.0\.80/);
    assert.match(index, /December 26, 2026/);
    assert.match(index, /freelance desk dead ends fixed/);
  });

  it('ships the v0.0.80 page with a coherent nav chain', async () => {
    const html = await readFile(new URL('v0.0.80.html', releasesDir), 'utf8');
    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 26, 2026/);
    assert.match(html, /href="v0\.0\.79\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    const prev = await readFile(new URL('v0.0.79.html', releasesDir), 'utf8');
    assert.match(prev, /href="v0\.0\.80\.html">Next release<\/a>/);
  });

  it('names the two fixed dead ends and their live target', async () => {
    const html = await readFile(new URL('v0.0.80.html', releasesDir), 'utf8');
    assert.match(html, /\/freelance\/schedule\.html/);
    assert.match(html, /\/freelance\/booking\.html/);
    assert.match(html, /href="\/freelance\/"/);
    assert.match(html, /2 filtered document requests/);
  });
});
