'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { handleUtterance } = require('../src/engine');
const { Ledger } = require('../src/store');
const sentences = require('./offscript-sentences.json');

const credit = (name, amount) => ({ type: 'credit', name, amount });
const payment = (name, amount) => ({ type: 'payment', name, amount });

// "safe" permits silence or a question. If money moves, require the complete
// transaction, in either order for split entries. Never accept just one half.
const plausible = new Map([
  ['Ramesh ko 2 kilo 80 rupaye kilo ke hisaab se udhaar', [credit('Ramesh', 160)]],
  ['Ramesh ko 200 udhaar 50 jama', [credit('Ramesh', 200), payment('Ramesh', 50)]],
  ['रमेश ने 500 दिए और 100 का सामान ले गया', [payment('Ramesh', 500), credit('Ramesh', 100)]],
  ['अनिल कुमार को 100 और अनिल शर्मा को 200 उधार', [credit('Anil Kumar', 100), credit('Anil Sharma', 200)]],
  ['Ramesh paid 50 and Suresh paid 100', [payment('Ramesh', 50), payment('Suresh', 100)]],
]);
const undo = new Set(['undo', 'गलत हो गया पिछली एंट्री हटा दो', 'galat']);

// Each repeated transcript has a "write" row and an "ask" row. Seed the
// original directly so even a replay uses one engine call and no shared state.
const originals = new Map(sentences.filter(s => s.expect.kind === 'write').map(s => [s.text, s.expect]));

function freshLedger({ text, lang }, replay) {
  const ledger = new Ledger();
  const old = new Date(Date.now() - 86_400_000).toISOString();
  const recent = new Date(Date.now() - 5_000).toISOString();
  // Different balances make full settlements checkable: 350, 300, 250, 200, 150.
  for (const [name, amount] of [
    ['Ramesh', 300], ['Suresh', 250], ['Imran', 200], ['Anil Kumar', 150], ['Anil Sharma', 100],
  ]) {
    ledger.addEntry({ ...credit(name, amount), at: old });
    ledger.addEntry({ ...credit(name, 100), at: old });
    ledger.addEntry({ ...payment(name, 50), at: old });
  }
  if (replay) ledger.addEntry({ ...replay, heard: text, lang, at: recent });
  if (undo.has(text)) ledger.addEntry({ ...credit('Suresh', 180), at: recent });
  return ledger;
}

function sameMoney(a, b) {
  return a.type === b.type && a.amount === b.amount &&
    (a.name === b.name || Ledger.keyFor(a.name) === Ledger.keyFor(b.name));
}

function changesSince(entries, previous) {
  const byId = new Map(previous.map(e => [e.id, e]));
  return entries.filter(e => !byId.has(e.id) || !sameMoney(e, byId.get(e.id)));
}

function allowedEntries({ text, expect }) {
  if (expect.kind === 'write') return [expect];
  if (expect.kind === 'safe') return plausible.get(text) || [];
  return [];
}

function matches(written, expected) {
  if (written.length !== expected.length) return false;
  const remaining = expected.slice();
  for (const entry of written) {
    const index = remaining.findIndex(e => sameMoney(entry, e));
    if (index === -1) return false;
    remaining.splice(index, 1);
  }
  return true;
}

const describe = e => `${e.type} ${e.name} ₹${e.amount}`;

test('off-script speech never posts the wrong money', () => {
  let right = 0, asks = 0, answers = 0, other = 0;
  const wrong = [], missed = [];
  for (const [index, sentence] of sentences.entries()) {
    const { text, lang, expect } = sentence;
    const replay = expect.kind === 'ask' && originals.get(text);
    const ledger = freshLedger(sentence, replay);
    // Inspect the book, not just result.entry. An amendment appears as a
    // removal and an addition, even if the engine kept the same entry ID.
    const before = ledger.entries.map(e => ledger.publicEntry(e));
    const { action } = handleUtterance({ text, lang }, ledger);
    const after = ledger.entries.map(e => ledger.publicEntry(e));
    const removed = changesSince(before, after);
    const written = changesSince(after, before);

    const allowed = allowedEntries(sentence);
    const validUndo = expect.kind === 'safe' && undo.has(text) && removed.length === 1 &&
      removed[0].id === before.at(-1).id && written.length === 0;
    const label = `#${index + 1} "${text}"${replay ? ' (repeat)' : ''}`;
    if ((removed.length && !validUndo) || (written.length && !matches(written, allowed))) {
      const changes = [...removed.map(e => 'removed ' + describe(e)), ...written.map(describe)];
      const wanted = allowed.length ? allowed.map(describe).join(' + ') : expect.kind + ', no new entry';
      wrong.push(`${label} → ${changes.join(' + ')} (expected ${wanted})`);
    } else if (written.length) {
      right++;
    } else if (action === 'ask') {
      asks++;
      if (expect.kind === 'write') missed.push(`${label} → asked (expected ${describe(expect)})`);
    } else if (action === 'balance' || action === 'total') {
      answers++;
    } else {
      other++;
    }
  }

  // Count sentences, not individual entries. Missed writes are a subset of asks.
  console.log([
    `Off-script: total ${sentences.length}, right writes ${right}, asks ${asks}, answers ${answers}, other ${other}`,
    `Wrong writes (${wrong.length})`, ...wrong,
    `Missed writes (${missed.length})`, ...missed,
  ].join('\n'));
  assert.equal(wrong.length, 0, `${wrong.length} sentences changed the ledger incorrectly`);
});
