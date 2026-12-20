import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);

describe('road to 1.0: campaign 1 public face (v0.0.65-v0.0.72)', () => {
  it('shows v0.0.72 as the latest release and groups the road to 1.0 into campaigns', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');

    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*href="v0\.0\.72\.html">v0\.0\.72/);
    assert.match(index, /<h2>Road to 1\.0<\/h2>/);
    assert.match(index, /Campaign 1: Public Face\. Shipped\./);
    assert.match(index, /Campaign 2: The Daily Tool\. In progress\./);
    assert.match(index, /Campaign 3: Sign-in and Accounts\. Next\./);
    assert.match(index, /Campaign 4: Businesses\. Next\./);
    for (const version of ['65', '66', '67', '68', '69', '70', '71', '72']) {
      assert.match(index, new RegExp(`href="v0\\.0\\.${version}\\.html">v0\\.0\\.${version}`));
    }
  });

  it('ships the eight December 20 pages with a coherent nav chain and live URLs', async () => {
    const pages = [
      ['v0.0.65.html', 'v0.0.64.html', 'v0.0.66.html', /portal\.3dvr\.tech\/breathe\//],
      ['v0.0.66.html', 'v0.0.65.html', 'v0.0.67.html', /portal\.3dvr\.tech\/status\//],
      ['v0.0.67.html', 'v0.0.66.html', 'v0.0.68.html', /portal\.3dvr\.tech\/freelance\//],
      ['v0.0.68.html', 'v0.0.67.html', 'v0.0.69.html', /portal\.3dvr\.tech\/consulting\//],
      ['v0.0.69.html', 'v0.0.68.html', 'v0.0.70.html', /portal\.3dvr\.tech\/portfolio\//],
      ['v0.0.70.html', 'v0.0.69.html', 'v0.0.71.html', /portal\.3dvr\.tech\/timeline\//],
      ['v0.0.71.html', 'v0.0.70.html', 'v0.0.72.html', /portal\.3dvr\.tech\/law-office-automation\//],
      ['v0.0.72.html', 'v0.0.71.html', null, /portal\.3dvr\.tech\/services\//],
    ];

    for (const [filename, previous, next, liveUrl] of pages) {
      const html = await readFile(new URL(filename, releasesDir), 'utf8');
      assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
      assert.match(html, /December 20, 2026/);
      assert.match(html, new RegExp(`href="${previous.replace('.', '\\.') }">Previous release</a>`));
      if (next) {
        assert.match(html, new RegExp(`href="${next.replace('.', '\\.') }">Next release</a>`));
      } else {
        assert.match(html, /Latest release/);
      }
      assert.match(html, liveUrl);
    }
  });
});
