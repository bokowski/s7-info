/**
 * Enhanced TCM (Train Circulation Model) Engine
 *
 * transitous.org is a volunteer-run service, so requests are rationed:
 *
 * - Discovery: every 5 minutes ONE station's departure board (/stoptimes),
 *   round-robin over the 16 S7 stations. Each board looks 60 minutes ahead,
 *   so every trip is seen before it departs. (After a restart the first
 *   round goes through all stations at 30 s spacing to fill the board.)
 * - Trip refresh (/trip): when a trip is first seen; while it waits to
 *   depart, every 30 minutes and once shortly before departure; while it
 *   runs, every 3 minutes; never once it has arrived (see TripTracker).
 * - Each departure board also carries the current times of the trips it
 *   lists; a trip whose time there differs from what we track is refreshed
 *   at once (see flagChangedTrip).
 * - Every 30 s cycle recomputes all train positions locally from the last
 *   known (realtime) times, without any request.
 *
 * - Trip-based tracking with full route data (trip-tracker.js)
 * - Confidence scoring for position and timing data
 * - Data-source health reporting (getDataSourceStatus)
 * - Experimental: constraint modelling, predictions, train associations
 */

const { createApiClient, getDepartures, filterS7Trains, getSourceStatus } = require('./api-client');
const { TripTracker } = require('./trip-tracker');
const { CirculationConstraints } = require('./circulation-constraints');
const { ConfidenceScorer } = require('./confidence-scorer');
const { CirculationPredictor } = require('./circulation-predictor');
const { TrainAssociationManager } = require('./train-association');
const { getKeyMonitoringStations, getStationId } = require('./station-data');

/**
 * Enhanced TCM Engine class
 */
class EnhancedTCMEngine {
    constructor(options = {}) {
        this.options = {
            updateInterval: options.updateInterval || 30000, // local cycle: positions + due requests
            discoveryInterval: options.discoveryInterval || 5 * 60 * 1000, // one /stoptimes request
            maxTrips: options.maxTrips || 20,
            confidenceThreshold: options.confidenceThreshold || 0.7,
            apiQuotaLimit: options.apiQuotaLimit || 60, // requests per hour
            ...options
        };
        
        this.client = null;
        this.tripTracker = null;
        this.constraints = new CirculationConstraints();
        this.confidenceScorer = new ConfidenceScorer();
        this.predictor = null;
        this.associationManager = new TrainAssociationManager();
        
        this.isRunning = false;
        this.updateTimer = null;
        this.stations = new Map();
        this.currentStationIndex = 0; // Track current station for rotation
        this.nextDiscoveryAt = 0;      // ms timestamp of the next /stoptimes request
        this.activeTrips = new Map(); // Persistent active trips storage (tripId -> trip data)
        
        // Initialize station data
        this.initializeStations();
        // After a (re)start, query every station once at 30 s spacing so the
        // board fills quickly; afterwards discover every discoveryInterval.
        this.initialSweepRemaining = this.stations.size;
    }
    
    /**
     * Initialize the enhanced TCM engine
     */
    async initialize() {
        this.client = await createApiClient();
        this.tripTracker = new TripTracker(this.client, this.options.refreshPolicy);
        this.predictor = new CirculationPredictor(this.client, {
            apiQuotaLimit: this.options.apiQuotaLimit
        });
        
        // Connect the predictor to the trip tracker
        this.predictor.setTripTracker(this.tripTracker);
        
        console.log('Enhanced TCM Engine initialized');
    }
    
    /**
     * Initialize station information
     */
    initializeStations() {
        const stationNames = getKeyMonitoringStations();
        
        stationNames.forEach((name, index) => {
            const stationInfo = {
                id: getStationId(name),
                name: name,
                position: index,
                category: this.getStationCategory(name),
                isKeyMonitoring: this.isKeyMonitoringStation(name),
                dwellTime: this.getTypicalDwellTime(name)
            };
            
            this.stations.set(stationInfo.id, stationInfo);
        });
        
        console.log(`Initialized ${this.stations.size} stations for Enhanced TCM (Baierbrunn prioritized)`);
    }
    
    /**
     * Get station category based on name
     * @param {string} stationName - Station name
     * @returns {string} Category
     */
    getStationCategory(stationName) {
        if (stationName.includes('München')) return 'urban';
        if (['Wolfratshausen', 'Icking', 'Ebenhausen-Schäftlarn', 'Hohenschäftlarn'].includes(stationName)) {
            return 'rural';
        }
        return 'suburban';
    }
    
    /**
     * Check if station is key for monitoring
     * @param {string} stationName - Station name
     * @returns {boolean}
     */
    isKeyMonitoringStation(stationName) {
        const keyStations = [
            'Baierbrunn', 'Höllriegelskreuth', 'München-Solln', 
            'München Harras', 'München Heimeranplatz'
        ];
        return keyStations.includes(stationName);
    }
    
    /**
     * Get typical dwell time for station
     * @param {string} stationName - Station name
     * @returns {number} Dwell time in seconds
     */
    getTypicalDwellTime(stationName) {
        if (stationName.includes('München')) return 45; // Urban stations
        if (['Wolfratshausen', 'München Heimeranplatz'].includes(stationName)) return 120; // Terminals
        return 60; // Default
    }
    
    /**
     * Start the enhanced TCM engine
     */
    async start() {
        if (this.isRunning) {
            console.log('Enhanced TCM Engine is already running');
            return;
        }
        
        console.log('Starting Enhanced TCM Engine...');
        this.isRunning = true;
        
        // Initial update
        await this.update();
        
        // Start predictor
        this.predictor.start();
        
        // Schedule the next update only after the previous one finished, so
        // a slow cycle (many trips, slow API) can never overlap the next one.
        this.scheduleNextUpdate();
        
        console.log(`Enhanced TCM Engine started with ${this.options.updateInterval/1000}s update interval`);
    }
    
    scheduleNextUpdate() {
        if (!this.isRunning) return;
        this.updateTimer = setTimeout(async () => {
            try {
                await this.update();
            } catch (error) {
                console.error('Enhanced TCM update error:', error.message);
            }
            this.scheduleNextUpdate();
        }, this.options.updateInterval);
    }
    
    /**
     * Stop the enhanced TCM engine
     */
    stop() {
        if (!this.isRunning) {
            console.log('Enhanced TCM Engine is not running');
            return;
        }
        
        console.log('Stopping Enhanced TCM Engine...');
        this.isRunning = false;
        
        if (this.updateTimer) {
            clearTimeout(this.updateTimer);
            this.updateTimer = null;
        }
        
        if (this.predictor) {
            this.predictor.stop();
        }
        
        console.log('Enhanced TCM Engine stopped');
    }
    
    /**
     * Update the enhanced TCM state
     */
    async update() {
        const startTime = Date.now();
        
        try {
            // Discover active trips (only when due)
            let activeTrips;
            let discovered = false;
            if (this.initialSweepRemaining > 0 || startTime >= this.nextDiscoveryAt) {
                activeTrips = await this.discoverActiveTrips();
                discovered = true;
                if (this.initialSweepRemaining > 0) this.initialSweepRemaining--;
                this.nextDiscoveryAt = startTime + this.options.discoveryInterval;
            } else {
                activeTrips = this.getActiveTripsArray();
            }
            
            // Refresh trips that are due; recompute all positions locally
            const refreshed = await this.updateTripTracking(activeTrips);
            
            // Update train associations
            this.updateTrainAssociations();
            
            // Update constraint modeling
            this.updateConstraintModeling();
            
            // Update confidence scores
            this.updateConfidenceScores();
            
            // Clean up old trips
            this.cleanupOldTrips();
            
            // Log only cycles that talked to the data source.
            if (discovered || refreshed > 0) {
                const duration = Date.now() - startTime;
                const discovery = discovered ? this.lastDiscovery : 'no discovery';
                console.log(`Update: ${discovery}; refreshed ${refreshed} of ${this.tripTracker.activeTrips.size} trips (${duration} ms)`);
            }
            
        } catch (error) {
            console.error('Enhanced TCM update failed:', error);
        }
    }
    
    /**
     * Discover active trips from station data (incremental approach)
     * @returns {Promise<Array>} Active trips
     * 
     * Now queries only one station per call and rotates through all stations
     * This reduces API load and provides more frequent updates for each station
     * Updates the persistent activeTrips Map instead of returning a new array
     */
    async discoverActiveTrips() {
        const stations = Array.from(this.stations.values());
        
        if (stations.length === 0) {
            console.log('No stations available for trip discovery');
            return this.getActiveTripsArray();
        }
        
        // Get the current station for this rotation
        const currentStation = stations[this.currentStationIndex];
        try {
            // Get departures for the current station
            const departures = await getDepartures(this.client, currentStation.id, {
                when: new Date(),
                duration: 60
            });
            
            let newTripsCount = 0;
            let updatedTripsCount = 0;
            let changedTripsCount = 0;
            
            if (departures.departures && departures.departures.length > 0) {
                const s7Trains = filterS7Trains(departures.departures);
                
                for (const train of s7Trains) {
                    const tripId = train.tripId;
                    const existingTrip = this.activeTrips.get(tripId);
                    
                    const tripData = {
                        tripId: tripId,
                        lineName: train.line.name,
                        direction: train.direction,
                        currentStation: currentStation.name,
                        currentPlatform: train.platform,
                        scheduledTime: train.plannedWhen,
                        actualTime: train.when,
                        delay: train.delay,
                        isCancelled: train.cancelled || false,
                        lastSeen: new Date(),
                        isStale: false, // seen again -> no longer stale
                        discoveryStation: currentStation.name
                    };
                    
                    if (this.flagChangedTrip(tripId, currentStation.id, train)) {
                        changedTripsCount++;
                    }
                    
                    if (!existingTrip) {
                        // New trip discovered
                        this.activeTrips.set(tripId, tripData);
                        newTripsCount++;
                    } else {
                        // Update existing trip with latest information
                        this.activeTrips.set(tripId, {
                            ...existingTrip,
                            ...tripData,
                            firstSeen: existingTrip.firstSeen || new Date()
                        });
                        updatedTripsCount++;
                    }
                }
            }
            
            // Advance to next station for next call
            this.currentStationIndex = (this.currentStationIndex + 1) % stations.length;
            
            this.lastDiscovery = `${currentStation.name}: ${newTripsCount} new, ${updatedTripsCount} updated` +
                (changedTripsCount ? `, ${changedTripsCount} changed` : '');
            return this.getActiveTripsArray();
            
        } catch (error) {
            this.lastDiscovery = `${currentStation.name}: failed`;
            console.error(`Error discovering trips from ${currentStation.name}:`, error.message);
            
            // Still advance to next station even on error
            this.currentStationIndex = (this.currentStationIndex + 1) % stations.length;
            
            return this.getActiveTripsArray();
        }
    }
    
    /**
     * The departure board just fetched also carries each listed trip's
     * current time at that station. If it disagrees with what we track (by a
     * minute or more, or in cancellation), the trip is refreshed in this
     * cycle instead of at its next scheduled refresh. This catches new
     * delays of waiting trains early, at no extra request when nothing changed.
     * @returns {boolean} true if the trip was flagged for refresh
     */
    flagChangedTrip(tripId, stationId, departure) {
        const state = this.tripTracker && this.tripTracker.getTrip(tripId);
        if (!state || state.positionStatus === 'completed') return false;
        
        const stop = state.route.find(s => s.stationId === stationId);
        const boardTime = departure.when || departure.plannedWhen;
        const trackedTime = stop && (stop.actualDeparture || stop.scheduledDeparture);
        const timeChanged = Boolean(boardTime && trackedTime) &&
            Math.abs(new Date(boardTime).getTime() - trackedTime.getTime()) >= 60 * 1000;
        const cancelChanged = Boolean(departure.cancelled) !== Boolean(state.isCancelled);
        
        if (timeChanged || cancelChanged) {
            state.nextRefreshAt = new Date(0); // due now
            return true;
        }
        return false;
    }
    
    /**
     * Get active trips as an array
     * @returns {Array} Active trips array
     */
    getActiveTripsArray() {
        return Array.from(this.activeTrips.values());
    }
    
    /**
     * Clean up old active trips
     */
    cleanupOldActiveTrips() {
        const now = new Date();
        const staleThreshold = 30 * 60 * 1000; // 30 minutes
        const inactiveThreshold = 60 * 60 * 1000; // 1 hour
        let removedCount = 0;
        let inactiveCount = 0;
        
        for (const [tripId, trip] of this.activeTrips.entries()) {
            // A trip is alive if a departure board listed it or a trip
            // refresh succeeded recently (boards are only queried every few
            // minutes, so a running trip is often not "seen" for a while).
            const state = this.tripTracker.getTrip(tripId);
            const lastAlive = Math.max(trip.lastSeen || 0, (state && state.lastUpdated) || 0);
            const timeSinceLastSeen = now - lastAlive;
            
            // Remove trips that are very old (1+ hours)
            if (timeSinceLastSeen > inactiveThreshold) {
                this.activeTrips.delete(tripId);
                removedCount++;
                continue;
            }
            
            // Mark trips as stale if not seen for 30+ minutes
            if (timeSinceLastSeen > staleThreshold && !trip.isStale) {
                trip.isStale = true;
                inactiveCount++;
            } else if (timeSinceLastSeen <= staleThreshold && trip.isStale) {
                trip.isStale = false;
            }
        }
        
        // Also clean up completed trips more aggressively
        this.cleanupCompletedTrips();
        
        if (removedCount > 0 || inactiveCount > 0) {
            console.log(`Cleanup completed: removed ${removedCount} old trips, marked ${inactiveCount} as stale (total remaining: ${this.activeTrips.size})`);
        }
    }
    
    /**
     * Forget trips that finished more than 15 minutes ago (in both maps), so
     * they are neither shown nor polled again.
     */
    cleanupCompletedTrips() {
        const now = new Date();
        const completedTripThreshold = 15 * 60 * 1000;
        let removed = 0;
        
        for (const tripId of this.activeTrips.keys()) {
            const tripState = this.tripTracker.activeTrips.get(tripId);
            if (tripState && tripState.completedAt && now - tripState.completedAt > completedTripThreshold) {
                this.activeTrips.delete(tripId);
                this.tripTracker.activeTrips.delete(tripId);
                removed++;
            }
        }
        
        if (removed > 0) {
            console.log(`Removed ${removed} completed trips from tracking`);
        }
    }
    
    /**
     * Refresh the trips that are due (one /trip request each, sequentially)
     * and recompute the position of all others from the last known times.
     * @param {Array} activeTrips - Active trips (engine view)
     * @returns {Promise<number>} number of /trip requests made
     */
    async updateTripTracking(activeTrips) {
        const now = new Date();
        let refreshed = 0;
        
        for (const trip of activeTrips) {
            const state = this.tripTracker.getTrip(trip.tripId);
            // Finished trips have their final data already; don't poll them again.
            if (state && state.positionStatus === 'completed') continue;
            
            const notDue = state
                ? state.nextRefreshAt && now < state.nextRefreshAt
                : trip.retryAt && now < trip.retryAt;
            if (notDue) {
                if (state) this.tripTracker.updateCurrentPosition(state);
                continue;
            }
            
            refreshed++;
            try {
                await this.tripTracker.updateTrip(trip.tripId, trip.lineName);
            } catch (error) {
                // Could not load the trip at all: retry later, not every cycle.
                trip.retryAt = new Date(now.getTime() + this.tripTracker.refreshPolicy.runningMs);
            }
        }
        return refreshed;
    }
    
    /**
     * Update train associations and turnaround detection
     */
    updateTrainAssociations() {
        const activeTrips = this.tripTracker.getActiveTrips();
        
        // Analyze each trip for associations
        for (const trip of activeTrips) {
            try {
                // Get trip details from API for association analysis
                const tripDetails = this.tripTracker.getTrip(trip.tripId);
                if (tripDetails) {
                    // Analyze the trip for associations
                    const association = this.associationManager.analyzeTrip(tripDetails, tripDetails);
                    
                    if (association.associations.isTurnaround) {
                        this.associationManager.recordTurnaround(
                            association.associations.turnaroundStation,
                            association.associations.turnaroundTime,
                            trip.tripId
                        );
                    }
                }
            } catch (error) {
                console.error(`Failed to analyze associations for trip ${trip.tripId}:`, error.message);
            }
        }
        
        // Clean up old association data
        this.associationManager.cleanup();
    }
    
    /**
     * Update constraint modeling
     */
    updateConstraintModeling() {
        const activeTrips = this.tripTracker.getActiveTrips();
        const currentTime = new Date();
        
        // Clean up expired reservations
        this.constraints.cleanupExpiredReservations(currentTime);
        
        // Update platform and track occupancy
        for (const trip of activeTrips) {
            if (trip.currentStationName && trip.currentPlatform) {
                const stationId = getStationId(trip.currentStationName);
                if (stationId) {
                    // Reserve platform
                    const arrivalTime = trip.actualDeparture || new Date();
                    const departureTime = new Date(arrivalTime.getTime() + (trip.dwellTime || 60) * 1000);
                    
                    this.constraints.reservePlatform(
                        stationId,
                        trip.currentPlatform,
                        trip.tripId,
                        arrivalTime,
                        departureTime
                    );
                }
            }
        }
    }
    
    /**
     * Update confidence scores
     */
    updateConfidenceScores() {
        const activeTrips = this.tripTracker.getActiveTrips();
        const currentTime = new Date();
        
        // Update confidence scores for all trips
        for (const trip of activeTrips) {
            const confidence = this.confidenceScorer.calculateTripConfidence(trip, currentTime);
            trip.confidence = confidence;
            trip.confidenceLevel = this.confidenceScorer.getConfidenceLevel(confidence);
            trip.confidenceColor = this.confidenceScorer.getConfidenceColor(confidence);
        }
    }
    
    /**
     * Clean up old trips
     */
    cleanupOldTrips() {
        const currentTime = new Date();
        
        // Engine first: it must see the tracker's completion state to forget
        // finished trips. If the tracker dropped them first, the engine would
        // re-fetch them from the API on the next cycle.
        this.cleanupOldActiveTrips();
        this.tripTracker.cleanupCompletedTrips(currentTime);
    }
    
    /**
     * Get active trains (excluding stale/inactive trains)
     * @returns {Array} Active train information
     */
    getActiveTrains() {
        const activeTrips = this.tripTracker.getActiveTrips();
        const now = new Date();
        const staleThreshold = 30 * 60 * 1000; // 30 minutes
        
        return activeTrips
            .filter(trip => {
                // Filter out completed trips
                if (trip.positionStatus === 'completed') {
                    return false;
                }
                
                // Filter out stale trips (not updated in 30+ minutes)
                const timeSinceUpdate = now - trip.lastUpdated;
                if (timeSinceUpdate > staleThreshold) {
                    return false;
                }
                
                // Check if trip is marked as stale in activeTrips
                const tripData = this.activeTrips.get(trip.tripId);
                if (tripData && tripData.isStale) {
                    return false;
                }
                
                return true;
            })
            .map(trip => {
                // Get current station data for timing information
                const currentStation = trip.route && trip.route.length > 0 ? 
                    trip.route.find(station => station.stationName === trip.currentStationName) : null;
                
                return {
                    // Core identification (Enhanced TCM)
                    tripId: trip.tripId,
                    lineName: trip.lineName || 'S7',
                    direction: trip.direction,
                    currentStationName: trip.currentStationName,
                    currentPlatform: trip.currentPlatform,
                    positionStatus: trip.positionStatus,
                    confidence: trip.confidence,
                    confidenceLevel: trip.confidenceLevel,
                    confidenceColor: trip.confidenceColor,
                    delayMinutes: trip.getCurrentDelayMinutes(),
                    isCancelled: trip.isCancelled,
                    route: trip.route,
                    routeSummary: trip.getRouteSummary(),
                    lastUpdated: trip.lastUpdated,
                    
                    // Legacy compatibility field (board fallback for the train label)
                    trainsetId: trip.trainsetId || trip.tripId
                };
            });
    }
    
    /**
     * Get train details by trip ID
     * @param {string} tripId - Trip ID
     * @returns {Object|null} Train details
     */
    getTrainDetails(tripId) {
        const trip = this.tripTracker.getTrip(tripId);
        if (!trip) return null;
        
        return {
            tripId: trip.tripId,
            lineName: trip.lineName,
            direction: trip.direction,
            origin: trip.origin,
            destination: trip.destination,
            currentStationName: trip.currentStationName,
            currentPlatform: trip.currentPlatform,
            positionStatus: trip.positionStatus,
            confidence: trip.confidence,
            confidenceLevel: trip.confidenceLevel,
            delayMinutes: trip.getCurrentDelayMinutes(),
            isCancelled: trip.isCancelled,
            route: trip.route,
            routeSummary: trip.getRouteSummary(),
            delayProgression: trip.getDelayProgression(),
            lastUpdated: trip.lastUpdated
        };
    }
    
    /**
     * Get predictions for a trip
     * @param {string} tripId - Trip ID
     * @returns {Array} Predictions
     */
    getPredictions(tripId) {
        const prediction = this.predictor.getPredictions(tripId);
        return prediction ? prediction.predictions : [];
    }
    
    /**
     * Get train association information for a trip
     * @param {string} tripId - Trip ID
     * @returns {Object|null} Association information
     */
    getTrainAssociation(tripId) {
        return this.associationManager.getAssociation(tripId);
    }
    
    /**
     * Get all train associations
     * @returns {Map} All association data
     */
    getAllTrainAssociations() {
        return this.associationManager.getAllAssociations();
    }
    
    /**
     * Get turnaround statistics
     * @returns {Object} Turnaround statistics
     */
    getTurnaroundStats() {
        return this.associationManager.getTurnaroundStats();
    }
    
    /**
     * Get turnaround history for a station
     * @param {string} station - Station name
     * @returns {Array} Turnaround events
     */
    getTurnaroundHistory(station) {
        return this.associationManager.getTurnaroundHistory(station);
    }
    
    /**
     * Get circulation status
     * @returns {Object} Circulation status
     */
    getCirculationStatus() {
        const circulationSummary = this.tripTracker.getCirculationSummary();
        const predictionStats = this.predictor.getStatistics();
        
        return {
            ...circulationSummary,
            predictionStats,
            lastUpdate: new Date()
        };
    }
    
    /**
     * Is live data flowing? The engine queries a departure board at least
     * every discoveryInterval (day and night), so no successful request for
     * two of those intervals - or several failures in a row - means the
     * source is failing: an empty board is then "data unavailable", not
     * "no trains running".
     * @param {Date} now
     * @returns {{ok: boolean, lastSuccessAt: string|null, lastError: string|null}}
     */
    getDataSourceStatus(now = new Date()) {
        const status = getSourceStatus();
        const maxAge = Math.max(2 * this.options.discoveryInterval, 4 * this.options.updateInterval);
        const ok = Boolean(status.lastSuccessAt) && now - status.lastSuccessAt <= maxAge &&
            status.consecutiveFailures < 3;
        return {
            ok,
            lastSuccessAt: status.lastSuccessAt ? status.lastSuccessAt.toISOString() : null,
            lastError: ok ? null : status.lastError
        };
    }
    
    /**
     * Get all stations
     * @returns {Array} Station information
     */
    getStations() {
        return Array.from(this.stations.values());
    }
    
    /**
     * Cleanup and stop the enhanced TCM engine
     */
    async cleanup() {
        this.isRunning = false;
        if (this.updateTimer) {
            clearTimeout(this.updateTimer);
            this.updateTimer = null;
        }
        
        if (this.predictor) {
            this.predictor.stop();
        }
        
        // Clear active trips
        this.activeTrips.clear();
        
        this.isRunning = false;
        console.log('Enhanced TCM Engine cleaned up');
    }
}

module.exports = {
    EnhancedTCMEngine
};

