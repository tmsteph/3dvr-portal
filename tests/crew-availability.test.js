import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// demo.js is a plain browser script with a CommonJS export guard (same
// pattern as the original AV availability calendar). Load it in a vm
// context with a stub module and no document so only the pure logic runs.
const source = fs.readFileSync(
  new URL('../crew-availability/demo.js', import.meta.url),
  'utf8'
);
const sandbox = { module: { exports: {} }, console };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);

const {
  SAMPLE_BOOKINGS,
  SAMPLE_OPEN_OFFSETS,
  sampleSchedule,
  upcomingOpenings,
  upcomingBooked,
  buildMonth,
  keyFromOffset,
  dateKey
} = sandbox.module.exports;

const TODAY = '2026-12-01'; // a Tuesday

test('keyFromOffset crosses month boundaries', () => {
  assert.equal(keyFromOffset('2026-12-30', 3), '2027-01-02');
  assert.equal(keyFromOffset(TODAY, 0), TODAY);
});

test('sample schedule never marks a day both offered and booked', () => {
  const { offered, booked } = sampleSchedule(TODAY);
  for (const key of booked.keys()) {
    assert.equal(offered.has(key), false, `${key} is both offered and booked`);
  }
});

test('sample schedule covers every declared offset', () => {
  const { offered, booked } = sampleSchedule(TODAY);
  assert.equal(booked.size, SAMPLE_BOOKINGS.length);
  assert.equal(offered.size, SAMPLE_OPEN_OFFSETS.length);
  for (const { offset } of SAMPLE_BOOKINGS) {
    assert.ok(booked.has(keyFromOffset(TODAY, offset)));
  }
});

test('upcoming lists are sorted and exclude past days', () => {
  const { offered, booked } = sampleSchedule(TODAY);
  const openings = upcomingOpenings(TODAY, offered);
  // join before comparing: vm-realm arrays fail deepStrictEqual prototype checks
  assert.equal(openings.join(','), [...openings].sort().join(','));
  assert.ok(openings.every(day => day >= TODAY));
  const bookings = upcomingBooked(TODAY, booked);
  assert.ok(bookings.every(([day]) => day >= TODAY));
});

test('buildMonth renders December 2026 with correct shape', () => {
  const { offered, booked } = sampleSchedule(TODAY);
  const view = buildMonth(2026, 11, TODAY, offered, booked);
  assert.equal(view.label, 'December 2026');
  assert.equal(view.cells.length % 7, 0);
  const days = view.cells.filter(Boolean);
  assert.equal(days.length, 31);
  assert.equal(days[0].key, dateKey(2026, 11, 1));
  const bookedCell = days.find(cell => cell.booked);
  assert.ok(bookedCell, 'expected at least one booked cell in the sample month');
  assert.equal(bookedCell.offered, false);
  const offeredCell = days.find(cell => cell.offered);
  assert.ok(offeredCell, 'expected at least one offered cell in the sample month');
  assert.equal(offeredCell.booked, undefined);
});

test('landing page labels the demo as a sample and carries the signup', () => {
  const page = fs.readFileSync(
    new URL('../crew-availability/index.html', import.meta.url),
    'utf8'
  );
  assert.match(page, /Sample page/);
  assert.match(page, /made-up dates for a made-up tech/);
  assert.match(page, /id="crewSignup"/);
  assert.match(page, /early-access/i);
  assert.doesNotMatch(page, /testimonial/i);
});

test('signup stores tags as a comma-separated string, never an array', () => {
  // Gun rejects raw arrays in a put ("Invalid data: Array") and the CRM
  // reads tags as a comma-separated string. This regressed once already
  // in live testing, so pin the format down.
  const app = fs.readFileSync(
    new URL('../crew-availability/app.js', import.meta.url),
    'utf8'
  );
  assert.match(app, /tags: 'crew-availability, early-access, waitlist'/);
  assert.doesNotMatch(app, /tags: \[/);
});

test('signup seals personal fields to the owner before storage', () => {
  // Same Codex P1 pattern as Human API: the shared Gun roots are readable
  // by any relay client, so the signup seals through the shared module.
  const app = fs.readFileSync(
    new URL('../crew-availability/app.js', import.meta.url),
    'utf8'
  );
  assert.ok(app.includes("from '../intake/encrypted-intake.js'"));
  assert.ok(app.includes('encryptIntakePayload'));
  assert.ok(app.includes('intakeEncrypted: true'));
  assert.ok(app.includes("buildIntakeId('lead-crew-availability')"));
});
