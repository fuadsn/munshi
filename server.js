'use strict';

/**
 * Munshi server. Plain Node.js, no dependencies, so `docker compose up`
 * has nothing to download except the base image.
 *
 *   GET  /                 the app
 *   GET  /api/ledger       customers, balances, recent entries
 *   POST /api/utterance    { text, alternatives?, lang, pending? } -> spoken reply
 *   POST /api/voice        { audio (base64), mime, lang, pending? } -> same, after
 *                          server-side speech recognition (needs SARVAM_API_KEY)
 *                          { warm: true } only wakes the function up;
 *                          { dryRun: true } listens without writing anything
 *   POST /api/undo         remove the last entry
 *   POST /api/reset        { confirm: true } -> empty the book
 *   GET / POST /api/backup full book / confirmed replacement (disk mode)
 *   GET  /healthz          liveness probe
 *
 * Two storage modes share every line of the voice logic:
 *   - server (Docker): one ledger in a JSON file on a volume.
 *   - browser (serverless hosts such as Vercel, which have no disk): each
 *     visitor's browser keeps their own ledger and sends it as `state` with
 *     every request; the reply carries the updated `state` back.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Ledger } = require('./src/store');
const backup = require('./src/backup');
const { handleUtterance } = require('./src/engine');
const { parseUtterance } = require('./src/parser');
const { reply, LANGS } = require('./src/replies');
const speech = require('./src/speech');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SHOP_NAME = (process.env.SHOP_NAME || 'My Shop').slice(0, 60);
const DEFAULT_LANG = LANGS.includes(process.env.DEFAULT_LANG) ? process.env.DEFAULT_LANG : 'hi';
const SEED_DEMO_DATA = process.env.SEED_DEMO_DATA !== 'false';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 4 * 1024 * 1024;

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

/**
 * If the text is a customer's name and nothing else, that customer's name;
 * otherwise null.
 */
function onlyACustomer(text, ledger) {
  if (!text) return null;
  const said = parseUtterance(text);
  if (!said.name || said.intent || said.amount || said.yes || said.no) return null;
  const account = ledger.resolve(said.name);
  return account ? account.name : null;
}

/**
 * @param {Ledger|{ledger?: Ledger, stateless?: boolean, seedDemo?: boolean}} options
 */
function createApp(options) {
  const opts = options instanceof Ledger ? { ledger: options } : (options || {});
  const stateless = Boolean(opts.stateless);
  const seedDemo = opts.seedDemo !== undefined ? Boolean(opts.seedDemo) : SEED_DEMO_DATA;

  // The ledger a request works on: the shared one, or the visitor's own.
  const ledgerFor = (body) => (stateless ? Ledger.fromData(body && body.state, { seedDemo }) : opts.ledger);
  const withStorage = (ledger, payload) => (stateless
    ? { ...payload, storage: 'browser', state: ledger.toData() }
    : { ...payload, storage: 'server' });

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
    const badJson = () => Object.assign(new Error('Body must be valid JSON'), { status: 400 });
    // Serverless hosts hand over a body they have already read and parsed.
    let given;
    try { given = req.body; } catch (_) { return reject(badJson()); }
    if (given !== undefined && given !== null) {
      if (Buffer.isBuffer(given)) given = given.toString('utf8');
      if (typeof given === 'string') {
        try { given = given ? JSON.parse(given) : {}; } catch (_) { return reject(badJson()); }
      }
      return resolve(given && typeof given === 'object' ? given : {});
    }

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
        reject(badJson());
      }
    });
    req.on('error', reject);
  });

  const serveStatic = (req, res, pathname) => {
    let relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    if (!path.extname(relative)) relative += '.html'; // /demo -> demo.html, as Vercel's cleanUrls does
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

  const ledgerPayload = (ledger) => withStorage(ledger, {
    ok: true,
    shopName: SHOP_NAME,
    defaultLang: DEFAULT_LANG,
    // Tells the page whether to record for the server or use the browser's own speech engine.
    speech: { server: speech.isConfigured() },
    ...ledger.snapshot(),
  });

  return async function app(req, res) {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (_) {
      return sendJson(res, 400, { ok: false, error: 'Bad request' });
    }

    try {
      if (pathname === '/healthz') return sendJson(res, 200, { ok: true });

      if (pathname === '/api/ledger' && req.method === 'GET') return sendJson(res, 200, ledgerPayload(ledgerFor(null)));

      // POST lets the browser send the ledger it is holding (browser storage mode).
      if (pathname === '/api/ledger' && req.method === 'POST') {
        const body = await readJson(req);
        return sendJson(res, 200, ledgerPayload(ledgerFor(body)));
      }

      if (pathname === '/api/utterance' && req.method === 'POST') {
        const body = await readJson(req);
        const ledger = ledgerFor(body);
        // The shop's name signs a payment reminder; one set in the app wins.
        const shopName = typeof body.shopName === 'string' && body.shopName.trim() ? body.shopName : SHOP_NAME;
        const result = handleUtterance({ ...body, shopName }, ledger);
        return sendJson(res, 200, withStorage(ledger, { ...result, ledger: ledger.snapshot() }));
      }

      if (pathname === '/api/voice' && req.method === 'POST') {
        if (!speech.isConfigured()) {
          return sendJson(res, 503, { ok: false, error: 'speech_failed', reason: 'key_not_set', message: 'Server speech: key not set' });
        }
        const body = await readJson(req);
        // The page calls this when the mic is tapped, so that this function is
        // awake (and its connection open) by the time the sentence arrives.
        if (body.warm) return sendJson(res, 200, { ok: true, warm: true, region: process.env.VERCEL_REGION || null });
        const ledger = ledgerFor(body);
        const lang = LANGS.includes(body.lang) ? body.lang : DEFAULT_LANG;
        let heard;
        const sttStarted = Date.now();
        try {
          const recording = {
            audio: Buffer.from(typeof body.audio === 'string' ? body.audio : '', 'base64'),
            mime: typeof body.mime === 'string' ? body.mime : 'audio/webm',
            lang,
            mode: typeof body.sttMode === 'string' ? body.sttMode : undefined,
          };
          // The customers' names are passed along so that they are heard correctly.
          heard = await speech.transcribe({ ...recording, keyterms: ledger.snapshot().customers.map((c) => c.name) });
          // The price of that: given silence, a cough or a knock, the speech
          // service sometimes answers with one of those names. So an answer
          // that is nothing but a customer's name is heard again without the
          // list, and counts only if the same customer is heard both times.
          const named = onlyACustomer(heard.transcript, ledger);
          if (named) {
            const plain = await speech.transcribe({ ...recording, keyterms: [] });
            if (onlyACustomer(plain.transcript, ledger) !== named) heard = { ...heard, transcript: '' };
          }
        } catch (err) {
          if (!(err instanceof speech.SpeechError)) throw err;
          console.error(`[speech] ${err.reason}: ${err.message}`);
          return sendJson(res, 502, { ok: false, error: 'speech_failed', reason: err.reason, message: err.message });
        }
        // How long speech recognition took and where this ran, to keep an eye on speed.
        const timing = { sttMs: Date.now() - sttStarted, region: process.env.VERCEL_REGION || null };
        if (!heard.transcript) {
          return sendJson(res, 200, withStorage(ledger, { ok: true, action: 'no_speech', heard: '', reply: '', pending: body.pending || null, ledger: ledger.snapshot(), timing }));
        }
        // Listen only: the page sends the sentence at the first pause, before
        // it is sure the speaker has finished, so nothing may be written yet.
        // (With browser storage nothing is ever written here: the page decides
        // whether to keep the result, so it gets the full answer straight away.)
        if (body.dryRun && !stateless) {
          return sendJson(res, 200, withStorage(ledger, { ok: true, dryRun: true, heard: heard.transcript, timing }));
        }
        const result = handleUtterance({ text: heard.transcript, lang, pending: body.pending, uncertain: body.uncertain, shopName: SHOP_NAME }, ledger);
        return sendJson(res, 200, withStorage(ledger, { ...result, ledger: ledger.snapshot(), timing }));
      }

      if (pathname === '/api/undo' && req.method === 'POST') {
        const body = await readJson(req);
        const ledger = ledgerFor(body);
        const lang = LANGS.includes(body.lang) ? body.lang : DEFAULT_LANG;
        const undone = ledger.undoLast();
        return sendJson(res, 200, withStorage(ledger, {
          ok: true,
          action: undone ? 'undone' : 'nothing_to_undo',
          reply: undone ? reply(lang, 'undone', undone.entry) : reply(lang, 'nothingToUndo'),
          ledger: ledger.snapshot(),
        }));
      }

      if (!stateless && pathname === '/api/backup') {
        const ledger = opts.ledger;
        if (req.method === 'GET') return sendJson(res, 200, { ledger: ledger.toData() });
        if (req.method === 'POST') {
          // Require a JSON request from our app, never a cross-site form.
          if (req.headers['content-type'] !== 'application/json' || req.headers['sec-fetch-site'] === 'cross-site') {
            return sendJson(res, 403, { ok: false });
          }
          const body = await readJson(req);
          const restored = body.confirm === true && backup.read(body.backup);
          if (!restored) return sendJson(res, 400, { ok: false });
          // Persist the candidate atomically before switching the live book.
          restored.ledger.file = ledger.file;
          restored.ledger.save();
          ledger.restore(restored.ledger.toData());
          return sendJson(res, 200, { ok: true });
        }
      }

      if (pathname === '/api/reset' && req.method === 'POST') {
        const body = await readJson(req);
        if (body.confirm !== true) return sendJson(res, 400, { ok: false, error: 'Send { "confirm": true } to empty the ledger.' });
        const ledger = ledgerFor(body);
        ledger.reset();
        return sendJson(res, 200, withStorage(ledger, { ok: true, ledger: ledger.snapshot() }));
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
    console.log(`Munshi is running at http://localhost:${PORT}`);
    console.log(`Shop: ${SHOP_NAME} | default language: ${DEFAULT_LANG} | data: ${DATA_DIR}`);
    console.log(speech.isConfigured()
      ? 'Speech: Sarvam (server-side), so the mic works in any browser'
      : 'Speech: browser (Chrome or Edge). Server speech: key not set');
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return server;
}

if (require.main === module) start();

module.exports = { createApp };
