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
  assert.equal(updated.payUrl, 'https://munshi.example/pay?pa=shop%40ybl&pn=R%20%26%20S&am=350.00');
  assert.equal(new URL(updated.url).searchParams.get('text'), updated.text);
  assert.ok(updated.text.endsWith(updated.payUrl));
  assert.deepEqual(buildReminder(updated, { lang: 'hi' }), original);
});
