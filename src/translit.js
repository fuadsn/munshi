'use strict';

/**
 * Cross-script name matching.
 *
 * A shopkeeper may say "रमेश" in Hindi mode today and "Ramesh" in English mode
 * tomorrow, and a Malayalam speaker will say "രമേശ്". All three must land on
 * the same ledger account, so every name is reduced to a script-independent
 * key: consonant skeleton + first vowel + final vowel.
 *
 *   Ramesh / रमेश / രമേശ്   -> "rms|a|"
 *   Sunita / सुनीता          -> "snt|u|a"
 *   Sunit  / सुनीत           -> "snt|u|"     (a different person)
 */

const { normalizeText } = require('./normalize');

const DEV_CONSONANTS = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'f', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h', ळ: 'l',
};
const DEV_VOWELS = { अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ऋ: 'ri', ए: 'e', ऐ: 'e', ओ: 'o', औ: 'o', ऑ: 'o' };
const DEV_SIGNS = { 'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri', 'े': 'e', 'ै': 'e', 'ो': 'o', 'ौ': 'o', 'ॉ': 'o' };
const DEV_VIRAMA = '्';

const MAL_CONSONANTS = {
  ക: 'k', ഖ: 'kh', ഗ: 'g', ഘ: 'gh', ങ: 'n', ച: 'ch', ഛ: 'chh', ജ: 'j', ഝ: 'jh', ഞ: 'n',
  ട: 't', ഠ: 'th', ഡ: 'd', ഢ: 'dh', ണ: 'n', ത: 'th', ഥ: 'th', ദ: 'd', ധ: 'dh', ന: 'n',
  പ: 'p', ഫ: 'f', ബ: 'b', ഭ: 'bh', മ: 'm', യ: 'y', ര: 'r', ല: 'l', വ: 'v',
  ശ: 'sh', ഷ: 'sh', സ: 's', ഹ: 'h', ള: 'l', ഴ: 'l', റ: 'r',
};
const MAL_CHILLU = { 'ൻ': 'n', 'ൺ': 'n', 'ർ': 'r', 'ൽ': 'l', 'ൾ': 'l', 'ൿ': 'k' };
const MAL_VOWELS = { അ: 'a', ആ: 'a', ഇ: 'i', ഈ: 'i', ഉ: 'u', ഊ: 'u', എ: 'e', ഏ: 'e', ഐ: 'e', ഒ: 'o', ഓ: 'o', ഔ: 'o' };
const MAL_SIGNS = { 'ാ': 'a', 'ി': 'i', 'ീ': 'i', 'ു': 'u', 'ൂ': 'u', 'ൃ': 'ru', 'െ': 'e', 'േ': 'e', 'ൈ': 'e', 'ൊ': 'o', 'ോ': 'o', 'ൗ': 'o', 'ൌ': 'o' };
const MAL_VIRAMA = '്';

function indicToLatin(word, { consonants, vowels, signs, virama, chillu = {}, dropFinalSchwa }) {
  const chars = Array.from(word);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const next = chars[i + 1];
    if (consonants[c]) {
      out += consonants[c];
      if (next === virama) { i++; continue; }
      if (next && signs[next]) { out += signs[next]; i++; continue; }
      // Hindi drops the inherent vowel at the end of a word ("रमेश" = Ramesh),
      // Malayalam keeps it ("സുമ" = Suma).
      const atEnd = i === chars.length - 1;
      if (!(dropFinalSchwa && atEnd)) out += 'a';
    } else if (vowels[c]) {
      out += vowels[c];
    } else if (chillu[c]) {
      out += chillu[c];
    } else if (c === 'ं') {
      out += 'n';
    } else if (c === 'ം') {
      out += 'm';
    } else if (/[a-z]/.test(c)) {
      out += c;
    }
  }
  return out;
}

/** Rough romanisation of one word in any supported script. */
function toLatin(word) {
  const w = normalizeText(word);
  if (/[ऀ-ॿ]/.test(w)) {
    return indicToLatin(w, {
      consonants: DEV_CONSONANTS, vowels: DEV_VOWELS, signs: DEV_SIGNS,
      virama: DEV_VIRAMA, dropFinalSchwa: true,
    });
  }
  if (/[ഀ-ൿ]/.test(w)) {
    // Conjuncts that are not pronounced the way they are spelt.
    const fixed = w.replace(/ന്റ/g, 'ന്ട').replace(/റ്റ/g, 'ട്ട');
    return indicToLatin(fixed, {
      consonants: MAL_CONSONANTS, vowels: MAL_VOWELS, signs: MAL_SIGNS,
      virama: MAL_VIRAMA, chillu: MAL_CHILLU, dropFinalSchwa: false,
    });
  }
  return w.replace(/[^a-z]/g, '');
}

function wordKey(word) {
  let w = toLatin(word);
  if (!w) return '';
  w = w
    .replace(/x/g, 'ks')
    .replace(/ph/g, 'f')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/c(?!h)/g, 'k')
    // Aspiration is spelt inconsistently across scripts: bh/b, th/t, sh/s ...
    .replace(/([bcdgjkpst])h+/g, '$1')
    .replace(/aa/g, 'a').replace(/ee|ii/g, 'i').replace(/oo|uu/g, 'u')
    .replace(/ai/g, 'e').replace(/au|ou/g, 'o')
    .replace(/([^aeiou])y$/, '$1i')
    .replace(/(.)\1+/g, '$1');
  const firstVowel = (w.match(/[aeiou]/) || [''])[0];
  const finalVowel = /[aeiou]$/.test(w) ? w.slice(-1) : '';
  const skeleton = w.replace(/[aeiou]/g, '');
  return `${skeleton}|${firstVowel}|${finalVowel}`;
}

/** Script-independent key for a (possibly multi-word) customer name. */
function nameKey(name) {
  return normalizeText(name).split(' ').map(wordKey).filter(Boolean).join(' ');
}

/** Latin form used for "did you mean" suggestions. */
function latinName(name) {
  return normalizeText(name).split(' ').map(toLatin).filter(Boolean).join(' ');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = tmp;
    }
  }
  return prev[b.length];
}

module.exports = { toLatin, nameKey, latinName, levenshtein };
