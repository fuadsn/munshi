'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { buildReminder } = require('../src/engine');

function reminder(shopName, name, lang) {
  return buildReminder({ name, balance: 150.25 }, {
    shopName, lang, upiId: 'store@ybl', payBase: 'https://munshi.example',
  });
}

// Run the actual payment page, including its browser bundle, without a UPI app.
function openPay(url) {
  const children = [];
  const document = {
    getElementById: () => ({ appendChild: child => children.push(child) }),
    createElement: tag => ({ tag, addEventListener() {} }),
  };
  const context = vm.createContext({ document, location: new URL(url), URLSearchParams, window: {} });
  const html = fs.readFileSync(require.resolve('../public/pay.html'), 'utf8');
  for (const [, src, inline] of html.matchAll(/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g)) {
    vm.runInContext(src ? fs.readFileSync(require.resolve('../public' + src), 'utf8') : inline, context);
  }
  return children;
}

function checkPage(url, expected) {
  const elements = openPay(url);
  assert.ok(elements.some(n => n.textContent?.endsWith('Note: ' + expected)));
  const link = elements.find(n => n.tag === 'a').href;
  assert.ok(link.startsWith('upi://pay?'));
  assert.ok(link.endsWith('&tn=' + encodeURIComponent(expected)));
  const query = new URL(link).searchParams;
  assert.deepEqual(query.getAll('tn'), [expected]);
  assert.deepEqual(query.getAll('pa'), ['store@ybl']);
  assert.deepEqual(query.getAll('am'), ['150.25']);
  assert.equal(query.get('cu'), 'INR');
  assert.equal(query.get('pn'), new URL(url).searchParams.get('pn') || 'store@ybl');
}

for (const [shop, name, expected] of [
  ['मेरी दुकान', 'रमेश कुमार', 'Meri Dukan - Ramesh Kumar udhaar'],
  ['R & S. #७', 'ईशा @A-2', 'R S. 7 - Isha A-2 udhaar'],
  ['K'.repeat(60), 'Sita', 'K'.repeat(36) + ' - Sita udhaar'],
  ['Big Shop', 'R'.repeat(60), 'R'.repeat(43) + ' udhaar'],
  ['My Shop', 'McKay', 'McKay udhaar'],
]) {
  test('WhatsApp and UPI carry the same Latin note in both languages: ' + expected, () => {
    for (const lang of ['hi', 'en']) {
      const { payUrl, url } = reminder(shop, name, lang);
      assert.ok(new URL(url).searchParams.get('text').endsWith(payUrl));
      assert.ok(payUrl.endsWith('&tn=' + encodeURIComponent(expected)));
      checkPage(payUrl, expected);
    }
  });
}

test('pay page revalidates edited notes and supports links without a note', () => {
  const url = new URL(reminder('Kirana', 'Ramesh', 'hi').payUrl);
  url.searchParams.delete('tn');
  checkPage(url, 'Khata payment');
  for (const [raw, expected] of [
    ['!?💳 /', 'Khata payment'],
    ['  R&S – सुनीता udhaar ', 'RS - Sunita udhaar'],
    ['A'.repeat(90) + ' - Ramesh udhaar', 'A'.repeat(34) + ' - Ramesh udhaar'],
    ['Z'.repeat(70), 'Z'.repeat(50)],
    ['A"<> &pa=other@upi&am=900#', 'A paotherupiam900'],
  ]) {
    url.searchParams.set('tn', raw);
    checkPage(url, expected);
  }
  url.searchParams.set('am', '-100');
  assert.ok(!openPay(url).some(n => n.tag === 'a'));
});
