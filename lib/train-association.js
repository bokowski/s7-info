/**
 * Train Association & Turnaround Detection
 * 
 * This module implements train association and turnaround detection for the S7 line.
 * Since the API doesn't provide explicit association data, we use heuristics based on:
 * - Trip ID patterns and timing
 * - Direction changes at terminals
 * - Platform and timing correlations
 *
 * EXPERIMENTAL / UNFINISHED: runs on every update cycle, but the board does
 * not use its output and it is only exposed via the experimental API
 * endpoints (see README, "Experimental modules"). Known gaps: turnaround
 * detection flags nearly every trip that starts or ends at a terminal;
 * previous/next-trip matching is not validated against real circulations.
 */

const { getAllStationNames } = require('./station-data');

/**
 * Train Association Manager
 * 
 * Tracks train associations and turnaround patterns for the S7 line.
 * Implements heuristic-based detection since the API doesn't provide explicit association data.
 */
class TrainAssociationManager {
    constructor() {
        this.associations = new Map(); // tripId -> association data
        this.turnaroundHistory = new Map(); // station -> turnaround events
        this.stationNames = getAllStationNames();
        
        // Terminal stations where trains turn around
        this.terminalStations = ['Wolfratshausen', 'München Hauptbahnhof'];
        
        // Association patterns we've observed
        this.associationPatterns = new Map();
    }
    
    /**
     * Analyze a trip for potential associations
     * @param {Object} trip - Trip data from the API
     * @param {Object} tripState - Our internal trip state
     * @returns {Object} Association analysis
     */
    analyzeTrip(trip, tripState) {
        const analysis = {
            tripId: tripState.tripId,
            shortTripId: tripState.shortTripId,
            direction: tripState.direction,
            origin: tripState.origin,
            destination: tripState.destination,
            scheduledDeparture: tripState.scheduledDeparture,
            platform: tripState.currentPlatform,
            associations: {
                previousTrip: null,
                nextTrip: null,
                turnaroundStation: null,
                turnaroundTime: null,
                isTurnaround: false
            },
            confidence: 0.0
        };
        
        // Check if this is a turnaround trip
        const turnaroundInfo = this.detectTurnaround(trip, tripState);
        if (turnaroundInfo) {
            analysis.associations.turnaroundStation = turnaroundInfo.station;
            analysis.associations.turnaroundTime = turnaroundInfo.time;
            analysis.associations.isTurnaround = true;
            analysis.confidence = turnaroundInfo.confidence;
        }
        
        // Look for previous/next trip associations
        const associations = this.findAssociations(trip, tripState);
        analysis.associations.previousTrip = associations.previous;
        analysis.associations.nextTrip = associations.next;
        analysis.confidence = Math.max(analysis.confidence, associations.confidence);
        
        // Store the analysis
        this.associations.set(tripState.tripId, analysis);
        
        return analysis;
    }
    
    /**
     * Detect if a trip represents a turnaround
     * @param {Object} trip - Trip data from API
     * @param {Object} tripState - Our internal trip state
     * @returns {Object|null} Turnaround information
     */
    detectTurnaround(trip, tripState) {
        // Check if origin and destination are terminal stations
        const isTerminalOrigin = this.terminalStations.includes(tripState.origin);
        const isTerminalDestination = this.terminalStations.includes(tripState.destination);
        
        if (!isTerminalOrigin && !isTerminalDestination) {
            return null; // Not a terminal-to-terminal trip
        }
        
        // Check if this is a short turnaround trip
        const tripDuration = tripState.scheduledArrival - tripState.scheduledDeparture;
        const shortTripThreshold = 60 * 60 * 1000; // 1 hour
        
        if (tripDuration < shortTripThreshold) {
            // This might be a turnaround trip
            const turnaroundStation = isTerminalOrigin ? tripState.origin : tripState.destination;
            
            return {
                station: turnaroundStation,
                time: tripState.scheduledDeparture,
                confidence: 0.8,
                type: 'short_turnaround'
            };
        }
        
        // Check for direction change patterns
        if (isTerminalOrigin && isTerminalDestination) {
            // Full line trip - check for turnaround patterns
            const directionChange = this.analyzeDirectionChange(trip, tripState);
            if (directionChange) {
                return {
                    station: directionChange.station,
                    time: directionChange.time,
                    confidence: directionChange.confidence,
                    type: 'direction_change'
                };
            }
        }
        
        return null;
    }
    
    /**
     * Analyze direction change patterns
     * @param {Object} trip - Trip data from API
     * @param {Object} tripState - Our internal trip state
     * @returns {Object|null} Direction change information
     */
    analyzeDirectionChange(trip, tripState) {
        // Look for patterns in the trip ID that might indicate direction changes
        const tripId = tripState.tripId;
        
        // Extract timing information from trip ID
        const timeMatch = tripId.match(/1T#(\d+)/);
        if (!timeMatch) return null;
        
        const tripTime = timeMatch[1];
        
        // Check if this matches a known turnaround pattern
        const turnaroundPattern = this.findTurnaroundPattern(tripTime, tripState.direction);
        if (turnaroundPattern) {
            return {
                station: turnaroundPattern.station,
                time: new Date(tripState.scheduledDeparture),
                confidence: turnaroundPattern.confidence,
                type: 'pattern_match'
            };
        }
        
        return null;
    }
    
    /**
     * Find turnaround patterns based on timing and direction
     * @param {string} tripTime - Time extracted from trip ID
     * @param {string} direction - Trip direction
     * @returns {Object|null} Turnaround pattern
     */
    findTurnaroundPattern(tripTime, direction) {
        // Convert trip time to minutes for pattern matching
        const timeMinutes = parseInt(tripTime.slice(-2)); // Last 2 digits
        
        // Look for patterns in our history
        for (const [station, events] of this.turnaroundHistory) {
            for (const event of events) {
                const eventTime = new Date(event.time);
                const eventMinutes = eventTime.getMinutes();
                
                // Check if times are close (within 30 minutes)
                const timeDiff = Math.abs(timeMinutes - eventMinutes);
                if (timeDiff <= 30) {
                    return {
                        station: station,
                        confidence: 0.7,
                        type: 'historical_pattern'
                    };
                }
            }
        }
        
        return null;
    }
    
    /**
     * Find associations with other trips
     * @param {Object} trip - Trip data from API
     * @param {Object} tripState - Our internal trip state
     * @returns {Object} Association information
     */
    findAssociations(trip, tripState) {
        const associations = {
            previous: null,
            next: null,
            confidence: 0.0
        };
        
        // Look for previous trip (train coming from opposite direction)
        const previousTrip = this.findPreviousTrip(tripState);
        if (previousTrip) {
            associations.previous = {
                tripId: previousTrip.tripId,
                shortTripId: previousTrip.shortTripId,
                direction: previousTrip.direction,
                arrivalTime: previousTrip.scheduledArrival,
                confidence: previousTrip.confidence
            };
            associations.confidence = Math.max(associations.confidence, previousTrip.confidence);
        }
        
        // Look for next trip (train continuing in same direction)
        const nextTrip = this.findNextTrip(tripState);
        if (nextTrip) {
            associations.next = {
                tripId: nextTrip.tripId,
                shortTripId: nextTrip.shortTripId,
                direction: nextTrip.direction,
                departureTime: nextTrip.scheduledDeparture,
                confidence: nextTrip.confidence
            };
            associations.confidence = Math.max(associations.confidence, nextTrip.confidence);
        }
        
        return associations;
    }
    
    /**
     * Find the previous trip (train that arrived before this one)
     * @param {Object} tripState - Current trip state
     * @returns {Object|null} Previous trip information
     */
    findPreviousTrip(tripState) {
        const currentTime = tripState.scheduledDeparture;
        const currentStation = tripState.origin;
        
        // Look for trips that arrived at this station before the current trip
        for (const [tripId, analysis] of this.associations) {
            if (analysis.associations.nextTrip && 
                analysis.associations.nextTrip.tripId === tripState.tripId) {
                // This trip is already linked as the next trip
                return {
                    tripId: analysis.tripId,
                    shortTripId: analysis.shortTripId,
                    direction: analysis.direction,
                    scheduledArrival: analysis.scheduledDeparture,
                    confidence: 0.8
                };
            }
        }
        
        // Look for trips with similar timing and opposite direction
        for (const [tripId, analysis] of this.associations) {
            if (analysis.destination === currentStation) {
                const timeDiff = Math.abs(currentTime - analysis.scheduledDeparture);
                const maxTimeDiff = 2 * 60 * 60 * 1000; // 2 hours
                
                if (timeDiff < maxTimeDiff) {
                    return {
                        tripId: analysis.tripId,
                        shortTripId: analysis.shortTripId,
                        direction: analysis.direction,
                        scheduledArrival: analysis.scheduledDeparture,
                        confidence: 0.6
                    };
                }
            }
        }
        
        return null;
    }
    
    /**
     * Find the next trip (train that departs after this one)
     * @param {Object} tripState - Current trip state
     * @returns {Object|null} Next trip information
     */
    findNextTrip(tripState) {
        const currentTime = tripState.scheduledArrival;
        const currentStation = tripState.destination;
        
        // Look for trips that depart from this station after the current trip
        for (const [tripId, analysis] of this.associations) {
            if (analysis.associations.previousTrip && 
                analysis.associations.previousTrip.tripId === tripState.tripId) {
                // This trip is already linked as the previous trip
                return {
                    tripId: analysis.tripId,
                    shortTripId: analysis.shortTripId,
                    direction: analysis.direction,
                    scheduledDeparture: analysis.scheduledDeparture,
                    confidence: 0.8
                };
            }
        }
        
        // Look for trips with similar timing and opposite direction
        for (const [tripId, analysis] of this.associations) {
            if (analysis.origin === currentStation) {
                const timeDiff = Math.abs(analysis.scheduledDeparture - currentTime);
                const maxTimeDiff = 2 * 60 * 60 * 1000; // 2 hours
                
                if (timeDiff < maxTimeDiff) {
                    return {
                        tripId: analysis.tripId,
                        shortTripId: analysis.shortTripId,
                        direction: analysis.direction,
                        scheduledDeparture: analysis.scheduledDeparture,
                        confidence: 0.6
                    };
                }
            }
        }
        
        return null;
    }
    
    /**
     * Record a turnaround event
     * @param {string} station - Station where turnaround occurred
     * @param {Date} time - Time of turnaround
     * @param {string} tripId - Trip ID
     */
    recordTurnaround(station, time, tripId) {
        if (!this.turnaroundHistory.has(station)) {
            this.turnaroundHistory.set(station, []);
        }
        
        // The engine re-analyses every trip on each update cycle; record each
        // trip's turnaround only once.
        if (this.turnaroundHistory.get(station).some(event => event.tripId === tripId)) {
            return;
        }
        
        this.turnaroundHistory.get(station).push({
            time: time,
            tripId: tripId,
            timestamp: new Date()
        });
        
        // Keep only recent events (last 24 hours)
        const cutoffTime = new Date(Date.now() - 24 * 60 * 60 * 1000);
        this.turnaroundHistory.set(station, 
            this.turnaroundHistory.get(station).filter(event => event.timestamp > cutoffTime)
        );
    }
    
    /**
     * Get association information for a trip
     * @param {string} tripId - Trip ID
     * @returns {Object|null} Association information
     */
    getAssociation(tripId) {
        return this.associations.get(tripId) || null;
    }
    
    /**
     * Get all associations
     * @returns {Object} All association data, keyed by tripId
     */
    getAllAssociations() {
        // A Map serialises to {} in JSON; return a plain object.
        return Object.fromEntries(this.associations);
    }
    
    /**
     * Get turnaround history for a station
     * @param {string} station - Station name
     * @returns {Array} Turnaround events
     */
    getTurnaroundHistory(station) {
        return this.turnaroundHistory.get(station) || [];
    }
    
    /**
     * Get turnaround statistics
     * @returns {Object} Turnaround statistics
     */
    getTurnaroundStats() {
        const stats = {
            totalTurnarounds: 0,
            byStation: {},
            averageTurnaroundTime: 0,
            recentTurnarounds: []
        };
        
        for (const [station, events] of this.turnaroundHistory) {
            stats.byStation[station] = events.length;
            stats.totalTurnarounds += events.length;
            
            // Add recent events
            const recentEvents = events.filter(event => 
                event.timestamp > new Date(Date.now() - 60 * 60 * 1000) // Last hour
            );
            stats.recentTurnarounds.push(...recentEvents.map(event => ({
                station: station,
                time: event.time,
                tripId: event.tripId
            })));
        }
        
        return stats;
    }
    
    /**
     * Clean up old association data
     */
    cleanup() {
        const cutoffTime = new Date(Date.now() - 24 * 60 * 60 * 1000); // 24 hours
        
        for (const [tripId, analysis] of this.associations) {
            if (analysis.scheduledDeparture < cutoffTime) {
                this.associations.delete(tripId);
            }
        }
    }
}

module.exports = {
    TrainAssociationManager
};
