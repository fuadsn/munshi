'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { createApp } = require('../server');
const { Ledger } = require('../src/store');
const backup = require('../src/backup');

function fileData() {
  const ledger = new Ledger();
  const at = '2026-01-31T19:30:00.000Z';
  ledger.addEntry({ name: 'Ramesh', type: 'opening', amount: 400.05, at, heard: 'Old, "book"\ncarried forward' });
  for (let i = 0; i < 24; i++) ledger.addEntry({ name: 'Ramesh', type: 'credit', amount: 1.55, at });
  ledger.addEntry({ name: 'Ramesh', type: 'payment', amount: 100, at, heard: '=1+2' });
  ledger.learnAlias('Remesh', 'Ramesh');
  ledger.learnWord('karza', 'CREDIT');
  ledger.remember('unparsed', { heard: 'test' });
  return JSON.parse(JSON.stringify({ ledger: ledger.toData(), shop: { name: 'किराना', upi: 'shop@ybl' } }));
}

test('backup restores all rows, memory, settings, paise and next ID', () => {
  const data = fileData();
  const { ledger, shop } = backup.read(data);
  assert.deepEqual(shop, data.shop);
  assert.deepEqual(ledger.toData(), data.ledger);
  assert.equal(ledger.balanceOf('Ramesh'), 337.25);
  assert.equal(ledger.aliasFor('Remesh').name, 'Ramesh');
  assert.equal(ledger.wordIntent('karza'), 'CREDIT');
  assert.equal(ledger.addEntry({ name: 'Ramesh', type: 'payment', amount: 100 }).entry.id, 27);
  assert.ok(backup.read({ ledger: new Ledger().toData(), shop: {} }));
});

test('never accept a partial, mismatched, or malformed backup', () => {
  for (const mutate of [
    d => delete d.ledger, d => delete d.shop, d => { d.shop.upi = 'not a UPI ID'; },
    d => { d.shop.name = 2; }, d => { d.ledger.version = 42; }, d => delete d.ledger.memory,
    d => { d.ledger.customers[0].name = 'Imran'; }, d => d.ledger.customers.push(d.ledger.customers[0]),
    d => { d.ledger.entries[1].type = 'cash'; }, d => { d.ledger.entries[1].paise = 1.5; },
    d => { d.ledger.entries[1].paise = -1; }, d => { d.ledger.entries[1].id = 1; },
    d => { d.ledger.entries[1].key = 'missing'; }, d => { d.ledger.entries[1].at = 'bad'; },
    d => { d.ledger.memory.words.karza = 'WRONG'; },
  ]) {
    const data = fileData();
    mutate(data);
    assert.equal(backup.read(data), null, String(mutate));
  }
});

test('CSV exports all entries in rupees, quotes dictated text and uses Indian calendar days', () => {
  const { ledger } = backup.read(fileData());
  const rows = backup.csv(ledger).trimEnd().split('\r\n');
  assert.equal(rows.length, 27);
  assert.equal(rows[0], 'date,name,type,amount (rupees),note');
  assert.equal(rows[1], '2026-02-01,"Ramesh",opening,400.05,"Old, ""book""\ncarried forward"');
  assert.equal(rows[2], '2026-02-01,"Ramesh",credit,1.55,""');
  assert.equal(rows.at(-1), '2026-02-01,"Ramesh",payment,100.00,"\'=1+2"');
});

test('disk mode requires a confirmed valid book, then persists the full replacement', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munshi-backup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'ledger.json');
  const ledger = new Ledger({ file, seedDemo: true });
  const before = structuredClone(ledger.toData());
  const server = http.createServer(createApp(ledger));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/api/backup';
  const restore = (data, confirm) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ backup: data, confirm }),
  });
  const bad = fileData();
  bad.ledger.entries[1].paise = 0;
  assert.equal((await restore(bad, true)).status, 400);
  assert.equal((await restore(fileData(), false)).status, 400);
  assert.deepEqual(ledger.toData(), before);
  assert.deepEqual(new Ledger({ file }).toData(), before);
  const data = fileData();
  assert.equal((await restore(data, true)).status, 200);
  assert.deepEqual((await (await fetch(url)).json()).ledger, data.ledger);
  assert.deepEqual(new Ledger({ file }).toData(), data.ledger);
});
