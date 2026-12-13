'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLink, parseText, suggestions } = require('../public/upi');

test('a QR or pasted UPI payment link decodes the ID and shop name', () => {
  const link = ' UPI://PAY?pn=Ravi+%26+Sons&pa=Ravi.23%40OKAxis&am=1 ';
  const expected = { name: 'Ravi & Sons', upi: 'Ravi.23@okaxis' };
  assert.deepEqual(parseLink(link), expected);
  assert.deepEqual(parseText(link), expected);
  assert.deepEqual(parseLink('upi://pay?pa=shop@YBL'), { name: '', upi: 'shop@ybl' });
});

test('a long QR payee stays on one line and can still be encoded', () => {
  const name = 'A'.repeat(57) + '\nB🛒';
  const payee = parseLink('upi://pay?pa=shop@ybl&pn=' + encodeURIComponent(name));
  assert.equal(payee.name, 'A'.repeat(57) + ' B');
  assert.doesNotThrow(() => encodeURIComponent(payee.name));
});

test('a scan requires one valid pa and never takes an ID from another field', () => {
  for (const input of ['shop@ybl', 'https://pay?pa=shop@ybl', 'upi://pay?pn=shop@ybl',
    'upi://pay?pa=a@ybl&pn=shop@ybl', 'upi://pay?pa=shop@ybl&pa=other@ybl']) {
    assert.equal(parseLink(input), null);
  }
  assert.equal(parseText('upi://pay?pa=bad&pn=shop@ybl'), null);
});

test('pasted text preserves the local part and rejects partial or ambiguous matches', () => {
  assert.equal(parseText('  My.Store_2@IBL  ').upi, 'My.Store_2@ibl');
  assert.equal(parseText('UPI ID: Shop-9@YBL. Thank you!').upi, 'Shop-9@ybl');
  assert.equal(parseText('UPI: Shop-9@YBL').upi, 'Shop-9@ybl');
  for (const text of ['name@example.com', 'shop@ybl-extra', 'shop@@ybl', 'a@ybl', 'first@ybl or second@ibl']) {
    assert.equal(parseText(text), null);
  }
});

test('missing handles are suggested without selecting a payment address', () => {
  assert.equal(parseText('shop@'), null);
  assert.deepEqual(suggestions(' shop@ '), ['shop@ybl', 'shop@okaxis', 'shop@oksbi',
    'shop@okhdfcbank', 'shop@paytm', 'shop@ibl', 'shop@axl']);
  assert.deepEqual(suggestions('shop'), suggestions('shop@'));
  assert.deepEqual(suggestions('shop@ybl'), []);
});
