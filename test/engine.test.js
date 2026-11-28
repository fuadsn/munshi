'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Ledger } = require('../src/store');
const { handleUtterance } = require('../src/engine');
const { createApp } = require('../server');

function conversation(ledger = new Ledger()) {
  let pending = null;
  const say = (text, lang = 'hi', alternatives = []) => {
    const result = handleUtterance({ text, lang, pending, alternatives }, ledger);
    pending = result.pending;
    return result;
  };
  return { ledger, say };
}

test('credit, payment and balance keep a running total', () => {
  const { ledger, say } = conversation();
  assert.equal(say('रमेश को 200 रुपये उधार').action, 'credit');
  assert.equal(say('रमेश को 150 रुपये उधार').action, 'credit');
  assert.equal(say('रमेश ने 100 रुपये दिए').action, 'payment');
  assert.equal(ledger.balanceOf('रमेश'), 250);
  assert.match(say('रमेश का कितना बाकी है').reply, /250/);
});

test('the same person is found again in another language', () => {
  const { ledger, say } = conversation();
  say('Ramesh took 200 rupees on credit', 'en');
  say('रमेश को 50 रुपये उधार', 'hi');
  say('രമേശ് 100 രൂപ തന്നു', 'ml');
  assert.equal(ledger.summary().customerCount, 1);
  assert.equal(ledger.balanceOf('Ramesh'), 150);
});

test('a missing amount is asked for and filled by the next sentence', () => {
  const { ledger, say } = conversation();
  const ask = say('Kiran ko udhaar likho');
  assert.equal(ask.action, 'ask');
  assert.equal(ask.pending.ask, 'amount');
  assert.equal(say('do sau').action, 'credit');
  assert.equal(ledger.balanceOf('Kiran'), 200);
});

test('a name and amount without a verb asks credit or payment', () => {
  const { ledger, say } = conversation();
  assert.equal(say('Sunita 500').pending.ask, 'type');
  assert.equal(say('udhaar').action, 'credit');
  assert.equal(ledger.balanceOf('Sunita'), 500);
});

test('an amount alone asks whose account, then what kind', () => {
  const { ledger, say } = conversation();
  assert.equal(say('300 rupaye').pending.ask, 'name');
  assert.equal(say('Farhan').pending.ask, 'type');
  assert.equal(say('udhaar').action, 'credit');
  assert.equal(ledger.balanceOf('Farhan'), 300);
});

test('a payment from an unknown name is not written down', () => {
  const { ledger, say } = conversation();
  say('Ramesh ko 200 udhaar');
  const result = say('Rakesh ne 100 diye');
  assert.equal(result.action, 'not_found');
  assert.equal(ledger.summary().entryCount, 1);
});

test('a near-miss name gets a "did you mean" suggestion', () => {
  const { say } = conversation();
  say('Suresh ko 200 udhaar');
  const result = say('How much does Sumesh owe', 'en');
  assert.equal(result.action, 'not_found');
  assert.match(result.reply, /Suresh/);
});

test('undo removes the last entry and an account left empty', () => {
  const { ledger, say } = conversation();
  say('Ramesh ko 200 udhaar');
  say('Biju ko 80 udhaar');
  assert.equal(say('पिछली एंट्री हटाओ').action, 'undone');
  assert.equal(ledger.summary().customerCount, 1);
  assert.equal(ledger.balanceOf('Ramesh'), 200);
  say('undo', 'en');
  assert.equal(say('undo', 'en').action, 'nothing_to_undo');
});

test('totals, settled accounts and advances are reported', () => {
  const { ledger, say } = conversation();
  say('Ramesh ko 500 udhaar');
  say('Sunita ko 120 udhaar');
  assert.match(say('kul kitna baaki hai').reply, /620/);
  assert.match(say('Sunita paid 120', 'en').reply, /settled/);
  assert.match(say('Sunita paid 30', 'en').reply, /advance/);
  assert.equal(ledger.summary().totalOutstanding, 500);
});

test('a better speech alternative wins over a garbled first guess', () => {
  const { ledger, say } = conversation();
  const result = say('ramesh code to hundred', 'en', ['Ramesh ko 200 rupaye udhaar']);
  assert.equal(result.action, 'credit');
  assert.equal(ledger.balanceOf('Ramesh'), 200);
});

test('noise and oversized amounts change nothing', () => {
  const { ledger, say } = conversation();
  assert.equal(say('blah blah', 'en').action, 'unknown');
  assert.equal(say('', 'en').action, 'unknown');
  assert.equal(say('Ramesh ko 99999999 udhaar').action, 'ask');
  assert.equal(ledger.summary().entryCount, 0);
});

test('replies come back in the language that was spoken', () => {
  const { say } = conversation();
  assert.match(say('Ramesh took 200 rupees on credit', 'en').reply, /credit for Ramesh/);
  assert.match(say('रमेश को 200 रुपये उधार', 'hi').reply, /उधार लिख दिया/);
  assert.match(say('രമേശിന് 200 രൂപ കടം', 'ml').reply, /കടം എഴുതി/);
});

test('the ledger survives a restart and a first run seeds demo data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munshi-'));
  const file = path.join(dir, 'ledger.json');
  const first = new Ledger({ file, seedDemo: true });
  assert.equal(first.snapshot().demo, true);
  assert.equal(first.balanceOf('Ramesh'), 450);
  first.addEntry({ name: 'Ramesh', type: 'credit', amount: 50 });

  const second = new Ledger({ file, seedDemo: true });
  assert.equal(second.balanceOf('Ramesh'), 500);
  second.reset();
  assert.equal(new Ledger({ file, seedDemo: true }).summary().entryCount, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('HTTP API: main screen, utterance, undo, reset guard, path traversal', async () => {
  const server = http.createServer(createApp(new Ledger()));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) => fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Munshi/);

    const said = await (await post('/api/utterance', { text: 'Ramesh ko 200 udhaar', lang: 'hi' })).json();
    assert.equal(said.action, 'credit');
    assert.equal(said.ledger.summary.totalOutstanding, 200);

    const undone = await (await post('/api/undo', { lang: 'en' })).json();
    assert.equal(undone.action, 'undone');

    assert.equal((await post('/api/reset', {})).status, 400);
    assert.equal((await fetch(base + '/..%2fpackage.json')).status, 403);
    assert.equal((await fetch(base + '/api/nope')).status, 404);
    assert.equal((await fetch(base + '/healthz')).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('browser storage mode: the visitor carries the ledger, the server keeps nothing', async () => {
  const server = http.createServer(createApp({ stateless: true, seedDemo: true }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (url, body) => (await fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  try {
    // First visit: no saved state, so sample data is handed out.
    const first = await post('/api/ledger', { state: null });
    assert.equal(first.storage, 'browser');
    assert.equal(first.demo, true);
    assert.equal(first.summary.totalOutstanding, 570);

    // The state travels with each request and comes back updated.
    const said = await post('/api/utterance', { text: 'Ramesh ko 200 udhaar', lang: 'hi', state: first.state });
    assert.equal(said.action, 'credit');
    assert.equal(said.ledger.summary.totalOutstanding, 770);

    // A second visitor is not affected by the first one.
    const other = await post('/api/ledger', { state: null });
    assert.equal(other.summary.totalOutstanding, 570);

    const undone = await post('/api/undo', { lang: 'en', state: said.state });
    assert.equal(undone.ledger.summary.totalOutstanding, 570);

    // After "start fresh" the book stays empty instead of being re-seeded.
    const reset = await post('/api/reset', { confirm: true, state: undone.state });
    assert.equal(reset.ledger.summary.entryCount, 0);
    assert.equal((await post('/api/ledger', { state: reset.state })).summary.entryCount, 0);

    // Tampered or broken state never crashes the server.
    const broken = await post('/api/utterance', {
      text: 'kul kitna baaki hai', lang: 'hi',
      state: { customers: [{ key: 'x', name: 'X' }, null, 7], entries: [{ id: 1, key: 'x', type: 'credit', paise: -5 }, 'junk'] },
    });
    assert.equal(broken.action, 'total');
    assert.equal(broken.ledger.summary.entryCount, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a host that pre-parses the request body (Vercel) is handled', async () => {
  const app = require('../src/serverless');
  const call = (url, body) => new Promise((resolve) => {
    const req = { url, method: 'POST', body, on() {} };
    const res = { writeHead(status) { this.status = status; }, end(payload) { resolve({ status: this.status, json: JSON.parse(payload) }); } };
    app(req, res);
  });
  const first = await call('/api/ledger', {});
  assert.equal(first.status, 200);
  assert.equal(first.json.storage, 'browser');
  const said = await call('/api/utterance', { text: 'Biju took 50 rupees on credit', lang: 'en', state: first.json.state });
  assert.equal(said.json.action, 'credit');
  const asString = await call('/api/utterance', JSON.stringify({ text: 'undo', lang: 'en', state: said.json.state }));
  assert.equal(asString.json.action, 'undone');
});
