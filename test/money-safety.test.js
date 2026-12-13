'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { handleUtterance } = require('../src/engine');
const { Ledger } = require('../src/store');

function book() {
  const ledger = new Ledger();
  ledger.addEntry({ name: 'Imran', type: 'credit', amount: 650 });
  return ledger;
}

test('Sarvam’s उद्धार needs a recipient and explicit currency to mean credit', () => {
  const ledger = book();
  const before = ledger.snapshot();
  for (const text of [
    'इमरान को 200 उद्धार', 'इमरान ने ₹200 उद्धार', 'इमरान को ₹200 उद्धार?',
    'इमरान को ₹200 उद्धार नहीं दिया', 'इमरान को ₹200 उद्धार कल देगा',
  ]) {
    handleUtterance({ text }, ledger);
    assert.deepEqual(ledger.snapshot(), before, text);
  }
  assert.equal(handleUtterance({ text: 'इमरान को ₹200 उद्धार।' }, ledger).action, 'credit');
  assert.equal(ledger.balanceOf('Imran'), 850);
});

test('future money and existing debts answer with the balance, even alongside entry words', () => {
  const ledger = book();
  const before = ledger.snapshot();
  for (const text of [
    ...['dega', 'degi', 'denge', 'dunga', 'dungi', 'dega na', 'de dega', 'lautayega',
      'chukayega', 'karega jama', 'jama karegi', 'chukayenge', 'de jayega'].map(verb => 'Imran ko 300 udhaar kal ' + verb),
    ...['देगा', 'देगी', 'देंगे', 'दूँगा', 'दूंगी', 'चुकाएगा', 'लौटाएगी', 'जमा करेंगे'].map(verb => 'इमरान को ३०० उधार कल ' + verb),
    'Imran ko 300 likh do kal dega', 'Imran 300 jama kar dunga', 'main Imran ko 300 dunga',
    'Imran will pay 300 on credit', 'Imran will give 300', 'Imran is going to pay 300',
    'Imran will take 300 on credit', 'Imran has to give me 300', 'Imran ko 300 udhaar dena hai',
    'Imran se 300 lene hain', 'इमरान से 300 लेने हैं', 'इमरान को 300 उधार देना है',
    'Imran ne pehle diya tha aur kal 300 dega', 'Imran said he had paid and will pay 300',
    'Imran ne bol diya 300 kal dega', 'Imran will have paid 300', 'sorry Imran ko 300 udhaar kal dega',
    'Imran ne 300 ke liye bol diya kal dega', 'Imran ne 300 kal dene ka vaada kar diya',
    'Ramesh took 300 and Imran ko kal dega', 'Imran ne 300 ka samaan liya aur kal 200 dega',
  ]) {
    const result = handleUtterance({ text, lang: 'en' }, ledger);
    assert.equal(result.action, 'balance', text);
    assert.equal(result.reply, 'Imran owes 650 rupees.', text);
    assert.equal(result.pending, null, text);
    assert.deepEqual(ledger.snapshot(), before, text);
  }
});

test('a completed transaction keeps its own direction when repayment is in the future', () => {
  for (const [text, action] of [
    ['Imran ko 300 udhaar diya, kal dega', 'credit'],
    ['Imran ko 300 de diya hai kal jama karega', 'credit'],
    ['Imran ne 300 ka samaan liya, kal wapas dega', 'credit'],
    ['Imran 300 ka maal le gaya, kal dega', 'credit'],
    ['इमरान 300 का सामान ले गया कल चुकाएगा', 'credit'],
    ['इमरान को 300 उधार दे दिया है, कल देगा', 'credit'],
    ['Imran took 300 on credit and will pay tomorrow', 'credit'],
    ['Imran took goods worth 300 on credit and will pay tomorrow', 'credit'],
    ['Imran bought rice on credit for 300 and will pay later', 'credit'],
    ['I have given Imran 300 on credit and he will pay tomorrow', 'credit'],
    ['Imran ko udhaar diya 300 woh kal dega', 'credit'],
    ['Imran has borrowed 300 and is going to pay later', 'credit'],
    ['Imran paid 300 and will pay the rest later', 'payment'],
    ['Imran ne 300 jama kiye, baaki kal dega', 'payment'],
  ]) {
    const ledger = book();
    const result = handleUtterance({ text }, ledger);
    assert.equal(result.action, action, text);
    assert.equal(ledger.balanceOf('Imran'), action === 'credit' ? 950 : 350, text);
  }
});

test('pending answers cannot turn a future payment or obligation into a new entry', () => {
  const ledger = book();
  const before = ledger.snapshot();
  const { pending } = handleUtterance({ text: 'Imran ko udhaar' }, ledger);
  assert.equal(handleUtterance({ text: 'I have to give Imran 100', pending }, ledger).action, 'ask');
  const lookup = handleUtterance({ text: 'Imram ko 300 udhaar kal dega' }, ledger);
  assert.equal(lookup.pending.intent, 'BALANCE');
  assert.equal(handleUtterance({ text: 'haan', pending: lookup.pending }, ledger).action, 'balance');
  assert.deepEqual(ledger.snapshot(), before);
});

test('consecutive bare numbers ask for one amount without suggesting a sum', () => {
  for (const text of [
    'इमरान दो तीन सौ रुपये उधार', 'Imran ko do teen sau udhaar', 'Imran ko char paanch sau udhaar',
    'Imran paid two and three hundred', 'Imran paid two fifty hundred',
    'Imran paid two three hundred', 'Imran paid six seven rupees', 'Imran ko ek do hazaar udhaar',
    'इमरान ने चार पाँच सौ जमा किए', 'Imran paid twenty thirty', 'Imran do teen',
    'Imran ko 2 hazaar teen char sau udhaar', 'Imran paid two thousand three four hundred',
    'Imran ko paanch paanch sau udhaar', 'sorry Imran ko do teen sau udhaar',
  ]) {
    const ledger = book();
    const before = ledger.snapshot();
    const result = handleUtterance({ text }, ledger);
    assert.equal(result.action, 'ask', text);
    assert.equal(result.pending.ask, 'amount', text);
    assert.equal(result.pending.amount, undefined, text);
    assert.deepEqual(ledger.snapshot(), before, text);
  }
});

test('a range stays unresolved across speech alternatives and follow-up questions', () => {
  const ledger = book();
  const before = ledger.snapshot();
  const first = handleUtterance({ text: 'Imran ko do teen sau udhaar', alternatives: ['Imran ko teen sau udhaar'] }, ledger);
  assert.equal(first.pending.ask, 'amount');
  const again = handleUtterance({ text: 'do teen sau', pending: first.pending }, ledger);
  assert.equal(again.pending.ask, 'amount');
  assert.deepEqual(ledger.snapshot(), before);
  const result = handleUtterance({ text: 'teen sau', pending: again.pending }, ledger);
  assert.equal(result.action, 'credit');
  assert.equal(ledger.balanceOf('Imran'), 950);
});

test('real spoken compounds keep their exact amounts', () => {
  for (const [words, amount] of [
    ['dhai sau', 250], ['sava do sau', 225], ['paune do sau', 175], ['do hazaar paanch sau', 2500],
    ['ek sau bees', 120], ['two fifty', 250], ['three seventy five', 375], ['twenty five hundred', 2500],
    ['two hundred and forty five', 245], ['दो हज़ार पाँच सौ', 2500], ['ഇരുനൂറ്റി അമ്പത്', 250],
  ]) {
    const ledger = book();
    const result = handleUtterance({ text: 'Imran ko ' + words + ' udhaar' }, ledger);
    assert.equal(result.action, 'credit', words);
    assert.equal(ledger.balanceOf('Imran'), 650 + amount, words);
  }
});

test('uncertain speech reads back the customer, amount and direction before writing', () => {
  for (const [lang, text, reply, action] of [
    ['hi', 'रमेश ने सौ रुपये दिए', 'Ramesh, ₹100 जमा — सही है?', 'payment'],
    ['hi', 'रमेश को सौ रुपये उधार', 'Ramesh, ₹100 उधार — सही है?', 'credit'],
    ['en', 'Ramesh paid 100', 'Ramesh paid ₹100 — right?', 'payment'],
    ['en', 'Ramesh took 100 on credit', '₹100 credit for Ramesh — right?', 'credit'],
  ]) {
    const ledger = new Ledger();
    ledger.addEntry({ name: 'रमेश', type: 'credit', amount: 400 });
    const before = ledger.snapshot();
    const ask = handleUtterance({ text, lang, uncertain: true }, ledger);
    assert.equal(ask.action, 'ask');
    assert.equal(ask.reply, reply);
    assert.equal(ask.entry, null);
    assert.equal(ask.pending.ask, 'entry');
    const pending = JSON.parse(JSON.stringify(ask.pending));
    assert.equal(handleUtterance({ text: 'hmm', lang, pending }, ledger).reply, reply);
    assert.equal(handleUtterance({ text: 'nahi', lang, pending }, ledger).action, 'cancelled');
    assert.deepEqual(ledger.snapshot(), before);
    const yes = handleUtterance({ text: 'haan', lang, pending }, ledger);
    assert.equal(yes.action, action);
    assert.equal(yes.pending, null);
    assert.equal(ledger.entries.length, 2);
    assert.equal(ledger.balanceOf('Ramesh'), action === 'credit' ? 500 : 300);
  }
});

test('uncertainty follows partial answers and a corrected amount until confirmed', () => {
  const ledger = book();
  const before = ledger.snapshot();
  const amount = handleUtterance({ text: 'Imran ko udhaar', uncertain: true }, ledger);
  const ask = handleUtterance({ text: 'do sau', pending: amount.pending }, ledger);
  assert.equal(ask.pending.ask, 'entry');
  const changed = handleUtterance({ text: 'nahi 300', pending: ask.pending }, ledger);
  assert.equal(changed.pending.amount, 300);
  assert.deepEqual(ledger.snapshot(), before);
  assert.equal(handleUtterance({ text: 'yes', pending: changed.pending }, ledger).action, 'credit');
  assert.equal(ledger.balanceOf('Imran'), 950);
});

test('uncertain full payments and new accounts read back the actual money', () => {
  const ledger = book();
  const full = handleUtterance({ text: 'Imran paid in full', lang: 'en', uncertain: true }, ledger);
  assert.equal(full.reply, 'Imran paid ₹650 — right?');
  assert.equal(ledger.balanceOf('Imran'), 650);
  assert.equal(handleUtterance({ text: 'हाँ', pending: full.pending }, ledger).action, 'payment');
  assert.equal(ledger.balanceOf('Imran'), 0);
  const fresh = handleUtterance({ text: 'Ramesh ko 250 udhaar', lang: 'en', uncertain: true }, ledger);
  assert.match(fresh.reply, /Ramesh/);
  assert.match(fresh.reply, /₹250/);
  assert.equal(ledger.findCustomer('Ramesh'), null);
  assert.equal(handleUtterance({ text: 'yes', pending: fresh.pending }, ledger).action, 'credit');
  assert.equal(ledger.balanceOf('Ramesh'), 250);
});

test('uncertain corrections amend only the entry read back', () => {
  const ledger = book();
  const ask = handleUtterance({ text: 'sorry 300', lang: 'en', uncertain: true }, ledger);
  assert.equal(ask.action, 'ask');
  assert.match(ask.reply, /₹300/);
  assert.equal(ledger.balanceOf('Imran'), 650);
  assert.equal(handleUtterance({ text: 'haan', pending: ask.pending }, ledger).action, 'corrected');
  assert.equal(ledger.balanceOf('Imran'), 300);
  assert.equal(ledger.entries.length, 1);
  const next = handleUtterance({ text: 'sorry jama', uncertain: true }, ledger);
  ledger.addEntry({ name: 'Imran', type: 'credit', amount: 50 });
  assert.equal(handleUtterance({ text: 'haan', pending: next.pending }, ledger).action, 'cancelled');
  assert.equal(ledger.balanceOf('Imran'), 350);
});

test('only boolean true requests read-back and it never upgrades a non-write', () => {
  const ledger = book();
  for (const text of ['Imran ka kitna baaki hai', 'Imran ko 300 udhaar kal dega']) {
    assert.equal(handleUtterance({ text, uncertain: true }, ledger).action, 'balance');
  }
  assert.equal(handleUtterance({ text: 'Imran paid do teen sau', uncertain: true }, ledger).pending.ask, 'amount');
  assert.equal(handleUtterance({ text: 'Imran ne nahi diye 100', uncertain: true }, ledger).action, 'negated');
  assert.equal(ledger.balanceOf('Imran'), 650);
  for (const uncertain of [false, 'true', 1]) {
    assert.equal(handleUtterance({ text: 'Imran paid 100', uncertain }, book()).action, 'payment');
  }
});

test('an unclear replacement amount stays attached to the correction through read-back', () => {
  const ledger = book();
  let pending;
  for (const text of ['sorry 300', 'nahi do teen sau', '200']) {
    const result = handleUtterance({ text, pending, uncertain: !pending }, ledger);
    assert.equal(result.action, 'ask');
    pending = result.pending;
    assert.equal(ledger.balanceOf('Imran'), 650);
  }
  assert.equal(handleUtterance({ text: 'haan', pending }, ledger).action, 'corrected');
  assert.equal(ledger.balanceOf('Imran'), 200);
  assert.equal(ledger.entries.length, 1);
});

test('agreeing on the name alone cannot authorize low-confidence money', () => {
  const ledger = book();
  const near = handleUtterance({ text: 'Imram ko 300 udhaar', uncertain: true }, ledger);
  assert.equal(near.pending.ask, 'confirm');
  const check = handleUtterance({ text: 'haan', pending: near.pending }, ledger);
  assert.equal(check.pending.ask, 'entry');
  assert.equal(check.pending.name, 'Imran');
  const changed = handleUtterance({ text: 'haan Imran 200', pending: check.pending }, ledger);
  assert.equal(changed.pending.amount, 200);
  assert.equal(ledger.balanceOf('Imran'), 650);
  assert.equal(handleUtterance({ text: 'haan', pending: changed.pending }, ledger).action, 'credit');
  assert.equal(ledger.balanceOf('Imran'), 850);
});

test('an uncertain undo cannot remove a saved entry', () => {
  const ledger = book();
  const before = ledger.snapshot();
  for (const text of ['undo', 'गलत']) {
    handleUtterance({ text, uncertain: true }, ledger);
    assert.deepEqual(ledger.snapshot(), before);
  }
});

test('a provisional yes cannot override another name, question or contrary alternative', () => {
  for (const command of ['Mohan ko 123 udhaar', 'Imram ko 123 udhaar']) {
    const ledger = book();
    const { pending } = handleUtterance({ text: command }, ledger);
    assert.ok(['entry', 'confirm'].includes(pending.ask));
    const before = structuredClone(ledger.toData());
    for (const reply of [{ text: 'yes Suresh' }, { text: 'haan?' }, { text: 'haan', alternatives: ['nahi'] }]) {
      const result = handleUtterance({ ...reply, pending }, ledger);
      assert.equal(result.action, 'ask');
      assert.deepEqual(ledger.toData(), before);
    }
    assert.equal(handleUtterance({ text: 'haan ji', pending }, ledger).action, 'credit');
  }
});
