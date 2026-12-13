'use strict';

const { nameForReply } = require('./translit');

const LIMIT = 50;
const DEFAULT_NOTE = 'Khata payment';
const SEPARATOR = ' - ';
const SUFFIX = ' udhaar';

// Only transliterate Devanagari runs. Leave initials, digits and Latin casing intact.
function clean(text) {
  return (text || '').replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966))
    .replace(/[\u0900-\u097f]+/g, word => nameForReply(word, 'en'))
    .replace(/–/g, '-').replace(/[^a-zA-Z0-9 .-]/g, '').replace(/ +/g, ' ').trim();
}

function paymentNote(shop, name) {
  const customer = clean(name).slice(0, LIMIT - SUFFIX.length).trimEnd();
  if (!/[a-zA-Z0-9]/.test(customer)) return DEFAULT_NOTE;
  const tail = customer + SUFFIX;
  const room = Math.max(0, LIMIT - tail.length - SEPARATOR.length);
  const prefix = clean(shop).slice(0, room).trimEnd();
  return prefix ? prefix + SEPARATOR + tail : tail;
}

// Recheck even hand-edited links. Preserve the customer in an overlong reminder.
function validateNote(raw) {
  const text = clean(raw);
  if (text.endsWith(SUFFIX)) {
    const body = text.slice(0, -SUFFIX.length);
    const split = body.lastIndexOf(SEPARATOR);
    return split < 0 ? paymentNote('', body) : paymentNote(body.slice(0, split), body.slice(split + SEPARATOR.length));
  }
  const note = text.slice(0, LIMIT).trimEnd();
  return /[a-zA-Z0-9]/.test(note) ? note : DEFAULT_NOTE;
}

module.exports = { paymentNote, validateNote };
