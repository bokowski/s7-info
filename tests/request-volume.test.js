const test = require('node:test');
const assert = require('node:assert/strict');

const api = require('../lib/api-client');
const { TripTracker } = require('../lib/trip-tracker');
const { EnhancedTCMEngine } = require('../lib/enhanced-tcm-engine');
const { simulate } = require('../scripts/simulate-requests');
const { northboundTrip, tripResponse, stoptimesResponse, stubFetch } = require('./helpers/motis');

test.beforeEach(() => api.clearCache());

// transitous.org is run by volunteers; keep the daily request volume low.
// Before request rationing this simulated day took ~27,600 requests.
test('a simulated day stays frugal and still shows every running train', async () => {
    const day = await simulate({ headway: 20, first: '04:40', last: '00:40' });
    assert.equal(day.trips, 122);
    assert.ok(day.total < 3000, `expected < 3000 requests per day, got ${day.total}`);
    assert.ok(day.requests.stoptimes <= 16 + 24 * 12, `stoptimes: ${day.requests.stoptimes}`);
    assert.equal(day.coverage, 1, 'every running train is on the board in every cycle');
    assert.equal(day.shownLate, 0, 'every trip is on the board before it departs');
});

test('refresh schedule: running every 3 min, waiting up to 30 min, finished never', () => {
    const tracker = new TripTracker(null);
    const now = new Date('2026-12-14T10:00:00Z');
    const plus = (min) => new Date(now.getTime() + min * 60000);
    const state = (positionStatus, startMin) => ({
        positionStatus,
        route: [{ scheduledDeparture: plus(startMin), actualDeparture: null }]
    });

    assert.deepEqual(tracker.nextRefreshTime(state('en_route', -10), now), plus(3));
    assert.equal(tracker.nextRefreshTime(state('completed', -60), now), null);
    // waiting: 2 min before departure, but at least 3 and at most 30 min from now
    assert.deepEqual(tracker.nextRefreshTime(state('not_started', 20), now), plus(18));
    assert.deepEqual(tracker.nextRefreshTime(state('not_started', 50), now), plus(30));
    assert.deepEqual(tracker.nextRefreshTime(state('not_started', 1), now), plus(3));
});

test('a running trip is not re-fetched every cycle, but its position still advances', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-14T10:00:00Z') });
    const trip = northboundTrip({ now: new Date(), startOffset: -12 }); // departs Baierbrunn now
    const fetchStub = stubFetch((url) => (url.includes('/trip?') ? tripResponse(trip) : stoptimesResponse('Baierbrunn', [trip])));
    const tripCalls = () => fetchStub.calls.filter(c => c.url.includes('/trip?')).length;
    const log = console.log;
    console.log = () => {};
    try {
        const engine = new EnhancedTCMEngine({ refreshPolicy: { runningMs: 10 * 60000 } });
        await engine.initialize();
        engine.currentStationIndex = engine.getStations().findIndex(s => s.name === 'Baierbrunn');
        engine.initialSweepRemaining = 0; // steady state: discovery every 5 min

        await engine.update();
        assert.equal(tripCalls(), 1);
        assert.equal(engine.getActiveTrains()[0].currentStationName, 'Buchenhain');

        // Cycles before the refresh is due: no request, but the position
        // moves on from the known times (3 min per stop)
        for (let i = 0; i < 8; i++) {
            t.mock.timers.tick(30000);
            await engine.update();
        }
        assert.equal(tripCalls(), 1);
        assert.equal(engine.getActiveTrains()[0].currentStationName, 'Höllriegelskreuth');

        // Refresh due 10 min after the last fetch
        for (let i = 0; i < 12; i++) {
            t.mock.timers.tick(30000);
            await engine.update();
        }
        assert.equal(tripCalls(), 2);
        // ...and one departure board per 5 minutes
        assert.equal(fetchStub.calls.filter(c => c.url.includes('/stoptimes?')).length, 3);
    } finally {
        console.log = log;
        fetchStub.restore();
    }
});

test('a delay seen on a departure board triggers an immediate trip refresh', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-14T10:00:00Z') });
    // Waiting trip: leaves Wolfratshausen in 20 min, reaches Baierbrunn in 32 min
    let trip = northboundTrip({ now: new Date(), startOffset: 20 });
    const fetchStub = stubFetch((url) => (url.includes('/trip?') ? tripResponse(trip) : stoptimesResponse('Baierbrunn', [trip])));
    const tripCalls = () => fetchStub.calls.filter(c => c.url.includes('/trip?')).length;
    const log = console.log;
    console.log = () => {};
    try {
        const engine = new EnhancedTCMEngine();
        await engine.initialize();
        const baierbrunn = engine.getStations().findIndex(s => s.name === 'Baierbrunn');
        engine.initialSweepRemaining = 0;
        engine.currentStationIndex = baierbrunn;
        await engine.update();
        assert.equal(tripCalls(), 1);

        // 5 min later, board unchanged: no extra trip request
        t.mock.timers.tick(5 * 60000);
        engine.currentStationIndex = baierbrunn;
        await engine.update();
        assert.equal(tripCalls(), 1);

        // 5 min later the board shows a 4 min delay: refreshed in the same cycle
        t.mock.timers.tick(5 * 60000);
        trip = northboundTrip({ now: new Date(Date.now() - 10 * 60000), startOffset: 20, delay: 4 });
        engine.currentStationIndex = baierbrunn;
        await engine.update();
        assert.equal(tripCalls(), 2);
        assert.equal(engine.getActiveTrains().length, 1);
        assert.equal(engine.getActiveTrains()[0].delayMinutes, 4);
        assert.match(engine.lastDiscovery, /1 changed/);
    } finally {
        console.log = log;
        fetchStub.restore();
    }
});
