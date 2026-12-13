'use strict';

const { Ledger } = require('./store');
const { bookName } = require('./translit');
const { UPI_ID } = require('./engine');

// Ignore JSON object key order, but never ignore a missing row or field.
// Compare against the store's bounded, normalized representation.
function sameData(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(b);
  return Object.keys(a).length === keys.length && keys.every(k => Object.hasOwn(a, k) && sameData(a[k], b[k]));
}

// The normal loader salvages partial books. A restore must be lossless,
// including names, entry IDs (used by corrections), notes and learned words.
function read(data) {
  const { ledger: saved, shop } = data || {};
  if (!shop || typeof shop !== 'object' || Array.isArray(shop) ||
      Object.keys(shop).some(k => !['name', 'upi'].includes(k) || typeof shop[k] !== 'string') ||
      shop.name?.length > 60 || /[\u0000-\u001f\u007f\ud800-\udfff]/u.test(shop.name || '') ||
      (shop.upi && !UPI_ID.test(shop.upi))) return null;

  const ledger = new Ledger();
  // Loading writes names in English letters (bookName): compare with that done.
  if (!ledger.restore(saved) || !sameData({ ...saved, customers: saved.customers.map((c) => ({ ...c, name: bookName(c.name) })) },
    ledger.toData())) return null;
  for (const c of ledger.customers.values()) {
    if (Ledger.keyFor(c.name) !== c.key || !Number.isFinite(Date.parse(c.createdAt))) return null;
  }
  let previous = 0;
  for (const e of ledger.entries) {
    if (!Number.isSafeInteger(e.id) || e.id <= previous || !Number.isFinite(Date.parse(e.at))) return null;
    previous = e.id;
  }
  return { ledger, shop };
}

const day = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});
const date = at => day.format(at);

// Quote free text, including embedded quotes and newlines. Keep a dictated
// note beginning with a formula character literal when opened in a spreadsheet.
function cell(text) {
  const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}

function csv(ledger) {
  const rows = ['date,name,type,amount (rupees),note'];
  for (const e of ledger.entries) {
    const name = ledger.customers.get(e.key).name;
    rows.push([date(Date.parse(e.at)), cell(name), e.type, (e.paise / 100).toFixed(2), cell(e.heard)].join(','));
  }
  return rows.join('\r\n') + '\r\n';
}

module.exports = { read, csv, date };
