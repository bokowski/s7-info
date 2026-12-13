/**
 * S7 stations from south to north (including stations north of Heimeranplatz)
 * This represents the complete S7 line from Wolfratshausen to Hauptbahnhof
 */
const S7_STATION_NAMES = [
    'Wolfratshausen',
    'Icking',
    'Ebenhausen-Schäftlarn',
    'Hohenschäftlarn',
    'Baierbrunn',
    'Buchenhain',
    'Höllriegelskreuth',
    'Pullach',
    'Großhesselohe Isartalbahnhof',
    'München-Solln',
    'München Siemenswerke',
    'München Mittersendling',
    'München Harras',
    'München Heimeranplatz',
    'München Donnersberger Brücke',
    'München Hauptbahnhof'
];

/**
 * Known station IDs for stations that might not resolve via API search
 * These are the 7-digit DB station numbers (IBNR) the app uses as station ids;
 * lib/api-client.js maps them to the data source's own stop ids
 */
const KNOWN_STATION_IDS = {
    'Wolfratshausen': '8006550',
    'Icking': '8003039',
    'Ebenhausen-Schäftlarn': '8001621',
    'Hohenschäftlarn': '8002955',
    'Baierbrunn': '8000781',
    'Buchenhain': '8001231',
    'Höllriegelskreuth': '8002899',
    'Pullach': '8004899',
    'Großhesselohe Isartalbahnhof': '8002422',
    'München-Solln': '8004161',
    'München Siemenswerke': '8004137',
    'München Mittersendling': '8004150',
    'München Harras': '8004130',
    'München Heimeranplatz': '8005419',
    'München Donnersberger Brücke': '8000262',
    'München Hauptbahnhof': '8000261'
};

/**
 * Key stations for monitoring (subset of all S7 stations)
 * These are strategically chosen for train tracking
 */
const KEY_MONITORING_STATIONS = [
    'Baierbrunn',
    'München Siemenswerke',
    'Wolfratshausen',
    'Höllriegelskreuth',
    'München Heimeranplatz',
    'Icking',
    'München-Solln',
    'Ebenhausen-Schäftlarn',
    'München Harras',
    'Hohenschäftlarn',
    'München Mittersendling',
    'Buchenhain',
    'Pullach',
    'München Donnersberger Brücke',
    'Großhesselohe Isartalbahnhof',
    'München Hauptbahnhof'];

/**
 * Station categories for different monitoring purposes
 */
const STATION_CATEGORIES = {
    // Southern terminus and key stations
    SOUTHERN_TERMINUS: ['Wolfratshausen'],
    
    // Rural stations with lower frequency
    RURAL_STATIONS: [
        'Icking',
        'Ebenhausen-Schäftlarn',
        'Hohenschäftlarn',
        'Baierbrunn',
        'Buchenhain'
    ],
    
    // Suburban stations with regular service
    SUBURBAN_STATIONS: [
        'Höllriegelskreuth',
        'Pullach',
        'Großhesselohe Isartalbahnhof',
        'München-Solln'
    ],
    
    // Urban stations with high frequency
    URBAN_STATIONS: [
        'München Siemenswerke',
        'München Mittersendling',
        'München Harras',
        'München Heimeranplatz',
        'München Donnersberger Brücke',
        'München Hauptbahnhof'
    ]
};

/**
 * Gets station ID by name, using known IDs if available
 * @param {string} stationName - Name of the station
 * @returns {string|null} Station ID or null if not found
 */
function getStationId(stationName) {
    return KNOWN_STATION_IDS[stationName] || null;
}

/**
 * Gets all station names
 * @returns {Array<string>} Array of station names
 */
function getAllStationNames() {
    return [...S7_STATION_NAMES];
}

/**
 * Gets key monitoring stations
 * @returns {Array<string>} Array of key station names
 */
function getKeyMonitoringStations() {
    return [...KEY_MONITORING_STATIONS];
}

/**
 * Gets stations by category
 * @param {string} category - Category name
 * @returns {Array<string>} Array of station names in category
 */
function getStationsByCategory(category) {
    return STATION_CATEGORIES[category] || [];
}

/**
 * Checks if a station is a key monitoring station
 * @param {string} stationName - Name of the station
 * @returns {boolean} True if it is a key monitoring station
 */
function isKeyMonitoringStation(stationName) {
    return KEY_MONITORING_STATIONS.includes(stationName);
}

/**
 * Gets station position in the S7 line (0-based index)
 * @param {string} stationName - Name of the station
 * @returns {number} Position index or -1 if not found
 */
function getStationPosition(stationName) {
    return S7_STATION_NAMES.indexOf(stationName);
}

/**
 * Gets stations between two stations (inclusive)
 * @param {string} fromStation - Starting station
 * @param {string} toStation - Ending station
 * @returns {Array<string>} Array of station names between the two stations
 */
function getStationsBetween(fromStation, toStation) {
    const fromIndex = getStationPosition(fromStation);
    const toIndex = getStationPosition(toStation);
    
    if (fromIndex === -1 || toIndex === -1) {
        return [];
    }
    
    const start = Math.min(fromIndex, toIndex);
    const end = Math.max(fromIndex, toIndex);
    
    return S7_STATION_NAMES.slice(start, end + 1);
}

module.exports = {
    S7_STATION_NAMES,
    KNOWN_STATION_IDS,
    KEY_MONITORING_STATIONS,
    STATION_CATEGORIES,
    getStationId,
    getAllStationNames,
    getKeyMonitoringStations,
    getStationsByCategory,
    isKeyMonitoringStation,
    getStationPosition,
    getStationsBetween
};
