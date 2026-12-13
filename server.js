const express = require('express');
const helmet = require('helmet');
const morgan = require('morgan');
const http = require('http');

const { EnhancedTCMEngine } = require('./lib/enhanced-tcm-engine');
const { CONTENT_SECURITY_POLICY } = require('./lib/security-headers');
const { getRequestStats } = require('./lib/api-client');

/**
 * HTTP server for the S7 board.
 *
 * All data is served from the engine's in-memory state, which the engine
 * refreshes from the data source every 30 seconds. In production nginx sits in
 * front: it serves public/ directly, rate-limits per client IP and adds the
 * security headers; this process only answers /api/* and /health.
 */
class S7Server {
  constructor({ engine } = {}) {
    this.app = express();
    this.server = http.createServer(this.app);
    this.engine = engine || new EnhancedTCMEngine();
    this.port = process.env.PORT || 3000;

    this.setupMiddleware();
    this.setupRoutes();
  }

  setupMiddleware() {
    // Behind nginx: trust X-Forwarded-For only when the direct peer is a
    // loopback or private (docker network) address, i.e. our own proxy.
    this.app.set('trust proxy', 'loopback, uniquelocal');
    this.app.disable('x-powered-by');

    this.app.use(helmet({
      hsts: false, // site is served over plain HTTP
      contentSecurityPolicy: {
        useDefaults: false,
        directives: CONTENT_SECURITY_POLICY
      }
    }));

    // Request log without client IPs (privacy); skip the health probes.
    this.app.use(morgan(':method :url :status :res[content-length] - :response-time ms', {
      skip: (req) => req.path === '/health'
    }));

    // Local development only - in production nginx serves public/ itself.
    this.app.use(express.static('public', { index: false }));
  }

  setupRoutes() {
    this.app.get('/', (req, res) => {
      res.sendFile('all-trains.html', { root: 'public' });
    });

    // Liveness of this process (used by the Docker healthcheck). Whether the
    // data source answers is reported separately in `dataSource`.
    this.app.get('/health', (req, res) => {
      res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        dataSource: this.engine.getDataSourceStatus(),
        // Requests sent to transitous per endpoint (usage-policy check)
        requests: getRequestStats()
      });
    });

    // API responses change every 30 seconds; never let browsers or proxies
    // serve a stale copy.
    this.app.use('/api', (req, res, next) => {
      res.set('Cache-Control', 'no-cache');
      next();
    });

    this.app.get('/api/stations', (req, res) => {
      res.json({ success: true, data: this.engine.getStations() });
    });

    this.app.get('/api/trains', (req, res) => {
      const trains = this.engine.getActiveTrains();
      res.json({
        success: true,
        data: trains,
        metadata: {
          totalTrains: trains.length,
          lastUpdate: new Date().toISOString(),
          // ok=false: the data source has not answered recently, so an
          // empty list means "unknown", not "no trains running".
          dataSource: this.engine.getDataSourceStatus()
        }
      });
    });

    this.app.get('/api/trains/:tripId', (req, res) => {
      const train = this.engine.getTrainDetails(req.params.tripId);
      if (!train) {
        return res.status(404).json({ success: false, error: 'Train not found' });
      }
      res.json({ success: true, data: train });
    });

    // --- Experimental endpoints -------------------------------------------
    // Prediction, train association and turnaround analysis are unfinished;
    // the board does not use them. See README.md ("Experimental modules").

    this.app.get('/api/predictions/:tripId', (req, res) => {
      res.json({ success: true, data: this.engine.getPredictions(req.params.tripId) });
    });

    this.app.get('/api/circulation', (req, res) => {
      res.json({ success: true, data: this.engine.getCirculationStatus() });
    });

    this.app.get('/api/associations', (req, res) => {
      res.json({ success: true, data: this.engine.getAllTrainAssociations() });
    });

    this.app.get('/api/associations/:tripId', (req, res) => {
      res.json({ success: true, data: this.engine.getTrainAssociation(req.params.tripId) });
    });

    this.app.get('/api/turnarounds/stats', (req, res) => {
      res.json({ success: true, data: this.engine.getTurnaroundStats() });
    });

    this.app.get('/api/turnarounds/history/:station', (req, res) => {
      res.json({ success: true, data: this.engine.getTurnaroundHistory(req.params.station) });
    });

    // 404 for anything else
    this.app.use((req, res) => {
      res.status(404).json({ success: false, error: 'Not found' });
    });

    // Error handler: log details, never send them to the client.
    // eslint-disable-next-line no-unused-vars
    this.app.use((err, req, res, next) => {
      console.error('Unhandled error:', err);
      res.status(500).json({ success: false, error: 'Internal server error' });
    });
  }

  async start() {
    await this.engine.initialize();
    await this.engine.start();

    await new Promise((resolve) => this.server.listen(this.port, resolve));
    console.log(`S7 server listening on port ${this.port}`);
  }

  async stop() {
    console.log('Shutting down server...');
    await new Promise((resolve) => this.server.close(() => resolve()));
    await this.engine.cleanup();
  }
}

module.exports = S7Server;

if (require.main === module) {
  const server = new S7Server();

  const shutdown = (signal) => {
    console.log(`${signal} received, shutting down`);
    server.stop()
      .catch((error) => console.error('Error during shutdown:', error))
      .finally(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    console.error('Unhandled promise rejection:', reason);
  });

  server.start().catch((error) => {
    console.error('Failed to start server:', error);
    process.exit(1);
  });
}
