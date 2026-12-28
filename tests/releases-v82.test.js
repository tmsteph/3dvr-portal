import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);

describe('release v0.0.82: Field Portraits dead end fixed', () => {
  it('shows v0.0.82 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');
    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*?href="v0\.0\.82\.html">v0\.0\.82/);
    assert.match(index, /December 28, 2026/);
    assert.match(index, /bare Field Portraits address fixed/);
  });

  it('ships the v0.0.82 page with a coherent nav chain', async () => {
    const html = await readFile(new URL('v0.0.82.html', releasesDir), 'utf8');
    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 28, 2026/);
    assert.match(html, /href="v0\.0\.81\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    const prev = await readFile(new URL('v0.0.81.html', releasesDir), 'utf8');
    assert.match(prev, /href="v0\.0\.82\.html">Next release<\/a>/);
  });

  it('names the fixed dead end and its live target', async () => {
    const html = await readFile(new URL('v0.0.82.html', releasesDir), 'utf8');
    assert.match(html, /\/field-portraits/);
    assert.match(html, /href="\/3dvr-girl\/field-portraits\/"/);
    assert.match(html, /1 filtered document request/);
  });
});
