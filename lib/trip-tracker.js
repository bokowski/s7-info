/**
 * Trip Tracker
 * 
 * This module handles trip-based tracking with full route data,
 * confidence scoring, and proper currentStationName logic.
 */

const { getTripDetails } = require('./api-client');
const { CirculationConstraints } = require('./circulation-constraints');
const { getAllStationNames } = require('./station-data');

/** ISO string -> Date, or null when absent (new Date(null) would be 1970). */
function toDate(value) {
    return value ? new Date(value) : null;
}

/**
 * Format trip ID for better readability
 * @param {string} tripId - Raw trip ID
 * @returns {string} Formatted trip ID
 */
function formatTripId(tripId) {
    if (!tripId) return 'unknown';
    
    // Extract key information from the trip ID
    const parts = tripId.split('#');
    const lineInfo = parts.find(p => p.startsWith('ZE#'));
    const stationInfo = parts.find(p => p.startsWith('1S#'));
    const timeInfo = parts.find(p => p.startsWith('1T#'));
    
    if (lineInfo && stationInfo && timeInfo) {
        const line = lineInfo.split('#')[1];
        const station = stationInfo.split('#')[1];
        const time = timeInfo.split('#')[1];
        
        // Format time as HH:MM
        const timeStr = time.length >= 4 ? 
            `${time.slice(0, 2)}:${time.slice(2, 4)}` : time;
        
        return `${line} ${station} ${timeStr}`;
    }
    
    // Fallback: return first 20 characters
    return tripId.length > 20 ? tripId.substring(0, 20) + '...' : tripId;
}

/**
 * Get short trip ID for logging
 * @param {string} tripId - Raw trip ID
 * @returns {string} Short trip ID
 */
function getShortTripId(tripId) {
    if (!tripId) return 'unknown';
    
    // Extract time and station info for a short identifier
    const parts = tripId.split('#');
    const timeInfo = parts.find(p => p.startsWith('1T#'));
    const stationInfo = parts.find(p => p.startsWith('1S#'));
    
    if (timeInfo && stationInfo) {
        const time = timeInfo.split('#')[1];
        const station = stationInfo.split('#')[1];
        const timeStr = time.length >= 4 ? 
            `${time.slice(0, 2)}:${time.slice(2, 4)}` : time;
        
        return `${station}-${timeStr}`;
    }
    
    // Fallback: return last 8 characters
    return tripId.length > 8 ? tripId.slice(-8) : tripId;
}

/**
 * How often a trip's full data is re-fetched (/trip). Between refreshes the
 * position is recomputed locally from the last known realtime times.
 */
const DEFAULT_REFRESH_POLICY = {
    runningMs: 3 * 60 * 1000,      // while the train is under way
    waitingMaxMs: 30 * 60 * 1000,  // before departure: at least this often...
    beforeStartMs: 2 * 60 * 1000   // ...and once this long before departure
};

/**
 * Trip Tracker class
 */
class TripTracker {
    constructor(apiClient, refreshPolicy = {}) {
        this.client = apiClient;
        this.refreshPolicy = { ...DEFAULT_REFRESH_POLICY, ...refreshPolicy };
        this.constraints = new CirculationConstraints();
        this.activeTrips = new Map(); // tripId -> TripState
        this.stationNames = getAllStationNames();
    }
    
    /**
     * Initialize tracking for a trip
     * @param {string} tripId - Trip ID
     * @param {string} lineName - Line name
     * @returns {Promise<TripState>} Trip state
     */
    async initializeTrip(tripId, lineName) {
        try {
            // Get complete trip data from API
            const tripData = await getTripDetails(this.client, tripId, lineName);
            
            if (!tripData.trip) {
                throw new Error(`No trip data available for ${tripId}`);
            }
            
            const trip = tripData.trip;
            
            // Create trip state
            const tripState = new TripState({
                tripId,
                lineName,
                origin: trip.origin.name,
                destination: trip.destination.name,
                direction: this.determineDirection(trip.origin.name, trip.destination.name),
                scheduledDeparture: toDate(trip.plannedDeparture),
                scheduledArrival: toDate(trip.plannedArrival),
                actualDeparture: toDate(trip.departure),
                actualArrival: toDate(trip.arrival),
                departureDelay: trip.departureDelay || 0,
                arrivalDelay: trip.arrivalDelay || 0,
                isCancelled: trip.cancelled || false,
                confidence: 1.0, // High confidence for API data
                lastUpdated: new Date()
            });
            
            // Process stopovers to build route
            if (trip.stopovers && trip.stopovers.length > 0) {
                this.processStopovers(tripState, trip.stopovers);
            }
            
            // Determine current position
            this.updateCurrentPosition(tripState);
            tripState.nextRefreshAt = this.nextRefreshTime(tripState);
            
            // Store trip state
            this.activeTrips.set(tripId, tripState);
            
            return tripState;
            
        } catch (error) {
            console.error(`Failed to initialize trip ${tripId}:`, error.message);
            throw error;
        }
    }
    
    /**
     * Process stopovers to build route
     * @param {TripState} tripState - Trip state
     * @param {Array} stopovers - Stopover data from API
     */
    processStopovers(tripState, stopovers) {
        tripState.route = [];
        
        for (const stopover of stopovers) {
            const station = stopover.stop;
            const routeStop = {
                stationId: station.id,
                stationName: station.name,
                platform: stopover.arrivalPlatform || stopover.departurePlatform,
                scheduledArrival: stopover.plannedArrival ? new Date(stopover.plannedArrival) : null,
                actualArrival: stopover.arrival ? new Date(stopover.arrival) : null,
                scheduledDeparture: stopover.plannedDeparture ? new Date(stopover.plannedDeparture) : null,
                actualDeparture: stopover.departure ? new Date(stopover.departure) : null,
                arrivalDelay: stopover.arrivalDelay || 0,
                departureDelay: stopover.departureDelay || 0,
                isCompleted: false,
                confidence: 1.0
            };
            
            tripState.route.push(routeStop);
        }
        
        // Sort route by scheduled departure time
        tripState.route.sort((a, b) => {
            const timeA = a.scheduledDeparture || a.scheduledArrival || new Date(0);
            const timeB = b.scheduledDeparture || b.scheduledArrival || new Date(0);
            return timeA - timeB;
        });
    }
    
    /**
     * Update current position based on timing
     * @param {TripState} tripState - Trip state
     */
    updateCurrentPosition(tripState) {
        const now = new Date();
        let currentStation = null;
        let positionStatus = 'unknown';
        let confidence = 0.5; // Default confidence
        
        // Find the most recent completed station: one the train has departed,
        // or - for the final stop, which has no departure - arrived at.
        let lastCompletedIndex = -1;
        const lastIndex = tripState.route.length - 1;
        for (let i = 0; i < tripState.route.length; i++) {
            const stop = tripState.route[i];
            const passedAt = stop.actualDeparture ||
                (i === lastIndex && !stop.scheduledDeparture ? stop.actualArrival : null);
            if (passedAt && passedAt <= now) {
                lastCompletedIndex = i;
                stop.isCompleted = true;
            }
        }
        
        if (lastCompletedIndex >= 0) {
            const lastCompleted = tripState.route[lastCompletedIndex];
            
            // Check if train is currently at the next station
            if (lastCompletedIndex + 1 < tripState.route.length) {
                const nextStop = tripState.route[lastCompletedIndex + 1];
                
                if (nextStop.actualArrival && nextStop.actualArrival <= now) {
                    // Train has arrived at next station
                    if (nextStop.actualDeparture && nextStop.actualDeparture > now) {
                        // Train is still at this station
                        currentStation = nextStop;
                        positionStatus = 'at_station';
                        confidence = 0.9; // High confidence for API data
                    } else if (nextStop.actualDeparture && nextStop.actualDeparture <= now) {
                        // Train has left this station
                        nextStop.isCompleted = true;
                        currentStation = nextStop;
                        positionStatus = 'departed';
                        confidence = 0.9;
                    } else {
                        // Train is at station but departure time unknown
                        currentStation = nextStop;
                        positionStatus = 'at_station';
                        confidence = 0.7;
                    }
                } else {
                    // Train is between stations
                    currentStation = nextStop;
                    positionStatus = 'en_route';
                    confidence = 0.6;
                }
            } else {
                // Train has completed its journey
                currentStation = lastCompleted;
                positionStatus = 'completed';
                confidence = 1.0;
            }
        } else {
            // Train hasn't started yet
            if (tripState.route.length > 0) {
                currentStation = tripState.route[0];
                positionStatus = 'not_started';
                confidence = 0.8;
            }
        }
        
        // Update trip state
        if (currentStation) {
            tripState.currentStationName = currentStation.stationName;
            tripState.currentStationId = currentStation.stationId;
            tripState.currentPlatform = currentStation.platform;
            if (positionStatus === 'completed' && tripState.positionStatus !== 'completed') {
                tripState.completedAt = now;
            }
            tripState.positionStatus = positionStatus;
            tripState.positionConfidence = confidence;
            
            // Update overall confidence
            tripState.confidence = Math.min(tripState.confidence, confidence);
        }
    }
    
    /**
     * When should this trip's data be fetched again? Never once it has
     * arrived; while it waits to depart, every waitingMaxMs and once
     * beforeStartMs before departure; while it runs, every runningMs.
     * @param {TripState} tripState
     * @param {Date} now
     * @returns {Date|null}
     */
    nextRefreshTime(tripState, now = new Date()) {
        const { runningMs, waitingMaxMs, beforeStartMs } = this.refreshPolicy;
        const t = now.getTime();
        if (tripState.positionStatus === 'completed') return null;
        if (tripState.positionStatus === 'not_started') {
            const first = tripState.route[0];
            const start = first && (first.actualDeparture || first.scheduledDeparture);
            if (start) {
                const wanted = start.getTime() - beforeStartMs;
                return new Date(Math.min(Math.max(wanted, t + runningMs), t + waitingMaxMs));
            }
        }
        return new Date(t + runningMs);
    }
    
    /**
     * Update trip with new data
     * @param {string} tripId - Trip ID
     * @param {string} lineName - Line name
     * @returns {Promise<TripState>} Updated trip state
     */
    async updateTrip(tripId, lineName) {
        const existingTrip = this.activeTrips.get(tripId);
        
        if (!existingTrip) {
            // Initialize new trip
            return await this.initializeTrip(tripId, lineName);
        }
        
        try {
            // Get fresh trip data
            const tripData = await getTripDetails(this.client, tripId, lineName);
            
            if (!tripData.trip) {
                console.warn(`No trip data available for ${tripId}, keeping existing state`);
                return existingTrip;
            }
            
            const trip = tripData.trip;
            
            // Update basic trip information
            existingTrip.actualDeparture = toDate(trip.departure);
            existingTrip.actualArrival = toDate(trip.arrival);
            existingTrip.departureDelay = trip.departureDelay || 0;
            existingTrip.arrivalDelay = trip.arrivalDelay || 0;
            existingTrip.isCancelled = trip.cancelled || false;
            existingTrip.lastUpdated = new Date();
            
            // Update route with new stopover data
            if (trip.stopovers && trip.stopovers.length > 0) {
                this.updateRoute(existingTrip, trip.stopovers);
            }
            
            // Update current position
            this.updateCurrentPosition(existingTrip);
            existingTrip.nextRefreshAt = this.nextRefreshTime(existingTrip);
            
            return existingTrip;
            
        } catch (error) {
            console.error(`Failed to update trip ${tripId}:`, error.message);
            // Keep the existing state; retry after the usual interval
            existingTrip.nextRefreshAt = new Date(Date.now() + this.refreshPolicy.runningMs);
            return existingTrip;
        }
    }
    
    /**
     * Update route with new stopover data
     * @param {TripState} tripState - Trip state
     * @param {Array} stopovers - New stopover data
     */
    updateRoute(tripState, stopovers) {
        // Create a map of existing route stops by station ID
        const existingStops = new Map();
        for (const stop of tripState.route) {
            existingStops.set(stop.stationId, stop);
        }
        
        // Update existing stops and add new ones
        for (const stopover of stopovers) {
            const station = stopover.stop;
            const existingStop = existingStops.get(station.id);
            
            if (existingStop) {
                // Update existing stop
                if (stopover.arrival) {
                    existingStop.actualArrival = new Date(stopover.arrival);
                    existingStop.arrivalDelay = stopover.arrivalDelay || 0;
                }
                if (stopover.departure) {
                    existingStop.actualDeparture = new Date(stopover.departure);
                    existingStop.departureDelay = stopover.departureDelay || 0;
                }
                existingStop.confidence = 1.0; // High confidence for API data
            } else {
                // Add new stop
                const newStop = {
                    stationId: station.id,
                    stationName: station.name,
                    platform: stopover.arrivalPlatform || stopover.departurePlatform,
                    scheduledArrival: stopover.plannedArrival ? new Date(stopover.plannedArrival) : null,
                    actualArrival: stopover.arrival ? new Date(stopover.arrival) : null,
                    scheduledDeparture: stopover.plannedDeparture ? new Date(stopover.plannedDeparture) : null,
                    actualDeparture: stopover.departure ? new Date(stopover.departure) : null,
                    arrivalDelay: stopover.arrivalDelay || 0,
                    departureDelay: stopover.departureDelay || 0,
                    isCompleted: false,
                    confidence: 1.0
                };
                
                tripState.route.push(newStop);
            }
        }
        
        // Re-sort route by scheduled departure time
        tripState.route.sort((a, b) => {
            const timeA = a.scheduledDeparture || a.scheduledArrival || new Date(0);
            const timeB = b.scheduledDeparture || b.scheduledArrival || new Date(0);
            return timeA - timeB;
        });
    }
    
    /**
     * Determine direction based on origin and destination
     * @param {string} origin - Origin station name
     * @param {string} destination - Destination station name
     * @returns {string} Direction
     */
    determineDirection(origin, destination) {
        // Normalize station names to match our station data
        const normalizedOrigin = this.normalizeStationName(origin);
        const normalizedDestination = this.normalizeStationName(destination);
        
        const originIndex = this.stationNames.indexOf(normalizedOrigin);
        const destIndex = this.stationNames.indexOf(normalizedDestination);
        
        if (originIndex === -1 || destIndex === -1) {
            console.warn(`Direction detection failed: origin="${normalizedOrigin}" (${originIndex}), dest="${normalizedDestination}" (${destIndex})`);
            return 'unknown';
        }
        
        if (destIndex > originIndex) {
            return 'München Hbf'; // Northbound (towards higher index)
        } else {
            return 'Wolfratshausen'; // Southbound (towards lower index)
        }
    }
    
    /**
     * Normalize station name to match our station data
     * @param {string} stationName - Station name from API
     * @returns {string} Normalized station name
     */
    normalizeStationName(stationName) {
        if (!stationName) return stationName;
        
        // Handle common API variations
        const variations = {
            'München Hbf Gl.27-36': 'München Hauptbahnhof',
            'München Hbf': 'München Hauptbahnhof',
            'München Hauptbahnhof Gl.27-36': 'München Hauptbahnhof',
            'Großhesselohe Isartalbf': 'Großhesselohe Isartalbahnhof',
            'München Donnersbergerbrücke': 'München Donnersberger Brücke'
        };
        
        return variations[stationName] || stationName;
    }
    
    /**
     * Get all active trips
     * @returns {Array<TripState>} Active trips
     */
    getActiveTrips() {
        return Array.from(this.activeTrips.values());
    }
    
    /**
     * Get trip by ID
     * @param {string} tripId - Trip ID
     * @returns {TripState|null} Trip state
     */
    getTrip(tripId) {
        return this.activeTrips.get(tripId) || null;
    }
    
    /**
     * Remove completed and stale trips
     * @param {Date} currentTime - Current time
     */
    cleanupCompletedTrips(currentTime) {
        const completedTripMaxAge = 15 * 60 * 1000; // keep finished trips 15 min
        const staleTripMaxAge = 60 * 60 * 1000;     // drop trips not updated for 1 h
        let removedCount = 0;
        
        for (const [tripId, trip] of this.activeTrips) {
            const sinceCompleted = trip.completedAt ? currentTime - trip.completedAt : 0;
            const sinceUpdate = currentTime - trip.lastUpdated;
            if (sinceCompleted > completedTripMaxAge || sinceUpdate > staleTripMaxAge) {
                this.activeTrips.delete(tripId);
                removedCount++;
            }
        }
        
        if (removedCount > 0) {
            console.log(`Trip cleanup: removed ${removedCount} finished/stale trips (${this.activeTrips.size} remaining)`);
        }
    }
    
    /**
     * Get circulation summary
     * @returns {Object} Circulation summary
     */
    getCirculationSummary() {
        const trips = this.getActiveTrips();
        
        return {
            totalTrips: trips.length,
            activeTrips: trips.filter(t => t.positionStatus !== 'completed').length,
            completedTrips: trips.filter(t => t.positionStatus === 'completed').length,
            cancelledTrips: trips.filter(t => t.isCancelled).length,
            averageDelay: this.calculateAverageDelay(trips),
            maxDelay: this.calculateMaxDelay(trips),
            onTimePercentage: this.calculateOnTimePercentage(trips)
        };
    }
    
    /**
     * Calculate average delay
     * @param {Array<TripState>} trips - Trips
     * @returns {number} Average delay in minutes
     */
    calculateAverageDelay(trips) {
        const activeTrips = trips.filter(t => !t.isCancelled && t.positionStatus !== 'completed');
        if (activeTrips.length === 0) return 0;
        
        const totalDelay = activeTrips.reduce((sum, trip) => {
            return sum + (trip.arrivalDelay || 0);
        }, 0);
        
        return Math.round(totalDelay / activeTrips.length / 60); // Convert to minutes
    }
    
    /**
     * Calculate maximum delay
     * @param {Array<TripState>} trips - Trips
     * @returns {number} Maximum delay in minutes
     */
    calculateMaxDelay(trips) {
        const activeTrips = trips.filter(t => !t.isCancelled && t.positionStatus !== 'completed');
        if (activeTrips.length === 0) return 0;
        
        const maxDelay = Math.max(...activeTrips.map(trip => trip.arrivalDelay || 0));
        return Math.round(maxDelay / 60); // Convert to minutes
    }
    
    /**
     * Calculate on-time percentage
     * @param {Array<TripState>} trips - Trips
     * @returns {number} On-time percentage
     */
    calculateOnTimePercentage(trips) {
        const activeTrips = trips.filter(t => !t.isCancelled && t.positionStatus !== 'completed');
        if (activeTrips.length === 0) return 100;
        
        const onTimeTrips = activeTrips.filter(trip => (trip.arrivalDelay || 0) <= 300); // 5 minutes tolerance
        return Math.round((onTimeTrips.length / activeTrips.length) * 100);
    }
}

/**
 * Trip State class
 */
class TripState {
    constructor(data = {}) {
        this.tripId = data.tripId;
        this.lineName = data.lineName;
        this.origin = data.origin;
        this.destination = data.destination;
        this.direction = data.direction;
        this.scheduledDeparture = data.scheduledDeparture;
        this.scheduledArrival = data.scheduledArrival;
        this.actualDeparture = data.actualDeparture;
        this.actualArrival = data.actualArrival;
        this.departureDelay = data.departureDelay || 0;
        this.arrivalDelay = data.arrivalDelay || 0;
        this.isCancelled = data.isCancelled || false;
        this.confidence = data.confidence || 1.0;
        this.lastUpdated = data.lastUpdated || new Date();
        
        // Formatted trip ID for better readability
        this.formattedTripId = formatTripId(this.tripId);
        this.shortTripId = getShortTripId(this.tripId);
        
        // Position information
        this.currentStationName = null;
        this.currentStationId = null;
        this.currentPlatform = null;
        this.positionStatus = 'unknown'; // not_started, at_station, en_route, departed, completed
        this.positionConfidence = 0.5;
        
        // Set when the trip first reaches positionStatus 'completed'
        this.completedAt = null;
        
        // Route information
        this.route = [];
        
        // When to fetch this trip again (null: never - it has arrived)
        this.nextRefreshAt = null;
    }
    
    /**
     * Get current delay in minutes
     * @returns {number} Delay in minutes
     */
    getCurrentDelayMinutes() {
        return Math.round((this.arrivalDelay || 0) / 60);
    }
    
    /**
     * Get delay progression
     * @returns {Array} Delay progression
     */
    getDelayProgression() {
        return this.route
            .filter(stop => stop.actualDeparture)
            .map(stop => ({
                station: stop.stationName,
                delay: Math.round((stop.departureDelay || 0) / 60)
            }));
    }
    
    /**
     * Check if significantly delayed
     * @param {number} thresholdMinutes - Threshold in minutes
     * @returns {boolean} Is significantly delayed
     */
    isSignificantlyDelayed(thresholdMinutes = 5) {
        return this.getCurrentDelayMinutes() > thresholdMinutes;
    }
    
    /**
     * Get route summary
     * @returns {Object} Route summary
     */
    getRouteSummary() {
        return {
            totalStops: this.route.length,
            completedStops: this.route.filter(stop => stop.isCompleted).length,
            remainingStops: this.route.filter(stop => !stop.isCompleted).length,
            currentStop: this.currentStationName,
            positionStatus: this.positionStatus
        };
    }
}

module.exports = {
    TripTracker,
    TripState,
    formatTripId,
    getShortTripId
};

