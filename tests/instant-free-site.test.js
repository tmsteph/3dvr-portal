import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slugifySiteName, renderFreeSite, screenFreeSite, publishFreeSite, readFreeSite } from '../src/free-sites/instant-site.js';

test('slug, escape, disclaimer, hold, collision', () => {
  assert.equal(slugifySiteName('Rosa\'s Garden Care!'), 'rosa-s-garden-care');
  const html = renderFreeSite({ slug:'x', name: 'CoinDesk <script>alert(1)</script>', offer: 'News <iframe src=x>', verified:false });
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<iframe/);
  assert.match(html, /Not affiliated/);
  assert.equal(screenFreeSite({ name: 'Bank', offer: 'verify your password now' }).held, true);
  assert.equal(screenFreeSite({ name: 'Rosa', offer: 'Garden care in Rosarito' }).held, false);
  const dir = mkdtempSync(join(tmpdir(), 'free-sites-'));
  const a = publishFreeSite({ name: 'Test Co', offer: 'One', email: 'a@b.co' }, { dir });
  const b = publishFreeSite({ name: 'Test Co', offer: 'Two', email: 'b@b.co' }, { dir });
  assert.notEqual(a.slug, b.slug);
  assert.match(renderFreeSite(readFreeSite(a.slug, { dir })), /Test Co/);
  assert.match(renderFreeSite(readFreeSite(a.slug, { dir })), /noindex/);
  const again = publishFreeSite({ name: 'Test Co', offer: 'One', email: 'a@b.co' }, { dir });
  assert.equal(again.slug, a.slug); assert.equal(again.existing, true);
  assert.equal(readFreeSite('../etc', { dir }), null);
});
