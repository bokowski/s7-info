/**
 * Confidence Scorer
 * 
 * This module provides confidence scoring for position and timing data
 * based on data quality, recency, and consistency.
 */

/**
 * Confidence Scorer class
 */
class ConfidenceScorer {
    constructor() {
        this.config = {
            // Time-based confidence decay
            maxAge: {
                api: 5 * 60 * 1000,      // 5 minutes for API data
                prediction: 2 * 60 * 1000, // 2 minutes for predictions
                constraint: 10 * 60 * 1000  // 10 minutes for constraint-based
            },
            
            // Base confidence levels
            baseConfidence: {
                api: 0.95,        // High confidence for API data
                prediction: 0.7,   // Medium confidence for predictions
                constraint: 0.8,   // Good confidence for constraint-based
                historical: 0.6    // Lower confidence for historical patterns
            },
            
            // Confidence factors
            factors: {
                dataRecency: 0.3,      // 30% weight for data recency
                dataConsistency: 0.25,  // 25% weight for consistency
                constraintCompliance: 0.2, // 20% weight for constraint compliance
                historicalAccuracy: 0.15, // 15% weight for historical accuracy
                dataCompleteness: 0.1    // 10% weight for data completeness
            }
        };
    }
    
    /**
     * Calculate confidence score for position data
     * @param {Object} positionData - Position data
     * @param {Date} currentTime - Current time
     * @returns {number} Confidence score (0-1)
     */
    calculatePositionConfidence(positionData, currentTime) {
        const scores = {
            recency: this.calculateRecencyScore(positionData.lastUpdated, currentTime, 'api'),
            consistency: this.calculateConsistencyScore(positionData),
            completeness: this.calculateCompletenessScore(positionData),
            constraint: this.calculateConstraintScore(positionData)
        };
        
        // Weighted average
        const confidence = 
            scores.recency * this.config.factors.dataRecency +
            scores.consistency * this.config.factors.dataConsistency +
            scores.completeness * this.config.factors.dataCompleteness +
            scores.constraint * this.config.factors.constraintCompliance;
        
        return Math.max(0, Math.min(1, confidence));
    }
    
    /**
     * Calculate confidence score for timing data
     * @param {Object} timingData - Timing data
     * @param {Date} currentTime - Current time
     * @returns {number} Confidence score (0-1)
     */
    calculateTimingConfidence(timingData, currentTime) {
        const scores = {
            recency: this.calculateRecencyScore(timingData.lastUpdated, currentTime, 'api'),
            consistency: this.calculateTimingConsistencyScore(timingData),
            completeness: this.calculateTimingCompletenessScore(timingData),
            accuracy: this.calculateTimingAccuracyScore(timingData)
        };
        
        // Weighted average
        const confidence = 
            scores.recency * this.config.factors.dataRecency +
            scores.consistency * this.config.factors.dataConsistency +
            scores.completeness * this.config.factors.dataCompleteness +
            scores.accuracy * this.config.factors.historicalAccuracy;
        
        return Math.max(0, Math.min(1, confidence));
    }
    
    /**
     * Calculate recency score
     * @param {Date} lastUpdated - Last update time
     * @param {Date} currentTime - Current time
     * @param {string} dataType - Type of data (api, prediction, constraint)
     * @returns {number} Recency score (0-1)
     */
    calculateRecencyScore(lastUpdated, currentTime, dataType) {
        if (!lastUpdated) return 0;
        
        const age = currentTime - lastUpdated;
        const maxAge = this.config.maxAge[dataType] || this.config.maxAge.api;
        
        if (age <= 0) return 1.0;
        if (age >= maxAge) return 0.1;
        
        // Exponential decay
        const decayRate = 0.5;
        return Math.exp(-decayRate * (age / maxAge));
    }
    
    /**
     * Calculate consistency score
     * @param {Object} positionData - Position data
     * @returns {number} Consistency score (0-1)
     */
    calculateConsistencyScore(positionData) {
        if (!positionData.history || positionData.history.length < 2) {
            return 0.5; // Neutral score for insufficient data
        }
        
        const history = positionData.history;
        let consistencyScore = 1.0;
        
        // Check for position jumps (unrealistic movements)
        for (let i = 1; i < history.length; i++) {
            const prev = history[i - 1];
            const curr = history[i];
            
            if (prev.stationName && curr.stationName) {
                const timeDiff = curr.timestamp - prev.timestamp;
                const stationDiff = Math.abs(
                    this.getStationPosition(curr.stationName) - 
                    this.getStationPosition(prev.stationName)
                );
                
                // Check if movement is realistic (not too fast, not backwards)
                if (timeDiff > 0) {
                    const maxSpeed = 2; // stations per minute
                    const expectedMaxStations = (timeDiff / 60000) * maxSpeed;
                    
                    if (stationDiff > expectedMaxStations) {
                        consistencyScore -= 0.2; // Penalty for unrealistic movement
                    }
                }
            }
        }
        
        return Math.max(0, consistencyScore);
    }
    
    /**
     * Calculate completeness score
     * @param {Object} positionData - Position data
     * @returns {number} Completeness score (0-1)
     */
    calculateCompletenessScore(positionData) {
        let score = 0;
        let maxScore = 0;
        
        // Check for required fields
        const requiredFields = ['currentStationName', 'positionStatus', 'lastUpdated'];
        maxScore += requiredFields.length;
        
        for (const field of requiredFields) {
            if (positionData[field] !== null && positionData[field] !== undefined) {
                score += 1;
            }
        }
        
        // Check for optional but valuable fields
        const optionalFields = ['currentPlatform', 'currentStationId', 'confidence'];
        maxScore += optionalFields.length * 0.5;
        
        for (const field of optionalFields) {
            if (positionData[field] !== null && positionData[field] !== undefined) {
                score += 0.5;
            }
        }
        
        return maxScore > 0 ? score / maxScore : 0;
    }
    
    /**
     * Calculate constraint compliance score
     * @param {Object} positionData - Position data
     * @returns {number} Constraint score (0-1)
     */
    calculateConstraintScore(positionData) {
        // This would integrate with the constraint system
        // For now, return a base score
        return 0.8;
    }
    
    /**
     * Calculate timing consistency score
     * @param {Object} timingData - Timing data
     * @returns {number} Consistency score (0-1)
     */
    calculateTimingConsistencyScore(timingData) {
        if (!timingData.scheduledTime || !timingData.actualTime) {
            return 0.5;
        }
        
        const scheduled = new Date(timingData.scheduledTime);
        const actual = new Date(timingData.actualTime);
        const delay = Math.abs(actual - scheduled) / 1000; // seconds
        
        // Score based on delay reasonableness
        if (delay <= 300) return 1.0;      // 5 minutes or less
        if (delay <= 900) return 0.8;      // 15 minutes or less
        if (delay <= 1800) return 0.6;     // 30 minutes or less
        return 0.4;                        // More than 30 minutes
    }
    
    /**
     * Calculate timing completeness score
     * @param {Object} timingData - Timing data
     * @returns {number} Completeness score (0-1)
     */
    calculateTimingCompletenessScore(timingData) {
        let score = 0;
        let maxScore = 0;
        
        // Required fields
        const requiredFields = ['scheduledTime', 'actualTime'];
        maxScore += requiredFields.length;
        
        for (const field of requiredFields) {
            if (timingData[field] !== null && timingData[field] !== undefined) {
                score += 1;
            }
        }
        
        // Optional fields
        const optionalFields = ['delay', 'platform', 'confidence'];
        maxScore += optionalFields.length * 0.3;
        
        for (const field of optionalFields) {
            if (timingData[field] !== null && timingData[field] !== undefined) {
                score += 0.3;
            }
        }
        
        return maxScore > 0 ? score / maxScore : 0;
    }
    
    /**
     * Calculate timing accuracy score
     * @param {Object} timingData - Timing data
     * @returns {number} Accuracy score (0-1)
     */
    calculateTimingAccuracyScore(timingData) {
        // This would compare against historical accuracy patterns
        // For now, return a base score
        return 0.7;
    }
    
    /**
     * Get station position for consistency checking
     * @param {string} stationName - Station name
     * @returns {number} Station position
     */
    getStationPosition(stationName) {
        // This would integrate with station data
        // For now, return a simple hash
        return stationName.split('').reduce((hash, char) => {
            return hash + char.charCodeAt(0);
        }, 0) % 100;
    }
    
    /**
     * Calculate overall confidence for a trip
     * @param {Object} tripData - Trip data
     * @param {Date} currentTime - Current time
     * @returns {number} Overall confidence (0-1)
     */
    calculateTripConfidence(tripData, currentTime) {
        const positionConfidence = this.calculatePositionConfidence(tripData, currentTime);
        const timingConfidence = this.calculateTimingConfidence(tripData, currentTime);
        
        // Weight position and timing confidence
        const overallConfidence = (positionConfidence * 0.6) + (timingConfidence * 0.4);
        
        return Math.max(0, Math.min(1, overallConfidence));
    }
    
    /**
     * Get confidence level description
     * @param {number} confidence - Confidence score (0-1)
     * @returns {string} Confidence level
     */
    getConfidenceLevel(confidence) {
        if (confidence >= 0.9) return 'very_high';
        if (confidence >= 0.8) return 'high';
        if (confidence >= 0.6) return 'medium';
        if (confidence >= 0.4) return 'low';
        return 'very_low';
    }
    
    /**
     * Get confidence color for UI
     * @param {number} confidence - Confidence score (0-1)
     * @returns {string} Color code
     */
    getConfidenceColor(confidence) {
        if (confidence >= 0.8) return '#4CAF50'; // Green
        if (confidence >= 0.6) return '#FF9800'; // Orange
        if (confidence >= 0.4) return '#FF5722'; // Red
        return '#9E9E9E'; // Gray
    }
    
    /**
     * Update confidence scores for multiple trips
     * @param {Array} trips - Array of trip data
     * @param {Date} currentTime - Current time
     * @returns {Array} Trips with updated confidence scores
     */
    updateConfidenceScores(trips, currentTime) {
        return trips.map(trip => {
            const confidence = this.calculateTripConfidence(trip, currentTime);
            return {
                ...trip,
                confidence,
                confidenceLevel: this.getConfidenceLevel(confidence),
                confidenceColor: this.getConfidenceColor(confidence)
            };
        });
    }
}

module.exports = {
    ConfidenceScorer
};

