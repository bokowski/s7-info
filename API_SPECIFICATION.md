# API

All endpoints are `GET`, return JSON and are read-only. Responses carry
`Cache-Control: no-cache`; positions are recomputed every 30 seconds, and a
running train's times are refreshed from the data source every 3 minutes.

| Endpoint | Description |
|---|---|
| `/api/trains` | All trains currently on the line. **Used by the board.** |
| `/api/trains/:tripId` | One train, with delay progression. 404 if unknown. |
| `/api/stations` | The 16 S7 stations. |
| `/health` | Process liveness, plus the data-source status. |
| `/api/predictions/:tripId` | *Experimental*, see README. |
| `/api/circulation` | *Experimental*: trip counts, delays, prediction statistics. |
| `/api/associations`, `/api/associations/:tripId` | *Experimental*: linked trips. |
| `/api/turnarounds/stats`, `/api/turnarounds/history/:station` | *Experimental*. |

Errors are `{"success": false, "error": "<short message>"}` with status 404
or 500. Internal details are never included.

## `GET /api/trains`

```jsonc
{
  "success": true,
  "data": [
    {
      "tripId": "S7-1320|#ZI#102#ZE#S7#1S#8006550#1T#1320#ZB#S 7#M#20261212_13:20_de-DELFI_102#",
      "lineName": "S7",
      "direction": "München Hbf",          // or "Wolfratshausen"
      "currentStationName": "Hohenschäftlarn",
      "currentPlatform": "1",
      "positionStatus": "en_route",        // not_started | at_station | en_route | departed | completed
      "confidence": 0.6,                   // 0..1
      "confidenceLevel": "medium",
      "confidenceColor": "#FF9800",
      "delayMinutes": 5,                   // at the final stop
      "isCancelled": false,
      "route": [                           // every stop, in travel order
        {
          "stationId": "8006550",          // 7-digit DB station number (IBNR)
          "stationName": "Wolfratshausen",
          "platform": "1",
          "scheduledArrival": null,        // null at the origin
          "actualArrival": null,
          "scheduledDeparture": "2026-12-12T13:20:54.730Z",   // null at the terminus
          "actualDeparture": "2026-12-12T13:25:54.730Z",
          "arrivalDelay": 0,               // seconds
          "departureDelay": 300,           // seconds
          "isCompleted": true,             // train has passed this stop
          "confidence": 1
        }
        // ...
      ],
      "routeSummary": {
        "totalStops": 16, "completedStops": 3, "remainingStops": 13,
        "currentStop": "Hohenschäftlarn", "positionStatus": "en_route"
      },
      "lastUpdated": "2026-12-12T13:34:50.421Z",
      "trainsetId": "S7-1320|..."          // legacy, equals tripId
    }
  ],
  "metadata": {
    "totalTrains": 9,
    "lastUpdate": "2026-12-12T13:34:54.549Z",
    "dataSource": {
      "ok": true,                          // false: no successful request to the
                                           // data source for >= 2 minutes
      "lastSuccessAt": "2026-12-12T13:34:50.422Z",
      "lastError": null                    // e.g. "HTTP 403", "timeout" (only when ok=false)
    }
  }
}
```

Notes:

- An empty `data` array with `dataSource.ok: true` means no trains are running
  (e.g. at night). With `dataSource.ok: false` it means the data is
  **unavailable**, and clients should say so.
- Trains leave the list 15 minutes after reaching their terminus, or when they
  have not been seen for 30 minutes.
- `tripId` is synthetic and stable for the lifetime of a trip. `1T#HHMM` is the
  departure time at the origin (the board shows it as `S7-HHMM`). The part
  after `#M#` is the transitous/MOTIS trip id.
- Times are ISO 8601 in UTC.

## `GET /health`

```json
{
  "status": "healthy",
  "timestamp": "2026-12-12T13:35:00.000Z",
  "uptime": 1234.5,
  "dataSource": { "ok": true, "lastSuccessAt": "…", "lastError": null },
  "requests": {
    "since": "2026-12-12T13:14:35.000Z",
    "last24h": { "stoptimes": 300, "trip": 2190 },
    "total": { "stoptimes": 300, "trip": 2190 }
  }
}
```

Always 200 while the process runs (used by the Docker healthcheck). Use
`dataSource.ok` to tell whether live data is flowing (false after 10 minutes
without a successful request, or after 3 failed requests in a row).
`requests` counts the requests sent to transitous per endpoint (cache hits
excluded), in the last 24 hours and since the process started.

## S7 line notes

Useful when interpreting the data:

- **Double track** between München Hbf and Höllriegelskreuth: trains can pass
  each other anywhere.
- **Single track** between Höllriegelskreuth and Wolfratshausen: trains can
  only pass at stations with two platforms.
- All stations except Buchenhain and Hohenschäftlarn have two platforms.
- Some trains start or end at Höllriegelskreuth and have no times further
  south.
