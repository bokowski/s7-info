# Deployment

The production setup is two containers, nginx and the Node app, run with
Docker Compose on a small Linux server. nginx listens on port 80, serves
`public/` directly and proxies `/api/*` and `/health` to the app. There is no
database: all state is in memory and rebuilt within minutes after a restart.

## 1. Server

Any small VM works (the app needs well under 256 MB of RAM). Recommended
baseline:

- a non-root user with SSH key login; password login and root login disabled
- automatic security updates (`unattended-upgrades` on Debian/Ubuntu)
- a firewall allowing only SSH and HTTP. Note that ports published by Docker
  bypass `ufw`, so publish only what you mean to expose. The production
  compose file publishes only port 80.
- Docker Engine with the Compose plugin
  ([installation guide](https://docs.docker.com/engine/install/)), the user in
  the `docker` group, and the Docker service enabled at boot

The containers use `restart: unless-stopped`, so they come back after a reboot
without a systemd unit.

## 2. Install

```bash
git clone https://github.com/bokowski/s7-info.git s7-board
cd s7-board

cp .env.example .env
$EDITOR .env                  # S7_CONTACT (and S7_SOURCE_URL for a fork)

cp public/impressum.example.html public/impressum.html
$EDITOR public/impressum.html # your legal notice (Impressum)

docker compose -f docker-compose.prod.yml up --build -d
```

`.env` and `public/impressum.html` are gitignored: they hold the operator's
contact details and never belong in the repository. nginx inserts
`impressum.html` into the about page; without it the page shows a
"not configured" note.

Check that everything works:

```bash
curl -s http://localhost/health          # status, dataSource.ok, requests sent per endpoint
curl -s http://localhost/api/trains | head -c 300
docker logs s7-train-app --tail 20       # one "Update: ..." line per cycle that made requests
```

If `dataSource.ok` is `false` with `lastError: "HTTP 403"`, transitous is
rejecting the requests. Check `S7_CONTACT` and `S7_SOURCE_URL`; the app logs a
warning at startup when either is missing.

## 3. Updating

```bash
git pull
docker compose -f docker-compose.prod.yml up --build -d
```

- **Backend and the board's HTML** (`server.js`, `lib/`, `public/`) are built
  into the app image, so they need the `--build`. nginx serves `public/` from
  the checkout, so static files change as soon as you pull.
- **`nginx.conf`** is bind-mounted as a single file. `git pull` replaces the
  file, and the running container keeps the old copy, so recreate it:
  `docker compose -f docker-compose.prod.yml up -d --force-recreate nginx`.
- Open boards reload themselves within 5 minutes when `all-trains.js` changes.

## 4. Monitoring (optional)

`docker-compose.monitor.yml` adds a tiny container that checks `/api/trains`
every 3 minutes during service hours and sends a push notification via
[ntfy](https://ntfy.sh) when the board is empty or the data source is not
answering. It sends one alert per outage and one when the board recovers.

```bash
cp .env.monitor.template .env.monitor
$EDITOR .env.monitor          # NTFY_URL with a long, unguessable topic
docker compose -f docker-compose.prod.yml -f docker-compose.monitor.yml up -d s7-monitor
docker logs s7-monitor        # "OK: totalTrains=N" per check
```

Subscribe to the topic in the ntfy app. Optionally set `HEALTHCHECK_URL`
(e.g. healthchecks.io) to also be alerted when the whole server is down.

## 5. Logs and privacy

- nginx writes access logs to stdout with **anonymised client IPs** (last
  IPv4 octet / IPv6 host part removed). Docker keeps at most 3 × 2 MB per
  container and overwrites older entries.
- The app logs one line per update cycle and requests without IP addresses.
- `docker logs s7-nginx`, `docker logs s7-train-app`.

If you change logging or add third-party resources, update the privacy notice
in `public/about.html` to match.

## 6. HTTPS

The included configuration serves plain HTTP. To add HTTPS, put a TLS-terminating
proxy (e.g. Caddy) in front, or extend `nginx.conf` with a `listen 443 ssl`
server and certificates. Then enable HSTS (`hsts: false` in `server.js`)
and add `upgrade-insecure-requests` to the CSP in `lib/security-headers.js`
and `nginx.conf`.
