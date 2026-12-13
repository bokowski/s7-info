#!/bin/sh
# S7 board monitor -> ntfy.sh push notifications.
#
# Checks /api/trains and alerts when the data source is not answering
# (metadata.dataSource.ok == false), the board is empty (totalTrains == 0), or
# the endpoint is unreachable. The alert says which of these it is.
#
# Design notes:
#  - Runs OUTSIDE the app (its own tiny container) so it still fires when the
#    app process is dead.
#  - Only alerts during S7 service hours (there are genuinely no trains at
#    night, so an empty board then is normal, not a fault).
#  - Debounced: alerts only after N consecutive bad checks, and sends exactly
#    one alert per outage + one recovery message, so you are not spammed.
#  - Also pings a Healthchecks.io dead-man's-switch (optional) so a total
#    box/network outage -- which this script itself cannot report -- is caught
#    externally.
#
# Config via env vars (see docker-compose.monitor.yml / .env.monitor):
#   NTFY_URL            full ntfy topic URL, e.g. https://ntfy.sh/s7-abc123xyz   (required)
#   TARGET_URL          board API to check      (default http://nginx/api/trains)
#   CHECK_INTERVAL      seconds between checks   (default 180)
#   FAIL_THRESHOLD      consecutive fails before alerting (default 2)
#   SERVICE_START_HOUR  local hour service begins (default 4)
#   SERVICE_END_HOUR    local hour service ends   (default 25 = 01:00 next day)
#   HEALTHCHECK_URL     optional Healthchecks.io ping URL (pinged when healthy)
#   BOARD_URL           optional public board URL, included in alert texts
#   TZ                  timezone for the service-hours window (default Europe/Berlin)

set -eu

TARGET_URL="${TARGET_URL:-http://nginx/api/trains}"
CHECK_INTERVAL="${CHECK_INTERVAL:-180}"
FAIL_THRESHOLD="${FAIL_THRESHOLD:-2}"
SERVICE_START_HOUR="${SERVICE_START_HOUR:-4}"
SERVICE_END_HOUR="${SERVICE_END_HOUR:-25}"
NTFY_URL="${NTFY_URL:-}"
HEALTHCHECK_URL="${HEALTHCHECK_URL:-}"
BOARD_URL="${BOARD_URL:-}"

if [ -z "$NTFY_URL" ]; then
    echo "FATAL: NTFY_URL is not set. Point it at your ntfy topic, e.g. https://ntfy.sh/s7-yourtopic" >&2
    exit 1
fi

fail_count=0
in_outage=0   # 1 while we've already alerted for an ongoing outage

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $1"; }

# Send a push via ntfy. Args: priority, title, tags(comma), message
notify() {
    _prio="$1"; _title="$2"; _tags="$3"; _msg="$4"
    curl -fsS --max-time 15 \
        -H "Title: ${_title}" \
        -H "Priority: ${_prio}" \
        -H "Tags: ${_tags}" \
        -d "${_msg}" \
        "$NTFY_URL" >/dev/null 2>&1 \
        && log "notify sent: ${_title}" \
        || log "notify FAILED to send: ${_title}"
}

in_service_hours() {
    _h=$(date +%H)
    _h=$(expr "$_h" + 0 2>/dev/null || echo "$_h")   # strip leading zero
    # window may wrap past midnight: END > 24 means "up to (END-24):00 next day"
    if [ "$SERVICE_END_HOUR" -gt 24 ]; then
        _end=$(expr "$SERVICE_END_HOUR" - 24)
        [ "$_h" -ge "$SERVICE_START_HOUR" ] || [ "$_h" -lt "$_end" ]
    else
        [ "$_h" -ge "$SERVICE_START_HOUR" ] && [ "$_h" -lt "$SERVICE_END_HOUR" ]
    fi
}

log "S7 monitor started. target=$TARGET_URL interval=${CHECK_INTERVAL}s threshold=$FAIL_THRESHOLD hours=${SERVICE_START_HOUR}-${SERVICE_END_HOUR}"

while true; do
    if in_service_hours; then
        body=$(curl -fsS --max-time 20 "$TARGET_URL" 2>/dev/null || echo "")
        # Extract totalTrains from the JSON metadata (grep/sed = no jq dependency)
        total=$(printf '%s' "$body" | sed -n 's/.*"totalTrains"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -n1)
        # dataSource.ok / lastError (absent on older app versions -> treated as ok)
        source_down=0
        printf '%s' "$body" | grep -q '"dataSource":{"ok":false' && source_down=1
        source_error=$(printf '%s' "$body" | sed -n 's/.*"dataSource":{[^}]*"lastError":"\([^"]*\)".*/\1/p' | head -n1)

        if [ -n "$body" ] && [ "$source_down" -eq 0 ] && [ -n "$total" ] && [ "$total" -gt 0 ] 2>/dev/null; then
            # Healthy
            if [ "$in_outage" -eq 1 ]; then
                notify "high" "S7 board recovered" "white_check_mark,train" \
                    "Board is back: ${total} trains showing again."
                in_outage=0
            fi
            fail_count=0
            [ -n "$HEALTHCHECK_URL" ] && curl -fsS --max-time 10 "$HEALTHCHECK_URL" >/dev/null 2>&1 || true
            log "OK: totalTrains=$total"
        else
            # Unhealthy (empty board or unreachable)
            fail_count=$(expr "$fail_count" + 1)
            if [ -z "$body" ]; then
                reason="API unreachable"
            elif [ "$source_down" -eq 1 ]; then
                reason="data source not responding (${source_error:-unknown error})"
            else
                reason="board empty (totalTrains=${total:-0})"
            fi
            log "BAD ($fail_count/$FAIL_THRESHOLD): $reason"
            if [ "$fail_count" -ge "$FAIL_THRESHOLD" ] && [ "$in_outage" -eq 0 ]; then
                notify "urgent" "S7 board is down" "rotating_light,train" \
                    "${reason}. ${BOARD_URL:+$BOARD_URL — }checked ${TARGET_URL}."
                in_outage=1
            fi
        fi
    else
        # Outside service hours: reset so a fresh outage next morning still alerts
        fail_count=0
        in_outage=0
        [ -n "$HEALTHCHECK_URL" ] && curl -fsS --max-time 10 "$HEALTHCHECK_URL" >/dev/null 2>&1 || true
        log "outside service hours, skipping board check"
    fi
    sleep "$CHECK_INTERVAL"
done
