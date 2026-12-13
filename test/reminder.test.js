'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { handleUtterance } = require('../src/engine');
const { Ledger } = require('../src/store');

function conversation(paid = 175) {
  const ledger = new Ledger();
  ledger.addEntry({ name: 'Ramesh', type: 'credit', amount: 525 });
  ledger.addEntry({ name: 'Ramesh', type: 'payment', amount: paid });
  ledger.addEntry({ name: 'Imran', type: 'credit', amount: 275 });
  // toData shares entries with the ledger. Catch edits and removals as well as new entries.
  const before = structuredClone(ledger.toData());
  let pending = null;
  return function say(text, lang = 'hi') {
    const result = handleUtterance({ text, lang, pending }, ledger);
    assert.deepEqual(ledger.toData(), before, text);
    assert.equal(result.entry, null);
    pending = result.pending;
    return result;
  };
}

function expectReminder({ action, reminder }) {
  assert.equal(action, 'remind');
  assert.equal(reminder.name, 'Ramesh');
  assert.equal(reminder.balance, 350);
  assert.match(reminder.url, /^https:\/\/wa\.me\/\?text=/);
  const decoded = new URL(reminder.url).searchParams.get('text');
  assert.equal(decoded, reminder.text);
  assert.match(decoded, /\bRamesh\b/);
  assert.match(decoded, /\b350\b/);
}

function expectNoReminder(result) {
  assert.notEqual(result.action, 'remind');
  assert.equal(result.reminder, null);
}

for (const [lang, text] of [
  ['hi', 'Ramesh ko yaad dilao'],
  ['en', 'remind Ramesh'],
  ['hi', 'रमेश को याद दिलाओ'],
  ['hi', 'Ramesh ko tagada'],
]) {
  test(`"${text}" prepares a WhatsApp reminder for the outstanding balance`, () => {
    const say = conversation();
    expectReminder(say(text, lang));
  });
}

test('"tagada" asks whose account, then prepares the reminder', () => {
  const say = conversation();
  const result = say('tagada');
  assert.equal(result.action, 'ask');
  assert.equal(result.pending.ask, 'name');
  assert.equal(result.reminder, null);
  expectReminder(say('Ramesh'));
});

test('a near miss needs confirmation before preparing a reminder', () => {
  const say = conversation();
  const result = say('Remesh ko yaad dilao');
  assert.equal(result.action, 'ask');
  assert.equal(result.pending.ask, 'confirm');
  assert.equal(result.pending.name, 'Ramesh');
  assert.equal(result.reminder, null);
  expectReminder(say('haan'));
});

test('an unknown customer gets no account or reminder', () => {
  const say = conversation();
  expectNoReminder(say('remind Farhan', 'en'));
});

for (const [state, paid] of [['settled', 525], ['in advance', 600]]) {
  test(`a customer who is ${state} gets no reminder`, () => {
    const say = conversation(paid);
    expectNoReminder(say('Ramesh ko yaad dilao'));
  });
}

test('"yaad rakhna" does not request a payment reminder', () => {
  const say = conversation();
  expectNoReminder(say('Ramesh ko yaad rakhna'));
});

test('a request to collect money tomorrow leaves the ledger unchanged', () => {
  const say = conversation();
  say('Remind me to collect 200 from Imran tomorrow', 'en');
});

test('refreshing a resolved reminder uses the original balance and current shop', () => {
  const { buildReminder } = require('../src/engine');
  const say = conversation();
  say('tagada');
  const original = say('Ramesh').reminder;
  const updated = buildReminder(original, {
    lang: 'hi', shopName: 'R & S', upiId: 'shop@ybl', payBase: 'https://munshi.example',
  });
  assert.equal(updated.payUrl, 'https://munshi.example/pay?pa=shop%40ybl&pn=R%20%26%20S&am=350.00&tn=R%20S%20-%20Ramesh%20udhaar');
  assert.equal(new URL(updated.url).searchParams.get('text'), updated.text);
  assert.ok(updated.text.endsWith(updated.payUrl));
  assert.deepEqual(buildReminder(updated, { lang: 'hi' }), original);
});

test('the last three postings use Indian dates, but the total includes the whole account', () => {
  const ledger = new Ledger();
  for (const [name, type, amount, at] of [
    ['Ramesh', 'credit', 100, '2026-01-01T10:00:00Z'],
    ['Ramesh', 'opening', 1200, '2026-01-31T19:00:00Z'],
    ['Ramesh', 'credit', 50.75, '2026-02-02T10:00:00Z'],
    ['Imran', 'credit', 987, '2026-02-03T10:00:00Z'],
    ['Ramesh', 'payment', 20.25, '2026-02-04T10:00:00Z'],
  ]) ledger.addEntry({ name, type, amount, at, heard: 'private note' });
  const before = structuredClone(ledger.toData());
  const { reminder } = handleUtterance({ text: 'remind Ramesh', lang: 'en' }, ledger);
  assert.deepEqual(reminder.text.split('\n'), [
    'Hello Ramesh,', '01/02 ₹1,200 Old balance', '02/02 ₹50.75 credit', '04/02 ₹20.25 payment',
    'Total due ₹1,330.50',
  ]);
  assert.doesNotMatch(JSON.stringify(reminder), /Imran|987|private note/);
  const { buildReminder } = require('../src/engine');
  const hindi = buildReminder(reminder, {
    lang: 'hi', shopName: 'मेरी दुकान', upiId: 'store@ybl', payBase: 'https://munshi.example',
  });
  assert.deepEqual(hindi.text.split('\n').slice(1, 5), [
    '01/02 ₹1,200 पुराना बकाया', '02/02 ₹50.75 उधार', '04/02 ₹20.25 जमा',
    'कुल बकाया ₹1,330.50 — मेरी दुकान',
  ]);
  assert.equal(new URL(hindi.payUrl).searchParams.get('am'), '1330.50');
  assert.ok(hindi.text.endsWith(hindi.payUrl));
  assert.equal(new URL(hindi.url).searchParams.get('text'), hindi.text);
  assert.deepEqual(ledger.toData(), before);
});

test('a one-entry statement has one row and no placeholders', () => {
  const ledger = new Ledger();
  ledger.addEntry({ name: 'Ramesh', type: 'credit', amount: 50, at: '2026-03-04T12:00:00Z' });
  const { reminder } = handleUtterance({ text: 'remind Ramesh', lang: 'hi' }, ledger);
  assert.deepEqual(reminder.text.split('\n'), ['नमस्ते Ramesh जी,', '04/03 ₹50 उधार', 'कुल बकाया ₹50']);
  assert.equal(reminder.payUrl, undefined);
});

test('long Hindi shop names and UPI IDs keep three rows and a complete link below 600 characters', () => {
  const { buildReminder } = require('../src/engine');
  const entries = ['opening', 'payment', 'credit'].map(type => ({
    at: '2026-12-12T10:00:00Z', type, amount: 999999.99,
  }));
  const upiId = 'a'.repeat(256) + '@' + 'b'.repeat(64);
  for (const lang of ['hi', 'en']) {
    const r = buildReminder({ name: 'R'.repeat(60), balance: 999999.99, entries }, {
      lang, shopName: 'क'.repeat(60), upiId, payBase: 'https://munshi.example',
    });
    assert.ok(r.text.length < 600);
    assert.equal(r.text.match(/12\/12 ₹9,99,999\.99/g).length, 3);
    assert.equal(new URL(r.payUrl).searchParams.get('pa'), upiId);
    assert.equal(new URL(r.payUrl).searchParams.get('am'), '999999.99');
    assert.ok(r.text.endsWith(r.payUrl));
    assert.equal(new URL(r.url).searchParams.get('text'), r.text);
  }
});
