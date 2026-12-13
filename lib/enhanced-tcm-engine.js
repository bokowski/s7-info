/**
 * Enhanced TCM (Train Circulation Model) Engine
 *
 * Every update cycle (30 s) it queries ONE station's departure board,
 * round-robin over the 16 S7 stations, to discover trips, then refreshes
 * each known trip's full route. This keeps the request volume to the data
 * source low (transitous.org asks for frugal use).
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
            updateInterval: options.updateInterval || 30000, // 30 seconds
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
        this.activeTrips = new Map(); // Persistent active trips storage (tripId -> trip data)
        
        // Initialize station data
        this.initializeStations();
    }
    
    /**
     * Initialize the enhanced TCM engine
     */
    async initialize() {
        this.client = await createApiClient();
        this.tripTracker = new TripTracker(this.client);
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
            // Discover active trips
            const activeTrips = await this.discoverActiveTrips();
            
            // Update trip tracking
            await this.updateTripTracking(activeTrips);
            
            // Update train associations
            this.updateTrainAssociations();
            
            // Update constraint modeling
            this.updateConstraintModeling();
            
            // Update confidence scores
            this.updateConfidenceScores();
            
            // Clean up old trips
            this.cleanupOldTrips();
            
            const duration = Date.now() - startTime;
            console.log(`Update: ${this.lastDiscovery || 'no discovery'}; tracking ${this.tripTracker.activeTrips.size} trips (${duration} ms)`);
            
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
            
            this.lastDiscovery = `${currentStation.name}: ${newTripsCount} new, ${updatedTripsCount} updated`;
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
            const timeSinceLastSeen = now - trip.lastSeen;
            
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
     * Update trip tracking with rate limiting
     * @param {Array} activeTrips - Active trips
     */
    async updateTripTracking(activeTrips) {
        // Finished trips have their final data already; don't poll them again.
        activeTrips = activeTrips.filter(trip => {
            const state = this.tripTracker.getTrip(trip.tripId);
            return !(state && state.positionStatus === 'completed');
        });
        
        // Process trips in batches to respect rate limits
        const batchSize = 5; // Process 5 trips at a time
        const delayBetweenBatches = 5000; // 5 seconds between batches
        
        for (let i = 0; i < activeTrips.length; i += batchSize) {
            const batch = activeTrips.slice(i, i + batchSize);
            
            // Process batch in parallel
            const promises = batch.map(async (trip) => {
                try {
                    // Add small delay between individual requests
                    await new Promise(resolve => setTimeout(resolve, 200));
                    return await this.tripTracker.updateTrip(trip.tripId, trip.lineName);
                } catch (error) {
                    console.error(`Failed to update trip ${trip.tripId}:`, error.message);
                    return null;
                }
            });
            
            // Wait for batch to complete
            await Promise.all(promises);
            
            // Add delay between batches (except for the last batch)
            if (i + batchSize < activeTrips.length) {
                await new Promise(resolve => setTimeout(resolve, delayBetweenBatches));
            }
        }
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
     * Is live data flowing? The engine queries the data source on every
     * cycle (one departure board, day and night), so no successful request
     * for 4 cycles (at least 2 minutes) means the source is failing - an
     * empty board is then "data unavailable", not "no trains running".
     * @param {Date} now
     * @returns {{ok: boolean, lastSuccessAt: string|null, lastError: string|null}}
     */
    getDataSourceStatus(now = new Date()) {
        const status = getSourceStatus();
        // A cycle includes pauses between trip batches, so never go below 2 min.
        const maxAge = Math.max(4 * this.options.updateInterval, 2 * 60 * 1000);
        const ok = Boolean(status.lastSuccessAt) && now - status.lastSuccessAt <= maxAge;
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

