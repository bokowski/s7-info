const test = require('node:test');
const assert = require('node:assert/strict');

const api = require('../lib/api-client');
const { TripTracker } = require('../lib/trip-tracker');
const { EnhancedTCMEngine } = require('../lib/enhanced-tcm-engine');
const { northboundTrip, tripResponse, stoptimesResponse, stubFetch, STATION_BY_MOTIS } = require('./helpers/motis');

/**
 * Route fetches to a set of fixture trips: /trip by MOTIS trip id,
 * /stoptimes by station (all trips departing there).
 */
function fixtureApi(trips) {
    const byMotisId = new Map(trips.map(t => [t.id, t]));
    return stubFetch((url) => {
        const u = new URL(url);
        if (u.pathname.endsWith('/trip')) {
            const trip = byMotisId.get(u.searchParams.get('tripId'));
            return trip ? tripResponse(trip) : { legs: [] };
        }
        const station = STATION_BY_MOTIS[u.searchParams.get('stopId')];
        return station ? stoptimesResponse(station, trips) : { stopTimes: [] };
    });
}

async function engineAt(stationName) {
    const engine = new EnhancedTCMEngine();
    await engine.initialize();
    const stations = engine.getStations();
    engine.currentStationIndex = stations.findIndex(s => s.name === stationName);
    return engine;
}

test.beforeEach(() => api.clearCache());

test('a trip that reached its terminus is completed, with completedAt set', async () => {
    const now = new Date();
    const trip = northboundTrip({ now, startOffset: -60 }); // arrived at Hbf 15 min ago
    const fetchStub = fixtureApi([trip]);
    try {
        const tracker = new TripTracker(await api.createApiClient());
        const tripId = api.makeTripId(trip.id, trip.stops[0]);
        const state = await tracker.updateTrip(tripId, 'S7');

        assert.equal(state.positionStatus, 'completed');
        assert.equal(state.currentStationName, 'München Hauptbahnhof');
        assert.ok(state.completedAt instanceof Date);
    } finally {
        fetchStub.restore();
    }
});

test('a trip under way is en route, and missing times stay null (not 1970)', async () => {
    const now = new Date();
    const trip = northboundTrip({ now, startOffset: -20 }); // left Höllriegelskreuth 2 min ago
    const fetchStub = fixtureApi([trip]);
    try {
        const tracker = new TripTracker(await api.createApiClient());
        const state = await tracker.updateTrip(api.makeTripId(trip.id, trip.stops[0]), 'S7');

        assert.equal(state.positionStatus, 'en_route');
        assert.equal(state.currentStationName, 'Pullach');
        assert.equal(state.completedAt, null);
        assert.equal(state.route[0].scheduledArrival, null);   // origin has no arrival
        assert.equal(state.route.at(-1).actualDeparture, null); // terminus has no departure
    } finally {
        fetchStub.restore();
    }
});

test('engine discovers a running train and serves it in the board format', async () => {
    const now = new Date();
    const trip = northboundTrip({ now, startOffset: -12, delay: 2 }); // departs Baierbrunn now
    const fetchStub = fixtureApi([trip]);
    try {
        const engine = await engineAt('Baierbrunn');
        await engine.update();
        const trains = engine.getActiveTrains();

        assert.equal(trains.length, 1);
        const [train] = trains;
        assert.match(train.tripId, /^S7-\d{4}\|/);
        assert.equal(train.direction, 'München Hbf');
        assert.equal(train.route.length, trip.stops.length);
        assert.equal(train.route[4].stationId, '8000781'); // Baierbrunn
        assert.equal(train.delayMinutes, 2);
        assert.equal(train.isCancelled, false);
        assert.equal(typeof train.confidence, 'number');
    } finally {
        fetchStub.restore();
    }
});

test('finished trips are not polled again and leave the board', async () => {
    const now = new Date();
    const trip = northboundTrip({ now, startOffset: -12 });
    const fetchStub = fixtureApi([trip]);
    try {
        const engine = await engineAt('Baierbrunn');
        await engine.update();
        const tripId = engine.getActiveTrains()[0].tripId;

        // Fast-forward: the trip has arrived at the terminus.
        const state = engine.tripTracker.getTrip(tripId);
        state.positionStatus = 'completed';
        state.completedAt = new Date(Date.now() - 16 * 60000);

        api.clearCache();
        const before = fetchStub.calls.filter(c => c.url.includes('/trip?')).length;
        engine.currentStationIndex = engine.getStations().findIndex(s => s.name === 'Wolfratshausen');
        await engine.update();
        const after = fetchStub.calls.filter(c => c.url.includes('/trip?')).length;

        assert.equal(after, before, 'completed trip must not be fetched again');
        assert.equal(engine.getActiveTrains().length, 0);
        assert.equal(engine.activeTrips.has(tripId), false);
        assert.equal(engine.tripTracker.getTrip(tripId), null);
    } finally {
        fetchStub.restore();
    }
});

test('a stale trip that shows up again is no longer marked stale', async () => {
    const now = new Date();
    const trip = northboundTrip({ now, startOffset: -12 });
    const fetchStub = fixtureApi([trip]);
    try {
        const engine = await engineAt('Baierbrunn');
        await engine.update();
        const tripId = engine.getActiveTrains()[0].tripId;
        engine.activeTrips.get(tripId).isStale = true;
        assert.equal(engine.getActiveTrains().length, 0);

        api.clearCache();
        engine.currentStationIndex = engine.getStations().findIndex(s => s.name === 'Baierbrunn');
        await engine.update();
        assert.equal(engine.getActiveTrains().length, 1);
    } finally {
        fetchStub.restore();
    }
});

test('associations are returned as a JSON-serialisable object', async () => {
    const now = new Date();
    const trip = northboundTrip({ now, startOffset: -12 });
    const fetchStub = fixtureApi([trip]);
    try {
        const engine = await engineAt('Baierbrunn');
        await engine.update();
        const associations = engine.getAllTrainAssociations();
        assert.equal(Object.getPrototypeOf(associations), Object.prototype);
        assert.ok(JSON.stringify(associations).length > 2);
    } finally {
        fetchStub.restore();
    }
});

test('a slow update cycle never overlaps the next one', async (t) => {
    const engine = new EnhancedTCMEngine({ updateInterval: 1000 });
    let running = 0;
    let maxConcurrent = 0;
    let cycles = 0;
    engine.update = async () => {
        running++; cycles++;
        maxConcurrent = Math.max(maxConcurrent, running);
        await new Promise(resolve => setTimeout(resolve, 2500)); // slower than the interval
        running--;
    };
    engine.predictor = { start() {}, stop() {} };

    t.mock.timers.enable({ apis: ['setTimeout'] });
    const started = engine.start();
    for (let i = 0; i < 20; i++) {
        t.mock.timers.tick(500);
        await new Promise(setImmediate);
    }
    await started;
    await engine.cleanup();

    assert.ok(cycles >= 2, `expected several cycles, got ${cycles}`);
    assert.equal(maxConcurrent, 1);
});

test('data-source status: a blocked source is reported, recovery clears it', async () => {
    let blocked = true;
    const now = new Date();
    const trip = northboundTrip({ now, startOffset: -12 });
    const fetchStub = stubFetch((url) => {
        if (blocked) return 403;
        return url.includes('/trip?') ? tripResponse(trip) : stoptimesResponse('Baierbrunn', [trip]);
    });
    const originalError = console.error;
    console.error = () => {};
    try {
        const engine = await engineAt('Baierbrunn');
        await engine.update();
        assert.deepEqual(engine.getDataSourceStatus(), { ok: false, lastSuccessAt: null, lastError: 'HTTP 403' });
        assert.equal(engine.getActiveTrains().length, 0);

        blocked = false;
        engine.currentStationIndex = engine.getStations().findIndex(s => s.name === 'Baierbrunn');
        await engine.update();
        const status = engine.getDataSourceStatus();
        assert.equal(status.ok, true);
        assert.equal(status.lastError, null);
        assert.equal(engine.getActiveTrains().length, 1);

        // Departure boards are queried every 5 min, so a quiet spell is fine;
        // no success for > 10 min (two discovery intervals) is not.
        assert.equal(engine.getDataSourceStatus(new Date(Date.now() + 9 * 60 * 1000)).ok, true);
        assert.equal(engine.getDataSourceStatus(new Date(Date.now() + 11 * 60 * 1000)).ok, false);
    } finally {
        console.error = originalError;
        fetchStub.restore();
    }
});
