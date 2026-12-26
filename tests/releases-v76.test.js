import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);
const cloudPage = new URL('../cloud/index.html', import.meta.url);

describe('release v0.0.76: cloud hub dead links fixed', () => {
  it('shows v0.0.76 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');

    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*?href="v0\.0\.76\.html">v0\.0\.76/);
    assert.match(index, /December 23, 2026/);
    assert.match(index, /cloud hub no longer links to pages that do not exist/);
  });

  it('ships the v0.0.76 page with a coherent nav chain', async () => {
    const html = await readFile(new URL('v0.0.76.html', releasesDir), 'utf8');

    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 23, 2026/);
    assert.match(html, /href="v0\.0\.75\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    assert.match(html, /portal\.3dvr\.tech\/cloud\/stack/);
  });

  it('links v0.0.75 forward to v0.0.76', async () => {
    const html = await readFile(new URL('v0.0.75.html', releasesDir), 'utf8');

    assert.match(html, /href="v0\.0\.76\.html">Next release<\/a>/);
  });

  it('cloud page has no links to nonexistent /cloud/ subpages', async () => {
    const html = await readFile(cloudPage, 'utf8');

    assert.doesNotMatch(html, /href="\/cloud\/(stack|roadmap|node|manifesto|deploy|forge|storage|compute|ai|federation)"/);
    for (const anchor of ['stack', 'roadmap', 'node', 'manifesto',
      'deploy', 'forge', 'storage', 'compute', 'ai', 'federation']) {
      assert.match(html, new RegExp(`id="${anchor}"`));
    }
    assert.match(html, /in design, not built/);
  });
});
