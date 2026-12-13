'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseUtterance } = require('../src/parser');
const { handleUtterance } = require('../src/engine');
const { Ledger } = require('../src/store');
const { shopSummary } = require('../src/hisaab');

const now = Date.parse('2026-04-01T12:00:00+05:30'); // Wednesday
const daysAgo = days => new Date(now - days * 86_400_000).toISOString();

function book(rows) {
  const ledger = new Ledger();
  for (const [name, amount, at] of rows) {
    ledger.addEntry({ name, type: amount > 0 ? 'credit' : 'payment', amount: Math.abs(amount), at });
  }
  return ledger;
}

test('IST midnight separates 23:59 from 00:01, even at a month boundary', () => {
  const ledger = book([
    ['Anil', 900, '2026-03-29T23:59:59.999+05:30'], // Sunday
    ['Anil', 5.01, '2026-03-29T18:30:00.000Z'], // Monday 00:00
    ['Anil', 2, '2026-03-31T00:00:00+05:30'],
    ['Anil', -0.10, '2026-03-31T23:59:00+05:30'],
    ['Anil', 0.10, '2026-03-31T18:30:00.000Z'],
    ['Anil', 0.20, '2026-04-01T00:01:00+05:30'],
    ['Anil', -1.25, '2026-04-01T09:00:00+05:30'],
    ['Anil', 800, '2026-04-02T00:00:00+05:30'],
    ['Anil', -800, 'invalid'],
  ]);
  const check = (kind, credit, payment, count) => {
    assert.deepEqual(shopSummary(ledger, kind, now), { kind, credit, payment, count });
  };
  check('today', 0.30, 1.25, 3);
  check('yesterday', 2, 0.10, 2);
  check('week', 7.31, 1.35, 6);
  check('month', 0.30, 1.25, 3);
});

test('month starts on the first, week starts on Monday and includes Sunday', () => {
  const ledger = book([
    ['Anil', 500, '2025-12-31T23:59:59+05:30'],
    ['Anil', 10, '2026-01-01T00:00:00+05:30'],
    ['Anil', 8, '2026-01-05T00:00:00+05:30'],
    ['Anil', -3, '2026-01-11T00:01:00+05:30'],
  ]);
  const sunday = Date.parse('2026-01-11T01:00:00+05:30');
  assert.deepEqual(shopSummary(ledger, 'month', sunday), { kind: 'month', credit: 18, payment: 3, count: 3 });
  assert.deepEqual(shopSummary(ledger, 'week', sunday), { kind: 'week', credit: 8, payment: 3, count: 2 });
});

test('outstanding and largest three use net positive accounts without offsetting advances', () => {
  const ledger = book([
    ['Anil', 30.01], ['Sunita', 200], ['Imran', 90], ['Diya', 30.02],
    ['Sunita', -160], ['Asha', 800], ['Asha', -800], ['Suresh', -400],
  ]);
  assert.deepEqual(shopSummary(ledger, 'outstanding'), { kind: 'outstanding', total: 190.03, count: 4 });
  assert.deepEqual(shopSummary(ledger, 'top').customers, [
    { name: 'Imran', balance: 90 }, { name: 'Sunita', balance: 40 }, { name: 'Diya', balance: 30.02 },
  ]);
});

test('oldest first by last payment or first credit, including exactly 30 days', () => {
  const ledger = book([
    ['Ramesh', 500, daysAgo(100)], ['Ramesh', -10, daysAgo(30)],
    ['Sunita', 100, daysAgo(60)], ['Sunita', 50, daysAgo(1)],
    ['Imran', 90, daysAgo(90)], ['Imran', -1, daysAgo(41)], ['Imran', -1, daysAgo(70)],
    ['Asha', 300, daysAgo(80)], ['Asha', -300, daysAgo(50)],
    ['Anil', 700, daysAgo(29)], ['Kiran', -40, daysAgo(100)],
    ['Bina', 50, daysAgo(99)], ['Bina', -1, new Date(now - 30 * 86_400_000 + 1).toISOString()],
    ['Diya', 100, daysAgo(95)], ['Diya', -1, 'unknown'],
    ...Array.from({ length: 21 }, () => ['Bina', 1, daysAgo(1)]),
  ]);
  const oldest = () => shopSummary(ledger, 'overdue', now).customers;
  assert.deepEqual(oldest(), [
    { name: 'Sunita', balance: 150 }, { name: 'Imran', balance: 88 }, { name: 'Ramesh', balance: 490 },
  ]);
  ledger.addEntry({ name: 'Anil', type: 'credit', amount: 5, at: daysAgo(65) });
  assert.deepEqual(oldest().map(c => c.name), ['Anil', 'Sunita', 'Imran', 'Ramesh']); // the whole list, not a top three
});

const questions = {
  today: [
    'aaj ka hisaab', 'aaj kitna udhaar gaya', 'aaj kitna aaya', 'kitna jama hua', 'aaj kitna jama hua',
    'आज का हिसाब', 'आज कितना उधार गया?', 'आज कितना जमा हुआ', "today's summary", 'how much came in today',
  ],
  yesterday: ['kal ka hisaab', 'कल का हिसाब', 'yesterday', 'yesterday’s summary', 'how much came in yesterday?'],
  week: ['is hafte', 'is hafte ka hisaab', 'इस हफ़्ते का हिसाब', 'this week', "this week's summary"],
  month: ['is mahine', 'is mahine ka hisaab', 'इस महीने का हिसाब', 'this month', 'how much came in this month'],
  outstanding: [
    'kul kitna baaki hai', 'total udhaar kitna hai', 'sab ka milake kitna baaki',
    'कुल कितना बाकी है', 'total outstanding',
  ],
  top: [
    'sabse zyada kiska baaki hai', 'kaun sabse zyada udhaar mein hai', 'who owes the most', 'top 3 baaki',
    'सबसे ज़्यादा किसका बाकी है?', 'टॉप ३ बाकी', 'top three baki batao',
    'top 3 baaki hai', 'top 3 baaki batao please', 'show me the top 3 balances', 'टॉप थ्री बाकी',
  ],
  overdue: ['kiska purana baaki hai', "who hasn't paid in a while", 'who hasn’t paid in a while?', 'किसका पुराना बाकी है'],
};

test('the offline bundle answers every shop question just like Node without changing saved data', t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const window = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/core.js'), 'utf8'), { window, Date });
  const ledger = book([['Ramesh', 500, daysAgo(42)], ['Top', 10.25, daysAgo(1)], ['Sunita', 23.75]]);
  const before = structuredClone(ledger.toData());
  for (const text of Object.values(questions).flat()) {
    const input = { text, lang: 'en' };
    const { result, ledgerData } = structuredClone(window.MunshiCore.handle(input, ledger.toData()));
    assert.deepEqual(result, { ...handleUtterance(input, ledger), ledger: ledger.snapshot() }, text);
    assert.deepEqual(ledgerData, before, text);
  }
});

for (const [kind, phrases] of Object.entries(questions)) {
  test(`${kind} questions are read-only, including during an unfinished entry`, () => {
    // A real customer named Top makes an accidental ₹3 write observable.
    const ledger = book([['Top', 200], ['Ramesh', 20], ['Sunita', 120]]);
    const before = structuredClone(ledger.toData());
    const pendings = [
      null,
      { ask: 'amount', name: 'Ramesh', intent: 'CREDIT' },
      { ask: 'name', amount: 600, intent: 'PAYMENT' },
      { ask: 'type', name: 'Ramesh', amount: 30, word: 'karza' },
      { ask: 'confirm', name: 'Ramesh', spoken: 'Remesh', amount: 100, intent: 'CREDIT' },
      { ask: 'entry', name: 'Sunita', amount: 30, intent: 'PAYMENT', uncertain: true, amendId: 3 },
    ];
    for (const text of phrases) {
      const frame = parseUtterance(text);
      assert.equal(frame.isQuestion, true, text);
      assert.equal(frame.amount, null, text);
      assert.equal(frame.name, null, text);
      for (const pending of pendings) {
        const result = handleUtterance({ text, pending, alternatives: ['Ramesh ko 999 udhaar'] }, ledger);
        assert.equal(result.action, 'summary', text);
        assert.equal(result.summary.kind, kind, text);
        assert.equal(result.entry, null, text);
        assert.equal(result.pending, null, text);
        assert.deepEqual(ledger.toData(), before, text);
      }
    }
  });
}

test('activity uses Indian grouping and distinct voice text in both languages', t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const ledger = book([['Ramesh', 1000], ['Sunita', 200], ['Ramesh', 50], ['Ramesh', -700], ['Sunita', -100]]);
  const say = lang => handleUtterance({ text: 'aaj ka hisaab', lang }, ledger);
  assert.equal(say('hi').reply, 'आज: ₹1,250 उधार, ₹800 जमा, 5 entries');
  assert.equal(say('en').reply, 'Today: ₹1,250 credit, ₹800 paid, 5 entries');
  assert.equal(say('hi').short, 'आज 1250 उधार 800 जमा 5 एंट्री');
  assert.equal(say('en').short, 'Today 1250 credit 800 paid 5 entries');
  const total = lang => handleUtterance({ text: 'total outstanding', lang }, ledger);
  assert.equal(total('en').reply, '2 customers owe ₹450.');
  assert.equal(total('hi').reply, '2 ग्राहकों पर ₹450 बाकी।');
});

test('a ranking limit can never supply money, even for a customer named Top', () => {
  const ledger = book([['Top', 100]]);
  const before = structuredClone(ledger.toData());
  const pending = { ask: 'amount', name: 'Top', intent: 'CREDIT' };
  for (const text of ['top 3', 'top 3 baaki kiske hai', 'top five balances', 'top 5 baaki', 'टॉप ५ बाकी']) {
    const result = handleUtterance({ text, pending }, ledger);
    assert.ok(['total', 'summary'].includes(result.action), text);
    assert.deepEqual(ledger.toData(), before, text);
  }
  assert.equal(handleUtterance({ text: 'Top ko 3 udhaar' }, ledger).action, 'credit');
  assert.equal(ledger.balanceOf('Top'), 103);
});

test('lists read three names and amounts and handle empty results', t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const ledger = book([['रमेश', 500, daysAgo(45)], ['Imran', 100, daysAgo(60)], ['Sunita', 300, daysAgo(50)]]);
  const say = (text, lang) => handleUtterance({ text, lang }, ledger);
  assert.equal(say('who owes the most', 'en').short, 'Ramesh 500 Sunita 300 Imran 100');
  assert.equal(say('kiska purana baaki hai', 'hi').short, 'Imran 100 Sunita 300 Ramesh 500');
  ledger.reset();
  for (const phrases of Object.values(questions)) {
    for (const lang of ['hi', 'en']) {
      const result = say(phrases[0], lang);
      assert.equal(result.action, 'summary');
      assert.ok(result.reply && !/undefined|NaN/.test(result.reply));
      assert.ok(result.short && !/undefined|NaN/.test(result.short));
    }
  }
});

test('time and shop words do not divert named entries or customer questions', () => {
  assert.equal(parseUtterance('aaj').summary, undefined);
  for (const [text, action, amount] of [
    ['aaj Ramesh ko 200 udhaar', 'credit', 200],
    ['आज रमेश को २०० उधार', 'credit', 200],
    ['kal Ramesh ne 75 jama kiye', 'payment', 75],
    ['Ramesh took 20 on credit today', 'credit', 20],
    ['yesterday Ramesh paid 100', 'payment', 100],
    ['Ramesh ne aaj 100 jama kiya', 'payment', 100],
    ['Ramesh ko total 80 udhaar', 'credit', 80],
    ['Ramesh ka kitna baaki hai', 'balance'],
    ['आज रमेश का हिसाब', 'balance'],
    ['kal Ramesh ka hisaab', 'balance'],
    ['Ramesh ka kul kitna baaki hai', 'balance'],
    ['Ramesh ka total udhaar kitna hai', 'balance'],
    ['Ramesh ka purana baaki kitna hai', 'balance'],
    ['Ramesh ka aaj kitna jama hua', 'balance'],
    ['How much does Ramesh owe today?', 'balance'],
    ["What is Ramesh's total outstanding?", 'balance'],
    ['how much came in from Ramesh today', 'balance'],
    ['is hafte Ramesh ka kitna baaki hai', 'balance'],
    ['is mahine Ramesh ka hisaab', 'balance'],
  ]) {
    const ledger = book([['Ramesh', 350], ['Sunita', 300]]);
    const before = structuredClone(ledger.toData());
    const result = handleUtterance({ text }, ledger);
    assert.equal(result.action, action, text);
    assert.equal(result.focus, 'Ramesh', text);
    if (action === 'balance') assert.deepEqual(ledger.toData(), before, text);
    else {
      assert.equal(result.entry.amount, amount, text);
      assert.equal(ledger.entries.length, 3, text);
      assert.equal(ledger.balanceOf('Ramesh'), 350 + (action === 'credit' ? amount : -amount), text);
    }
  }
});

test('a rejected entry on restore prevents an incomplete figure being read as the shop total', () => {
  const data = book([['Anil', 30], ['Anil', -15]]).toData();
  data.entries[1].paise = -1500;
  const ledger = Ledger.fromData(data);
  const before = structuredClone(ledger.toData());
  const result = handleUtterance({ text: 'total outstanding', lang: 'en' }, ledger);
  assert.equal(result.action, 'total');
  assert.match(result.reply, /incomplete/);
  assert.doesNotMatch(result.reply, /30/);
  assert.deepEqual(ledger.toData(), before);
  ledger.reset();
  assert.equal(handleUtterance({ text: 'total outstanding' }, ledger).action, 'summary');
});
