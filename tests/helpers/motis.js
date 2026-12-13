/**
 * Hand-built transitous/MOTIS responses for tests (shapes as consumed by
 * lib/api-client.js), plus a fetch stub. No test talks to the real API.
 */

// MOTIS parent-station ids, south -> north (mirrors lib/api-client.js STATIONS)
const MOTIS = {
    'Wolfratshausen': 'de-DELFI_de:09173:4760',
    'Icking': 'de-DELFI_de:09173:4750',
    'Ebenhausen-Schäftlarn': 'de-DELFI_de:09184:2570',
    'Hohenschäftlarn': 'de-DELFI_de:09184:2560',
    'Baierbrunn': 'de-DELFI_de:09184:2550',
    'Buchenhain': 'de-DELFI_de:09184:2540',
    'Höllriegelskreuth': 'de-DELFI_de:09184:2530',
    'Pullach': 'de-DELFI_de:09184:2520',
    'Großhesselohe Isartalbahnhof': 'de-DELFI_de:09184:2500',
    'München-Solln': 'de-DELFI_de:09162:1320',
    'München Siemenswerke': 'de-DELFI_de:09162:1310',
    'München Mittersendling': 'de-DELFI_de:09162:1300',
    'München Harras': 'de-DELFI_de:09162:1130',
    'München Heimeranplatz': 'de-DELFI_de:09162:1150',
    'München Donnersberger Brücke': 'de-DELFI_de:09162:8',
    'München Hauptbahnhof': 'de-DELFI_de:09162:100'
};
const STATION_BY_MOTIS = Object.fromEntries(Object.entries(MOTIS).map(([name, id]) => [id, name]));
const MINUTES_PER_STOP = 3;

const minutes = (base, m) => new Date(base.getTime() + m * 60000).toISOString();

/** A MOTIS trip id, e.g. "20261212_08:03_de-DELFI_123456" */
function motisTripId(departure, number) {
    const d = new Date(departure);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const ymd = d.toISOString().slice(0, 10).replace(/-/g, '');
    return `${ymd}_${hh}:${mm}_de-DELFI_${number}`;
}

/**
 * An S7 trip over all 16 stations, `startOffset` minutes from `now`
 * (negative = already departed), `delay` minutes late throughout, one stop
 * every MINUTES_PER_STOP minutes. Northbound: Wolfratshausen -> Hbf.
 */
function s7Trip({ now, startOffset = 0, delay = 0, number = 1001, southbound = false }) {
    const names = Object.keys(MOTIS);
    if (southbound) names.reverse();
    const start = new Date(now.getTime() + startOffset * 60000);
    const stops = names.map((name, i) => {
        const planned = minutes(start, i * MINUTES_PER_STOP);
        const actual = minutes(start, i * MINUTES_PER_STOP + delay);
        const first = i === 0;
        const last = i === names.length - 1;
        return {
            name,
            stopId: `${MOTIS[name]}:1:1`, // quay id; adapter reduces to parent
            track: '1',
            scheduledArrival: first ? undefined : planned,
            arrival: first ? undefined : actual,
            scheduledDeparture: last ? undefined : planned,
            departure: last ? undefined : actual
        };
    });
    const id = motisTripId(stops[0].scheduledDeparture, number);
    return { id, stops, headsign: names[names.length - 1] };
}

const northboundTrip = (options) => s7Trip({ ...options, southbound: false });
const southboundTrip = (options) => s7Trip({ ...options, southbound: true });

/** /trip response for a trip built by northboundTrip() */
function tripResponse(trip) {
    const [from, ...rest] = trip.stops;
    const to = rest.pop();
    return {
        legs: [{
            routeShortName: 'S7',
            from, intermediateStops: rest, to,
            scheduledStartTime: from.scheduledDeparture, startTime: from.departure,
            scheduledEndTime: to.scheduledArrival, endTime: to.arrival
        }]
    };
}

/** /stoptimes response: departures of `trips` at `stationName` */
function stoptimesResponse(stationName, trips, extra = []) {
    const stopTimes = trips
        .map(trip => {
            const place = trip.stops.find(s => s.name === stationName);
            if (!place || !place.scheduledDeparture) return null;
            return {
                tripId: trip.id,
                tripFrom: trip.stops[0],
                headsign: trip.headsign,
                routeShortName: 'S7',
                place
            };
        })
        .filter(Boolean);
    return { stopTimes: stopTimes.concat(extra) };
}

/**
 * Replace globalThis.fetch. `handler(url)` returns a JSON body, or a number
 * for an HTTP error status. Returns { calls, restore }.
 */
function stubFetch(handler) {
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options = {}) => {
        calls.push({ url: String(url), options });
        const result = await handler(String(url));
        if (typeof result === 'number') {
            return new Response('blocked', { status: result, statusText: 'Forbidden' });
        }
        return new Response(JSON.stringify(result), {
            status: 200, headers: { 'Content-Type': 'application/json' }
        });
    };
    return { calls, restore: () => { globalThis.fetch = original; } };
}

module.exports = { MOTIS, STATION_BY_MOTIS, MINUTES_PER_STOP, northboundTrip, southboundTrip, tripResponse, stoptimesResponse, stubFetch, motisTripId };
