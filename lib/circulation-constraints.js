/**
 * Circulation Constraints Model
 * 
 * This module defines the physical constraints and rules for the S7 line
 * that must be respected in the circulation model.
 *
 * EXPERIMENTAL / UNFINISHED: runs on every update cycle, but the board does
 * not use its output and it is only exposed via the experimental API
 * endpoints (see README, "Experimental modules"). Known gaps: the engine,
 * trip tracker and predictor each use a separate instance, so reservations
 * made by the engine are not seen by the predictor; platform keys may not
 * match the platform names the data source uses.
 */

/**
 * Station constraint definitions
 * 
 * All stations on the S7 line are now included with correct IDs from station-data.js
 * Dwell times are set appropriately for non-terminal stations (60s) and terminals (120s+)
 * Turnaround times are based on typical S-Bahn operations (5min for Wolfratshausen, 10min for München Hbf)
 * Track sections now include all 15 sections covering the complete S7 line from Wolfratshausen to München Hbf
 */
const STATION_CONSTRAINTS = {
    // Platform capacity constraints
    platforms: {
        '8006550': { // Wolfratshausen
            '1': { capacity: 1, type: 'terminal' },
            '2': { capacity: 1, type: 'terminal' }
        },
        '8003039': { // Icking
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8001621': { // Ebenhausen-Schäftlarn
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8002955': { // Hohenschäftlarn
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8000781': { // Baierbrunn
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8001231': { // Buchenhain
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8002899': { // Höllriegelskreuth
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8004899': { // Pullach
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8002422': { // Großhesselohe Isartalbahnhof
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8004161': { // München-Solln
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8004137': { // München Siemenswerke
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8004150': { // München Mittersendling
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8004130': { // München Harras
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8005419': { // München Heimeranplatz
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8000262': { // München Donnersberger Brücke
            '1': { capacity: 1, type: 'single' },
            '2': { capacity: 1, type: 'single' }
        },
        '8000261': { // München Hauptbahnhof
            '27': { capacity: 1, type: 'terminal' },
            '28': { capacity: 1, type: 'terminal' },
            '29': { capacity: 1, type: 'terminal' },
            '30': { capacity: 1, type: 'terminal' },
            '31': { capacity: 1, type: 'terminal' },
            '32': { capacity: 1, type: 'terminal' },
            '33': { capacity: 1, type: 'terminal' },
            '34': { capacity: 1, type: 'terminal' },
            '35': { capacity: 1, type: 'terminal' },
            '36': { capacity: 1, type: 'terminal' }
        }
    },
    
    // Minimum dwell times (seconds)
    dwellTimes: {
        '8006550': 120, // Wolfratshausen (terminal)
        '8003039': 60,  // Icking
        '8001621': 60,  // Ebenhausen-Schäftlarn
        '8002955': 60,  // Hohenschäftlarn
        '8000781': 60,  // Baierbrunn
        '8001231': 60,  // Buchenhain
        '8002899': 60,  // Höllriegelskreuth
        '8004899': 60,  // Pullach
        '8002422': 60,  // Großhesselohe Isartalbahnhof
        '8004161': 60,  // München-Solln
        '8004137': 60,  // München Siemenswerke
        '8004150': 60,  // München Mittersendling
        '8004130': 45,  // München Harras
        '8005419': 120, // München Heimeranplatz (terminal)
        '8000262': 60,  // München Donnersberger Brücke
        '8000261': 180  // München Hauptbahnhof (major terminal)
    },
    
    // Turnaround times at terminals (seconds)
    turnaroundTimes: {
        '8006550': 300, // Wolfratshausen: 5 minutes
        '8000261': 600  // München Hauptbahnhof: 10 minutes
    },
    
    // Track sections (for passing rules)
    trackSections: [
        {
            id: 'section_1',
            stations: ['8006550', '8003039'], // Wolfratshausen to Icking
            type: 'single_track',
            passingPoints: ['8003039'] // Can pass at Icking
        },
        {
            id: 'section_2', 
            stations: ['8003039', '8001621'], // Icking to Ebenhausen-Schäftlarn
            type: 'single_track',
            passingPoints: ['8001621']
        },
        {
            id: 'section_3',
            stations: ['8001621', '8002955'], // Ebenhausen-Schäftlarn to Hohenschäftlarn
            type: 'single_track',
            passingPoints: ['8002955']
        },
        {
            id: 'section_4',
            stations: ['8002955', '8000781'], // Hohenschäftlarn to Baierbrunn
            type: 'single_track',
            passingPoints: ['8000781']
        },
        {
            id: 'section_5',
            stations: ['8000781', '8001231'], // Baierbrunn to Buchenhain
            type: 'single_track',
            passingPoints: ['8001231']
        },
        {
            id: 'section_6',
            stations: ['8001231', '8002899'], // Buchenhain to Höllriegelskreuth
            type: 'single_track',
            passingPoints: ['8002899']
        },
        {
            id: 'section_7',
            stations: ['8002899', '8004899'], // Höllriegelskreuth to Pullach
            type: 'single_track',
            passingPoints: ['8004899']
        },
        {
            id: 'section_8',
            stations: ['8004899', '8002422'], // Pullach to Großhesselohe Isartalbahnhof
            type: 'single_track',
            passingPoints: ['8002422']
        },
        {
            id: 'section_9',
            stations: ['8002422', '8004161'], // Großhesselohe Isartalbahnhof to München-Solln
            type: 'double_track',
            passingPoints: []
        },
        {
            id: 'section_10',
            stations: ['8004161', '8004137'], // München-Solln to München Siemenswerke
            type: 'double_track',
            passingPoints: []
        },
        {
            id: 'section_11',
            stations: ['8004137', '8004150'], // München Siemenswerke to München Mittersendling
            type: 'double_track',
            passingPoints: []
        },
        {
            id: 'section_12',
            stations: ['8004150', '8004130'], // München Mittersendling to München Harras
            type: 'double_track',
            passingPoints: []
        },
        {
            id: 'section_13',
            stations: ['8004130', '8005419'], // München Harras to München Heimeranplatz
            type: 'double_track',
            passingPoints: []
        },
        {
            id: 'section_14',
            stations: ['8005419', '8000262'], // München Heimeranplatz to München Donnersberger Brücke
            type: 'double_track',
            passingPoints: []
        },
        {
            id: 'section_15',
            stations: ['8000262', '8000261'], // München Donnersberger Brücke to München Hauptbahnhof
            type: 'double_track',
            passingPoints: []
        }
    ]
};

/**
 * Circulation Constraints Engine
 */
class CirculationConstraints {
    constructor() {
        this.constraints = STATION_CONSTRAINTS;
        this.activeTrains = new Map(); // trainsetId -> train state
        this.platformOccupancy = new Map(); // stationId -> platform -> { trainsetId, until }
        this.trackOccupancy = new Map(); // sectionId -> { trainsetId, from, to, until }
    }
    
    /**
     * Check if a train can occupy a platform at a given time
     * @param {string} stationId - Station ID
     * @param {string} platform - Platform number
     * @param {string} trainsetId - Trainset ID
     * @param {Date} arrivalTime - Arrival time
     * @param {Date} departureTime - Departure time
     * @returns {Object} { allowed: boolean, conflict: Object|null }
     */
    canOccupyPlatform(stationId, platform, trainsetId, arrivalTime, departureTime) {
        const stationPlatforms = this.constraints.platforms[stationId];
        if (!stationPlatforms || !stationPlatforms[platform]) {
            return { allowed: false, conflict: { reason: 'Platform not found' } };
        }
        
        const platformInfo = stationPlatforms[platform];
        const currentOccupancy = this.platformOccupancy.get(stationId) || {};
        const platformOccupancy = currentOccupancy[platform];
        
        if (platformOccupancy && platformOccupancy.until > arrivalTime) {
            return { 
                allowed: false, 
                conflict: { 
                    reason: 'Platform occupied',
                    occupiedBy: platformOccupancy.trainsetId,
                    until: platformOccupancy.until
                }
            };
        }
        
        return { allowed: true, conflict: null };
    }
    
    /**
     * Check if a train can use a track section
     * @param {string} sectionId - Track section ID
     * @param {string} trainsetId - Trainset ID
     * @param {Date} entryTime - Entry time
     * @param {Date} exitTime - Exit time
     * @returns {Object} { allowed: boolean, conflict: Object|null }
     */
    canUseTrackSection(sectionId, trainsetId, entryTime, exitTime) {
        const section = this.constraints.trackSections.find(s => s.id === sectionId);
        if (!section) {
            return { allowed: false, conflict: { reason: 'Section not found' } };
        }
        
        // Double track sections allow simultaneous use
        if (section.type === 'double_track') {
            return { allowed: true, conflict: null };
        }
        
        // Single track sections need conflict checking
        const currentOccupancy = this.trackOccupancy.get(sectionId) || [];
        
        for (const occupancy of currentOccupancy) {
            if (occupancy.trainsetId !== trainsetId && 
                occupancy.until > entryTime && 
                occupancy.from < exitTime) {
                return {
                    allowed: false,
                    conflict: {
                        reason: 'Track section occupied',
                        occupiedBy: occupancy.trainsetId,
                        from: occupancy.from,
                        until: occupancy.until
                    }
                };
            }
        }
        
        return { allowed: true, conflict: null };
    }
    
    /**
     * Reserve a platform for a train
     * @param {string} stationId - Station ID
     * @param {string} platform - Platform number
     * @param {string} trainsetId - Trainset ID
     * @param {Date} arrivalTime - Arrival time
     * @param {Date} departureTime - Departure time
     */
    reservePlatform(stationId, platform, trainsetId, arrivalTime, departureTime) {
        if (!this.platformOccupancy.has(stationId)) {
            this.platformOccupancy.set(stationId, {});
        }
        
        const stationOccupancy = this.platformOccupancy.get(stationId);
        stationOccupancy[platform] = {
            trainsetId,
            from: arrivalTime,
            until: departureTime
        };
    }
    
    /**
     * Reserve a track section for a train
     * @param {string} sectionId - Track section ID
     * @param {string} trainsetId - Trainset ID
     * @param {Date} entryTime - Entry time
     * @param {Date} exitTime - Exit time
     */
    reserveTrackSection(sectionId, trainsetId, entryTime, exitTime) {
        if (!this.trackOccupancy.has(sectionId)) {
            this.trackOccupancy.set(sectionId, []);
        }
        
        const sectionOccupancy = this.trackOccupancy.get(sectionId);
        sectionOccupancy.push({
            trainsetId,
            from: entryTime,
            until: exitTime
        });
    }
    
    /**
     * Get minimum dwell time for a station
     * @param {string} stationId - Station ID
     * @returns {number} Minimum dwell time in seconds
     */
    getMinimumDwellTime(stationId) {
        return this.constraints.dwellTimes[stationId] || 60;
    }
    
    /**
     * Get turnaround time for a terminal station
     * @param {string} stationId - Station ID
     * @returns {number} Turnaround time in seconds
     */
    getTurnaroundTime(stationId) {
        return this.constraints.turnaroundTimes[stationId] || 300;
    }
    
    /**
     * Find track section between two stations
     * @param {string} fromStationId - From station ID
     * @param {string} toStationId - To station ID
     * @returns {Object|null} Track section
     */
    findTrackSection(fromStationId, toStationId) {
        return this.constraints.trackSections.find(section => 
            section.stations.includes(fromStationId) && 
            section.stations.includes(toStationId)
        );
    }
    
    /**
     * Check if a station is a terminal
     * @param {string} stationId - Station ID
     * @returns {boolean} Is terminal
     */
    isTerminal(stationId) {
        return stationId in this.constraints.turnaroundTimes;
    }
    
    /**
     * Get all constraints for a station
     * @param {string} stationId - Station ID
     * @returns {Object} Station constraints
     */
    getStationConstraints(stationId) {
        return {
            platforms: this.constraints.platforms[stationId] || {},
            dwellTime: this.getMinimumDwellTime(stationId),
            turnaroundTime: this.getTurnaroundTime(stationId),
            isTerminal: this.isTerminal(stationId)
        };
    }
    
    /**
     * Clean up expired reservations
     * @param {Date} currentTime - Current time
     */
    cleanupExpiredReservations(currentTime) {
        // Clean up platform occupancy
        for (const [stationId, platforms] of this.platformOccupancy) {
            for (const [platform, occupancy] of Object.entries(platforms)) {
                if (occupancy.until < currentTime) {
                    delete platforms[platform];
                }
            }
        }
        
        // Clean up track occupancy
        for (const [sectionId, occupancies] of this.trackOccupancy) {
            const validOccupancies = occupancies.filter(occ => occ.until >= currentTime);
            this.trackOccupancy.set(sectionId, validOccupancies);
        }
    }
    
    /**
     * Get current occupancy status
     * @returns {Object} Current occupancy status
     */
    getOccupancyStatus() {
        return {
            platforms: Object.fromEntries(this.platformOccupancy),
            tracks: Object.fromEntries(this.trackOccupancy)
        };
    }
}

module.exports = {
    CirculationConstraints,
    STATION_CONSTRAINTS
};

