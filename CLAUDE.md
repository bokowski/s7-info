# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development Commands

```bash
npm test        # unit tests (node --test, no network, no Docker needed)
make dev        # app with auto-reload on http://127.0.0.1:3000 (Docker)
make up         # production-like stack: nginx + app on http://127.0.0.1:8080
make down       # stop
make logs       # follow app logs
make shell      # shell in the app container
npm start       # run the app directly (Node 22+)
```

There is no linter configured.

## Architecture

Data flows: transitous.org (MOTIS API) → `lib/api-client.js` → `lib/enhanced-tcm-engine.js`
(in-memory state) → `server.js` (`/api/trains`) → `public/all-trains.js` (board, polls every 30 s).
There is no database and no cache server; all state lives in the engine's memory.

- **`lib/api-client.js`**: transitous/MOTIS adapter. Emits hafas/FPTF-shaped objects; maps
  MOTIS stop ids to the 16 S7 stations (`STATIONS`; the app keys stations by 7-digit DB IBNR);
  builds synthetic trip ids (`S7-HHMM|...#1T#HHMM#...#M#<motisTripId>#`); records data-source
  health (`getSourceStatus`); 15 s request cache. User-Agent contact and source link come from
  `S7_CONTACT` / `S7_SOURCE_URL` (required by the transitous usage policy, else HTTP 403).
- **`lib/enhanced-tcm-engine.js`**: self-scheduling 30 s update loop (never overlaps). Every
  5 min it queries one station's departures (round-robin) to discover trips; each cycle it
  refreshes only the trips that are due (`nextRefreshAt`) and recomputes all positions
  locally. `getActiveTrains()` is what the board shows; `getDataSourceStatus()` reports
  whether data is flowing.
- **`lib/trip-tracker.js`**: per-trip route, position (`positionStatus`), completion
  (`completedAt`), refresh schedule (`refreshPolicy`: running 3 min, waiting 30 min).
- **`scripts/simulate-requests.js`**: runs the engine over a simulated day (no network) and
  counts requests per endpoint; `tests/request-volume.test.js` keeps the total under 3000/day.
- **`server.js`**: Express; read-only JSON API and `/health`. Takes an injectable `engine`
  (used by tests).
- **`lib/security-headers.js`**: the CSP, shared with `nginx.conf` (a test keeps them equal).
- **Experimental** (run, but unused by the board): `circulation-predictor.js`,
  `train-association.js`, `circulation-constraints.js`.
- **Production**: nginx (`nginx.conf`) serves `public/` statically, proxies `/api/` and
  `/health`, adds security headers, rate-limits per IP, logs anonymised IPs. The operator's
  Impressum is `public/impressum.html` (gitignored, inserted into about.html via SSI).
- **Monitor**: `monitor/check-trains.sh` (own container) pushes ntfy alerts when the board is
  empty or `metadata.dataSource.ok` is false.

See README.md, DEPLOYMENT.md and API_SPECIFICATION.md for details.

## Development Workflow

### Incremental Development Process
1. Break down tasks into small, manageable steps
2. Implement step-by-step with validation at each stage
3. Use `jj commit -m "description"` to save progress after each working step
4. Test functionality before proceeding to next step
5. Ask for clarification when requirements are unclear

### Testing
- Unit tests live in `tests/*.test.js`; `tests/helpers/motis.js` builds MOTIS fixtures and
  stubs `fetch`. Tests must not call the real transitous API.
- Add a test for every bug fix (it should fail without the fix).

### Version Control (Jujutsu)
- Uses Jujutsu (jj) version control system
- Working copy is automatically a commit
- Use `jj commit` to save progress, not `jj new`
- Operations can be undone with `jj op undo`

## Key Implementation Notes

- **Be frugal with the data source**: transitous.org is a volunteer-run service. Don't add
  request volume (more stations per cycle, shorter intervals) without need; check with
  `node scripts/simulate-requests.js` (about 2,500 requests/day now).
- **No personal data in the repository**: operator contact details belong in `.env` and
  `public/impressum.html`, both gitignored.
- **Privacy notice**: if logging or third-party resources change, update the Datenschutz
  section in `public/about.html`.
- **Risk-First Development**: address high-risk, unknown areas before expanding to
  comprehensive edge case handling.
