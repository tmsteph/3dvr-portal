import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// schedule.js is a plain browser script with a CommonJS export guard (same
// pattern as crew-availability/demo.js). Load it in a vm context with a stub
// module and no document so only the pure logic runs.
const source = fs.readFileSync(
  new URL('../crew-availability/thomas-stephens/schedule.js', import.meta.url),
  'utf8'
);
const sandbox = { module: { exports: {} }, console };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);

const {
  OFFERED_DAYS,
  BOOKED_DAYS,
  schedule,
  upcomingOpenings,
  upcomingBooked,
  buildMonth
} = sandbox.module.exports;

const TODAY = '2026-12-02'; // a Wednesday

test('thomas schedule never marks a day both offered and booked', () => {
  const { offered, booked } = schedule();
  for (const key of booked.keys()) {
    assert.equal(offered.has(key), false, `${key} is both offered and booked`);
  }
  assert.equal(offered.size, OFFERED_DAYS.length);
  assert.equal(booked.size, BOOKED_DAYS.length);
});

test('verified December facts: Dec 2 booked, Dec 5 open, Dec 16-23 unmarked', () => {
  const { offered, booked } = schedule();
  // Dec 2 2026 is a confirmed Encore shift (Breakout Op, Bridge Championships).
  assert.equal(booked.get('2026-12-02'), 'Breakout Op · Manchester Grand Hyatt');
  assert.equal(booked.get('2026-12-06'), 'A1 Audio Engineer · Manchester Grand Hyatt');
  assert.ok(offered.has('2026-12-05'));
  // Dec 10 was UKG-approved vacation until UKG cancelled it on Dec 3 so
  // Thomas could keep his Gaylord Pacific shift that day (6 AM-11 AM).
  assert.equal(booked.get('2026-12-10'), 'Gaylord Pacific · 6 AM–11 AM');
  assert.equal(offered.has('2026-12-10'), false);
  // Dec 13, 14, 15 are UKG-approved vacation: never offered, never booked.
  for (const key of ['2026-12-13', '2026-12-14', '2026-12-15']) {
    assert.equal(offered.has(key), false, `${key} must not be offered`);
    assert.equal(booked.has(key), false, `${key} must not be booked`);
  }
  // Dec 16-23 is Thomas's time off: never offered, never booked.
  for (let day = 16; day <= 23; day += 1) {
    const key = `2026-12-${day}`;
    assert.equal(offered.has(key), false, `${key} must not be offered`);
    assert.equal(booked.has(key), false, `${key} must not be booked`);
  }
});

test('upcoming lists from Dec 2 are sorted and exclude past days', () => {
  const { offered, booked } = schedule();
  const openings = upcomingOpenings(TODAY, offered);
  assert.equal(openings.join(','), [...openings].sort().join(','));
  assert.ok(openings.every(day => day >= TODAY));
  assert.equal(openings[0], '2026-12-05');
  const bookings = upcomingBooked(TODAY, booked);
  assert.ok(bookings.every(([day]) => day >= TODAY));
  assert.equal(bookings[0][0], '2026-12-02');
});

test('buildMonth renders December 2026 with correct shape', () => {
  const { offered, booked } = schedule();
  const view = buildMonth(2026, 11, TODAY, offered, booked);
  assert.equal(view.label, 'December 2026');
  assert.equal(view.cells.length % 7, 0);
  const days = view.cells.filter(Boolean);
  assert.equal(days.length, 31);
  const dec2 = days.find(cell => cell.key === '2026-12-02');
  assert.equal(dec2.booked, 'Breakout Op · Manchester Grand Hyatt');
  assert.equal(dec2.offered, false);
  const dec5 = days.find(cell => cell.key === '2026-12-05');
  assert.equal(dec5.offered, true);
  assert.equal(dec5.booked, undefined);
});

test('thomas page is a real page, not the labeled sample', () => {
  const page = fs.readFileSync(
    new URL('../crew-availability/thomas-stephens/index.html', import.meta.url),
    'utf8'
  );
  assert.match(page, /Thomas Stephens/);
  assert.match(page, /crew-availability\/thomas-stephens\//);
  assert.doesNotMatch(page, /Sample page/);
  assert.doesNotMatch(page, /made-up/);
});
