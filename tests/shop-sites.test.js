import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// demo.js is a plain browser script with a CommonJS export guard (same
// pattern as the Crew Availability demo). Load it in a vm context with a
// stub module and no document so only the pure logic runs.
const source = fs.readFileSync(
  new URL('../shop-sites/demo.js', import.meta.url),
  'utf8'
);
const sandbox = { module: { exports: {} }, console };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);

const {
  SAMPLE_SHOP,
  formatTime,
  openStatus,
  hoursRows
} = sandbox.module.exports;

// All instants below are chosen for their America/Los_Angeles wall time.
// December 2026: PST is UTC-8. Dec 1 is a Tuesday, Dec 5 a Saturday,
// Dec 6 a Sunday.

test('formatTime renders shop hours the way a customer reads them', () => {
  assert.equal(formatTime('08:00'), '8 AM');
  assert.equal(formatTime('17:30'), '5:30 PM');
  assert.equal(formatTime('14:00'), '2 PM');
  assert.equal(formatTime('12:00'), '12 PM');
});

test('openStatus is open during weekday hours', () => {
  // Tuesday 10:00 AM Pacific
  const status = openStatus(SAMPLE_SHOP, new Date('2026-12-01T18:00:00Z'));
  assert.equal(status.open, true);
  assert.equal(status.dayIndex, 2);
  assert.equal(status.label, 'Open now · closes 5:30 PM');
});

test('openStatus before opening says when it opens today', () => {
  // Tuesday 7:00 AM Pacific
  const status = openStatus(SAMPLE_SHOP, new Date('2026-12-01T15:00:00Z'));
  assert.equal(status.open, false);
  assert.equal(status.label, 'Closed · opens 8 AM today');
});

test('openStatus after closing points at tomorrow', () => {
  // Tuesday 6:30 PM Pacific
  const status = openStatus(SAMPLE_SHOP, new Date('2026-12-02T02:30:00Z'));
  assert.equal(status.open, false);
  assert.equal(status.label, 'Closed · opens 8 AM tomorrow');
});

test('openStatus respects the short Saturday and closed Sunday', () => {
  // Saturday 1:30 PM Pacific: still open, closes 2 PM
  const saturday = openStatus(SAMPLE_SHOP, new Date('2026-12-05T21:30:00Z'));
  assert.equal(saturday.open, true);
  assert.equal(saturday.label, 'Open now · closes 2 PM');
  // Saturday 2:30 PM Pacific: closed, next opening is Monday (Sunday closed)
  const saturdayLate = openStatus(SAMPLE_SHOP, new Date('2026-12-05T22:30:00Z'));
  assert.equal(saturdayLate.open, false);
  assert.equal(saturdayLate.label, 'Closed · opens 8 AM Monday');
  // Sunday noon Pacific: closed, opens Monday
  const sunday = openStatus(SAMPLE_SHOP, new Date('2026-12-06T20:00:00Z'));
  assert.equal(sunday.open, false);
  assert.equal(sunday.label, 'Closed · opens 8 AM tomorrow');
});

test('hoursRows covers the week Monday-first with a closed Sunday', () => {
  const rows = hoursRows(SAMPLE_SHOP);
  assert.equal(rows.length, 7);
  assert.equal(rows[0].day, 'Monday');
  assert.equal(rows[0].label, '8 AM – 5:30 PM');
  assert.equal(rows[5].day, 'Saturday');
  assert.equal(rows[5].label, '9 AM – 2 PM');
  assert.equal(rows[6].day, 'Sunday');
  assert.equal(rows[6].label, 'Closed');
});

test('landing page labels the sample as fictional and carries the signup', () => {
  const page = fs.readFileSync(
    new URL('../shop-sites/index.html', import.meta.url),
    'utf8'
  );
  assert.match(page, /Sample page · fictional shop/);
  assert.match(page, /fictional shop, with made-up details/);
  assert.match(page, /555-0147/);
  assert.match(page, /id="shopSignup"/);
  assert.match(page, /early-access/i);
  assert.match(page, /10-minute conversation/);
  assert.match(page, /portal\.3dvr\.tech\/free-page\//);
  assert.doesNotMatch(page, /testimonial/i);
  assert.doesNotMatch(page, /\$\s?\d/);
});

test('signup stores tags as a comma-separated string, never an array', () => {
  // Gun rejects raw arrays in a put ("Invalid data: Array") and the CRM
  // reads tags as a comma-separated string. This regressed once already
  // in live testing on another page, so pin the format down.
  const app = fs.readFileSync(
    new URL('../shop-sites/app.js', import.meta.url),
    'utf8'
  );
  assert.match(app, /tags: 'shop-sites, early-access, waitlist'/);
  assert.doesNotMatch(app, /tags: \[/);
});

test('signup seals personal fields to the owner before storage', () => {
  // Same Codex P1 pattern as Human API: the shared Gun roots are readable
  // by any relay client, so the signup seals through the shared module.
  const app = fs.readFileSync(
    new URL('../shop-sites/app.js', import.meta.url),
    'utf8'
  );
  assert.ok(app.includes("from '../intake/encrypted-intake.js'"));
  assert.ok(app.includes('encryptIntakePayload'));
  assert.ok(app.includes('intakeEncrypted: true'));
  assert.ok(app.includes("buildIntakeId('lead-shop-sites')"));
});
