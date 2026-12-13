/* global DOMUpdateManager, escapeHtml */

// The board shows data as stale when the last successful refresh is older
// than this (the API is polled every 30 s).
const STALE_AFTER_MS = 90 * 1000;

class AllTrainsTracker {
    constructor() {
        this.apiBase = '/api';
        this.domUpdateManager = new DOMUpdateManager();
        this.currentTrainData = []; // Track current train data for diffing
        this.lastSuccessfulLoad = null; // Date of the last successful API response
        this.dataSource = null; // metadata.dataSource from the last response

        this.initializeElements();
        this.setupEventListeners();
        this.loadTrainData();
    }

    initializeElements() {
        this.elements = {
            lineDiagram: document.getElementById('lineDiagram'),
            lastUpdated: document.getElementById('lastUpdated'),
            dataBanner: document.getElementById('dataBanner')
        };
    }

    setupEventListeners() {
        // Auto-refresh every 30 seconds (the server refreshes its data on the
        // same cadence).
        setInterval(() => {
            this.loadTrainData();
        }, 30000);

        // Re-evaluate staleness even when requests hang or fail silently.
        setInterval(() => this.updateStatusDisplay(), 15000);

        this.setupPullToRefresh();
        this.setupVersionCheck();

        // Instantly refresh when the tab becomes active again after being
        // backgrounded.
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                this.loadTrainData();
            }
        });
    }

    /**
     * Auto-reload when a new frontend is deployed, so unattended kiosk displays
     * pick up updates without a manual reload. Tracks the ETag of this script
     * file (which changes whenever the JS changes) and reloads the page when it
     * differs from the version loaded at startup. Only reloads on a confirmed
     * change — a failed/absent check never triggers a reload.
     */
    setupVersionCheck() {
        const CHECK_INTERVAL_MS = 5 * 60 * 1000; // every 5 minutes
        const readVersion = async () => {
            try {
                // cache-busting query + no-store so we always see the server's
                // current ETag, not a cached one
                const res = await fetch(`all-trains.js?_=${Date.now()}`, {
                    method: 'HEAD',
                    cache: 'no-store'
                });
                if (!res.ok) return null;
                return res.headers.get('ETag') || res.headers.get('Last-Modified');
            } catch (e) {
                return null; // network blip — try again next interval
            }
        };

        readVersion().then(v => { this.appVersion = v; });

        setInterval(async () => {
            const current = await readVersion();
            if (current && this.appVersion && current !== this.appVersion) {
                console.log('New frontend version detected, reloading page…');
                location.reload();
            }
        }, CHECK_INTERVAL_MS);
    }

    setupPullToRefresh() {
        // The kiosk layout (body overflow: hidden + inner scroll container)
        // suppresses the browser's native pull-to-refresh, and iOS Safari has
        // none to begin with, so provide the gesture ourselves.
        const scroller = document.querySelector('.line-diagram-container');
        if (!scroller) {
            return;
        }

        const indicator = document.createElement('div');
        indicator.className = 'ptr-indicator';
        indicator.innerHTML = '<div class="loading-spinner"></div>';
        document.body.appendChild(indicator);

        const threshold = 70;
        let startY = null;
        let armed = false;

        scroller.addEventListener('touchstart', (e) => {
            startY = scroller.scrollTop <= 0 ? e.touches[0].clientY : null;
            armed = false;
        }, { passive: true });

        scroller.addEventListener('touchmove', (e) => {
            if (startY === null || scroller.scrollTop > 0) {
                return;
            }
            const pull = e.touches[0].clientY - startY;
            if (pull > 0) {
                armed = pull > threshold;
                indicator.style.opacity = Math.min(pull / threshold, 1);
                indicator.classList.toggle('ready', armed);
            }
        }, { passive: true });

        const finish = () => {
            if (armed) {
                indicator.classList.add('refreshing');
                this.loadTrainData().finally(() => {
                    indicator.classList.remove('refreshing', 'ready');
                    indicator.style.opacity = 0;
                });
            } else {
                indicator.classList.remove('ready');
                indicator.style.opacity = 0;
            }
            startY = null;
            armed = false;
        };
        scroller.addEventListener('touchend', finish);
        scroller.addEventListener('touchcancel', finish);
    }

    showUpdateToast(message, type = 'info') {
        // Remove existing toast if any
        const existingToast = document.querySelector('.toast');
        if (existingToast) {
            existingToast.remove();
        }

        // Built with DOM APIs (not innerHTML): the message may contain
        // server-provided text, and inline onclick handlers are blocked by CSP.
        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        const content = document.createElement('div');
        content.className = 'toast-content';
        const text = document.createElement('span');
        text.className = 'toast-message';
        text.textContent = message;
        const close = document.createElement('button');
        close.className = 'toast-close';
        close.setAttribute('aria-label', 'Close');
        close.textContent = '×';
        close.addEventListener('click', () => toast.remove());
        content.append(text, close);
        toast.appendChild(content);

        document.body.appendChild(toast);

        // Animate in
        setTimeout(() => toast.classList.add('toast-show'), 100);

        // Auto remove
        setTimeout(() => {
            toast.classList.remove('toast-show');
            setTimeout(() => toast.remove(), 300);
        }, 2000);
    }

    showLoadingState() {
        // Use loading overlay instead of replacing content
        this.domUpdateManager.showLoadingOverlay(this.elements.lineDiagram, 'Loading train data...');
    }

    hideLoadingState() {
        // Hide loading overlay
        this.domUpdateManager.hideLoadingOverlay(this.elements.lineDiagram);
    }

    /**
     * Header with the line name and the info icon linking to the about page.
     * Static markup; shown above the diagram and above every message, so the
     * about page stays reachable when there is an error or no data.
     */
    lineHeaderHTML() {
        return `
            <div class="line-header">
                <div class="line-directions">
                    <div class="direction-legend">
                        <div class="direction-arrow"></div>
                        <span>Towards München Hbf</span>
                    </div>
                    <div class="line-title">
                        S7
                        <a href="about.html" class="info-icon" title="About this tracker">i</a>
                    </div>
                    <div class="direction-legend">
                        <span>Towards Wolfratshausen</span>
                        <div class="direction-arrow south"></div>
                    </div>
                </div>
            </div>`;
    }

    /** Replace the diagram by a message box, keeping the line header. */
    showStateBox(box) {
        const header = document.createElement('template');
        header.innerHTML = this.lineHeaderHTML();
        this.elements.lineDiagram.replaceChildren(header.content, box);
    }

    showErrorState(message) {
        const box = document.createElement('div');
        box.className = 'error-state';
        const text = document.createElement('p');
        text.textContent = `Error: ${message}`;
        const retry = document.createElement('button');
        retry.className = 'retry-button';
        retry.textContent = 'Retry';
        retry.addEventListener('click', () => this.loadTrainData());
        box.append(text, retry);
        this.showStateBox(box);
    }

    showMessage(message) {
        const box = document.createElement('div');
        box.className = 'loading-state';
        const text = document.createElement('p');
        text.textContent = message;
        box.appendChild(text);
        this.showStateBox(box);
    }

    async loadTrainData() {
        // A fetch that never settles (e.g. network not ready right after the
        // tab wakes up) would leave the loading overlay up forever, so guard
        // against overlapping calls and abort after a timeout.
        if (this.isLoadingData) {
            return;
        }
        this.isLoadingData = true;

        const hadData = this.currentTrainData.length > 0;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 12000);

        try {
            // Only block the view with the overlay when there is nothing to
            // show yet; refreshes keep the old data visible.
            if (!hadData) {
                this.showLoadingState();
            }

            const response = await fetch(`${this.apiBase}/trains`, {
                signal: controller.signal,
                cache: 'no-store'
            });

            if (!response.ok) {
                throw new Error(`API error: ${response.status} ${response.statusText}`);
            }

            const data = await response.json();

            if (!data.success) {
                throw new Error('Failed to load train data from API');
            }

            this.hideLoadingState();
            this.lastSuccessfulLoad = new Date();
            this.dataSource = (data.metadata && data.metadata.dataSource) || null;
            this.processTrainData(data.data);

        } catch (error) {
            console.error('Error loading train data:', error);
            this.hideLoadingState();
            const message = error.name === 'AbortError' ? 'Request timed out' : error.message;
            if (hadData) {
                // Keep showing the last known data instead of wiping it; the
                // status line turns stale after STALE_AFTER_MS.
                this.showUpdateToast(`Refresh failed (${message}) — showing last known data`, 'error');
            } else {
                this.showErrorState(message);
            }
        } finally {
            clearTimeout(timeoutId);
            this.isLoadingData = false;
            this.updateStatusDisplay();
        }
    }

    /** True unless the server told us its data source is not answering. */
    isDataSourceOk() {
        return !this.dataSource || this.dataSource.ok !== false;
    }

    processTrainData(trains) {
        // Trains are already filtered and deduplicated by the API
        const activeTrains = (trains || []).filter(train => !train.isCancelled);

        if (activeTrains.length === 0) {
            this.currentTrainData = [];
            this.showMessage(this.isDataSourceOk()
                ? 'No trains currently running'
                : 'Live train data is currently unavailable');
            return;
        }

        this.renderLineDiagram(activeTrains);
    }

    /**
     * Footer "Updated HH:MM:SS" plus a banner when the data can't be trusted:
     * either the server's data source is failing, or we haven't reached the
     * server for a while.
     */
    updateStatusDisplay() {
        const { lastUpdated, dataBanner } = this.elements;
        const last = this.lastSuccessfulLoad;
        const isStale = !last || Date.now() - last.getTime() > STALE_AFTER_MS;

        lastUpdated.textContent = last ? `Updated ${last.toLocaleTimeString('de-DE')}` : 'Not updated yet';
        lastUpdated.classList.toggle('stale', isStale);

        let banner = null;
        if (!this.isDataSourceOk()) {
            const since = this.dataSource.lastSuccessAt
                ? ` since ${this.formatTime(this.dataSource.lastSuccessAt)}` : '';
            banner = `Live data unavailable: the timetable data source has not responded${since}.` +
                (this.currentTrainData.length ? ' Times shown may be outdated.' : '');
        } else if (last && isStale) {
            banner = `No connection to the server since ${this.formatTime(last)}. Showing the last known data.`;
        }

        dataBanner.hidden = !banner;
        dataBanner.textContent = banner || '';
    }

    renderLineDiagram(trains) {
        // S7 station order from south to north
        // Match route stops to rows by station id (7-digit DB IBNR), not by
        // name, so differences in station naming between data sources can never
        // blank a row. `name` is only the display label.
        const stationOrder = [
            { id: '8006550', name: 'Wolfratshausen' },
            { id: '8003039', name: 'Icking' },
            { id: '8001621', name: 'Ebenhausen-Schäftlarn' },
            { id: '8002955', name: 'Hohenschäftlarn' },
            { id: '8000781', name: 'Baierbrunn' },
            { id: '8001231', name: 'Buchenhain' },
            { id: '8002899', name: 'Höllriegelskreuth' },
            { id: '8004899', name: 'Pullach' },
            { id: '8002422', name: 'Großhesselohe Isartalbahnhof' },
            { id: '8004161', name: 'München-Solln' },
            { id: '8004137', name: 'München Siemenswerke' },
            { id: '8004150', name: 'München Mittersendling' },
            { id: '8004130', name: 'München Harras' },
            { id: '8005419', name: 'München Heimeranplatz' },
            { id: '8000262', name: 'München Donnersberger Brücke' },
            { id: '8000261', name: 'München Hauptbahnhof' }
        ];

        // Separate trains by direction and sort by time
        const northboundTrains = trains.filter(train => this.getTrainDirection(train) === 'north')
            .sort((a, b) => this.getTrainSortTime(a) - this.getTrainSortTime(b));
        const southboundTrains = trains.filter(train => this.getTrainDirection(train) === 'south')
            .sort((a, b) => this.getTrainSortTime(a) - this.getTrainSortTime(b));

        // Check if this is the first render or if we need to do a complete rebuild
        const existingDiagram = this.elements.lineDiagram.querySelector('.line-diagram');

        if (!existingDiagram || this.shouldRebuildDiagram(trains)) {
            // Full rebuild for first render or major changes
            this.renderFullDiagram(stationOrder, northboundTrains, southboundTrains);
        } else {
            // Smart update for existing diagram
            this.updateExistingDiagram(northboundTrains, southboundTrains, stationOrder);
        }

        // Store current data for next comparison
        this.currentTrainData = trains;
    }

    shouldRebuildDiagram(newTrains) {
        // Rebuild if train count changed significantly or if it's the first render
        if (this.currentTrainData.length === 0) return true;

        const oldCount = this.currentTrainData.length;
        const newCount = newTrains.length;

        // Rebuild if train count changed by more than 50% or more than 3 trains
        const countDiff = Math.abs(oldCount - newCount);
        return countDiff > 3 || countDiff / Math.max(oldCount, 1) > 0.5;
    }

    renderFullDiagram(stationOrder, northboundTrains, southboundTrains) {
        // Use smooth transition for full diagram updates
        this.domUpdateManager.preserveScrollPosition(() => {
            const diagramHTML = `
                <div class="line-diagram">
                    ${this.lineHeaderHTML()}
                    <div class="trains-container">
                        <div class="trains-column northbound" id="northboundTrains">
                            ${northboundTrains.map(train => this.createTrainColumn(train, stationOrder)).join('')}
                        </div>
                        <div class="stations-column">
                            <div class="column-header">Stations</div>
                            ${stationOrder.map(station => `<div class="station-name">${escapeHtml(station.name)}</div>`).join('')}
                        </div>
                        <div class="trains-column southbound" id="southboundTrains">
                            ${southboundTrains.map(train => this.createTrainColumn(train, stationOrder)).join('')}
                        </div>
                    </div>
                </div>
            `;
            this.elements.lineDiagram.innerHTML = diagramHTML;
        }, ['lineDiagram']);
    }

    updateExistingDiagram(northboundTrains, southboundTrains, stationOrder) {
        // Smart update for train columns
        const northboundContainer = document.getElementById('northboundTrains');
        const southboundContainer = document.getElementById('southboundTrains');

        if (northboundContainer && southboundContainer) {
            // Get current train data by direction
            const currentNorthbound = this.currentTrainData.filter(train => this.getTrainDirection(train) === 'north');
            const currentSouthbound = this.currentTrainData.filter(train => this.getTrainDirection(train) === 'south');

            // Update each direction separately
            this.domUpdateManager.preserveScrollPosition(() => {
                this.domUpdateManager.updateTrainList(
                    northboundContainer,
                    northboundTrains,
                    currentNorthbound,
                    (train) => this.createTrainColumn(train, stationOrder),
                    'tripId'
                );

                this.domUpdateManager.updateTrainList(
                    southboundContainer,
                    southboundTrains,
                    currentSouthbound,
                    (train) => this.createTrainColumn(train, stationOrder),
                    'tripId'
                );
            }, ['lineDiagram']);
        } else {
            // Fallback to full rebuild if containers not found
            this.renderFullDiagram(stationOrder, northboundTrains, southboundTrains);
        }
    }

    getTrainDirection(train) {
        const direction = train.direction || '';
        if (direction.includes('Hauptbahnhof') || direction.includes('Hbf')) {
            return 'north';
        } else if (direction.includes('Wolfratshausen') || direction.includes('Höllriegelskreuth')) {
            return 'south';
        }
        return 'unknown';
    }

    getTrainSortTime(train) {
        // Get the time for sorting trains by their current position
        if (!train.route || !Array.isArray(train.route)) {
            return new Date().getTime();
        }

        const currentStationData = train.route.find(station =>
            station.stationName === "München Siemenswerke"
        );

        if (currentStationData) {
            const timeToUse = currentStationData.actualDeparture || currentStationData.scheduledDeparture;
            if (timeToUse) {
                return new Date(timeToUse).getTime();
            }
        }

        return new Date().getTime();
    }

    createTrainColumn(train, stationOrder) {
        const trainId = this.formatTrainId(train);

        // Create entries for ALL stations in the station order, not just train's route
        const stationEntries = stationOrder.map(stationEntry => {
            const stationData = train.route?.find(station => station.stationId === stationEntry.id);
            const isCurrentStation = stationEntry.name === train.currentStationName;

            if (!stationData) {
                // No data for this station - show empty placeholder
                return `<div class="train-entry empty"></div>`;
            }

            // Calculate station-specific delay status
            const stationStatusClass = this.getStationStatusClass(stationData);
            // Departure time; the terminus has only an arrival time
            const timeToUse = stationData.actualDeparture || stationData.scheduledDeparture ||
                stationData.actualArrival || stationData.scheduledArrival;
            const timeText = this.formatTime(timeToUse);
            // Current station: colored background; others: text color only
            const position = isCurrentStation ? 'current' : 'future';

            return `
                <div class="train-entry ${position} ${stationStatusClass}" title="${escapeHtml(this.getStationTooltip(stationData))}">
                    ${escapeHtml(timeText)}
                </div>
            `;
        }).join('');

        return `
            <div class="train-column" data-train-id="${escapeHtml(train.tripId)}" data-key="${escapeHtml(train.tripId)}">
                <div class="train-header">${escapeHtml(trainId)}</div>
                <div class="train-route">
                    ${stationEntries}
                </div>
            </div>
        `;
    }

    formatTime(timeString) {
        if (!timeString) {
            return '--:--';
        }

        const timeDate = new Date(timeString);
        if (isNaN(timeDate.getTime())) {
            return '--:--';
        }

        const hours = timeDate.getHours().toString().padStart(2, '0');
        const minutes = timeDate.getMinutes().toString().padStart(2, '0');
        return `${hours}:${minutes}`;
    }

    getStationStatusClass(stationData) {
        if (!stationData) return 'on-time';

        // Use departure delay if available, otherwise arrival delay
        const delaySeconds = stationData.departureDelay || stationData.arrivalDelay || 0;
        const delayMinutes = Math.round(delaySeconds / 60);

        if (delayMinutes > 0 && delayMinutes <= 3) return 'minimallydelayed';
        if (delayMinutes > 0) return 'delayed';
        if (delayMinutes < 0) return 'early';
        return 'on-time';
    }

    getStationTooltip(stationData) {
        if (!stationData) return 'No data available';

        const delaySeconds = stationData.departureDelay || stationData.arrivalDelay || 0;
        const delayMinutes = Math.round(delaySeconds / 60);

        const platform = stationData.platform || '--';
        const stationName = stationData.stationName;

        let delayText = 'On time';
        if (delayMinutes > 0) delayText = `+${delayMinutes} min delay`;
        else if (delayMinutes < 0) delayText = `${Math.abs(delayMinutes)} min early`;

        const scheduledTime = this.formatTime(stationData.scheduledDeparture || stationData.scheduledArrival);
        const actualTime = this.formatTime(stationData.actualDeparture || stationData.actualArrival);

        return `${stationName} | Platform ${platform} | Scheduled: ${scheduledTime} | Actual: ${actualTime} | ${delayText}`;
    }

    formatTrainId(train) {
        // The synthetic tripId embeds the departure time as "1T#HHMM"
        if (train.tripId) {
            const timeMatch = train.tripId.match(/1T#(\d{1,4})/);
            if (timeMatch) {
                return `S7-${timeMatch[1].padStart(4, '0')}`;
            }
        }

        // Fallback to trainsetId if tripId not available
        if (train.trainsetId) {
            const parts = String(train.trainsetId).split('-');
            const uniquePart = parts[parts.length - 1];
            return `S7-${uniquePart.substring(0, 8)}`;
        }

        return 'S7-Unknown';
    }
}

// Initialize the app when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
    new AllTrainsTracker();
});
