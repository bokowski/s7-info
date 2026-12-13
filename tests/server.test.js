const test = require('node:test');
const assert = require('node:assert/strict');

const S7Server = require('../server');

function stubEngine(overrides = {}) {
    return {
        initialize: async () => {},
        start: async () => {},
        cleanup: async () => {},
        getStations: () => [{ id: '8000781', name: 'Baierbrunn' }],
        getActiveTrains: () => [{ tripId: 'S7-0803|x', direction: 'München Hbf', route: [] }],
        getTrainDetails: (id) => (id === 'S7-0803|x' ? { tripId: id } : null),
        getPredictions: () => [],
        getCirculationStatus: () => ({}),
        getAllTrainAssociations: () => ({}),
        getTrainAssociation: () => null,
        getTurnaroundStats: () => ({}),
        getTurnaroundHistory: () => [],
        getDataSourceStatus: () => ({ ok: true, lastSuccessAt: '2026-12-12T10:00:00.000Z', lastError: null }),
        ...overrides
    };
}

async function withServer(engine, fn) {
    process.env.PORT = '0';
    const server = new S7Server({ engine });
    await server.start();
    const { port } = server.server.address();
    try {
        await fn(`http://127.0.0.1:${port}`);
    } finally {
        await server.stop();
    }
}

test('/api/trains returns trains and data-source status', async () => {
    await withServer(stubEngine(), async (base) => {
        const res = await fetch(`${base}/api/trains`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'no-cache');
        const body = await res.json();
        assert.equal(body.success, true);
        assert.equal(body.metadata.totalTrains, 1);
        assert.deepEqual(body.metadata.dataSource, {
            ok: true, lastSuccessAt: '2026-12-12T10:00:00.000Z', lastError: null
        });
    });
});

test('/health reports request counts per endpoint', async () => {
    await withServer(stubEngine(), async (base) => {
        const body = await (await fetch(`${base}/health`)).json();
        assert.equal(typeof body.requests.since, 'string');
        assert.equal(typeof body.requests.last24h, 'object');
        assert.equal(typeof body.requests.total, 'object');
    });
});

test('an outage is reported as dataSource.ok=false, also on /health', async () => {
    const engine = stubEngine({
        getActiveTrains: () => [],
        getDataSourceStatus: () => ({ ok: false, lastSuccessAt: null, lastError: 'HTTP 403' })
    });
    await withServer(engine, async (base) => {
        const trains = await (await fetch(`${base}/api/trains`)).json();
        assert.equal(trains.metadata.dataSource.ok, false);
        assert.equal(trains.metadata.dataSource.lastError, 'HTTP 403');
        const health = await fetch(`${base}/health`);
        assert.equal(health.status, 200); // process is alive
        assert.equal((await health.json()).dataSource.ok, false);
    });
});

test('unknown trip -> 404; unknown path -> 404; admin endpoints are gone', async () => {
    await withServer(stubEngine(), async (base) => {
        assert.equal((await fetch(`${base}/api/trains/S7-0803%7Cx`)).status, 200);
        assert.equal((await fetch(`${base}/api/trains/nope`)).status, 404);
        for (const path of ['/api/cache/stats', '/api/debug/trainsets', '/api/rate-limit/status', '/debug/']) {
            assert.equal((await fetch(`${base}${path}`)).status, 404, path);
        }
        assert.equal((await fetch(`${base}/api/cache/invalidate`, { method: 'POST' })).status, 404);
    });
});

test('errors are not leaked to clients', async () => {
    const engine = stubEngine({ getActiveTrains: () => { throw new Error('secret internal detail'); } });
    const originalError = console.error;
    console.error = () => {};
    try {
        await withServer(engine, async (base) => {
            const res = await fetch(`${base}/api/trains`);
            assert.equal(res.status, 500);
            const text = await res.text();
            assert.doesNotMatch(text, /secret internal detail/);
            assert.doesNotMatch(text, /at .*\.js/);
        });
    } finally {
        console.error = originalError;
    }
});

test('security headers are set and the framework is not advertised', async () => {
    await withServer(stubEngine(), async (base) => {
        const res = await fetch(`${base}/`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.get('x-powered-by'), null);
    });
});
