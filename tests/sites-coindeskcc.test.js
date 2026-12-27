import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

describe('CoinDesk CC free directory page', () => {
  it('names the desk, keeps the non-affiliation disclaimer, links out', async () => {
    const html = await readFile(new URL('../sites/coindeskcc/index.html', import.meta.url), 'utf8');
    assert.match(html, /CoinDesk CC/);
    assert.match(html, /not affiliated with CoinDesk\.com/);
    assert.match(html, /https:\/\/coindesk\.cc/);
    assert.match(html, /width=device-width/);
  });
});
