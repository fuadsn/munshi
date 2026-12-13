'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { createApp } = require('../server');
const { parseUtterance } = require('../src/parser');
const { handleUtterance } = require('../src/engine');
const { Ledger } = require('../src/store');
const { sentences } = require('../public/demo-sentences.json');

const root = path.resolve(__dirname, '..');
const readPublic = (file) => fs.readFileSync(path.join(root, 'public', file), 'utf8');

function loadCore() {
  const window = {};
  vm.runInNewContext(readPublic('core.js'), { window, Date }, { filename: 'public/core.js' });
  assert.ok(window.MunshiCore);
  return window.MunshiCore;
}

test('MunshiCore.parse matches the source parser for every demo sentence', () => {
  const core = loadCore();
  assert.ok(sentences.length > 0);
  for (const { say } of sentences) {
    // Clone into this realm so prototypes compare equal under strict assertions.
    assert.deepEqual(structuredClone(core.parse(say)), parseUtterance(say), say);
  }
});

test('MunshiCore.handle matches the engine, snapshot and saved ledger across demo sentences', (t) => {
  // Share a fixed clock so even newly created entries have identical timestamps.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const core = loadCore();
  const ledger = new Ledger({ seedDemo: true });
  let data = structuredClone(ledger.toData());
  for (const { say } of sentences) {
    const input = { text: say, lang: 'hi' };
    const actual = structuredClone(core.handle({ ...input }, data));
    const result = handleUtterance(input, ledger);
    assert.deepEqual(actual.result, { ...result, ledger: ledger.snapshot() }, say);
    assert.deepEqual(actual.ledgerData, ledger.toData(), say);
    data = actual.ledgerData;
  }
});

test('node scripts/build-core.js reproduces both browser bundles byte for byte', (t) => {
  // Isolate the output so a stale bundle or a failed build cannot change the working tree.
  const dir = fs.mkdtempSync(path.join(__dirname, '.build-core-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'public'));
  fs.mkdirSync(path.join(dir, 'scripts'));
  for (const file of ['scripts/build-core.js', 'package.json', 'src']) {
    fs.cpSync(path.join(root, file), path.join(dir, file), { recursive: true });
  }
  execFileSync(process.execPath, ['scripts/build-core.js'], { cwd: dir });
  for (const file of ['public/core.js', 'public/pay-note.js']) {
    const rebuilt = fs.readFileSync(path.join(dir, file));
    assert.ok(rebuilt.equals(fs.readFileSync(path.join(root, file))),
      file + ' is stale. Run node scripts/build-core.js and commit the result.');
  }
});

test('GET /demo and GET / serve their respective HTML files', async (t) => {
  const server = http.createServer(createApp(new Ledger()));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  for (const [route, file] of [['/demo', 'demo.html'], ['/', 'index.html']]) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, { redirect: 'manual' });
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get('content-type'), /^text\/html\b/, route);
    assert.equal(await response.text(), readPublic(file), route);
  }
});

test('the service worker caches shell assets and bypasses /api/ requests', async () => {
  const origin = 'https://munshi.test';
  const handlers = {};
  const cached = [];
  const self = {
    location: { origin },
    addEventListener(type, handler) { handlers[type] = handler; },
    skipWaiting() {},
  };
  const cache = { put(request) { cached.push(new URL(request.url || request, origin).pathname); } };
  const caches = { open: async () => cache };
  const fetch = async () => new Response('ok');
  vm.runInNewContext(readPublic('sw.js'), { self, URL, caches, fetch }, { filename: 'public/sw.js' });

  let installed;
  handlers.install({ waitUntil(promise) { installed = promise; } });
  await installed;
  assert.ok(cached.includes('/'));
  assert.ok(!cached.some((url) => url.startsWith('/api/')));

  function dispatch(pathname, method = 'GET') {
    let response;
    handlers.fetch({
      request: new Request(origin + pathname, { method }),
      respondWith(promise) { response = promise; },
    });
    return response;
  }
  cached.length = 0;
  await dispatch('/app.js');
  assert.deepEqual(cached, ['/app.js']);
  assert.equal(dispatch('/api/ledger'), undefined);
  assert.equal(dispatch('/api/ledger?fresh=1'), undefined);
  assert.equal(dispatch('/api/voice', 'POST'), undefined);
  assert.deepEqual(cached, ['/app.js']);
});
