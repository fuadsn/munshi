'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseUtterance, INTENTS } = require('../src/parser');
const { extractAmount } = require('../src/numbers');
const { tokenize } = require('../src/normalize');
const { nameKey } = require('../src/translit');

const { CREDIT, PAYMENT, BALANCE, TOTAL, UNDO, HELP } = INTENTS;

function check(cases) {
  for (const [text, intent, name, amount] of cases) {
    const got = parseUtterance(text);
    assert.equal(got.intent, intent, `intent for: ${text}`);
    assert.equal(got.name, name, `name for: ${text}`);
    assert.equal(got.amount, amount, `amount for: ${text}`);
  }
}

test('Hindi in Devanagari, as Chrome returns it', () => {
  check([
    ['रमेश को 200 रुपये उधार', CREDIT, 'रमेश', 200],
    ['रमेश को ₹200 उधार दिया', CREDIT, 'रमेश', 200],
    ['रमेश को २०० रुपये उधार', CREDIT, 'रमेश', 200],
    ['रमेश ने 100 रुपये दिए', PAYMENT, 'रमेश', 100],
    ['सुनीता से 50 रुपये मिले', PAYMENT, 'सुनीता', 50],
    ['इमरान ने साढ़े तीन हज़ार रुपये जमा किए', PAYMENT, 'इमरान', 3500],
    ['शर्मा जी के खाते में ढाई सौ लिखो', CREDIT, 'शर्मा', 250],
    ['रमेश को दो सौ पचास रुपये उधार', CREDIT, 'रमेश', 250],
    ['रमेश का कितना बाकी है', BALANCE, 'रमेश', null],
    ['कुल कितना उधार है', TOTAL, null, null],
    ['पिछली एंट्री हटाओ', UNDO, null, null],
  ]);
});

test('Hinglish typed or heard in Latin script', () => {
  check([
    ['Ramesh ko 200 rupaye udhaar', CREDIT, 'Ramesh', 200],
    ['Ramesh ko 200 udhaar likh do', CREDIT, 'Ramesh', 200],
    ['Ramesh ne 100 diye', PAYMENT, 'Ramesh', 100],
    ['Ramesh ko 100 diye', CREDIT, 'Ramesh', 100],
    ['Ramesh se 100 liye', PAYMENT, 'Ramesh', 100],
    ['Sunita ne 2 hazaar wapas kiye', PAYMENT, 'Sunita', 2000],
    ['Ramesh Das ko do sau udhaar', CREDIT, 'Ramesh Das', 200],
    ['Ramesh ka kitna baaki hai', BALANCE, 'Ramesh', null],
    ['sabka hisaab batao', TOTAL, null, null],
    ['galat hai hatao', UNDO, null, null],
    ['madad', HELP, null, null],
  ]);
});

test('English', () => {
  check([
    ['Ramesh took 200 rupees on credit', CREDIT, 'Ramesh', 200],
    ['Ramesh paid 100 rupees', PAYMENT, 'Ramesh', 100],
    ['Ramesh gave 100', PAYMENT, 'Ramesh', 100],
    ['gave Ramesh 300 credit', CREDIT, 'Ramesh', 300],
    ['Received 500 from Sunita', PAYMENT, 'Sunita', 500],
    ['Add two hundred and fifty to Biju', CREDIT, 'Biju', 250],
    ['Rs. 1,200 credit for Abdul', CREDIT, 'Abdul', 1200],
    ['How much does Ramesh owe?', BALANCE, 'Ramesh', null],
    ["What is Suresh's balance", BALANCE, 'Suresh', null],
    ['What is the total outstanding?', TOTAL, null, null],
    ['Undo the last entry', UNDO, null, null],
  ]);
});

test('Malayalam, including case endings on the name', () => {
  check([
    ['രമേശിന് 200 രൂപ കടം', CREDIT, 'രമേശ്', 200],
    ['രാജുവിന് 500 രൂപ കടം കൊടുത്തു', CREDIT, 'രാജു', 500],
    ['സുമയ്ക്ക് 150 രൂപ കടം', CREDIT, 'സുമ', 150],
    ['ഹസ്സന്റെ കണക്കിൽ 250 രൂപ എഴുതൂ', CREDIT, 'ഹസ്സൻ', 250],
    ['തോമസ് 200 രൂപയുടെ സാധനം കടം വാങ്ങി', CREDIT, 'തോമസ്', 200],
    ['ബിജുവിന് ഇരുനൂറ്റി അമ്പത് രൂപ കടം', CREDIT, 'ബിജു', 250],
    ['രമേശ് 100 രൂപ തന്നു', PAYMENT, 'രമേശ്', 100],
    ['അനിലിൽ നിന്ന് 300 രൂപ കിട്ടി', PAYMENT, 'അനിൽ', 300],
    ['രമേശിന്റെ ബാക്കി എത്ര', BALANCE, 'രമേശ്', null],
    ['മേരിയുടെ ബാക്കി എത്രയാണ്', BALANCE, 'മേരി', null],
    ['ആകെ എത്ര കിട്ടാനുണ്ട്', TOTAL, null, null],
    ['അവസാനത്തെ എൻട്രി മായ്ക്കൂ', UNDO, null, null],
  ]);
});

test('the amount is the number next to the currency word', () => {
  check([['Ramesh ko 2 kilo cheeni 90 rupaye udhaar', CREDIT, 'Ramesh', 90]]);
});

test('incomplete sentences keep what they do carry', () => {
  check([
    ['Ramesh ko udhaar likho', CREDIT, 'Ramesh', null],
    ['udhaar', CREDIT, null, null],
    ['jama', PAYMENT, null, null],
    ['Ramesh 200', null, 'Ramesh', 200],
    ['200 rupaye', null, null, 200],
  ]);
});

test('"do" and "das" are numbers only with a multiplier or currency word', () => {
  const amount = (text, opts) => {
    const hit = extractAmount(tokenize(text), { isCurrency: (t) => t === 'rupaye', ...opts });
    return hit ? hit.value : null;
  };
  assert.equal(amount('likh do'), null);
  assert.equal(amount('do sau'), 200);
  assert.equal(amount('das rupaye'), 10);
  assert.equal(amount('do', { expectAmount: true }), 2);
  assert.equal(amount('dedh sau'), 150);
  assert.equal(amount('ek hazaar paanch sau'), 1500);
  assert.equal(amount('two hundred thousand'), 200000);
  assert.equal(amount('2 hazaar 500'), 2500);
});

test('one customer, three scripts, one account key', () => {
  assert.equal(nameKey('Ramesh'), nameKey('रमेश'));
  assert.equal(nameKey('Ramesh'), nameKey('രമേശ്'));
  assert.equal(nameKey('Lakshmi'), nameKey('लक्ष्मी'));
  assert.equal(nameKey('Fathima'), nameKey('ഫാത്തിമ'));
  assert.notEqual(nameKey('Sunita'), nameKey('Sunit'));
  assert.notEqual(nameKey('Mohan'), nameKey('Mahin'));
});
