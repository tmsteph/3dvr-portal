# Family week

One simple screen for Kristin: Thomas at work or home, day by day.
No calendar layers, no login, no links out. Live at
https://portal.3dvr.tech/family-week/

## How it updates

`index.html` renders `week.json` and nothing else. A weekly update is a
one-file change to `week.json`, shipped through the normal portal PR and
deploy route, then verified live at phone width.

Weekly job: `family-week-update` (Sunday evening PT). It reads the next
7 days from the Thomas and Family calendars plus Lighthouse for Encore
shifts, rewrites `week.json`, ships it, and reports to Thomas only.
It never messages Kristin.

## Privacy rules (hard)

- Work/home only: day, Work hours or Home, venue first name (Manchester),
  and at most one short family note per day.
- Never add therapy, medical, money, rent, client, private-reminder, or
  location detail. Those calendars are never read for this page.
- Page is `noindex, nofollow` and is not linked from the portal home.
  Thomas shows Kristin the link himself.
- If a shift is unconfirmed (an offer not taken), the day stays Home
  until Thomas confirms it.
