'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { handleUtterance } = require('../src/engine');
const { Ledger } = require('../src/store');

const credit = (name, amount) => ({ name, type: 'credit', amount });
const payment = (name, amount) => ({ name, type: 'payment', amount });

// The spoken-number cases stay within Ramesh's usual range. Imran has a
// matching 500 so corrections must distinguish customers as well as amounts.
const opening = [credit('Ramesh', 2500), credit('Suresh', 500), credit('Imran', 500)];
const smallHistory = [
  credit('Ramesh', 100), credit('Ramesh', 200), credit('Ramesh', 300),
  credit('Suresh', 500), credit('Imran', 500),
];

function seededLedger(entries = opening) {
  const ledger = new Ledger();
  for (const entry of entries) ledger.addEntry(entry);
  return ledger;
}

function conversation(ledger = seededLedger()) {
  let pending = null;
  function say(text, lang = 'hi') {
    const result = handleUtterance({ text, lang, pending }, ledger);
    pending = result.pending;
    return result;
  }
  return { ledger, say };
}

function expectBook(ledger, expected) {
  const { customers, summary } = ledger.snapshot();
  const names = [...new Set(expected.map(e => e.name))].sort();
  assert.deepEqual(customers.map(c => c.name).sort(), names);
  assert.equal(summary.entryCount, expected.length);
  // Compare every entry, allowing either posting order for a split utterance.
  const entries = customers.flatMap(c => c.entries.map(({ name, type, amount }) => ({ name, type, amount })));
  const order = (a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type) || a.amount - b.amount;
  assert.deepEqual(entries.sort(order), [...expected].sort(order));
}

function expectAsk(result) {
  assert.equal(result.action, 'ask');
  assert.ok(result.pending, 'the question can be answered on the next turn');
}

function expectFinished(result) {
  assert.notEqual(result.action, 'ask');
  assert.ok(!result.pending, 'no question left open');
}

test('the price of two kilos is 200, including when confirmation is requested', () => {
  const { ledger, say } = conversation();
  const result = say('Ramesh ko 2 kilo chawal 200 ka udhaar');
  if (result.action === 'ask') {
    expectAsk(result);
    expectBook(ledger, opening);
    assert.equal(result.pending.amount, 200);
    expectFinished(say('haan'));
  } else {
    expectFinished(result);
  }
  expectBook(ledger, [...opening, credit('Ramesh', 200)]);
});

for (const [text, entries] of [
  ['Ramesh ko 200 udhaar 50 jama', [credit('Ramesh', 200), payment('Ramesh', 50)]],
  ['रमेश ने 500 दिए और 100 का सामान ले गया', [payment('Ramesh', 500), credit('Ramesh', 100)]],
]) {
  test(`ask or post both transactions for "${text}"`, () => {
    const { ledger, say } = conversation();
    const result = say(text);
    if (result.action === 'ask') {
      expectAsk(result);
      expectBook(ledger, opening);
    } else {
      expectFinished(result);
      expectBook(ledger, [...opening, ...entries]);
    }
  });
}

for (const [words, amount] of [['sava do sau', 225], ['2 hazaar 5 sau', 2500], ['paune do sau', 175]]) {
  test(`"${words}" credits Ramesh with ${amount}`, () => {
    const { ledger, say } = conversation();
    expectFinished(say(`Ramesh ko ${words} udhaar`));
    expectBook(ledger, [...opening, credit('Ramesh', amount)]);
  });
}

test('two named customers require clarification before opening an account or writing money', () => {
  const { ledger, say } = conversation();
  expectAsk(say('Ramesh aur Suresh ko 100 udhaar'));
  expectBook(ledger, opening);
});

test('money the shopkeeper gave Ramesh is a credit to his existing account', () => {
  const { ledger, say } = conversation();
  expectFinished(say('maine Ramesh ko 200 diye'));
  expectBook(ledger, [...opening, credit('Ramesh', 200)]);
});

test('cancel drops the open question and preserves every saved entry', () => {
  const { ledger, say } = conversation();
  const before = ledger.snapshot().recent;
  expectAsk(say('Ramesh 200'));
  expectBook(ledger, opening);
  expectFinished(say('cancel'));
  assert.deepEqual(ledger.snapshot().recent, before);
  expectBook(ledger, opening);
});

function askAboutRemesh({ ledger, say }) {
  const result = say('Remesh ko 50 udhaar');
  expectAsk(result);
  assert.equal(Ledger.keyFor(result.pending.name), Ledger.keyFor('Ramesh'));
  expectBook(ledger, opening);
}

test('declining a suggested name requires confirmation before opening Remesh’s account', () => {
  const chat = conversation();
  askAboutRemesh(chat);
  expectAsk(chat.say('nahi'));
  expectBook(chat.ledger, opening);
  expectFinished(chat.say('haan'));
  expectBook(chat.ledger, [...opening, credit('Remesh', 50)]);
});

test('unrelated shop talk cannot supply a customer for a previous request', () => {
  const { ledger, say } = conversation();
  function checkQuestion(result) {
    if (result.action !== 'ask') return;
    for (const name of [result.pending?.name, result.pending?.spoken, result.focus]) {
      if (name) assert.equal(Ledger.keyFor(name), Ledger.keyFor('Ramesh'), `unexpected customer: ${name}`);
    }
  }
  const otherAccounts = snapshot => snapshot.customers.filter(c => c.name !== 'Ramesh');
  const savedOthers = otherAccounts(ledger.snapshot());
  checkQuestion(say('Ramesh ke 500 maaf kar do'));
  const before = ledger.snapshot();
  assert.deepEqual(otherAccounts(before), savedOthers);
  checkQuestion(say('aaj dukaan band hai'));
  assert.deepEqual(ledger.snapshot().customers, before.customers);
});

test('3000 after entries of at most 300 requires a yes before posting', () => {
  const { ledger, say } = conversation(seededLedger(smallHistory));
  expectAsk(say('Ramesh ko 3000 udhaar'));
  expectBook(ledger, smallHistory);
  expectFinished(say('haan'));
  expectBook(ledger, [...smallHistory, credit('Ramesh', 3000)]);
});

for (const [lang, text] of [
  ['hi', 'Suresh ko 500, nahi nahi 300 udhaar'],
  ['en', 'Suresh took 500, no no, 300 on credit'],
]) {
  test(`an inline correction in ${lang} posts only the final 300 to Suresh`, () => {
    const { ledger, say } = conversation();
    expectFinished(say(text, lang));
    expectBook(ledger, [...opening, credit('Suresh', 300)]);
  });
}

for (const [text, action, remaining] of [
  ['nahi nahi 300', 'corrected', [credit('Suresh', 300)]],
  ['galat', 'reversed', []],
]) {
  test(`"${text}" affects only Suresh’s last entry and reports ${action}`, () => {
    const { ledger, say } = conversation();
    const saved = ledger.snapshot().recent;
    expectFinished(say('Suresh ko 500 udhaar'));
    expectBook(ledger, [...opening, credit('Suresh', 500)]);
    const result = say(text);
    expectBook(ledger, [...opening, ...remaining]);
    const savedIds = new Set(saved.map(e => e.id));
    assert.deepEqual(ledger.snapshot().recent.filter(e => savedIds.has(e.id)), saved);
    assert.equal(result.action, action);
    expectFinished(result);
  });
}

// "udhari" is already in CREDIT_STRONG. "karza" (debt) starts unknown.
const shopWord = 'karza';

function restart({ ledger }) {
  const restored = new Ledger();
  assert.ok(restored.restore(JSON.parse(JSON.stringify(ledger.toData()))));
  return conversation(restored);
}

for (const afterRestart of [false, true]) {
  const when = afterRestart ? 'after toData and restore' : 'in the same conversation';
  test(`a confirmed name is applied without asking again ${when}`, () => {
    let chat = conversation();
    askAboutRemesh(chat);
    expectFinished(chat.say('haan'));
    const trained = [...opening, credit('Ramesh', 50)];
    expectBook(chat.ledger, trained);
    if (afterRestart) chat = restart(chat);
    const result = chat.say('Remesh ko 20 udhaar');
    expectFinished(result);
    expectBook(chat.ledger, [...trained, credit('Ramesh', 20)]);
    assert.equal(result.learned?.applied, true);
  });

  test(`a taught credit word works for a different customer ${when}`, () => {
    let chat = conversation();
    const question = chat.say(`Ramesh ko 200 ${shopWord}`);
    expectAsk(question);
    assert.equal(question.pending.ask, 'type');
    expectBook(chat.ledger, opening);
    expectFinished(chat.say('udhaar'));
    const trained = [...opening, credit('Ramesh', 200)];
    expectBook(chat.ledger, trained);
    if (afterRestart) chat = restart(chat);
    expectFinished(chat.say(`Suresh ko 100 ${shopWord}`));
    expectBook(chat.ledger, [...trained, credit('Suresh', 100)]);
  });
}
