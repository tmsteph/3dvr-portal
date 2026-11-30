# OpenShow

Browser-first show control platform for live production workflows.

Imported from tmsteph/open-show at c1f2614ba662a34293c309594091964117233fb8. Active development lives here. Run the commands below from this directory. The portal hosts the browser app; SQLite persistence uses your local OpenShow API.

## Audio engineers and contributors

[Try the open-source Qu-16 fader tool](audio/qu16/README.md). Run the hardware-free protocol tests or [share a rehearsal readback](https://github.com/tmsteph/3dvr-portal/issues/3991).

## Local Development
```bash
npm ci
npm run check
```

Useful commands:
- `npm run lint`: syntax and JSON validity checks.
- `npm run validate:showfile`: validate sample showfile against schema.
- `npm test`: run cue progression tests.
- `npm run check`: run lint + schema validation + tests.
- `npm run start:api`: run local show persistence API (`http://localhost:4173`).
- `npm run test:e2e:persistence`: run Playwright refresh-persistence regression flow.

## Local Persistence API
Start the backend:
```bash
npm run start:api
```

Default local DB:
- SQLite file at `data/openshow.sqlite`
- Override path with `OPENSHOW_DB_PATH=/path/to/custom.sqlite`

Available endpoints:
- `GET /api/health`
- `GET /api/shows`
- `POST /api/shows` (create/update by `metadata.showId`)
- `GET /api/shows/:showId`
- `PUT /api/shows/:showId`
- `DELETE /api/shows/:showId`
- `GET /api/assets` (list uploaded asset metadata + URIs)
- `POST /api/assets` (upload asset payloads)
- `GET /api/assets/:assetId` (serve asset bytes)

The MVP UI now includes `Save to DB` and `Load from DB` actions plus an in-app show library for loading/deleting saved shows.

## Vercel Previews
- Serverless API routes are available at:
  - `/api/health`
  - `/api/shows`
  - `/api/shows/:showId`
- In browser previews, the MVP now defaults to same-origin API calls (for example `https://<preview>.vercel.app/api/shows`).
- Storage on Vercel defaults to in-memory runtime storage unless you configure a persistent backend; data may reset on cold starts/redeploys.

## Store Modes
- Local API default: SQLite (`OPENSHOW_STORE_MODE=sqlite`)
- Vercel default: in-memory runtime (`OPENSHOW_STORE_MODE=memory`)
- Runtime mode can be forced with `OPENSHOW_STORE_MODE`

## Development Map
- Primary execution plan: [`DEVELOPMENT_MAP.md`](./DEVELOPMENT_MAP.md)
- Current interactive MVP mock: [`mvp/index.html`](./mvp/index.html)
- Vision + architecture page: [`index.html`](./index.html)

## Repo Structure
- `src/app`: application session and orchestration logic.
- `src/engine`: core show runtime and cue state logic.
- `src/adapters`: output/device adapter interfaces and implementations.
