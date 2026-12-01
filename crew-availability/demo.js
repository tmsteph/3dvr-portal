// Sample availability data + calendar math for the Crew Availability demo.
// The schedule is generated relative to "today" so the sample page always
// shows a current month. The persona is fictional and the page labels the
// calendar as a sample everywhere it appears.
const SAMPLE_BOOKINGS = [
  { offset: 2, label: 'A1 Audio Engineer · Convention Center' },
  { offset: 3, label: 'A1 Audio Engineer · Convention Center' },
  { offset: 9, label: 'Breakout Op · Grand Hotel' },
  { offset: 10, label: 'Breakout Op · Grand Hotel' },
  { offset: 11, label: 'Breakout Op · Grand Hotel' },
  { offset: 16, label: 'Audio Tech · Arena Show' }
];
const SAMPLE_OPEN_OFFSETS = [1, 5, 6, 7, 13, 14, 20, 21, 27];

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

function keyFromOffset(todayKey, offset) {
  const [year, month, day] = todayKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + offset));
  return date.toISOString().slice(0, 10);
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

function sampleSchedule(todayKey) {
  const offered = new Set(SAMPLE_OPEN_OFFSETS.map(offset => keyFromOffset(todayKey, offset)));
  const booked = new Map(
    SAMPLE_BOOKINGS.map(({ offset, label }) => [keyFromOffset(todayKey, offset), label])
  );
  for (const key of booked.keys()) offered.delete(key);
  return { offered, booked };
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

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SAMPLE_BOOKINGS,
    SAMPLE_OPEN_OFFSETS,
    pacificToday,
    sampleSchedule,
    upcomingOpenings,
    upcomingBooked,
    buildMonth,
    formatDay,
    dateKey,
    keyFromOffset
  };
}

if (typeof document !== 'undefined') {
  const today = pacificToday(new Date());
  const { offered, booked } = sampleSchedule(today.key);
  let monthOffset = 0;

  const openings = upcomingOpenings(today.key, offered);
  const openingsList = document.getElementById('sample-openings-list');
  for (const day of openings) {
    const item = document.createElement('li');
    const time = document.createElement('time');
    time.dateTime = day;
    time.textContent = formatDay(day);
    item.append(time);
    openingsList.append(item);
  }
  document.getElementById('sample-openings').hidden = openings.length === 0;

  const bookings = upcomingBooked(today.key, booked);
  const bookedList = document.getElementById('sample-booked-list');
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
  document.getElementById('sample-booked').hidden = bookings.length === 0;

  const tableBody = document.getElementById('sample-days');
  const label = document.getElementById('sample-month-label');
  function render() {
    const view = buildMonth(today.year, today.month + monthOffset, today.key, offered, booked);
    label.textContent = view.label;
    const rows = document.createDocumentFragment();
    for (let index = 0; index < view.cells.length; index += 7) {
      const row = document.createElement('tr');
      for (const cell of view.cells.slice(index, index + 7)) {
        const td = document.createElement('td');
        if (cell) {
          td.textContent = String(cell.day);
          if (cell.offered) {
            td.classList.add('offered');
            const badge = document.createElement('span');
            badge.className = 'sr-only';
            badge.textContent = ' (available)';
            td.append(badge);
          }
          if (cell.booked) {
            td.classList.add('booked');
            td.title = cell.booked;
            const badge = document.createElement('span');
            badge.className = 'sr-only';
            badge.textContent = ` (booked: ${cell.booked})`;
            td.append(badge);
          }
        }
        row.append(td);
      }
      rows.append(row);
    }
    tableBody.replaceChildren(rows);
  }
  document.getElementById('sample-previous').addEventListener('click', () => {
    monthOffset -= 1;
    render();
  });
  document.getElementById('sample-next').addEventListener('click', () => {
    monthOffset += 1;
    render();
  });
  render();
}
