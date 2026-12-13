const test = require('node:test');
const assert = require('node:assert/strict');

const api = require('../lib/api-client');
const { northboundTrip, tripResponse, stoptimesResponse, stubFetch } = require('./helpers/motis');

const BAIERBRUNN = '8000781';

test.beforeEach(() => api.clearCache());

test('User-Agent carries contact and source link from the environment', () => {
    const ua = api.buildUserAgent({
        S7_CONTACT: 'https://example.org/about.html',
        S7_SOURCE_URL: 'https://github.com/example/s7-board'
    });
    assert.match(ua, /^s7-board\/\d+\.\d+\.\d+ \(\+https:\/\/example\.org\/about\.html; source: https:\/\/github\.com\/example\/s7-board\)$/);
});

test('User-Agent without configuration names only the app', () => {
    const ua = api.buildUserAgent({});
    assert.doesNotMatch(ua, /@/);
    assert.match(ua, /^s7-board\/\d+\.\d+\.\d+/);
});

test('synthetic tripId zero-pads the departure time', () => {
    const id = api.makeTripId('20261212_08:03_de-DELFI_42', null);
    assert.match(id, /^S7-0803\|/);
    assert.match(id, /#1T#0803#/);
    assert.match(id, /#M#20261212_08:03_de-DELFI_42#$/);
});

test('departures are mapped to hafas shape, S7 only, within the time window', async () => {
    const now = new Date();
    const soon = northboundTrip({ now, startOffset: -12, delay: 2, number: 1 }); // departs Baierbrunn now
    const later = northboundTrip({ now, startOffset: 120, number: 2 }); // outside 60-min window
    const bus = {
        tripId: '20261212_09:00_de-DELFI_9', routeShortName: '271', headsign: 'Bus',
        place: { stopId: 'x', scheduledDeparture: now.toISOString(), departure: now.toISOString() }
    };
    const fetchStub = stubFetch(() => stoptimesResponse('Baierbrunn', [soon, later], [bus]));
    try {
        const client = await api.createApiClient();
        const { departures } = await api.getDepartures(client, BAIERBRUNN, { when: now });
        const s7 = api.filterS7Trains(departures);

        assert.equal(s7.length, 1);
        assert.equal(s7[0].line.name, 'S7');
        assert.equal(s7[0].delay, 120);
        assert.equal(s7[0].platform, '1');
        assert.match(s7[0].tripId, /#M#.*_de-DELFI_1#$/);
        assert.match(fetchStub.calls[0].url, /\/stoptimes\?stopId=de-DELFI_de%3A09184%3A2550/);
        assert.match(fetchStub.calls[0].options.headers['User-Agent'], /^s7-board\//);
    } finally {
        fetchStub.restore();
    }
});

test('trip details map stops to canonical station ids and names', async () => {
    const now = new Date();
    const trip = northboundTrip({ now, startOffset: -10, delay: 3 });
    const fetchStub = stubFetch(() => tripResponse(trip));
    try {
        const client = await api.createApiClient();
        const tripId = api.makeTripId(trip.id, trip.stops[0]);
        const { trip: details } = await api.getTripDetails(client, tripId);

        assert.equal(details.origin.name, 'Wolfratshausen');
        assert.equal(details.destination.id, '8000261'); // München Hauptbahnhof
        assert.equal(details.stopovers.length, trip.stops.length);
        assert.equal(details.stopovers[4].stop.name, 'Baierbrunn');
        assert.equal(details.stopovers[4].departureDelay, 180);
        assert.equal(details.stopovers.at(-1).departure, null); // terminus: arrival only
        assert.match(fetchStub.calls[0].url, new RegExp(`tripId=${encodeURIComponent(trip.id)}`));
    } finally {
        fetchStub.restore();
    }
});

test('identical requests within the cache window hit the API once', async () => {
    const trip = northboundTrip({ now: new Date() });
    const fetchStub = stubFetch(() => tripResponse(trip));
    try {
        const client = await api.createApiClient();
        const tripId = api.makeTripId(trip.id, trip.stops[0]);
        await api.getTripDetails(client, tripId);
        await api.getTripDetails(client, tripId);
        assert.equal(fetchStub.calls.length, 1);
    } finally {
        fetchStub.restore();
    }
});

test('requests are counted per endpoint, cache hits excluded', async () => {
    const trip = northboundTrip({ now: new Date() });
    const fetchStub = stubFetch((url) => (url.includes('/trip?') ? tripResponse(trip) : { stopTimes: [] }));
    try {
        const client = await api.createApiClient();
        const tripId = api.makeTripId(trip.id, trip.stops[0]);
        await api.getTripDetails(client, tripId);
        await api.getTripDetails(client, tripId); // cached
        await api.getDepartures(client, BAIERBRUNN, {});
        const stats = api.getRequestStats();
        assert.deepEqual(stats.last24h, { trip: 1, stoptimes: 1 });
        assert.deepEqual(stats.total, { trip: 1, stoptimes: 1 });
        assert.deepEqual(api.getRequestStats(Date.now() + 25 * 3600 * 1000).last24h, {});
    } finally {
        fetchStub.restore();
    }
});

test('expired cache entries are evicted (cache cannot grow without bound)', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const fetchStub = stubFetch(() => ({ stopTimes: [] }));
    try {
        const client = await api.createApiClient();
        // Every departure query has a unique URL (it embeds the query time).
        for (let i = 0; i < 50; i++) {
            await api.getDepartures(client, BAIERBRUNN, { when: new Date() });
            t.mock.timers.tick(30000);
        }
        assert.equal(api.cacheSize(), 1);
    } finally {
        fetchStub.restore();
    }
});

test('HTTP errors from the data source are raised with their status', async () => {
    const fetchStub = stubFetch(() => 403);
    try {
        const client = await api.createApiClient();
        await assert.rejects(api.getDepartures(client, BAIERBRUNN, {}), /transitous 403/);
    } finally {
        fetchStub.restore();
    }
});

test('a stop missing from the station table is logged once', async (t) => {
    const now = new Date();
    const trips = [1, 2].map(number => {
        const trip = northboundTrip({ now, startOffset: -10 * number, number });
        trip.stops[3].stopId = 'de-DELFI_de:09184:9999:1:1'; // unknown to the adapter
        return trip;
    });
    const warn = t.mock.method(console, 'warn', () => {});
    const fetchStub = stubFetch((url) => tripResponse(trips.find(trip => url.includes(encodeURIComponent(trip.id)))));
    try {
        const client = await api.createApiClient();
        for (const trip of trips) {
            const { trip: details } = await api.getTripDetails(client, api.makeTripId(trip.id, trip.stops[0]));
            assert.equal(details.stopovers[3].stop.id, 'de-DELFI_de:09184:9999:1:1');
        }
        const unmapped = warn.mock.calls.filter(c => /Unmapped stop/.test(c.arguments[0]));
        assert.equal(unmapped.length, 1);
        assert.match(unmapped[0].arguments[0], /parent de-DELFI_de:09184:9999/);
    } finally {
        fetchStub.restore();
    }
});
