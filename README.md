# S7 board

A live departure board for the Munich S-Bahn line **S7** between Wolfratshausen
and München Hauptbahnhof. It shows every train currently on the line, in both
directions, as a column of departure times along all 16 stations, coloured by
delay. It is meant for an always-on kiosk display as well as phones.

Live at <http://s7-info.de>. A private, non-commercial project, not affiliated
with Deutsche Bahn, MVV or any transport operator.

## How it works

```
transitous.org (MOTIS API)
        │  one departure board per 30 s (round-robin over the 16 stations)
        │  + the full route of each train on the line
        ▼
lib/api-client.js ─► lib/enhanced-tcm-engine.js ─► server.js  /api/trains ─► public/all-trains.js
  (adapter)            (in-memory trip state)        (Express)                  (board, polls every 30 s)
```

- **Data source:** [transitous.org](https://transitous.org), a free,
  community-run [MOTIS](https://github.com/motis-project/motis) instance.
  `lib/api-client.js` maps its responses to the hafas/FPTF-style objects the
  engine uses and maps MOTIS stop ids to the 16 S7 stations.
- **Engine:** discovers trips from departure boards, tracks each trip's route
  and position, drops finished trips, and reports whether the data source is
  answering (`getDataSourceStatus()`).
- **Server:** serves the engine's in-memory state as JSON. In production nginx
  sits in front, serves the static files, rate-limits per client and adds the
  security headers.
- **Board:** `public/all-trains.html` + `all-trains.js`. Shows a banner when
  live data is unavailable (data source down, or the server unreachable),
  instead of pretending that no trains are running.
- **Monitor (optional):** `monitor/check-trains.sh` runs in its own container
  and sends a push notification via [ntfy](https://ntfy.sh) when the board is
  empty or the data source is down during service hours.

## Running it

Requires Node.js 22+ (or Docker).

```bash
npm install
S7_CONTACT=https://your-site.example/about.html npm start   # http://localhost:3000
npm test                                                   # unit tests, no network
```

With Docker:

```bash
make dev    # app with auto-reload on http://127.0.0.1:3000
make up     # production-like stack (nginx + app) on http://127.0.0.1:8080
make help   # all targets
```

### Configuration

Copy `.env.example` to `.env`:

| Variable | Purpose |
|---|---|
| `S7_CONTACT` | Where the operator can be reached (URL or e-mail). Sent in the User-Agent, **required** by the transitous usage policy. |
| `S7_SOURCE_URL` | Public URL of the source code you run. Defaults to `repository` in `package.json`. Also required by transitous. |
| `PORT` | HTTP port (default 3000). |

Without contact and source link, transitous answers every request with HTTP
403, and the board shows "Live train data is currently unavailable".

### Using transitous responsibly

Please read the [transitous usage policy](https://transitous.org/api/) before
running your own instance: open-source and non-commercial use only, a
User-Agent with contact information and a link to the source code, frugal
request rates, and a visible attribution link to
<https://transitous.org/sources/> (see `public/about.html`). The engine queries
one station per 30-second cycle plus each active trip's route, and caches
identical requests for 15 s.

## Deployment

See [DEPLOYMENT.md](DEPLOYMENT.md): Docker Compose with nginx, the site
configuration, the legal notice (Impressum) and the optional monitor.

## API

See [API_SPECIFICATION.md](API_SPECIFICATION.md). The board only uses
`GET /api/trains`.

## Project layout

```
server.js                     Express app (API + /health)
lib/api-client.js             transitous/MOTIS adapter, station mapping, data-source health
lib/enhanced-tcm-engine.js    update loop, trip discovery, board data
lib/trip-tracker.js           per-trip route and position
lib/confidence-scorer.js      confidence values shown per train
lib/station-data.js           the 16 S7 stations
lib/security-headers.js       Content-Security-Policy (shared with nginx.conf)
lib/circulation-*.js, lib/train-association.js   experimental, see below
public/                       board, about page, styles, self-hosted font
monitor/check-trains.sh       ntfy alerting
tests/                        node --test unit tests (fetch is stubbed)
nginx.conf, Dockerfile, docker-compose*.yml
```

### Experimental modules

`circulation-predictor.js`, `train-association.js` and
`circulation-constraints.js` are unfinished attempts at delay prediction,
linking trains that turn around at a terminus, and platform-occupancy
modelling. They run, but the board does not use them, and their output is
only available through the `/api/predictions`, `/api/circulation`,
`/api/associations` and `/api/turnarounds` endpoints. Each file's header lists
the known gaps.

## Privacy

The site sets no cookies, uses no tracking and loads nothing from third
parties (the Inter font is self-hosted). nginx logs anonymised IP addresses
only, and Docker overwrites the logs after a few weeks. The app's own request
log contains no IP addresses.

## License

[MIT](LICENSE). The bundled Inter font is licensed under the
[SIL Open Font License 1.1](public/fonts/Inter-OFL.txt).

Timetable and realtime data: [transitous.org](https://transitous.org) and its
[sources](https://transitous.org/sources/).
