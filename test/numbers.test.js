'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseUtterance } = require('../src/parser');
const { handleUtterance } = require('../src/engine');
const { Ledger } = require('../src/store');
require('../public/core');

test('romanised Hindi 1–100 in money phrases', () => {
  const words = `
    ek do teen chaar paanch chhe saat aath nau das
    gyarah barah terah chaudah pandrah solah satrah atharah unnis bees
    ikkis bais teis chaubis pachis chhabbis sattais atthais untis tees
    iktis battis taintis chauntis paintis chhattis saintis adtis untalis chalis
    iktalis bayalis taintalis chawalis paintalis chhiyalis saintalis adtalis unchas pachas
    ikyavan bavan tirpan chauvan pachpan chhappan sattavan atthavan unsath saath
    iksath basath tirsath chaunsath painsath chhiyasath sadsath adsath unhattar sattar
    ikhattar bahattar tihattar chauhattar pachattar chhihattar satahattar athahattar unyasi assi
    ikyasi bayasi tirasi chaurasi pachasi chhiyasi sattasi atthasi navasi nabbe
    ikyanve banve tiranve chauranve panchanve chhiyanve sattanve atthanve ninyanve sau
  `.trim().split(/\s+/);
  assert.equal(words.length, 100);
  for (const [i, word] of words.entries()) {
    const frame = parseUtterance(`Ramesh ko ${word} rupaye udhaar`);
    assert.deepEqual([frame.intent, frame.name, frame.amount, frame.conflicts], ['CREDIT', 'Ramesh', i + 1, []], word);
  }
  for (const [word, n] of Object.entries({
    ikkees: 21, chaubees: 24, untaalees: 39, ikyawan: 51, chappan: 56, sattawan: 57, ninyanwe: 99,
  })) assert.equal(parseUtterance(word + ' rupaye').amount, n, word);
});

test('English words transcribed in Devanagari use English number composition', () => {
  const units = 'वन टू थ्री फोर फाइव सिक्स सेवन एट नाइन टेन इलेवन ट्वेल्व थर्टीन फोर्टीन फिफ्टीन सिक्सटीन सेवेंटीन एटीन नाइनटीन';
  const tens = 'ट्वेंटी थर्टी फोर्टी फिफ्टी सिक्सटी सेवेंटी एटी नाइंटी';
  for (const [i, word] of units.split(' ').entries()) assert.equal(parseUtterance(word).amount, i + 1, word);
  for (const [i, word] of tens.split(' ').entries()) assert.equal(parseUtterance(word + ' थ्रि').amount, (i + 2) * 10 + 3, word);
  for (const [words, amount] of [
    ['टू थाउजेंड फाइव हंड्रेड', 2500], ['वन थाउज़ेंड', 1000], ['ट्वेंटी तू', 22],
    ['थ्री हंड्रेड एंड फिफ्टी वन', 351], ['तू रुपीज़', 2], ['रूपी तू', 2], ['तू सौ', 200],
  ]) {
    assert.equal(parseUtterance(words).amount, amount, words);
    assert.equal(MunshiCore.parse(words).amount, amount, words);
  }
});

test('तू alone cannot answer even an explicit amount prompt', () => {
  const ledger = new Ledger({ seedDemo: true });
  const before = ledger.toData();
  const { pending } = handleUtterance({ text: 'रमेश को उधार' }, ledger);
  assert.equal(pending.ask, 'amount');
  for (const text of ['तू', 'तू बोल', 'रमेश को तू उधार', 'तू बता कितने रुपये']) {
    assert.equal(parseUtterance(text, { expectAmount: true }).amount, null, text);
    handleUtterance({ text, pending }, ledger);
    assert.deepEqual(ledger.toData(), before);
  }
});

test('shop totals and Vosk Hinglish write the intended customer, direction and paise', () => {
  for (const [text, name, type, amount] of [
    ['रमेश को तू हंड्रेड रूपी उद्धार', 'Ramesh', 'credit', 200],
    ['सुरेश ने हंड्रेड रुपये दिए', 'Suresh', 'payment', 100],
    ['Ramesh ko do theli doodh kul chhappan rupaye udhaar', 'Ramesh', 'credit', 56],
  ]) {
    const ledger = new Ledger();
    ledger.addEntry({ name, type: 'credit', amount: 500 });
    handleUtterance({ text }, ledger);
    assert.equal(ledger.entries.length, 2, text);
    const row = ledger.entries.at(-1);
    assert.deepEqual([row.key, row.type, row.paise], [Ledger.keyFor(name), type, amount * 100]);
  }
});
