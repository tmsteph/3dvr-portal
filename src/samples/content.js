// Content model for one-click sample sites: the trades a sample can be
// built from, the readable random names, and how a visitor's portal
// identity becomes the name on the site. Pure and dependency-free so the
// handler, the renderer, and the tests all share one source of truth.

export const SAMPLE_TRADES = [
  {
    id: 'food-truck',
    label: 'Food truck',
    suffix: 'Tacos',
    tagline: 'Birria tacos, baja fish, and breakfast burritos from a truck that parks where lunch already happens.',
    phone: '(619) 555-0142',
    services: [
      { name: 'Birria tacos with consommé', blurb: 'Slow-braised beef, melted cheese, rich dipping broth.', price: '$14' },
      { name: 'Baja fish tacos', blurb: 'Crispy battered fish, cabbage slaw, chipotle crema.', price: '$12' },
      { name: 'Breakfast burrito', blurb: 'Eggs, potatoes, cheese, and your choice of bacon or chorizo.', price: '$11' },
      { name: 'Chicken tinga torta', blurb: 'Chipotle chicken, avocado, and pickled onion on a toasted roll.', price: '$13' },
      { name: 'Aguas frescas', blurb: 'Jamaica, horchata, or whatever fruit looked best this morning.', price: '$5' }
    ],
    hours: [
      { day: 'Monday', detail: 'Miramar business park · 11:00 AM – 2:00 PM' },
      { day: 'Tuesday – Thursday', detail: 'Downtown, 6th & B · 11:00 AM – 3:00 PM' },
      { day: 'Friday', detail: 'Kearny Mesa · 11:00 AM – 3:00 PM' },
      { day: 'Saturday', detail: 'Balboa Park events · 10:00 AM – 4:00 PM' },
      { day: 'Sunday', detail: 'Closed' }
    ],
    note: 'Vegetarian options every day. The full menu is on the truck, and catering trays are available with two days of notice.',
    briefOffer: 'I run a food truck. I want people to see what I serve, where I park each week, my hours, and how to book the truck for events.'
  },
  {
    id: 'barber',
    label: 'Barber shop',
    suffix: 'Barber Co.',
    tagline: 'Sharp cuts, clean fades, and straight-razor finishes. Walk in rough, walk out ready.',
    phone: '(619) 555-0143',
    services: [
      { name: 'Classic haircut', blurb: 'Consult, cut, wash, and style. The full half hour, never rushed.', price: '$30' },
      { name: 'Skin fade', blurb: 'Blended to the skin with a hot-lather neckline finish.', price: '$32' },
      { name: 'Beard trim & hot towel', blurb: 'Shaped, lined up, and finished with a hot towel and oil.', price: '$18' },
      { name: 'Kids cut (12 & under)', blurb: 'Patient chairs, first-cut certificates, no tears policy.', price: '$22' },
      { name: 'The full works', blurb: 'Cut, beard, hot towel, and a shoulder massage to finish.', price: '$45' }
    ],
    hours: [
      { day: 'Monday', detail: 'Closed' },
      { day: 'Tuesday – Friday', detail: '9:00 AM – 7:00 PM' },
      { day: 'Saturday', detail: '9:00 AM – 5:00 PM' },
      { day: 'Sunday', detail: 'Closed' }
    ],
    note: 'Walk-ins welcome whenever a chair is open. Book ahead on Fridays and Saturdays — they fill up by noon.',
    briefOffer: 'I run a barber shop. I want people to see my services and prices, my hours, and how to book a chair.'
  },
  {
    id: 'cleaning',
    label: 'Home cleaning',
    suffix: 'Home Cleaning',
    tagline: 'A cleaner home without giving up your weekend. Regular, deep, and move-out cleans across San Diego.',
    phone: '(619) 555-0144',
    services: [
      { name: 'Regular clean', blurb: 'Kitchen, baths, floors, and dusting on a weekly or biweekly rhythm.', price: 'from $120' },
      { name: 'Deep clean', blurb: 'Baseboards, grout, inside the oven and fridge. The full reset.', price: 'from $210' },
      { name: 'Move-in / move-out', blurb: 'Empty-home cleans that get deposits back and keys handed over.', price: 'from $260' },
      { name: 'Kitchen & bath refresh', blurb: 'Just the two hardest rooms, done properly, in about two hours.', price: '$95' },
      { name: 'Recurring plans', blurb: 'Same team, same day, every time — and 15% off the single-visit price.', price: 'save 15%' }
    ],
    hours: [
      { day: 'Monday – Friday', detail: '8:00 AM – 6:00 PM' },
      { day: 'Saturday', detail: '9:00 AM – 2:00 PM' },
      { day: 'Sunday', detail: 'Closed' }
    ],
    note: 'We bring our own supplies and serve neighborhoods from North Park to Chula Vista. Every clean is a two-person team.',
    briefOffer: 'I run a home cleaning service. I want people to see what gets cleaned, the areas I serve, and how to ask for a quote.'
  }
];

const NAME_ADJECTIVES = [
  'bright', 'swift', 'golden', 'copper', 'velvet', 'harbor', 'willow', 'ember',
  'juniper', 'silver', 'coral', 'mesa', 'olive', 'onyx', 'sunny', 'wild'
];

const NAME_NOUNS = [
  'fox', 'bear', 'owl', 'heron', 'wolf', 'lynx', 'otter', 'raven',
  'falcon', 'badger', 'moose', 'wren', 'coyote', 'beaver', 'finch', 'stag'
];

export function tradeById(id) {
  return SAMPLE_TRADES.find(trade => trade.id === id) || null;
}

export function pickTrade(random = Math.random) {
  return SAMPLE_TRADES[Math.floor(random() * SAMPLE_TRADES.length) % SAMPLE_TRADES.length];
}

// Readable random subdomain label, e.g. "bright-fox-4821". Three parts and
// a number keep collisions rare and the address easy to say out loud.
export function generateSampleName(random = Math.random) {
  const adjective = NAME_ADJECTIVES[Math.floor(random() * NAME_ADJECTIVES.length) % NAME_ADJECTIVES.length];
  const noun = NAME_NOUNS[Math.floor(random() * NAME_NOUNS.length) % NAME_NOUNS.length];
  const number = 1000 + Math.floor(random() * 9000);
  return `${adjective}-${noun}-${number}`;
}

function titleCaseWords(value) {
  return value.split(' ').filter(Boolean).map(word =>
    word.charAt(0).toUpperCase() + word.slice(1)
  ).join(' ');
}

// A portal alias is a username, sometimes written like "name@3dvr". Turn it
// into a display name fit for a headline, or '' when nothing usable remains.
// This is a cosmetic hint only; it never grants anything.
export function sanitizeDisplayName(raw = '') {
  const base = String(raw || '').split('@')[0].replace(/[._-]+/g, ' ');
  const clean = base.replace(/[^a-zA-Z0-9 '&-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 32).trim();
  return clean ? titleCaseWords(clean) : '';
}

// The full content of one sample site. Signed-in visitors see their own
// name as the business; anonymous visitors get a business name derived
// from the generated subdomain words, so the address and the site match.
export function buildSampleContent({ name = '', trade, displayName = '' } = {}) {
  const chosen = trade && Array.isArray(trade.services) ? trade : SAMPLE_TRADES[0];
  const words = String(name || '').split('-').filter(part => /^[a-z]+$/.test(part)).slice(0, 2);
  const derivedName = words.length === 2 ? `${titleCaseWords(words.join(' '))} ${chosen.suffix}` : chosen.suffix;
  const personal = sanitizeDisplayName(displayName);
  return {
    trade: chosen.id,
    tradeLabel: chosen.label,
    businessName: personal || derivedName,
    madeFor: personal,
    eyebrow: `${chosen.label} · San Diego, CA`,
    tagline: chosen.tagline,
    phone: chosen.phone,
    services: chosen.services,
    hours: chosen.hours,
    note: chosen.note,
    briefOffer: chosen.briefOffer
  };
}
