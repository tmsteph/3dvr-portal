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

test('wall-of-text offer renders structured: chips, contact, link buttons', () => {
  const html = renderFreeSite({ slug: 'abm', name: 'ABM Chartered Accountants', verified: false,
    offer: 'London accounting firm in Canary Wharf specialising in accounting, bookkeeping, payroll, VAT and tax planning for startups and SMEs. Suite 3G/H, 10 Tiller Rd, London E14 8PX, UK. Phone 020 7515 7080. Mon-Fri 10am-6pm. Contact: Dennis Wright, Accountant. Website: https://example.com/ Bookkeeping: https://example.com/services/bookkeeping/' });
  assert.match(html, /class="chips"/);
  assert.match(html, /<li>Bookkeeping<\/li>/);
  assert.match(html, /href="tel:02075157080"/);
  assert.match(html, />Website<\/a>/);
  assert.match(html, />Bookkeeping<\/a>/);
  assert.match(html, /Dennis Wright, Accountant/);
  assert.doesNotMatch(html, />https:\/\/example\.com/); // no raw URL wall
  const evil = renderFreeSite({ slug: 'y', name: 'Y', verified: false,
    offer: 'Hi <img src=x onerror=alert(1)> javascript:alert(1) https://ok.example/a' });
  assert.doesNotMatch(evil, /<img/);
  assert.doesNotMatch(evil, /href="javascript:/);
});
