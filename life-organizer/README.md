# Life Organizer (private shell)

One-screen organizer: Today, Money, Clients, Gigs, Goals, Experiments,
Family/Health, Decisions, Access.

## Privacy boundary (read before adding data)

- This repository is **public**. Personal money, family, health, or client data
  must **never** be committed here, in HTML, JSON, or tests. A gated route does
  not help if the data itself sits in a public repo.
- The deployed page is a **shell with zero personal data embedded**. Signed-out
  visitors see empty section cards and a sign-in link. That is the intended state.
- Portal cookie identity (`portalIdentity`) is unsigned JSON and is forgeable, so
  it is **not** a sufficient auth boundary for personal data on its own.
- Stage 2 (not yet built): serve organizer data from a server-side store outside
  this repo, gated by a verified owner check (for example a SEA-signed payload
  against an owner allowlist, as in `src/auth/sea.js`), then render it into this
  shell client-side. Until that lands, the full organizer stays private and
  off-portal.

## Guardrail test

`tests/life-organizer.test.js` asserts the sections exist, the sign-in link is
present, the page is `noindex`, and no currency amounts or browser-storage
credential patterns creep into the shell.
