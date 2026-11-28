'use strict';

/**
 * Bol Khata server. Plain Node.js, no dependencies, so `docker compose up`
 * has nothing to download except the base image.
 *
 *   GET  /                 the app
 *   GET  /api/ledger       customers, balances, recent entries
 *   POST /api/utterance    { text, alternatives?, lang, pending? } -> spoken reply
 *   POST /api/undo         remove the last entry
 *   POST /api/reset        { confirm: true } -> empty the book
 *   GET  /healthz          liveness probe
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Ledger } = require('./src/store');
const { handleUtterance } = require('./src/engine');
const { reply, LANGS } = require('./src/replies');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SHOP_NAME = (process.env.SHOP_NAME || 'My Shop').slice(0, 60);
const DEFAULT_LANG = LANGS.includes(process.env.DEFAULT_LANG) ? process.env.DEFAULT_LANG : 'hi';
const SEED_DEMO_DATA = process.env.SEED_DEMO_DATA !== 'false';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 16 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

function createApp(ledger) {
  const sendJson = (res, status, body) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(payload);
  };

  const readJson = (req) => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(body && typeof body === 'object' ? body : {});
      } catch (_) {
        reject(Object.assign(new Error('Body must be valid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });

  const serveStatic = (req, res, pathname) => {
    const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    const filePath = path.normalize(path.join(PUBLIC_DIR, relative));
    if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
      return sendJson(res, 403, { ok: false, error: 'Forbidden' });
    }
    fs.readFile(filePath, (err, data) => {
      if (err) return sendJson(res, 404, { ok: false, error: 'Not found' });
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  };

  const ledgerPayload = () => ({ ok: true, shopName: SHOP_NAME, defaultLang: DEFAULT_LANG, ...ledger.snapshot() });

  return async function app(req, res) {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (_) {
      return sendJson(res, 400, { ok: false, error: 'Bad request' });
    }

    try {
      if (pathname === '/healthz') return sendJson(res, 200, { ok: true });

      if (pathname === '/api/ledger' && req.method === 'GET') return sendJson(res, 200, ledgerPayload());

      if (pathname === '/api/utterance' && req.method === 'POST') {
        const body = await readJson(req);
        const result = handleUtterance(body, ledger);
        return sendJson(res, 200, { ...result, ledger: ledger.snapshot() });
      }

      if (pathname === '/api/undo' && req.method === 'POST') {
        const body = await readJson(req);
        const lang = LANGS.includes(body.lang) ? body.lang : DEFAULT_LANG;
        const undone = ledger.undoLast();
        return sendJson(res, 200, {
          ok: true,
          action: undone ? 'undone' : 'nothing_to_undo',
          reply: undone ? reply(lang, 'undone', undone.entry) : reply(lang, 'nothingToUndo'),
          ledger: ledger.snapshot(),
        });
      }

      if (pathname === '/api/reset' && req.method === 'POST') {
        const body = await readJson(req);
        if (body.confirm !== true) return sendJson(res, 400, { ok: false, error: 'Send { "confirm": true } to empty the ledger.' });
        ledger.reset();
        return sendJson(res, 200, { ok: true, ledger: ledger.snapshot() });
      }

      if (pathname.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: 'Unknown API route' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      return serveStatic(req, res, pathname);
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) console.error('[server]', err);
      return sendJson(res, status, { ok: false, error: status === 500 ? 'Something went wrong' : err.message });
    }
  };
}

function start() {
  const ledger = new Ledger({ file: path.join(DATA_DIR, 'ledger.json'), seedDemo: SEED_DEMO_DATA });
  const server = http.createServer(createApp(ledger));
  server.listen(PORT, HOST, () => {
    console.log(`Bol Khata is running at http://localhost:${PORT}`);
    console.log(`Shop: ${SHOP_NAME} | default language: ${DEFAULT_LANG} | data: ${DATA_DIR}`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return server;
}

if (require.main === module) start();

module.exports = { createApp };
