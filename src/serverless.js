'use strict';

/**
 * Entry point for serverless hosts (the Vercel live demo).
 *
 * A serverless function has no disk that survives between requests, so here
 * the app runs in browser-storage mode: each visitor's browser keeps their own
 * ledger and sends it with every request. The parser, the conversation engine
 * and the replies are exactly the ones `docker compose up` runs.
 */

const { createApp } = require('../server');

module.exports = createApp({ stateless: true });
