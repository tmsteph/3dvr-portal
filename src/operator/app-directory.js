// Public, first-party destinations only. Opening a workspace does not grant any account or action permission.
export const OPERATOR_APP_DIRECTORY = Object.freeze([
  {
    "url": "/life/",
    "title": "My home",
    "description": "daily priorities, three wins, personal command center"
  },
  {
    "url": "/calendar/",
    "title": "Calendar",
    "description": "schedule, upcoming events, time off, calendar connections"
  },
  {
    "url": "/freelance/",
    "title": "Freelance",
    "description": "freelance AV work, availability, gigs, rates"
  },
  {
    "url": "/crew-availability/",
    "title": "Crew Availability",
    "description": "worker availability page, request holds, early access"
  },
  {
    "url": "/show-control/",
    "title": "OpenShow",
    "description": "audio video lighting, console controls, show workstation, rehearsal"
  },
  {
    "url": "/blog/qu-16-midi-over-ethernet.html",
    "title": "Qu-16 field guide",
    "description": "documented mixer demo and MIDI protocol"
  },
  {
    "url": "/blog/openshow-bench-live-dec2.html",
    "title": "OpenShow field report",
    "description": "bench evidence, verified console tests and limitations"
  },
  {
    "url": "/blog/openshow-field-series.html",
    "title": "OpenShow Field Series",
    "description": "interactive presentation and five chapters"
  },
  {
    "url": "/crm/",
    "title": "CRM",
    "description": "customers, leads, follow-ups"
  },
  {
    "url": "/contacts/",
    "title": "Contacts",
    "description": "people and relationships"
  },
  {
    "url": "/workboard/",
    "title": "Workboard",
    "description": "projects, tasks, issues and agent work"
  },
  {
    "url": "/tasks/",
    "title": "Tasks",
    "description": "work queue"
  },
  {
    "url": "/notes/",
    "title": "Notes",
    "description": "capture and recall notes"
  },
  {
    "url": "/life-space/",
    "title": "Life Space",
    "description": "notes, ideas, links, files and checklists"
  },
  {
    "url": "/growth-desk/",
    "title": "Growth Desk",
    "description": "revenue, outreach and sales"
  },
  {
    "url": "/growth-desk/funnel.html",
    "title": "Automation pipeline",
    "description": "buyer qualification and follow-ups"
  },
  {
    "url": "/growth-operator/",
    "title": "Growth Operator",
    "description": "business growth work"
  },
  {
    "url": "/lead-finder/",
    "title": "Lead Finder",
    "description": "prospects and sales leads"
  },
  {
    "url": "/automation-help/",
    "title": "Automation help",
    "description": "automation support"
  },
  {
    "url": "/digital-twin/",
    "title": "Digital Twin",
    "description": "agent access and schedule setup"
  },
  {
    "url": "/web-builder-app/",
    "title": "Web builder",
    "description": "build and edit websites"
  },
  {
    "url": "/finance/",
    "title": "Finance",
    "description": "budget and money planning"
  },
  {
    "url": "/today/",
    "title": "Today",
    "description": "daily rhythm and wellness"
  },
  {
    "url": "/sky-room/",
    "title": "Sky Room",
    "description": "ambient visual space and time of day"
  },
  {
    "url": "/body-mode/",
    "title": "Body Mode",
    "description": "stretch and movement"
  },
  {
    "url": "/meditation/",
    "title": "Meditation",
    "description": "relaxation and breathing"
  },
  {
    "url": "/games.html",
    "title": "Games",
    "description": "browse games and experiments"
  },
  {
    "url": "/little-fish/",
    "title": "Little Fish",
    "description": "family-friendly play and calm ocean"
  },
  {
    "url": "/horizon/",
    "title": "Horizon",
    "description": "experimental immersive world"
  },
  {
    "url": "/os/",
    "title": "OS launcher",
    "description": "app desktop, launcher and browser workspace"
  },
  {
    "url": "/home/",
    "title": "Portal Desktop",
    "description": "desktop workspace and windows"
  },
  {
    "url": "/helm/",
    "title": "Helm",
    "description": "OpenClaw chat and connection status"
  },
  {
    "url": "/operator/",
    "title": "Operator",
    "description": "full conversation and history"
  },
  {
    "url": "/free-page/",
    "title": "Free Page",
    "description": "create a one-page website"
  },
  {
    "url": "/shop-sites/",
    "title": "Shop Sites",
    "description": "small business website early access"
  },
  {
    "url": "/billing/",
    "title": "Plans and billing",
    "description": "membership tiers and account billing"
  },
  {
    "url": "/labs/",
    "title": "Labs",
    "description": "experimental apps and research"
  }
].map(Object.freeze));
const ALLOWED_APP_URLS = new Set(OPERATOR_APP_DIRECTORY.map(app => app.url));
export function normalizeOperatorAppUrl(url) {
  return typeof url === 'string' && ALLOWED_APP_URLS.has(url) ? url : '';
}
export function operatorAppTitle(url) {
  const app = OPERATOR_APP_DIRECTORY.find(entry => entry.url === url);
  return app ? app.title : '';
}
export function buildOperatorAppDirectoryInstruction() {
  return [
    'Use this verified Portal app directory to recommend specific destinations. These are source-verified routes, not proof of a live connection, authenticated data, or completed action.',
    ...OPERATOR_APP_DIRECTORY.map(app => app.title + ' (' + app.url + '): ' + app.description + '.'),
    'For plain navigation requests, use the closest matching listed URL and a short useful explanation. For signed-in users, use open_app only for an exact listed relative URL. Guests may receive links in text but action must stay none. Do not invent links or imply that accessing a workspace executes a booking, controls hardware, or reads private data.',
    'When suggesting a next step, prefer one or two relevant concrete apps over generic suggestions; if multiple apps match, explain briefly what each does.'
  ].join(' ');
}
