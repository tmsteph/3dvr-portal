import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

describe('homepage clean after v0.0.79', () => {
  it('has no positioning div or text', async () => {
    const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
    // Should NOT contain the positioning div
    assert(!html.includes('class="positioning"'));
    assert(!html.includes('positioning__goal'));
    assert(!html.includes('positioning__copy'));
    assert(!html.includes('Our goal is to help people make and save money.'));
    assert(!html.includes('3DVR builds practical websites'));
  });

  it('has essential elements: logo, question, input', async () => {
    const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
    assert(html.includes('id="home-title"'));
    assert(html.includes('What do you want to do?'));
    assert(html.includes('id="homeOperatorInput"'));
  });

  it('has no positioning CSS', async () => {
    const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
    assert(!html.includes('.positioning {'));
    assert(!html.includes('.positioning__goal {'));
    assert(!html.includes('.positioning__copy {'));
  });
});