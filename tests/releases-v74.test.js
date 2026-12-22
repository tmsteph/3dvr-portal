import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);

describe('release v0.0.74: stale-link dead ends fixed', () => {
  it('shows v0.0.74 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');

    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*href="v0\.0\.74\.html">v0\.0\.74/);
    assert.match(index, /December 22, 2026/);
    assert.match(index, /stale-link dead ends/);
  });

  it('ships the v0.0.74 page with a coherent nav chain and the live targets', async () => {
    const html = await readFile(new URL('v0.0.74.html', releasesDir), 'utf8');

    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 22, 2026/);
    assert.match(html, /href="v0\.0\.73\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    assert.match(html, /portal\.3dvr\.tech\/blog\//);
    assert.match(html, /portal\.3dvr\.tech\/garden\//);
    assert.match(html, /show-control\/open-show\/mvp\//);
    assert.match(html, /free-page\/demo\/barber\.html/);
  });

  it('links v0.0.73 forward to v0.0.74', async () => {
    const html = await readFile(new URL('v0.0.73.html', releasesDir), 'utf8');

    assert.match(html, /href="v0\.0\.74\.html">Next release<\/a>/);
  });
});
