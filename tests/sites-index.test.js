import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

describe('Bare /sites/ directory index', () => {
  it('links instant free site form and community, no private list', async () => {
    const html = await readFile(new URL('../sites/index.html', import.meta.url), 'utf8');
    assert.match(html, /href="\/free-page\/"/);
    assert.match(html, /href="\/community\/"/);
    assert.match(html, /live instantly|live right away/);
    assert.match(html, /\$5\/mo/);
    assert.match(html, /width=device-width/);
    assert.doesNotMatch(html, /@gmail|@agentmail|token=/);
  });
});
