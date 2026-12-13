'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { REPLY_KEYS, reply, shortReply, summaryReply, reminderText } = require('../src/replies');

function checkMalayalam(text) {
  assert.match(text, /[ഀ-ൿ]/);
  assert.doesNotMatch(text, /undefined|NaN|[ऀ-ॿ]/);
}

test('every Hindi reply has a Malayalam equivalent, including names in lists and suggestions', () => {
  const data = {
    name: 'रमेश', spoken: 'रमेश', suggestion: 'सुरेश', options: ['रमेश', 'सुरेश'],
    top: { name: 'रमेश', balance: 200 }, amount: 50, balance: 100, paid: 20, payment: 20, credit: 120,
    from: 150, to: 100, total: 300, count: 2, intent: 'PAYMENT', type: 'payment', kind: 'today',
  };
  for (const key of REPLY_KEYS) {
    checkMalayalam(reply('ml', key, data));
    checkMalayalam(reply('ml', key, { ...data, balance: -50, newAccount: true, isNew: true, type: 'credit', intent: 'CREDIT' }));
  }
  assert.match(reply('ml', 'payment', data), /Ramesh/);
  assert.match(reply('ml', 'balance', { name: 'McKay', balance: 0 }), /McKay/);
  checkMalayalam(shortReply('ml', data));
  checkMalayalam(reminderText('ml', { ...data, entries: [data], payUrl: 'https://example.com' }));
  for (const kind of ['today', 'yesterday', 'week', 'month', 'outstanding', 'all', 'top', 'overdue', 'allPaid']) {
    const report = ['all', 'top', 'overdue', 'allPaid'].includes(kind) ? { kind, customers: [data] } : { ...data, kind };
    for (const spoken of [false, true]) checkMalayalam(summaryReply('ml', report, spoken));
  }
});

const { Ledger } = require('../src/store');
const { handleUtterance } = require('../src/engine');

function conversation(name = 'Ramesh') {
  const book = new Ledger();
  book.addEntry({ name, type: 'credit', amount: 600 });
  book.addEntry({ name, type: 'payment', amount: 100 });
  let pending;
  function say(text, action, balance, options) {
    const before = book.toData().entries.map(e => ({ ...e }));
    const result = handleUtterance({ text, pending, lang: 'ml', ...options }, book);
    pending = result.pending;
    assert.equal(result.action, action, text + ' → ' + result.reply);
    assert.equal(book.balanceOf(name), balance, text);
    if (!['credit', 'payment', 'undone', 'opening'].includes(action)) assert.deepEqual(book.toData().entries, before, text);
    checkMalayalam(result.reply);
    if (result.short) checkMalayalam(result.short);
    return result;
  }
  return { book, say };
}

for (const [text, action, balance] of [
  ['രമേശിന് 200 രൂപ കടം', 'credit', 700],
  ['രമേശിനു ൨൫൦ രൂപ കടം കൊടുത്തു', 'credit', 750],
  ['രമേശ് ഇരുന്നൂറ് രൂപ കടം വാങ്ങി', 'credit', 700],
  ['രമേശിന് മുന്നൂറ് രൂപ പറ്റ്', 'credit', 800],
  ['രമേശിന് അഞ്ഞൂറ് രൂപ കടം', 'credit', 1000],
  ['രമേശിന് ആയിരം രൂപ കടം', 'credit', 1500],
  ['രമേശിന് ആയിരത്തി ഇരുനൂറ്റി അമ്പത് രൂപ കടം', 'credit', 1750],
  ['രമേശിന് ഇരുന്നൂറ്റി അമ്പത്തഞ്ച് രൂപ കടം', 'credit', 755],
  ['രമേശിന് നൂറ്റി ഇരുപത്തിരണ്ട് രൂപ കടം', 'credit', 622],
  ['രമേശിന് ₹75 കടം', 'credit', 575],
  ['രമേശ് നൂറ് രൂപ തന്നു', 'payment', 400],
  ['രമേശ് അമ്പത് രൂപ അടച്ചു', 'payment', 450],
  ['രമേശ് 120 തിരിച്ചു തന്നു', 'payment', 380],
  ['രമേശ് ഇരുനൂറ് രൂപ കൊടുത്തു തീർത്തു', 'payment', 300],
  ['രമേശ് 35 രൂപ തിരിച്ചുതന്നു', 'payment', 465],
  ['രമേശ് 60 രൂപ വരവ്', 'payment', 440],
  ['രമേശിന്റെ ബാക്കി എത്ര', 'balance', 500],
  ['രമേശ് എത്ര തരാനുണ്ട്', 'balance', 500],
  ['രമേശ് 100 രൂപ തന്നോ', 'balance', 500],
  ['രമേശ് 100 രൂപ അടച്ചോ', 'balance', 500],
  ['രമേശ് 200 രൂപ കടം വാങ്ങിയോ', 'balance', 500],
  ['രമേശിന് 200 കടം കൊടുത്തോ', 'balance', 500],
  ['രമേശിന് 200 കടം?', 'balance', 500],
  ['രമേശ് മുഴുവൻ തീർത്തോ', 'balance', 500],
  ['രമേശിന്റെ ബാക്കി 300 ആക്കൂ?', 'balance', 500],
  ['രമേശിന്റെ കടത്തിൽ നിന്ന് 50 കുറയ്ക്കണോ', 'balance', 500],
  ['രമേശ് 100 രൂപ തന്നു അല്ലേ', 'balance', 500],
  ['രമേശ് 200 രൂപ തന്നില്ല', 'negated', 500],
  ['രമേശ് അടച്ചില്ല', 'negated', 500],
  ['രമേശിന് 100 രൂപ കടം കൊടുത്തില്ല', 'negated', 500],
  ['രമേശ് കടം വാങ്ങിയില്ല', 'negated', 500],
  ['രമേശിന്റെ കടത്തിൽ നിന്ന് 50 കുറയ്ക്കരുത്', 'negated', 500],
  ['രമേശ് മുഴുവൻ തീർത്തില്ല', 'negated', 500],
  ['രമേശിന് 200 കടം വേണ്ട', 'negated', 500],
  ['രമേശ് 100 രൂപ നാളെ തരും', 'ask', 500],
  ['രമേശ് 100 രൂപ തന്നാൽ', 'ask', 500],
  ['രമേശിന് 100 രൂപ കടം കൊടുക്കും', 'ask', 500],
  ['രമേശിന് 100 തന്നു', 'ask', 500],
  ['രമേശ് 100 രൂപ കൊടുത്തു', 'ask', 500],
  ['രമേശ് 100 കടം 50 തന്നു', 'ask', 500],
  ['രമേശ് അഞ്ഞൂറ് ഇരുന്നൂറ് രൂപ തന്നു', 'ask', 500],
  ['രമേശ് നൂറ്റി രൂപ തന്നു', 'ask', 500],
  ['രമേശ് 10 കിലോ കടം', 'ask', 500],
  ['രമേശ് 100 രൂപ കടം തന്നു', 'ask', 500],
  ['രമേശ് 100 കടം സുരേഷിന്', 'ask', 500],
  ['രമേശിന്റെ ബാക്കി 200 300 ആക്കൂ', 'ask', 500],
  ['രമേശിന്റെ ബാക്കി 500 ആക്കൂ', 'balance', 500],
  ['മൊത്തം ബാക്കി', 'total', 500],
  ['ആകെ എത്ര കിട്ടാനുണ്ട്', 'total', 500],
  ['തെറ്റ്', 'undone', 600],
]) {
  test(text, () => conversation().say(text, action, balance));
}

test('paid so far is distinct from the remaining balance', () => {
  const { say } = conversation('रमेश');
  for (const text of ['രമേശ് ഇതുവരെ എത്ര തന്നു', 'രമേശ് എത്ര രൂപ അടച്ചിട്ടുണ്ട്', 'രമേശ് ഇതു വരെ എത്ര കൊടുത്തു']) {
    assert.match(say(text, 'balance', 500).reply, /Ramesh.*100.*500/);
  }
  assert.doesNotMatch(say('രമേശ് എത്ര തരാനുണ്ട്', 'balance', 500).reply, /100/);
  const { reminder } = say('രമേശിനെ ഓർമ്മിപ്പിക്കൂ', 'remind', 500);
  checkMalayalam(reminder.text);
  assert.match(reminder.text, /Ramesh.*കടം.*വരവ്.*ബാക്കി ₹500/s);
});

test('everyone, today and the total read the same ledger without changing it', () => {
  const { book, say } = conversation();
  book.addEntry({ name: 'സുമ', type: 'credit', amount: 125 });
  assert.deepEqual(say('എല്ലാവരുടെയും ബാക്കി', 'summary', 500).summary.customers,
    [{ name: 'Ramesh', balance: 500 }, { name: 'Suma', balance: 125 }]);
  assert.deepEqual(say('ഇന്നത്തെ കണക്ക്', 'summary', 500).summary, { kind: 'today', payment: 100, credit: 725, count: 3 });
  assert.match(say('മൊത്തം ബാക്കി എത്ര', 'total', 500).reply, /625/);
});

for (const [text, amount, yes, no, action, balance] of [
  ['രമേശിന്റെ കടത്തിൽ നിന്ന് 50 കുറയ്ക്കൂ', 50, 'അതെ', 'ഇല്ല', 'payment', 450],
  ['രമേശ് മുഴുവൻ തീർത്തു', 500, 'ശരി', 'വേണ്ട', 'payment', 0],
  ['രമേശിന്റെ ബാക്കി 300 ആക്കൂ', 200, 'ഉവ്വ്', 'അല്ല', 'payment', 300],
  ['രമേശിന്റെ ബാക്കി എണ്ണൂറ് ആക്കൂ', 300, 'ആം', 'വേണ്ട', 'credit', 800],
]) {
  test(text + ' → ' + no + ' / ' + yes, () => {
    const { say } = conversation();
    const check = say(text, 'ask', 500);
    assert.equal(check.pending.amount, amount);
    assert.equal(check.pending.intent, action.toUpperCase());
    assert.match(check.reply, action === 'payment' ? /വരവ്/ : /കടം/);
    if (text.includes('ആക്കൂ')) assert.ok(check.reply.includes('500 രൂപയിൽ നിന്ന് ' + balance + ' രൂപ'));
    say(no, 'cancelled', 500);
    say(text, 'ask', 500);
    say(yes, action, balance);
    say('തെറ്റ്', 'undone', 500);
  });
}

test('missing name, amount and direction can be supplied separately', () => {
  const { say } = conversation();
  say('രമേശിന് കടം', 'ask', 500);
  say('നൂറ് രൂപ', 'credit', 600);
  say('രമേശ് 50 രൂപ', 'ask', 600);
  say('വരവ്', 'payment', 550);
  say('കടത്തിൽ നിന്ന് 50 കുറയ്ക്കൂ', 'ask', 550);
  say('രമേശ്', 'ask', 550);
  say('അതെ', 'payment', 500);
  say('മുഴുവൻ തീർത്തു', 'ask', 500);
  say('രമേശ്', 'ask', 500);
  say('ശരി', 'payment', 0);
});

test('questions and denials cannot fill a slot, approve a read-back or undo money', () => {
  for (const text of ['അതെ?', 'ശരി ആണോ', 'തെറ്റോ', '200?', 'ഇല്ല 200', 'തന്നില്ല', 'രമേശ് 100 തന്നോ']) {
    const { say } = conversation();
    say('രമേശ് മുഴുവൻ തീർത്തു', 'ask', 500);
    say(text, text === 'തന്നില്ല' || text === 'ഇല്ല 200' ? 'negated' : text === 'രമേശ് 100 തന്നോ' ? 'balance' : 'ask', 500);
  }
  const { say } = conversation();
  say('രമേശിന് കടം', 'ask', 500);
  say('നൂറ് രൂപയാണോ', 'ask', 500);
  say('രമേശ് 200 തന്നു', 'negated', 500, { alternatives: ['രമേശ് 200 തന്നില്ല'] });
  say('രമേശ് 200 തന്നോ', 'balance', 500, { alternatives: ['രമേശ് 200 തന്നു'] });
});

test('the Malayalam screen has all translations and its examples work in the shipped bundle', () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const window = {};
  for (const file of ['i18n.js', 'core.js']) {
    vm.runInNewContext(fs.readFileSync(require.resolve('../public/' + file), 'utf8'), { window });
  }
  const { hi, ml } = window.MUNSHI_I18N;
  assert.deepEqual(Object.keys(ml).sort(), Object.keys(hi).sort());
  assert.equal(ml.speech, 'ml-IN');
  for (const [key, value] of Object.entries(ml)) {
    assert.equal(typeof value, typeof hi[key], key);
    if (key !== 'speech') checkMalayalam(String(typeof value === 'function' ? value(2, 300, 'Shop') : value));
  }
  const commands = ['credit', 'payment', 'ask', 'balance', 'total', 'remind', 'undone'];
  const { book } = conversation();
  for (const [i, text] of ml.examples.entries()) {
    const { result } = window.MunshiCore.handle({ lang: 'ml', text }, book.toData());
    assert.equal(result.action, commands[i], text);
    checkMalayalam(result.reply);
  }
  const opening = window.MunshiCore.handle({ lang: 'ml', text: ml.setupExample }, book.toData());
  assert.equal(opening.result.pending.intent, 'OPENING');
});

test('spoken variants and existing debt statements stay distinct', () => {
  const { say } = conversation();
  say('രമേശിന് ഇരുനൂറ്റമ്പത് രൂപ കടം', 'credit', 750);
  say('രമേശ് ഇന്ന് നൂറു രൂപ തന്നു', 'payment', 650);
  say('രമേശ് അമ്പതു രൂപ അടച്ചു', 'payment', 600);
  say('രമേശിന്റെ കടം 300 രൂപ', 'ask', 600);
  say('രമേശ് 10,00 രൂപ തന്നു', 'ask', 600);
  say('രമേശ് 50 പൈസ തന്നു', 'ask', 600);
});

test('a delayed yes cannot clear or adjust a balance that changed after the read-back', () => {
  // A full clear is dropped; a new balance is asked again from the balance as it is now. Nothing written either way.
  for (const [command, after] of [['രമേശ് മുഴുവൻ തീർത്തു', 'cancelled'], ['രമേശിന്റെ ബാക്കി 300 ആക്കൂ', 'ask']]) {
    const { book, say } = conversation();
    say(command, 'ask', 500);
    book.addEntry({ name: 'Ramesh', type: 'payment', amount: 75 });
    say('അതെ', after, 425);
  }
});
