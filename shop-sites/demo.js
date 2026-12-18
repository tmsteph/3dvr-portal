// Sample shop data + hours logic for the Shop Sites demo.
// The shop is fictional and the page labels it as a sample everywhere it
// appears. Hours are stored per weekday (index 0 = Sunday) as 24h "HH:MM"
// open/close pairs, or null for closed days. Status is computed in the
// shop's timezone (America/Los_Angeles) so the sample always shows a live
// "Open now / Closed" pill, the way a real shop page would.
const SAMPLE_SHOP = {
  name: 'Harbor Street Auto Care',
  tagline: 'Oil, brakes, and honest diagnostics',
  neighborhood: 'North Park, San Diego',
  address: '2841 Harbor Street, San Diego, CA 92104',
  phoneDisplay: '(619) 555-0147',
  phoneHref: 'tel:+16195550147',
  services: [
    { name: 'Oil & filter change', detail: 'Conventional and full synthetic, most cars same day.' },
    { name: 'Brake service', detail: 'Pads, rotors, and a free brake check with any visit.' },
    { name: 'Check-engine diagnostics', detail: 'We read the code, show you the part, and quote before we wrench.' },
    { name: 'Tires & rotation', detail: 'Rotation, balancing, and flat repair while you wait.' }
  ],
  // Index 0 = Sunday. null = closed.
  hours: [
    null,
    { open: '08:00', close: '17:30' },
    { open: '08:00', close: '17:30' },
    { open: '08:00', close: '17:30' },
    { open: '08:00', close: '17:30' },
    { open: '08:00', close: '17:30' },
    { open: '09:00', close: '14:00' }
  ]
};

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const pacificPartsFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function pacificNow(now) {
  const parts = Object.fromEntries(
    pacificPartsFormat.formatToParts(now).map(({ type, value }) => [type, value])
  );
  return {
    dayIndex: WEEKDAY_INDEX[parts.weekday],
    minutes: Number(parts.hour) * 60 + Number(parts.minute)
  };
}

function toMinutes(hhmm) {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return hours * 60 + minutes;
}

function formatTime(hhmm) {
  const [hours, minutes] = hhmm.split(':').map(Number);
  const suffix = hours >= 12 ? 'PM' : 'AM';
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return minutes === 0 ? `${hour12} ${suffix}` : `${hour12}:${String(minutes).padStart(2, '0')} ${suffix}`;
}

function openStatus(shop, now) {
  const { dayIndex, minutes } = pacificNow(now);
  const today = shop.hours[dayIndex];
  if (today && minutes >= toMinutes(today.open) && minutes < toMinutes(today.close)) {
    return { open: true, dayIndex, label: `Open now · closes ${formatTime(today.close)}` };
  }
  if (today && minutes < toMinutes(today.open)) {
    return { open: false, dayIndex, label: `Closed · opens ${formatTime(today.open)} today` };
  }
  for (let step = 1; step <= 7; step += 1) {
    const nextIndex = (dayIndex + step) % 7;
    const next = shop.hours[nextIndex];
    if (next) {
      const when = step === 1 ? 'tomorrow' : DAY_NAMES[nextIndex];
      return { open: false, dayIndex, label: `Closed · opens ${formatTime(next.open)} ${when}` };
    }
  }
  return { open: false, dayIndex, label: 'Closed' };
}

function hoursRows(shop) {
  // Monday-first rows for display, each with its weekday index so the page
  // can highlight today.
  const order = [1, 2, 3, 4, 5, 6, 0];
  return order.map(dayIndex => {
    const entry = shop.hours[dayIndex];
    return {
      dayIndex,
      day: DAY_NAMES[dayIndex],
      label: entry ? `${formatTime(entry.open)} – ${formatTime(entry.close)}` : 'Closed'
    };
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SAMPLE_SHOP,
    DAY_NAMES,
    pacificNow,
    toMinutes,
    formatTime,
    openStatus,
    hoursRows
  };
}

if (typeof document !== 'undefined') {
  const statusEl = document.getElementById('sample-status');
  const status = openStatus(SAMPLE_SHOP, new Date());
  if (statusEl) {
    statusEl.textContent = status.label;
    statusEl.classList.toggle('is-open', status.open);
    statusEl.classList.toggle('is-closed', !status.open);
  }
  for (const row of document.querySelectorAll('[data-day-index]')) {
    if (Number(row.dataset.dayIndex) === status.dayIndex) {
      row.classList.add('is-today');
    }
  }
}
