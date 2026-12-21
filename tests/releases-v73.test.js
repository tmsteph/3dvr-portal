import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);

describe('release v0.0.73: danny dead end fix', () => {
  it('shows v0.0.73 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');

    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*href="v0\.0\.73\.html">v0\.0\.73/);
    assert.match(index, /December 21, 2026/);
    assert.match(index, /Danny dead end/);
  });

  it('ships the v0.0.73 page with a coherent nav chain and the live danny URL', async () => {
    const html = await readFile(new URL('v0.0.73.html', releasesDir), 'utf8');

    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 21, 2026/);
    assert.match(html, /href="v0\.0\.72\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    assert.match(html, /danny\.3dvr\.tech/);
  });

  it('links v0.0.72 forward to v0.0.73', async () => {
    const html = await readFile(new URL('v0.0.72.html', releasesDir), 'utf8');

    assert.match(html, /href="v0\.0\.73\.html">Next release<\/a>/);
  });
});
