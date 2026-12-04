// Thomas Stephens' real Crew Availability schedule: the first live page.
// Data is the same Thomas-approved public set as his AV availability page
// (tmsteph.com/av/availability/), cross-checked against the Encore schedule
// in Lighthouse, the IATSE availability grid, and his UKG vacation
// approvals on 2026-12-03.
// Rule (Thomas, 2026-11-23): any day with no personal or professional
// appointment is available; Encore show days are listed as booked with
// role and venue only. Days that are neither stay unmarked, and unmarked
// days do not indicate availability. That includes his UKG-approved
// vacation days Dec 13, 14 and 15 and his Dec 16-23 time off. Dec 10 was
// approved vacation too, until UKG cancelled it on 2026-12-03 so he could
// keep his Gaylord Pacific shift that day; it is booked below.
const OFFERED_DAYS = [
  '2026-11-24', '2026-11-28',
  '2026-12-05',
  '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'
];
const BOOKED_DAYS = [
  ['2026-11-27', 'Supervisor · Manchester Grand Hyatt'],
  ['2026-11-29', 'Supervisor · Manchester Grand Hyatt'],
  ['2026-11-30', 'Floor · Manchester Grand Hyatt'],
  ['2026-12-02', 'Breakout Op · Manchester Grand Hyatt'],
  ['2026-12-03', 'Breakout Op · Manchester Grand Hyatt'],
  ['2026-12-04', 'Breakout Op · Manchester Grand Hyatt'],
  ['2026-12-06', 'A1 Audio Engineer · Manchester Grand Hyatt'],
  ['2026-12-07', 'A1 Audio Engineer · Manchester Grand Hyatt'],
  ['2026-12-08', 'A1 Audio Engineer · Manchester Grand Hyatt'],
  ['2026-12-09', 'A1 Audio Engineer · Manchester Grand Hyatt'],
  ['2026-12-10', 'Gaylord Pacific · 6 AM–11 AM'],
  ['2026-12-11', 'Audio Tech · Manchester Grand Hyatt'],
  ['2026-12-12', 'Audio Tech · Manchester Grand Hyatt']
];

const pacificDateFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
});
const monthFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC', year: 'numeric', month: 'long'
});
const dayFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC', weekday: 'short', month: 'long', day: 'numeric', year: 'numeric'
});

function dateKey(year, month, day) {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function pacificToday(now) {
  const parts = Object.fromEntries(
    pacificDateFormat.formatToParts(now).map(({ type, value }) => [type, value])
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month) - 1,
    key: `${parts.year}-${parts.month}-${parts.day}`
  };
}

function schedule() {
  return { offered: new Set(OFFERED_DAYS), booked: new Map(BOOKED_DAYS) };
}

function upcomingOpenings(todayKey, offered) {
  return [...offered].filter(day => day >= todayKey).sort();
}

function upcomingBooked(todayKey, booked) {
  return [...booked]
    .filter(([day]) => day >= todayKey)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function buildMonth(year, month, todayKey, offered, booked) {
  const first = new Date(Date.UTC(year, month, 1));
  const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const leading = first.getUTCDay();
  const cellCount = Math.ceil((leading + length) / 7) * 7;
  const cells = Array.from({ length: cellCount }, (_, index) => {
    const day = index - leading + 1;
    if (day < 1 || day > length) return null;
    const key = dateKey(year, month, day);
    const cell = { day, key, offered: key >= todayKey && offered.has(key) };
    const booking = booked.get(key);
    if (booking) cell.booked = booking;
    return cell;
  });
  return {
    label: monthFormat.format(first),
    cells,
    year: first.getUTCFullYear(),
    month: first.getUTCMonth()
  };
}

function formatDay(key) {
  return dayFormat.format(new Date(`${key}T00:00:00Z`));
}

function holdHref(day) {
  const formatted = formatDay(day);
  const body = `Hi Thomas,\n\nAre you available for this show?\n\nDates and call times (with time zone): ${formatted}\nVenue and city:\nRole:\nOffered rate:\n\nThanks!`;
  return `mailto:tmsteph1290@gmail.com?subject=${encodeURIComponent('AV hold request')}&body=${encodeURIComponent(body)}`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    OFFERED_DAYS,
    BOOKED_DAYS,
    pacificToday,
    schedule,
    upcomingOpenings,
    upcomingBooked,
    buildMonth,
    formatDay,
    dateKey,
    holdHref
  };
}

if (typeof document !== 'undefined') {
  const today = pacificToday(new Date());
  const { offered, booked } = schedule();
  let monthOffset = 0;

  const openings = upcomingOpenings(today.key, offered);
  const openingsList = document.getElementById('openings-list');
  for (const day of openings) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = holdHref(day);
    const time = document.createElement('time');
    time.dateTime = day;
    time.textContent = formatDay(day);
    link.append(time);
    item.append(link);
    openingsList.append(item);
  }
  document.getElementById('openings').hidden = openings.length === 0;

  const bookings = upcomingBooked(today.key, booked);
  const bookedList = document.getElementById('booked-list');
  for (const [day, label] of bookings) {
    const item = document.createElement('li');
    const time = document.createElement('time');
    time.dateTime = day;
    time.textContent = formatDay(day);
    const detail = document.createElement('span');
    detail.textContent = ` · ${label}`;
    item.append(time);
    item.append(detail);
    bookedList.append(item);
  }
  document.getElementById('booked').hidden = bookings.length === 0;

  const tableBody = document.getElementById('days');
  const label = document.getElementById('month-label');
  const status = document.getElementById('dates-status');
  function render() {
    const view = buildMonth(today.year, today.month + monthOffset, today.key, offered, booked);
    label.textContent = view.label;
    const rows = document.createDocumentFragment();
    for (let index = 0; index < view.cells.length; index += 7) {
      const row = document.createElement('tr');
      for (const cell of view.cells.slice(index, index + 7)) {
        const td = document.createElement('td');
        if (cell) {
          if (cell.offered) {
            td.classList.add('offered');
            const link = document.createElement('a');
            link.href = holdHref(cell.key);
            link.textContent = String(cell.day);
            const badge = document.createElement('span');
            badge.className = 'sr-only';
            badge.textContent = ' (available, email a hold request)';
            link.append(badge);
            td.append(link);
          } else {
            td.textContent = String(cell.day);
            if (cell.booked) {
              td.classList.add('booked');
              td.title = cell.booked;
              const badge = document.createElement('span');
              badge.className = 'sr-only';
              badge.textContent = ` (booked: ${cell.booked})`;
              td.append(badge);
            }
          }
        }
        row.append(td);
      }
      rows.append(row);
    }
    tableBody.replaceChildren(rows);
    status.textContent = view.cells.some(cell => cell && cell.offered)
      ? 'Tap a green date to email a hold request for that day.'
      : 'No available dates are listed for this month. Unmarked days don’t indicate availability.';
  }
  document.getElementById('previous').addEventListener('click', () => {
    monthOffset -= 1;
    render();
  });
  document.getElementById('next').addEventListener('click', () => {
    monthOffset += 1;
    render();
  });
  render();
}
