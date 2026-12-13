/**
 * S7 data-source client — transitous.org / MOTIS adapter.
 *
 * Fetches timetable and realtime data from the free, open transitous.org
 * MOTIS API. (Until July 2026 the app used Deutsche Bahn's API via
 * db-vendo-client, which DB then blocked.) It emits hafas-client/FPTF-shaped
 * objects, which is what the rest of the app consumes:
 *
 *   getDepartures()  -> { departures: [ { tripId, line:{name}, direction,
 *                          platform, plannedWhen, when, delay (seconds), cancelled } ] }
 *   getTripDetails() -> { trip: { origin:{name}, destination:{name},
 *                          plannedDeparture, plannedArrival, departure, arrival,
 *                          departureDelay, arrivalDelay, cancelled,
 *                          stopovers:[ { stop:{id (8-digit), name}, ... } ] } }
 *
 * transitous usage policy (https://transitous.org/api/): free, no API key,
 * open-source/non-commercial only, send a User-Agent with the app name,
 * version, a way of contact and a link to the source code, be frugal with
 * requests, and attribute (see the "Datenquelle" section on about.html).
 */

const pkg = require('../package.json');

const MOTIS_BASE = 'https://api.transitous.org/api/v1';
const REQUEST_TIMEOUT_MS = 12000;

/**
 * User-Agent for transitous. Contact and source link come from the
 * environment so the code carries no personal data and forks identify
 * themselves rather than the original site:
 *   S7_CONTACT     - website URL (or e-mail) where the operator can be reached
 *   S7_SOURCE_URL  - public source code URL (defaults to package.json "repository")
 */
function buildUserAgent(env = process.env) {
    const contact = (env.S7_CONTACT || '').trim();
    const repo = pkg.repository && (pkg.repository.url || pkg.repository);
    const source = (env.S7_SOURCE_URL || (typeof repo === 'string' ? repo : '') || '')
        .trim().replace(/^git\+/, '').replace(/\.git$/, '');
    const details = [contact && `+${contact}`, source && `source: ${source}`].filter(Boolean);
    return `s7-board/${pkg.version}` + (details.length ? ` (${details.join('; ')})` : '');
}

const USER_AGENT = buildUserAgent();
const CACHE_TTL_MS = 15000; // coalesce duplicate requests within a poll cycle

/**
 * The 16 S7 stations, mapping the three identities that flow through the app:
 *  - name:  canonical name (must equal an entry in station-data S7_STATION_NAMES)
 *  - dbId:  8-digit DB IBNR the engine/constraints are keyed on (KNOWN_STATION_IDS)
 *  - motis: transitous/MOTIS parent-station id used to query the API
 * Ordered south -> north (same order as S7_STATION_NAMES).
 */
const STATIONS = [
    { name: 'Wolfratshausen',                dbId: '8006550', motis: 'de-DELFI_de:09173:4760' },
    { name: 'Icking',                        dbId: '8003039', motis: 'de-DELFI_de:09173:4750' },
    { name: 'Ebenhausen-Schäftlarn',         dbId: '8001621', motis: 'de-DELFI_de:09184:2570' },
    { name: 'Hohenschäftlarn',               dbId: '8002955', motis: 'de-DELFI_de:09184:2560' },
    { name: 'Baierbrunn',                    dbId: '8000781', motis: 'de-DELFI_de:09184:2550' },
    { name: 'Buchenhain',                    dbId: '8001231', motis: 'de-DELFI_de:09184:2540' },
    { name: 'Höllriegelskreuth',             dbId: '8002899', motis: 'de-DELFI_de:09184:2530' },
    { name: 'Pullach',                       dbId: '8004899', motis: 'de-DELFI_de:09184:2520' },
    { name: 'Großhesselohe Isartalbahnhof',  dbId: '8002422', motis: 'de-DELFI_de:09184:2500' },
    { name: 'München-Solln',                 dbId: '8004161', motis: 'de-DELFI_de:09162:1320' },
    { name: 'München Siemenswerke',          dbId: '8004137', motis: 'de-DELFI_de:09162:1310' },
    { name: 'München Mittersendling',        dbId: '8004150', motis: 'de-DELFI_de:09162:1300' },
    { name: 'München Harras',                dbId: '8004130', motis: 'de-DELFI_de:09162:1130' },
    { name: 'München Heimeranplatz',         dbId: '8005419', motis: 'de-DELFI_de:09162:1150' },
    { name: 'München Donnersberger Brücke',  dbId: '8000262', motis: 'de-DELFI_de:09162:8'    },
    { name: 'München Hauptbahnhof',          dbId: '8000261', motis: 'de-DELFI_de:09162:100'  }
];

const BY_DB_ID = new Map(STATIONS.map(s => [s.dbId, s]));
const BY_MOTIS_PARENT = new Map(STATIONS.map(s => [s.motis, s]));

/**
 * Reduce a MOTIS quay/platform stop id to its parent-station id.
 * e.g. "de-DELFI_de:09162:100:27:36" -> "de-DELFI_de:09162:100"
 */
function motisParentId(stopId) {
    if (!stopId) return null;
    const rest = stopId.replace(/^de-DELFI_/, '');
    return 'de-DELFI_' + rest.split(':').slice(0, 3).join(':');
}

/**
 * Map a MOTIS stop (from a departure board or trip) to the app's canonical
 * station identity (8-digit id + canonical name). Falls back to the raw MOTIS
 * values for anything off the S7 line (shouldn't happen for S7 trips).
 */
function canonicalStop(motisStop) {
    const entry = motisStop && BY_MOTIS_PARENT.get(motisParentId(motisStop.stopId));
    if (entry) return { type: 'station', id: entry.dbId, name: entry.name };
    warnUnmappedStop(motisStop);
    return { type: 'station', id: motisStop ? motisStop.stopId : null, name: motisStop ? motisStop.name : null };
}

// An S7 stop that isn't in STATIONS gets no row on the board (rows are
// matched by station id), so say so in the log - once per stop id.
const warnedStopIds = new Set();
function warnUnmappedStop(motisStop) {
    const id = motisStop && motisStop.stopId;
    if (!id || warnedStopIds.has(id)) return;
    warnedStopIds.add(id);
    console.warn(`Unmapped stop "${motisStop.name}" (${id}, parent ${motisParentId(id)}): ` +
        'not in the STATIONS table in lib/api-client.js, so the board shows no times for it.');
}

/** Delay in seconds between a realtime and scheduled ISO timestamp (0 if unknown). */
function delaySeconds(realtime, scheduled) {
    if (!realtime || !scheduled) return 0;
    return Math.round((new Date(realtime).getTime() - new Date(scheduled).getTime()) / 1000);
}

/**
 * Build a synthetic tripId that (a) is stable and unique per physical trip so it
 * works as a Map key, (b) embeds the DB-style tokens the app parses for display
 * and turnaround heuristics (`1T#<HHMM>`, `1S#<8-digit origin>`, `ZI#`, `ZB#S 7`),
 * and (c) carries the real MOTIS trip id (after `#M#`) so getTripDetails can
 * recover it. MOTIS trip ids look like "20260715_08:23_de-DELFI_3288193275".
 */
function makeTripId(motisTripId, originStop) {
    const timeMatch = /_(\d{2}):(\d{2})_/.exec(motisTripId || '');
    const hhmm = timeMatch ? `${timeMatch[1]}${timeMatch[2]}` : '0000';
    const numMatch = /_(\d+)$/.exec(motisTripId || '');
    const zi = numMatch ? numMatch[1] : String(motisTripId || '').replace(/\W/g, '').slice(-10);
    const originEntry = originStop && BY_MOTIS_PARENT.get(motisParentId(originStop.stopId));
    const originDbId = originEntry ? originEntry.dbId : '00000000';
    return `S7-${hhmm}|#ZI#${zi}#ZE#S7#1S#${originDbId}#1T#${hhmm}#ZB#S 7#M#${motisTripId}#`;
}

/** Recover the MOTIS trip id from a synthetic tripId (or accept a raw one). */
function extractMotisTripId(tripId) {
    const m = /#M#([^#]+)#/.exec(tripId || '');
    return m ? m[1] : tripId;
}

// --- tiny TTL cache + fetch helper (politeness + resilience) --------------

const cache = new Map(); // url -> { at, data }

/** Drop expired entries so the cache cannot grow without bound. */
function pruneCache(now = Date.now()) {
    for (const [url, entry] of cache) {
        if (now - entry.at >= CACHE_TTL_MS) cache.delete(url);
    }
}

// --- data-source health -----------------------------------------------------
// Outcome of the most recent requests, so the API, the board and the monitor
// can tell "no trains running" apart from "data source not answering".

const sourceStatus = {
    lastSuccessAt: null,     // Date of the last successful request
    lastFailureAt: null,     // Date of the last failed request
    lastError: null,         // short description, e.g. "HTTP 403"
    consecutiveFailures: 0
};

function recordSuccess() {
    sourceStatus.lastSuccessAt = new Date();
    sourceStatus.consecutiveFailures = 0;
}

function recordFailure(error, status) {
    sourceStatus.lastFailureAt = new Date();
    sourceStatus.lastError = status ? `HTTP ${status}` :
        (error && error.name === 'AbortError' ? 'timeout' : 'network error');
    sourceStatus.consecutiveFailures++;
}

// --- request statistics ----------------------------------------------------
// Requests actually sent to transitous (cache hits excluded), per endpoint,
// so the volume can be checked against the usage policy (see /health).

const startedAt = new Date();
const requestLog = [];                 // [{ at: ms, endpoint }] of the last 24 h
const requestTotals = {};              // endpoint -> count since start
const DAY_MS = 24 * 60 * 60 * 1000;

function countRequest(path, now = Date.now()) {
    const endpoint = path.slice(1).split('?')[0]; // "/stoptimes?..." -> "stoptimes"
    requestTotals[endpoint] = (requestTotals[endpoint] || 0) + 1;
    requestLog.push({ at: now, endpoint });
    while (requestLog.length && now - requestLog[0].at > DAY_MS) requestLog.shift();
}

/** Requests sent per endpoint: in the last 24 h and since the process started. */
function getRequestStats(now = Date.now()) {
    const last24h = {};
    for (const entry of requestLog) {
        if (now - entry.at <= DAY_MS) last24h[entry.endpoint] = (last24h[entry.endpoint] || 0) + 1;
    }
    return { since: startedAt.toISOString(), last24h, total: { ...requestTotals } };
}

/** Snapshot of the data-source health (copies, safe to serialise). */
function getSourceStatus() {
    return { ...sourceStatus };
}

async function motisFetch(path) {
    const url = `${MOTIS_BASE}${path}`;
    pruneCache();
    const hit = cache.get(url);
    if (hit) return hit.data;

    countRequest(path);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let res;
    try {
        res = await fetch(url, {
            signal: controller.signal,
            headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' }
        });
        if (!res.ok) {
            throw new Error(`transitous ${res.status} ${res.statusText}`);
        }
        const data = await res.json();
        cache.set(url, { at: Date.now(), data });
        recordSuccess();
        return data;
    } catch (error) {
        recordFailure(error, res && !res.ok ? res.status : null);
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

// --- client ---------------------------------------------------------------

/**
 * Creates the S7 data-source client (transitous/MOTIS adapter).
 * @returns {Promise<Object>} client with departures/trip/locations methods
 */
async function createApiClient() {
    if (!/source: /.test(USER_AGENT) || !/\(\+/.test(USER_AGENT)) {
        console.warn(`WARNING: User-Agent "${USER_AGENT}" lacks contact and/or source link; ` +
            'transitous.org rejects such requests (403). Set S7_CONTACT and S7_SOURCE_URL (see .env.example).');
    }
    return {
        /** Departure board for a station, hafas-shaped: { departures: [...] } */
        async departures(stationId, options = {}) {
            const entry = BY_DB_ID.get(String(stationId));
            if (!entry) return { departures: [] };

            const when = options.when instanceof Date ? options.when : new Date(options.when || Date.now());
            const durationMs = (options.duration || 60) * 60 * 1000;
            const windowStart = when.getTime() - 2 * 60 * 1000; // small slack
            const windowEnd = when.getTime() + durationMs;

            const path = `/stoptimes?stopId=${encodeURIComponent(entry.motis)}`
                + `&n=80&arriveBy=false&time=${encodeURIComponent(when.toISOString())}`;
            const data = await motisFetch(path);

            const departures = (data.stopTimes || [])
                .map(st => {
                    const place = st.place || {};
                    const plannedWhen = place.scheduledDeparture || null;
                    const when2 = place.departure || place.scheduledDeparture || null;
                    return {
                        tripId: makeTripId(st.tripId, st.tripFrom || place),
                        direction: st.headsign || null,
                        line: {
                            type: 'line',
                            name: (st.routeShortName || '').trim() || (st.displayName || '').trim(),
                            fahrtNr: st.tripShortName || null,
                            mode: 'train',
                            product: 'suburban'
                        },
                        platform: place.track || place.scheduledTrack || null,
                        plannedWhen,
                        when: when2,
                        delay: delaySeconds(place.departure, place.scheduledDeparture),
                        cancelled: Boolean(st.cancelled || st.tripCancelled || place.cancelled)
                    };
                })
                .filter(dep => {
                    const t = dep.plannedWhen ? new Date(dep.plannedWhen).getTime() : null;
                    return t === null || (t >= windowStart && t <= windowEnd);
                });

            return { departures };
        },

        /** Full trip with stopovers, hafas-shaped: { trip: {...} } */
        async trip(tripId /*, lineName */) {
            const motisTripId = extractMotisTripId(tripId);
            const data = await motisFetch(`/trip?tripId=${encodeURIComponent(motisTripId)}`);
            const leg = (data.legs || [])[0];
            if (!leg) return { trip: null };

            const rawStops = [leg.from, ...(leg.intermediateStops || []), leg.to].filter(Boolean);
            const stopovers = rawStops.map(s => ({
                stop: canonicalStop(s),
                arrivalPlatform: s.track || s.scheduledTrack || null,
                departurePlatform: s.track || s.scheduledTrack || null,
                plannedArrival: s.scheduledArrival || null,
                arrival: s.arrival || null,
                plannedDeparture: s.scheduledDeparture || null,
                departure: s.departure || null,
                arrivalDelay: delaySeconds(s.arrival, s.scheduledArrival),
                departureDelay: delaySeconds(s.departure, s.scheduledDeparture),
                cancelled: Boolean(s.cancelled)
            }));

            const origin = canonicalStop(leg.from);
            const destination = canonicalStop(leg.to);

            return {
                trip: {
                    id: tripId,
                    line: { type: 'line', name: (leg.routeShortName || 'S7').trim(), mode: 'train', product: 'suburban' },
                    direction: destination.name,
                    origin,
                    destination,
                    plannedDeparture: (leg.from && leg.from.scheduledDeparture) || leg.scheduledStartTime || null,
                    departure: (leg.from && leg.from.departure) || leg.startTime || null,
                    plannedArrival: (leg.to && leg.to.scheduledArrival) || leg.scheduledEndTime || null,
                    arrival: (leg.to && leg.to.arrival) || leg.endTime || null,
                    departureDelay: delaySeconds(leg.from && leg.from.departure, leg.from && leg.from.scheduledDeparture),
                    arrivalDelay: delaySeconds(leg.to && leg.to.arrival, leg.to && leg.to.scheduledArrival),
                    cancelled: Boolean(leg.cancelled),
                    stopovers
                }
            };
        },

        /** Resolve a station by name to app-canonical location objects. */
        async locations(name) {
            const q = (name || '').toLowerCase();
            const matches = STATIONS
                .filter(s => s.name.toLowerCase().includes(q) || q.includes(s.name.toLowerCase()))
                .map(s => ({ type: 'station', id: s.dbId, name: s.name }));
            return matches;
        }
    };
}

/**
 * Searches for stations by name
 * @param {Object} client - API client instance
 * @param {string} stationName - Name of the station to search for
 * @returns {Promise<Array>} Array of matching locations
 */
async function searchStations(client, stationName) {
    return await client.locations(stationName);
}

/**
 * Gets departures for a specific station
 * @param {Object} client - API client instance
 * @param {string} stationId - Station ID (8-digit DB IBNR)
 * @param {Object} options - Query options ({ when: Date, duration: minutes })
 * @returns {Promise<Object>} Departures data ({ departures: [...] })
 */
async function getDepartures(client, stationId, options = {}) {
    const defaultOptions = { when: new Date(), duration: 60 };
    return await client.departures(stationId, { ...defaultOptions, ...options });
}

/**
 * Gets trip details for a specific train
 * @param {Object} client - API client instance
 * @param {string} tripId - Trip ID
 * @param {string} lineName - Line name (unused; kept for signature compatibility)
 * @returns {Promise<Object>} Trip details ({ trip: {...} })
 */
async function getTripDetails(client, tripId, lineName) {
    return await client.trip(tripId, lineName);
}

/**
 * Finds a station by name from search results
 * @param {Array} locations - Array of location objects
 * @param {string} stationName - Name to search for
 * @returns {Object|null} Matching station or null
 */
function findStationByName(locations, stationName) {
    return locations.find(loc =>
        loc.name === stationName ||
        loc.name.includes(stationName) ||
        stationName.includes(loc.name)
    );
}

/**
 * Filters departures for S7 trains
 * @param {Array} departures - Array of departure objects
 * @returns {Array} Filtered S7 departures
 */
function filterS7Trains(departures) {
    return departures.filter(dep => {
        if (!dep.line || !dep.line.name) return false;
        const lineName = dep.line.name;
        // Handle both 'S 7' (old format) and 'S7' (new format)
        return lineName.includes('S 7') || lineName === 'S7' || lineName.includes('S7');
    });
}

/** Forget cached responses and health history (used by tests). */
function clearCache() {
    cache.clear();
    warnedStopIds.clear();
    requestLog.length = 0;
    for (const key of Object.keys(requestTotals)) delete requestTotals[key];
    Object.assign(sourceStatus, {
        lastSuccessAt: null, lastFailureAt: null, lastError: null, consecutiveFailures: 0
    });
}

/** Number of cached responses (used by tests). */
function cacheSize() {
    return cache.size;
}

module.exports = {
    buildUserAgent,
    clearCache,
    cacheSize,
    getSourceStatus,
    getRequestStats,
    makeTripId,
    createApiClient,
    searchStations,
    getDepartures,
    getTripDetails,
    findStationByName,
    filterS7Trains
};
