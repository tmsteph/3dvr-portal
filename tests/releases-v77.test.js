import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

const releasesDir = new URL('../releases/', import.meta.url);
const auditDir = new URL('../lead-leak-audit/', import.meta.url);

describe('release v0.0.77: lead leak audit page slimmed', () => {
  it('shows v0.0.77 as the latest release on the index', async () => {
    const index = await readFile(new URL('index.html', releasesDir), 'utf8');
    assert.match(index, /<h2>Latest Release<\/h2>[\s\S]*?href="v0\.0\.77\.html">v0\.0\.77/);
    assert.match(index, /December 24, 2026/);
    assert.match(index, /Lead Leak Audit page loads far lighter/);
  });

  it('ships the v0.0.77 page with a coherent nav chain', async () => {
    const html = await readFile(new URL('v0.0.77.html', releasesDir), 'utf8');
    assert.match(html, /<nav class="release-nav" aria-label="Release navigation">/);
    assert.match(html, /December 24, 2026/);
    assert.match(html, /href="v0\.0\.76\.html">Previous release<\/a>/);
    assert.match(html, /Latest release/);
    assert.match(html, /938,436 bytes/);
    const prev = await readFile(new URL('v0.0.76.html', releasesDir), 'utf8');
    assert.match(prev, /href="v0\.0\.77\.html">Next release<\/a>/);
  });

  it('audit page embeds no base64 photos and stays light', async () => {
    const html = await readFile(new URL('index.html', auditDir), 'utf8');
    assert.doesNotMatch(html, /data:image/);
    assert.ok(Buffer.byteLength(html) < 100_000, 'audit HTML under 100 KB');
    for (const name of ['hero-contractor.jpg', 'who-contractor.jpg',
      'who-law-office.jpg', 'who-landscaping.jpg']) {
      assert.match(html, new RegExp(`src="img/${name}"`));
      const info = await stat(new URL(`img/${name}`, auditDir));
      assert.ok(info.size > 0 && info.size < 200_000, `${name} right-sized`);
    }
    assert.equal((html.match(/loading="lazy"/g) || []).length, 3);
  });
});
