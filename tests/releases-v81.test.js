import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);

describe('release v0.0.81: self-hosted guide dead end fixed', () => {
  it('shows v0.0.81 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');
    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*?href="v0\.0\.81\.html">v0\.0\.81/);
    assert.match(index, /December 27, 2026/);
    assert.match(index, /self-hosted guide address fixed/);
  });

  it('ships the v0.0.81 page with a coherent nav chain', async () => {
    const html = await readFile(new URL('v0.0.81.html', releasesDir), 'utf8');
    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 27, 2026/);
    assert.match(html, /href="v0\.0\.80\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    const prev = await readFile(new URL('v0.0.80.html', releasesDir), 'utf8');
    assert.match(prev, /href="v0\.0\.81\.html">Next release<\/a>/);
  });

  it('names the fixed dead end and its live target', async () => {
    const html = await readFile(new URL('v0.0.81.html', releasesDir), 'utf8');
    assert.match(html, /\/deployment-guides\/self-hosted\.html/);
    assert.match(html, /href="\/deployment-guides\/self-hosted\/"/);
    assert.match(html, /3 filtered document requests/);
  });
});
