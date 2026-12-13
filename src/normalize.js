'use strict';

/**
 * Text normalisation shared by the parser, the number reader and the lexicon.
 *
 * Speech-to-text engines return quite different surface forms for the same
 * sentence ("₹200", "200 रुपये", "२००", "Rs. 200/-"), so everything is folded
 * into one predictable shape before any matching happens.
 */

const DEVANAGARI_ZERO = 0x0966;
const MALAYALAM_ZERO = 0x0d66;

function normalizeText(input) {
  if (typeof input !== 'string') return '';
  let s = input.normalize('NFC').toLowerCase();

  // Older Malayalam keyboards encode a chillu as consonant + virama + ZWJ.
  const chillu = { ന: 'ൻ', ണ: 'ൺ', ര: 'ർ', ല: 'ൽ', ള: 'ൾ', ക: 'ൿ' };
  s = s.replace(/([നണരലളക])്\u200d/g, (_, letter) => chillu[letter]);

  // Zero-width joiners / non-joiners and BOM.
  s = s.replace(/[​-‍﻿]/g, '');
  // Devanagari nukta: "हज़ार" and "हजार" should be the same word.
  s = s.replace(/़/g, '');
  // Chandrabindu -> anusvara: "पाँच" and "पांच".
  s = s.replace(/ँ/g, 'ं');

  // Native digits -> ASCII digits.
  s = s.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - DEVANAGARI_ZERO));
  s = s.replace(/[൦-൯]/g, (d) => String(d.charCodeAt(0) - MALAYALAM_ZERO));

  // 1,200 -> 1200
  s = s.replace(/(\d),(?=\d)/g, '$1');
  // Currency symbols and abbreviations become the word "rupees".
  s = s.replace(/₹/g, ' rupees ');
  s = s.replace(/\brs\.?(?=\s*\d)/g, ' rupees ');
  s = s.replace(/(\d)\s*\/-/g, '$1 ');
  // English contractions: "he'd pay" -> "he would pay", "he'd paid" -> "he had
  // paid", "won't" -> "will not", "didn't" -> "did not", "she'll" -> "she will".
  s = s.replace(/\bwon[’'`]t\b/g, 'will not').replace(/\bcan[’'`]t\b/g, 'can not')
    .replace(/n[’'`]t\b/g, ' not').replace(/[’'`]ll\b/g, ' will')
    .replace(/[’'`]d(?=\s+(?:already\s+)?(?:\w+ed|paid|given|taken|sent|got|bought|been|done)\b)/g, ' had')
    .replace(/[’'`]d\b/g, ' would');
  // English possessive: "suresh's" -> "suresh".
  s = s.replace(/[’'`]s\b/g, ' ');

  // Drop punctuation (keeps letters, combining marks, digits and dots).
  s = s.replace(/[^\p{L}\p{M}\p{N}.\s]/gu, ' ');
  // Keep a dot only when it is a decimal point between two digits.
  s = s.replace(/\.(?!\d)/g, ' ').replace(/(?<!\d)\./g, ' ');

  // "200rs" -> "200 rs", "rs200" -> "rs 200".
  s = s.replace(/(\d)(?=\p{L})/gu, '$1 ').replace(/([\p{L}\p{M}])(?=\d)/gu, '$1 ');

  s = s.replace(/\s+/g, ' ').trim();
  // "सूरज ने 200 पे किया": English "pay" in Devanagari, before a finished "did".
  // पे is also "on" ("खाते पे कर दो", "नाम पे"), so only when no one is the
  // receiver (को), the speaker is not the payer and it is not an order ("कर दो").
  if (/(^| )(?:को|ko|नाम|naam|खाते|khate|khata|खाता|account|मैंने|मैने|maine|mene|हमने|humne|hamne|मैं|main|i|we|hum|हम)( |$)/.test(s)) return s;
  return s.replace(/(^| )(?:पे|pe)(?= (?:किया|किए|किये|kiya|kiye|कर दिया|कर दिए|kar diya|kar diye)(?: |$))/g, '$1pay');
}

function tokenize(input) {
  const s = normalizeText(input);
  return s ? s.split(' ') : [];
}

const isDigits = (t) => /^\d+(\.\d+)?$/.test(t);
const isMalayalam = (t) => /^[ഀ-ൿ]/.test(t);
const isDevanagari = (t) => /^[ऀ-ॿ]/.test(t);

module.exports = { normalizeText, tokenize, isDigits, isMalayalam, isDevanagari };
