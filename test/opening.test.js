'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { handleUtterance } = require('../src/engine');
const { parseUtterance } = require('../src/parser');
const { Ledger } = require('../src/store');

for (const [text, name, amount, lang = 'hi'] of [
  ['Ramesh ka purana 500 baaki hai', 'Ramesh', 500],
  ['Sunita ke pehle se 1200 baaki', 'Sunita', 1200],
  ['रमेश का पुराना 300 बकाया है', 'रमेश', 300],
  ['Ramesh already owes 500 from before', 'Ramesh', 500, 'en'],
  ['opening balance Ramesh 500', 'Ramesh', 500, 'en'],
  ['Ramesh owes 500 from before', 'Ramesh', 500, 'en'],
  ['Ramesh already owes me 500', 'Ramesh', 500, 'en'],
  ['Ramesh ka purana udhaar paanch sau', 'Ramesh', 500],
  ['सुनीता के पहले से १२०० बाकी', 'सुनीता', 1200],
]) {
  test(`"${text}" waits for a yes before opening a new khata`, () => {
    const ledger = new Ledger();
    assert.equal(parseUtterance(text).intent, 'OPENING');
    const ask = handleUtterance({ text, lang }, ledger);
    assert.equal(ask.action, 'ask');
    assert.match(ask.reply, lang === 'hi' ? /नया खाता खोलूं/ : /Open a new account/);
    assert.ok(ask.reply.includes(String(amount)));
    assert.deepEqual(ask.pending, { ask: 'entry', intent: 'OPENING', name, amount, newAccount: true });
    assert.equal(ledger.customers.size, 0);
    assert.equal(ledger.entries.length, 0);
    const result = handleUtterance({ text: 'haan', pending: ask.pending, lang }, ledger);
    assert.equal(result.action, 'opening');
    assert.match(result.reply, lang === 'hi' ? /पुराना बकाया/ : /Old balance/);
    assert.equal(result.pending, null);
    assert.equal(ledger.entries.length, 1);
    assert.equal(result.entry.type, 'opening');
    assert.equal(result.entry.name, require('../src/translit').bookName(name)); // the book writes it in English letters
    assert.equal(result.entry.amount, amount);
    const reloaded = Ledger.fromData(ledger.toData());
    assert.equal(reloaded.snapshot().recent[0].type, 'opening');
    assert.equal(reloaded.balanceOf(name), amount);
    assert.equal(reloaded.summary().totalOutstanding, amount);
  });
}

function book() {
  const ledger = new Ledger();
  ledger.addEntry({ name: 'Ramesh', type: 'credit', amount: 300 });
  ledger.addEntry({ name: 'Ramesh', type: 'payment', amount: 50 });
  return ledger;
}

test('an existing account gets an additive read-back, and opening survives correction and undo', () => {
  const ledger = book();
  const say = (text, pending) => handleUtterance({ text, pending, lang: 'en' }, ledger);
  const ask = say('Ramesh ka purana 500.25 baaki hai');
  assert.equal(ask.action, 'ask');
  assert.match(ask.reply, /Old balance.*500\.25.*Ramesh.*existing account/);
  assert.equal(ledger.balanceOf('Ramesh'), 250);
  assert.equal(say('yes', ask.pending).action, 'opening');
  assert.equal(ledger.balanceOf('Ramesh'), 750.25);
  assert.equal(ledger.entries.length, 3);
  const fixed = say('nahi nahi 400');
  assert.equal(fixed.entry.type, 'opening');
  assert.match(fixed.reply, /Old balance/);
  assert.equal(ledger.balanceOf('Ramesh'), 650);
  assert.match(say('undo').reply, /Old balance/);
  assert.equal(ledger.balanceOf('Ramesh'), 250);
});

test('only an unambiguous yes approves the opening amount', () => {
  const ledger = book();
  const before = structuredClone(ledger.toData());
  const { pending } = handleUtterance({ text: 'opening balance Ramesh 500' }, ledger);
  for (const text of ['nahi', 'haan?', 'haan Sunita', '300', 'haan nahi', 'haan 300', 'kya', 'no no 300']) {
    const result = handleUtterance({ text, pending }, ledger);
    assert.ok(['ask', 'cancelled', 'balance', 'total'].includes(result.action), text);
    assert.deepEqual(ledger.toData(), before, text);
  }
  assert.equal(handleUtterance({ text: 'haan', alternatives: ['nahi'], pending }, ledger).action, 'ask');
  assert.deepEqual(ledger.toData(), before);
});

for (const text of [
  'Ramesh ka kitna baaki hai', 'Ramesh ka purana kitna baaki hai',
  'Ramesh ka 500 baaki hai', 'Ramesh ka purana 500 baaki hai kya',
  'Ramesh ka purana 500 baaki hai na', 'kya Ramesh ka purana 500 udhaar hai',
  'रमेश का पुराना ३०० बकाया है?', 'रमेश का पुराना कितना उधार है',
  'Ramesh ke pehle se kitne baaki', 'Ramesh already owes 500?',
  'Does Ramesh already owe 500 from before', 'what is the opening balance for Ramesh',
  'Show opening balance Ramesh 500', 'I already owe Ramesh 500',
  'Ramesh will pay 500 from before', 'Ramesh ka purana 500 baaki nahi hai',
  'Ramesh paid the old balance of 500', 'Ramesh purana 500 ya 700 baaki',
  'Ramesh aur Sunita ka purana 500 baaki', 'Ramesh ka purana 5 kilo baaki',
]) {
  test(`"${text}" only looks up the balance or asks for clarification`, () => {
    const ledger = book();
    const before = structuredClone(ledger.toData());
    const result = handleUtterance({ text }, ledger);
    assert.ok(['balance', 'ask'].includes(result.action), result.action);
    assert.notEqual(result.pending?.ask, 'entry');
    assert.deepEqual(ledger.toData(), before);
  });
}
