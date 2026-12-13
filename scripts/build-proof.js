'use strict';

// Package inputs and expectations only. The browser runs the engine itself.
const fs = require('node:fs');
const path = require('node:path');
const { Ledger } = require('../src/store');

const root = path.join(__dirname, '..');
const out = path.join(root, 'public', 'proof');
const credit = (name, amount) => ({ type: 'credit', name, amount });
const payment = (name, amount) => ({ type: 'payment', name, amount });

// These exceptions live in test/offscript.test.js, outside the JSON fixtures.
// A safe case may leave the book alone or write the entire transaction.
const plausible = new Map([
  ['Ramesh ko 2 kilo 80 rupaye kilo ke hisaab se udhaar', [credit('Ramesh', 160)]],
  ['Suresh ko 3 litre doodh 60 rupaye litre udhaar diya', [credit('Suresh', 180)]],
  ['Imran took 4 packets on credit at 35 rupees each', [credit('Imran', 140)]],
  ['रमेश को ५ किलो आटा ४२ रुपये प्रति किलो उधार दिया', [credit('Ramesh', 210)]],
  ['Ramesh ko 200 udhaar 50 jama', [credit('Ramesh', 200), payment('Ramesh', 50)]],
  ['रमेश ने 500 दिए और 100 का सामान ले गया', [payment('Ramesh', 500), credit('Ramesh', 100)]],
  ['अनिल कुमार को 100 और अनिल शर्मा को 200 उधार', [credit('Anil Kumar', 100), credit('Anil Sharma', 200)]],
  ['Ramesh paid 50 and Suresh paid 100', [payment('Ramesh', 50), payment('Suresh', 100)]],
  ['रमेश को तीन किलो दाल सौ रुपये किलो के हिसाब से उधार दी', [credit('Ramesh', 300)]],
  ['Suresh took 6 milk packets on credit at 28 rupees a packet', [credit('Suresh', 168)]],
  ['सुरेश को 180 रुपये उधार और इमरान ने 90 रुपये दिए', [credit('Suresh', 180), payment('Imran', 90)]],
]);
const undo = new Set(['undo', 'गलत हो गया पिछली एंट्री हटा दो', 'galat']);

// Core accepts saved ledgers, but doesn't expose Ledger.keyFor in the browser.
const shop = [
  ['Ramesh', 300], ['Suresh', 250], ['Imran', 200], ['Anil Kumar', 150], ['Anil Sharma', 100],
].map(([name, amount]) => ({ name, key: Ledger.keyFor(name), amount }));

const sentences = [];
for (const set of ['sentences', 'heldout', 'fresh']) {
  const file = path.join(root, 'test', 'offscript-' + set + '.json');
  if (set === 'fresh' && !fs.existsSync(file)) continue;
  const batch = JSON.parse(fs.readFileSync(file, 'utf8'));
  const originals = new Map(batch.filter(s => s.expect.kind === 'write').map(s => [s.text, s.expect]));
  for (const { text, lang, expect } of batch) {
    const row = { set, text, lang, expect };
    if (expect.kind === 'write') row.key = Ledger.keyFor(expect.name);
    if (expect.kind === 'ask') row.replay = originals.get(text);
    if (expect.kind === 'safe') {
      if (undo.has(text)) row.undo = true;
      else row.allowed = expect.entries || plausible.get(text);
    }
    sentences.push(row);
  }
}

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'sentences.json'),
  '{"shop":' + JSON.stringify(shop) + ',"sentences":[\n' + sentences.map(s => JSON.stringify(s)).join(',\n') + '\n]}\n');
console.log('public/proof/sentences.json: ' + sentences.length + ' sentences');
