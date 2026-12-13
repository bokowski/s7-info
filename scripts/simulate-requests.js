#!/usr/bin/env node
/**
 * Estimate how many requests the app sends to transitous per day.
 *
 * Runs the real engine for 24 simulated hours (mocked clock, stubbed fetch:
 * no network) against a synthetic S7 timetable, counts the requests per
 * endpoint and checks that every running train is on the board.
 *
 *   node scripts/simulate-requests.js [--headway 20] [--first 04:40] [--last 00:40]
 *                                     [--running 3] [--waiting 30]   (minutes)
 *
 * Timetable model: trips in both directions every `headway` minutes from
 * `first` to `last` (local time of the simulated day), over all 16 stations
 * at 3 minutes per stop (45 minutes end to end), all on time.
 * --running / --waiting override the trip refresh intervals (TripTracker).
 */
const { mock } = require('node:test');
const { EnhancedTCMEngine } = require('../lib/enhanced-tcm-engine');
const { northboundTrip, southboundTrip, tripResponse, stoptimesResponse, stubFetch, STATION_BY_MOTIS, MINUTES_PER_STOP } =
    require('../tests/helpers/motis');

const TICK_MS = 30 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const minutesOf = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

function buildTimetable({ headway, first, last, dayStart }) {
    const at = (min) => new Date(dayStart.getTime() + (min - dayStart.getHours() * 60) * 60000);
    const trips = [];
    const from = minutesOf(first);
    let to = minutesOf(last);
    if (to < from) to += 24 * 60; // last train after midnight
    let number = 1;
    for (let m = from; m <= to; m += headway) {
        const start = at(m);
        trips.push(northboundTrip({ now: start, startOffset: 0, number: number++ }));
        trips.push(southboundTrip({ now: start, startOffset: 0, number: number++ }));
    }
    return trips;
}

/** Await a promise while advancing mocked timers (code under test may sleep). */
async function drive(promise) {
    let settled = false;
    promise.then(() => { settled = true; }, () => { settled = true; });
    while (!settled) {
        await new Promise(setImmediate);
        if (!settled) mock.timers.tick(100);
    }
    return promise;
}

/**
 * Simulate one day. Returns request counts per endpoint and board coverage.
 */
async function simulate({ headway = 20, first = '04:40', last = '00:40', refreshPolicy = {} } = {}) {
    const dayStart = new Date(2026, 11, 14, 3, 0, 0); // 03:00, no trains running
    const trips = buildTimetable({ headway, first, last, dayStart });
    const durationMs = (Object.keys(STATION_BY_MOTIS).length - 1) * MINUTES_PER_STOP * 60000;
    const startOf = (trip) => new Date(trip.stops[0].scheduledDeparture).getTime();
    const byMotisId = new Map(trips.map(t => [t.id, t]));

    const requests = {};
    const perHour = new Map();
    const fetchStub = stubFetch((url) => {
        const u = new URL(url);
        const endpoint = u.pathname.split('/').pop();
        requests[endpoint] = (requests[endpoint] || 0) + 1;
        const hour = new Date().getHours();
        perHour.set(hour, (perHour.get(hour) || 0) + 1);
        if (endpoint === 'trip') {
            const trip = byMotisId.get(u.searchParams.get('tripId'));
            return trip ? tripResponse(trip) : { legs: [] };
        }
        const station = STATION_BY_MOTIS[u.searchParams.get('stopId')];
        const time = new Date(u.searchParams.get('time')).getTime();
        // MOTIS returns the next departures from `time`
        const upcoming = trips.filter(t => {
            const s = t.stops.find(x => x.name === station);
            return s && s.scheduledDeparture && new Date(s.scheduledDeparture).getTime() >= time - 60000;
        });
        return station ? stoptimesResponse(station, upcoming) : { stopTimes: [] };
    });

    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: dayStart });
    const { log, warn } = console;
    console.log = () => {};
    console.warn = () => {};
    let shownTicks = 0;
    let runningTicks = 0;
    const firstShown = new Map();
    try {
        const engine = new EnhancedTCMEngine({ refreshPolicy });
        await engine.initialize();
        for (let t = 0; t < DAY_MS / TICK_MS; t++) {
            const tickStart = Date.now();
            await drive(engine.update());
            const now = Date.now();
            const shown = new Set(engine.getActiveTrains().map(tr => (/#M#([^#]+)#/.exec(tr.tripId) || [])[1]));
            for (const trip of trips) {
                const s = startOf(trip);
                if (now >= s && now < s + durationMs) {
                    runningTicks++;
                    if (shown.has(trip.id)) shownTicks++;
                }
                if (shown.has(trip.id) && !firstShown.has(trip.id)) firstShown.set(trip.id, now);
            }
            mock.timers.tick(Math.max(0, TICK_MS - (Date.now() - tickStart)));
        }
        await engine.cleanup();
    } finally {
        console.log = log;
        console.warn = warn;
        mock.timers.reset();
        fetchStub.restore();
    }

    const shownLate = trips.filter(trip => {
        const seen = firstShown.get(trip.id);
        return !seen || seen > startOf(trip);
    }).length;
    return {
        trips: trips.length,
        tripMinutes: durationMs / 60000,
        requests,
        total: Object.values(requests).reduce((a, b) => a + b, 0),
        busiestHour: Math.max(0, ...perHour.values()),
        coverage: runningTicks ? shownTicks / runningTicks : 1,
        shownLate
    };
}

async function main() {
    const arg = (name, fallback) => {
        const i = process.argv.indexOf(`--${name}`);
        return i > 0 ? process.argv[i + 1] : fallback;
    };
    const options = {
        headway: Number(arg('headway', 20)),
        first: arg('first', '04:40'),
        last: arg('last', '00:40'),
        refreshPolicy: {}
    };
    if (arg('running')) options.refreshPolicy.runningMs = Number(arg('running')) * 60000;
    if (arg('waiting')) options.refreshPolicy.waitingMaxMs = Number(arg('waiting')) * 60000;

    const r = await simulate(options);
    console.log(`Timetable: ${r.trips} trips (every ${options.headway} min per direction, ` +
        `${options.first}-${options.last}), ${r.tripMinutes} min end to end`);
    console.log(`Requests in 24 h: ${r.total}`);
    for (const [endpoint, n] of Object.entries(r.requests).sort()) {
        console.log(`  /${endpoint}: ${n}` + (endpoint === 'trip' ? ` (${(n / r.trips).toFixed(1)} per trip)` : ''));
    }
    console.log(`Busiest hour: ${r.busiestHour} requests (${(r.busiestHour / 60).toFixed(1)} per minute)`);
    console.log(`Board coverage: running trains shown in ${(100 * r.coverage).toFixed(1)}% of 30 s cycles; ` +
        `${r.shownLate} of ${r.trips} trips first shown only after departure`);
}

if (require.main === module) {
    main().catch(error => { console.error(error); process.exit(1); });
}

module.exports = { simulate };
