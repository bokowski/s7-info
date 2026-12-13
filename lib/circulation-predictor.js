/**
 * Circulation Predictor
 * 
 * This module provides continuous prediction updates within API quota limits,
 * combining real-time data with constraint-based modeling.
 *
 * EXPERIMENTAL / UNFINISHED: runs on every update cycle, but the board does
 * not use its output and it is only exposed via the experimental API
 * endpoints (see README, "Experimental modules"). Known gaps: predictions
 * are heuristic extrapolations, not a trained model; the API quota guard is
 * never fed (this module makes no API calls itself), so the
 * "constraint-based fallback" path is unreachable; it reads its own, empty
 * CirculationConstraints instance.
 */

const { CirculationConstraints } = require('./circulation-constraints');
const { ConfidenceScorer } = require('./confidence-scorer');
const { getAllStationNames, getStationId } = require('./station-data');

/**
 * Circulation Predictor class
 */
class CirculationPredictor {
    constructor(apiClient, options = {}) {
        this.client = apiClient;
        this.constraints = new CirculationConstraints();
        this.confidenceScorer = new ConfidenceScorer();
        
        this.options = {
            updateInterval: options.updateInterval || 30000, // 30 seconds
            predictionHorizon: options.predictionHorizon || 60 * 60 * 1000, // 1 hour
            apiQuotaLimit: options.apiQuotaLimit || 100, // requests per hour
            constraintWeight: options.constraintWeight || 0.7,
            historicalWeight: options.historicalWeight || 0.3,
            ...options
        };
        
        this.predictions = new Map(); // tripId -> prediction data
        this.apiUsage = {
            requests: 0,
            resetTime: Date.now() + (60 * 60 * 1000), // 1 hour
            lastRequest: null
        };
        
        this.isRunning = false;
        this.updateTimer = null;
    }
    
    /**
     * Start continuous prediction updates
     */
    start() {
        if (this.isRunning) {
            console.log('Circulation Predictor is already running');
            return;
        }
        
        console.log('Starting Circulation Predictor...');
        this.isRunning = true;
        
        // Initial prediction
        this.updatePredictions();
        
        // Schedule periodic updates
        this.updateTimer = setInterval(() => {
            this.updatePredictions();
        }, this.options.updateInterval);
        
        console.log(`Circulation Predictor started with ${this.options.updateInterval/1000}s update interval`);
    }
    
    /**
     * Stop continuous prediction updates
     */
    stop() {
        if (!this.isRunning) {
            console.log('Circulation Predictor is not running');
            return;
        }
        
        console.log('Stopping Circulation Predictor...');
        this.isRunning = false;
        
        if (this.updateTimer) {
            clearInterval(this.updateTimer);
            this.updateTimer = null;
        }
        
        console.log('Circulation Predictor stopped');
    }
    
    /**
     * Update predictions for all active trips
     * 
     * Prediction integration is now working - predictions are generated successfully
     * Fallback predictions are implemented when API is unavailable via updateConstraintBasedPredictions()
     */
    async updatePredictions() {
        // A cycle can take longer than the interval; never run two at once.
        if (this.isUpdating) return;
        this.isUpdating = true;
        
        try {
            // Check API quota
            if (!this.checkApiQuota()) {
                console.log('API quota exceeded, using constraint-based predictions only');
                this.updateConstraintBasedPredictions();
                return;
            }
            
            // Get active trips (this would come from the trip tracker)
            const activeTrips = this.getActiveTrips();
            
            if (activeTrips.length === 0) {
                return;
            }
            
            // Update predictions for each trip with rate limiting
            const batchSize = 3; // Process 3 trips at a time
            const delayBetweenBatches = 3000; // 3 seconds between batches
            
            for (let i = 0; i < activeTrips.length; i += batchSize) {
                const batch = activeTrips.slice(i, i + batchSize);
                
                // Process batch in parallel
                const promises = batch.map(async (trip) => {
                    try {
                        // Add delay between individual requests
                        await new Promise(resolve => setTimeout(resolve, 500));
                        return await this.updateTripPrediction(trip);
                    } catch (error) {
                        console.error(`Failed to update prediction for trip ${trip.tripId}:`, error.message);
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
            
            // Clean up old predictions
            this.cleanupOldPredictions();
            
        } catch (error) {
            console.error('Prediction update failed:', error);
        } finally {
            this.isUpdating = false;
        }
    }
    
    /**
     * Update prediction for a specific trip
     * @param {Object} trip - Trip data
     */
    async updateTripPrediction(trip) {
        try {
            const currentTime = new Date();
            
            // Get current position and timing
            const currentPosition = this.getCurrentPosition(trip);
            const currentTiming = this.getCurrentTiming(trip);
            
            // Generate predictions
            const predictions = this.generatePredictions(trip, currentPosition, currentTiming, currentTime);
            
            // Update confidence scores
            const confidence = this.confidenceScorer.calculateTripConfidence(trip, currentTime);
            
            // Store prediction
            this.predictions.set(trip.tripId, {
                tripId: trip.tripId,
                predictions,
                confidence,
                lastUpdated: currentTime,
                dataSource: 'hybrid' // combination of API and constraints
            });
            
            
        } catch (error) {
            console.error(`Failed to update prediction for trip ${trip.tripId}:`, error.message);
        }
    }
    
    /**
     * Generate predictions for a trip
     * @param {Object} trip - Trip data
     * @param {Object} currentPosition - Current position
     * @param {Object} currentTiming - Current timing
     * @param {Date} currentTime - Current time
     * @returns {Array} Predictions
     */
    generatePredictions(trip, currentPosition, currentTiming, currentTime) {
        const predictions = [];
        const horizon = this.options.predictionHorizon;
        const endTime = new Date(currentTime.getTime() + horizon);
        
        // Get route information
        const route = trip.route || [];
        const currentStationIndex = this.findCurrentStationIndex(route, currentPosition);
        
        if (currentStationIndex === -1) {
            console.warn(`Could not find current station ${currentPosition.stationName} in route`);
            return predictions;
        }
        
        // Predict future stations
        for (let i = currentStationIndex + 1; i < route.length; i++) {
            const station = route[i];
            const prediction = this.predictStationArrival(
                trip, station, currentPosition, currentTiming, currentTime
            );
            
            if (prediction.arrivalTime <= endTime) {
                predictions.push(prediction);
            } else {
                break; // Beyond prediction horizon
            }
        }
        
        return predictions;
    }
    
    /**
     * Predict arrival at a specific station
     * @param {Object} trip - Trip data
     * @param {Object} station - Station data
     * @param {Object} currentPosition - Current position
     * @param {Object} currentTiming - Current timing
     * @param {Date} currentTime - Current time
     * @returns {Object} Prediction
     */
    predictStationArrival(trip, station, currentPosition, currentTiming, currentTime) {
        // Base prediction on scheduled time
        let arrivalTime = new Date(station.scheduledArrival || station.scheduledDeparture);
        
        // Adjust for current delay
        const currentDelay = currentTiming.delay || 0;
        arrivalTime = new Date(arrivalTime.getTime() + currentDelay * 1000);
        
        // Apply constraint-based adjustments
        const constraintAdjustment = this.applyConstraints(trip, station, arrivalTime);
        arrivalTime = new Date(arrivalTime.getTime() + constraintAdjustment * 1000);
        
        // Calculate confidence
        const confidence = this.calculatePredictionConfidence(trip, station, arrivalTime, currentTime);
        
        return {
            stationId: station.stationId,
            stationName: station.stationName,
            platform: station.platform,
            predictedArrival: arrivalTime,
            predictedDeparture: new Date(arrivalTime.getTime() + (station.dwellTime || 60) * 1000),
            confidence,
            delay: Math.round((arrivalTime - new Date(station.scheduledArrival || station.scheduledDeparture)) / 1000),
            dataSource: 'prediction'
        };
    }
    
    /**
     * Apply constraint-based adjustments
     * @param {Object} trip - Trip data
     * @param {Object} station - Station data
     * @param {Date} arrivalTime - Arrival time
     * @returns {number} Adjustment in seconds
     */
    applyConstraints(trip, station, arrivalTime) {
        let adjustment = 0;
        
        // Check platform availability
        const platformCheck = this.constraints.canOccupyPlatform(
            station.stationId,
            station.platform,
            trip.tripId,
            arrivalTime,
            new Date(arrivalTime.getTime() + (station.dwellTime || 60) * 1000)
        );
        
        if (!platformCheck.allowed) {
            // Platform is occupied, delay arrival
            const conflict = platformCheck.conflict;
            if (conflict && conflict.until) {
                adjustment = Math.max(0, (conflict.until - arrivalTime) / 1000);
            }
        }
        
        // Check track section availability
        const currentStation = this.getCurrentStation(trip);
        if (currentStation) {
            const trackSection = this.constraints.findTrackSection(
                currentStation.stationId,
                station.stationId
            );
            
            if (trackSection) {
                const trackCheck = this.constraints.canUseTrackSection(
                    trackSection.id,
                    trip.tripId,
                    arrivalTime,
                    new Date(arrivalTime.getTime() + 300 * 1000) // 5 minutes to clear section
                );
                
                if (!trackCheck.allowed) {
                    const conflict = trackCheck.conflict;
                    if (conflict && conflict.until) {
                        adjustment = Math.max(adjustment, (conflict.until - arrivalTime) / 1000);
                    }
                }
            }
        }
        
        return adjustment;
    }
    
    /**
     * Calculate prediction confidence
     * @param {Object} trip - Trip data
     * @param {Object} station - Station data
     * @param {Date} arrivalTime - Arrival time
     * @param {Date} currentTime - Current time
     * @returns {number} Confidence score (0-1)
     */
    calculatePredictionConfidence(trip, station, arrivalTime, currentTime) {
        let confidence = 0.5; // Base confidence
        
        // Time-based confidence (closer predictions are more confident)
        const timeToArrival = arrivalTime - currentTime;
        const maxTime = this.options.predictionHorizon;
        const timeConfidence = Math.max(0.1, 1 - (timeToArrival / maxTime));
        
        // Delay-based confidence (less delay = more confidence)
        const currentDelay = trip.arrivalDelay || 0;
        const delayConfidence = Math.max(0.1, 1 - (currentDelay / 1800)); // 30 minutes max delay
        
        // Route-based confidence (known stations = more confidence)
        const routeConfidence = station.scheduledArrival ? 0.8 : 0.4;
        
        // Combine confidence factors
        confidence = (timeConfidence * 0.4) + (delayConfidence * 0.3) + (routeConfidence * 0.3);
        
        return Math.max(0, Math.min(1, confidence));
    }
    
    /**
     * Update constraint-based predictions (when API quota is exceeded)
     */
    updateConstraintBasedPredictions() {
        const currentTime = new Date();
        const activeTrips = this.getActiveTrips();
        
        for (const trip of activeTrips) {
            const currentPosition = this.getCurrentPosition(trip);
            const currentTiming = this.getCurrentTiming(trip);
            
            // Generate constraint-based predictions
            const predictions = this.generateConstraintBasedPredictions(trip, currentPosition, currentTiming, currentTime);
            
            // Store prediction with lower confidence
            this.predictions.set(trip.tripId, {
                tripId: trip.tripId,
                predictions,
                confidence: 0.6, // Lower confidence for constraint-only predictions
                lastUpdated: currentTime,
                dataSource: 'constraint'
            });
        }
    }
    
    /**
     * Generate constraint-based predictions
     * @param {Object} trip - Trip data
     * @param {Object} currentPosition - Current position
     * @param {Object} currentTiming - Current timing
     * @param {Date} currentTime - Current time
     * @returns {Array} Predictions
     */
    generateConstraintBasedPredictions(trip, currentPosition, currentTiming, currentTime) {
        // Simplified constraint-based predictions
        const predictions = [];
        const route = trip.route || [];
        const currentStationIndex = this.findCurrentStationIndex(route, currentPosition);
        
        if (currentStationIndex === -1) return predictions;
        
        // Predict next few stations based on typical travel times
        const typicalTravelTimes = this.getTypicalTravelTimes();
        
        for (let i = currentStationIndex + 1; i < Math.min(currentStationIndex + 5, route.length); i++) {
            const station = route[i];
            const travelTime = typicalTravelTimes[station.stationId] || 300; // 5 minutes default
            
            const arrivalTime = new Date(currentTime.getTime() + travelTime * 1000);
            
            predictions.push({
                stationId: station.stationId,
                stationName: station.stationName,
                platform: station.platform,
                predictedArrival: arrivalTime,
                predictedDeparture: new Date(arrivalTime.getTime() + 60 * 1000),
                confidence: 0.6,
                delay: 0,
                dataSource: 'constraint'
            });
        }
        
        return predictions;
    }
    
    /**
     * Get typical travel times between stations
     * @returns {Object} Travel times in seconds
     */
    getTypicalTravelTimes() {
        // This would be based on historical data
        return {
            '8000781': 300, // 5 minutes
            '8000782': 300,
            '8000783': 300,
            '8000784': 300,
            '8000785': 300,
            '8000786': 300,
            '8000787': 300
        };
    }
    
    /**
     * Check API quota
     * @returns {boolean} Can make API request
     */
    checkApiQuota() {
        const now = Date.now();
        
        // Reset quota if hour has passed
        if (now >= this.apiUsage.resetTime) {
            this.apiUsage.requests = 0;
            this.apiUsage.resetTime = now + (60 * 60 * 1000);
        }
        
        // Check if under quota limit
        if (this.apiUsage.requests >= this.options.apiQuotaLimit) {
            return false;
        }
        
        // Check minimum time between requests
        if (this.apiUsage.lastRequest) {
            const timeSinceLastRequest = now - this.apiUsage.lastRequest;
            if (timeSinceLastRequest < 1000) { // 1 second minimum
                return false;
            }
        }
        
        return true;
    }
    
    /**
     * Record API usage
     */
    recordApiUsage() {
        this.apiUsage.requests++;
        this.apiUsage.lastRequest = Date.now();
    }
    
    /**
     * Get current position from trip data
     * @param {Object} trip - Trip data
     * @returns {Object} Current position
     */
    getCurrentPosition(trip) {
        return {
            stationName: trip.currentStationName,
            stationId: trip.currentStationId,
            platform: trip.currentPlatform,
            positionStatus: trip.positionStatus,
            lastUpdated: trip.lastUpdated
        };
    }
    
    /**
     * Get current timing from trip data
     * @param {Object} trip - Trip data
     * @returns {Object} Current timing
     */
    getCurrentTiming(trip) {
        return {
            scheduledTime: trip.scheduledDeparture,
            actualTime: trip.actualDeparture,
            delay: trip.departureDelay || trip.arrivalDelay || 0,
            lastUpdated: trip.lastUpdated
        };
    }
    
    /**
     * Find current station index in route
     * @param {Array} route - Route data
     * @param {Object} currentPosition - Current position
     * @returns {number} Station index
     */
    findCurrentStationIndex(route, currentPosition) {
        return route.findIndex(station => 
            station.stationName === currentPosition.stationName ||
            station.stationId === currentPosition.stationId
        );
    }
    
    /**
     * Get current station from trip data
     * @param {Object} trip - Trip data
     * @returns {Object|null} Current station
     */
    getCurrentStation(trip) {
        const route = trip.route || [];
        const currentIndex = this.findCurrentStationIndex(route, this.getCurrentPosition(trip));
        
        if (currentIndex >= 0 && currentIndex < route.length) {
            return route[currentIndex];
        }
        
        return null;
    }
    
    /**
     * Get active trips from the trip tracker
     * @returns {Array} Active trips
     */
    getActiveTrips() {
        // Get active trips from the trip tracker if available
        if (this.tripTracker) {
            return this.tripTracker.getActiveTrips();
        }
        
        // Fallback: return empty array if no trip tracker is available
        return [];
    }
    
    /**
     * Set the trip tracker reference
     * @param {TripTracker} tripTracker - Trip tracker instance
     */
    setTripTracker(tripTracker) {
        this.tripTracker = tripTracker;
    }
    
    /**
     * Get predictions for a trip
     * @param {string} tripId - Trip ID
     * @returns {Object|null} Predictions
     */
    getPredictions(tripId) {
        return this.predictions.get(tripId) || null;
    }
    
    /**
     * Get all predictions
     * @returns {Array} All predictions
     */
    getAllPredictions() {
        return Array.from(this.predictions.values());
    }
    
    /**
     * Clean up old predictions
     */
    cleanupOldPredictions() {
        const currentTime = new Date();
        const maxAge = 2 * 60 * 60 * 1000; // 2 hours
        
        for (const [tripId, prediction] of this.predictions) {
            if (currentTime - prediction.lastUpdated > maxAge) {
                this.predictions.delete(tripId);
            }
        }
    }
    
    /**
     * Get prediction statistics
     * @returns {Object} Statistics
     */
    getStatistics() {
        const predictions = this.getAllPredictions();
        
        return {
            totalPredictions: predictions.length,
            averageConfidence: predictions.reduce((sum, p) => sum + p.confidence, 0) / predictions.length || 0,
            apiUsage: {
                requests: this.apiUsage.requests,
                limit: this.options.apiQuotaLimit,
                resetTime: this.apiUsage.resetTime
            },
            lastUpdate: predictions.length > 0 ? 
                Math.max(...predictions.map(p => p.lastUpdated)) : null
        };
    }
}

module.exports = {
    CirculationPredictor
};

