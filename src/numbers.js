'use strict';

/**
 * Reads spoken amounts: digits first, then number words in English, Hindi
 * (Devanagari and romanised) and Malayalam.
 *
 * Examples that resolve correctly:
 *   "200", "₹1,200", "2 hazaar", "do sau pachas", "ढाई सौ", "साढ़े तीन हज़ार",
 *   "two hundred and fifty", "ഇരുനൂറ്റി അമ്പത്"
 */

const { normalizeText, isDigits } = require('./normalize');

function table(pairs) {
  const map = new Map();
  for (const [words, value] of pairs) {
    for (const w of words.split(/\s+/)) {
      const key = normalizeText(w);
      if (key) map.set(key, value);
    }
  }
  return map;
}

// Hindi 1..99 in Devanagari, index = value.
const HINDI_1_TO_99 = [
  '', 'एक', 'दो', 'तीन', 'चार', 'पांच', 'छह', 'सात', 'आठ', 'नौ', 'दस',
  'ग्यारह', 'बारह', 'तेरह', 'चौदह', 'पंद्रह', 'सोलह', 'सत्रह', 'अठारह', 'उन्नीस', 'बीस',
  'इक्कीस', 'बाईस', 'तेईस', 'चौबीस', 'पच्चीस', 'छब्बीस', 'सत्ताईस', 'अट्ठाईस', 'उनतीस', 'तीस',
  'इकतीस', 'बत्तीस', 'तैंतीस', 'चौंतीस', 'पैंतीस', 'छत्तीस', 'सैंतीस', 'अड़तीस', 'उनतालीस', 'चालीस',
  'इकतालीस', 'बयालीस', 'तैंतालीस', 'चौवालीस', 'पैंतालीस', 'छियालीस', 'सैंतालीस', 'अड़तालीस', 'उनचास', 'पचास',
  'इक्यावन', 'बावन', 'तिरपन', 'चौवन', 'पचपन', 'छप्पन', 'सत्तावन', 'अट्ठावन', 'उनसठ', 'साठ',
  'इकसठ', 'बासठ', 'तिरसठ', 'चौंसठ', 'पैंसठ', 'छियासठ', 'सड़सठ', 'अड़सठ', 'उनहत्तर', 'सत्तर',
  'इकहत्तर', 'बहत्तर', 'तिहत्तर', 'चौहत्तर', 'पचहत्तर', 'छिहत्तर', 'सतहत्तर', 'अठहत्तर', 'उन्यासी', 'अस्सी',
  'इक्यासी', 'बयासी', 'तिरासी', 'चौरासी', 'पचासी', 'छियासी', 'सत्तासी', 'अट्ठासी', 'नवासी', 'नब्बे',
  'इक्यानवे', 'बानवे', 'तिरानवे', 'चौरानवे', 'पंचानवे', 'छियानवे', 'सत्तानवे', 'अट्ठानवे', 'निन्यानवे',
];

const ENGLISH = [
  ['zero', 0], ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5],
  ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10],
  ['eleven', 11], ['twelve', 12], ['thirteen', 13], ['fourteen', 14], ['fifteen', 15],
  ['sixteen', 16], ['seventeen', 17], ['eighteen', 18], ['nineteen', 19],
  ['twenty', 20], ['thirty', 30], ['forty fourty', 40], ['fifty', 50],
  ['sixty', 60], ['seventy', 70], ['eighty', 80], ['ninety', 90],
];
const ENGLISH_VALUES = table(ENGLISH);

const ADDITIVE = table([
  ...ENGLISH,
  // Hindi, romanised (the forms people actually type and STT actually emits)
  ['shunya', 0], ['ek', 1], ['do', 2], ['teen tin', 3], ['char chaar', 4],
  ['panch paanch', 5], ['chhe che chah chhah', 6], ['saat', 7], ['aath ath', 8],
  ['nau', 9], ['das dus', 10], ['gyarah gyaarah', 11], ['barah baarah', 12],
  ['terah', 13], ['chaudah', 14], ['pandrah', 15], ['solah', 16], ['satrah', 17],
  ['atharah', 18], ['unnis unees', 19], ['bees bis', 20], ['pachees pachis pacchis', 25],
  ['tees tis', 30], ['chalis chaalis chalees', 40], ['pachas pachaas', 50],
  ['saath', 60], ['sattar', 70], ['pachattar pachhattar', 75], ['assi', 80], ['nabbe', 90],

  // Hindi, Devanagari extras and spelling variants
  ['शून्य', 0], ['छः छे', 6], ['पन्द्रह', 15],
  ...HINDI_1_TO_99.map((w, i) => [w, i]).filter(([w]) => w),

  // Malayalam (standalone and combining forms are simply added together)
  ['ഒന്ന്', 1], ['രണ്ട്', 2], ['മൂന്ന്', 3], ['നാല്', 4], ['അഞ്ച്', 5],
  ['ആറ്', 6], ['ഏഴ്', 7], ['എട്ട്', 8], ['ഒമ്പത് ഒൻപത്', 9], ['പത്ത്', 10],
  ['പതിനൊന്ന്', 11], ['പന്ത്രണ്ട്', 12], ['പതിമൂന്ന്', 13], ['പതിനാല്', 14],
  ['പതിനഞ്ച്', 15], ['പതിനാറ്', 16], ['പതിനേഴ്', 17], ['പതിനെട്ട്', 18],
  ['പത്തൊമ്പത് പത്തൊൻപത്', 19], ['ഇരുപത്', 20], ['ഇരുപത്തിയഞ്ച് ഇരുപത്തഞ്ച്', 25],
  ['മുപ്പത്', 30], ['നാല്പത് നാൽപത് നാൽപ്പത്', 40], ['അമ്പത്', 50], ['അറുപത്', 60],
  ['എഴുപത്', 70], ['എൺപത്', 80], ['തൊണ്ണൂറ്', 90],
  ['നൂറ് നൂറ്റി', 100], ['ഇരുനൂറ് ഇരുന്നൂറ് ഇരുനൂറ്റി ഇരുന്നൂറ്റി', 200],
  ['മുന്നൂറ് മുന്നൂറ്റി', 300], ['നാനൂറ് നാന്നൂറ് നാനൂറ്റി', 400],
  ['അഞ്ഞൂറ് അഞ്ഞൂറ്റി', 500], ['അറുനൂറ് അറുന്നൂറ് അറുനൂറ്റി', 600],
  ['എഴുനൂറ് എഴുന്നൂറ് എഴുനൂറ്റി', 700], ['എണ്ണൂറ് എണ്ണൂറ്റി', 800],
  ['തൊള്ളായിരം തൊള്ളായിരത്തി', 900], ['ആയിരം ആയിരത്തി', 1000],
  ['രണ്ടായിരം രണ്ടായിരത്തി', 2000], ['മൂവായിരം മൂവായിരത്തി', 3000],
  ['നാലായിരം നാലായിരത്തി', 4000], ['അയ്യായിരം അയ്യായിരത്തി', 5000],
  ['പതിനായിരം', 10000],
]);

const MULTIPLIER = table([
  ['hundred hundreds sau सौ', 100],
  ['thousand thousands k hazaar hazar hajar hajaar हज़ार', 1000],
  ['lakh lakhs lac laakh लाख ലക്ഷം', 100000],
]);

// "dedh sau" = 150, "dhai hazaar" = 2500
const FRACTION = table([
  ['dedh derh डेढ़', 1.5],
  ['dhai adhai ढाई अढ़ाई', 2.5],
]);

// Words that shift the number after them: "saadhe teen sau" = 350,
// "sava do sau" = 225, "sava sau" = 125, "paune do sau" = 175.
const OFFSET = table([
  ['saadhe sadhe sarhe saade sade saarhe साढ़े साड़े', 0.5],
  ['sava sawa सवा', 0.25],
  ['paune pone paune पौने', -0.25],
]);

/**
 * Words that are numbers but far more often something else:
 * "do" (give), "ek" (a), "das" (a surname). They only count as an amount when
 * a multiplier or a currency word sits next to them.
 */
const AMBIGUOUS = new Set(
  ['ek', 'do', 'das', 'dus', 'saath', 'tin', 'char', 'che', 'ath', 'bis', 'tis',
    'one', 'एक', 'दो', 'ഒന്ന്'].map(normalizeText),
);

const isNumberWord = (t) =>
  ADDITIVE.has(t) || MULTIPLIER.has(t) || FRACTION.has(t) || OFFSET.has(t);

function readNumberWords(tokens, start) {
  let total = 0;
  let current = 0;
  let fraction = null;
  let offset = 0;
  let sawWord = false;
  let sawMultiplier = false;
  let onlyAmbiguous = true;
  let range = false;
  let shorthand = false;
  let i = start;

  for (; i < tokens.length; i++) {
    const t = tokens[i];
    if (ADDITIVE.has(t)) {
      const v = ADDITIVE.get(t);
      const prev = i > start ? ADDITIVE.get(tokens[i - 1]) : undefined;
      if (prev !== undefined) {
        // Hindi 1–99 are whole words. English can join tens and units or
        // omit "hundred" in "two fifty" and "three seventy five".
        const english = ENGLISH_VALUES.has(tokens[i - 1]) && ENGLISH_VALUES.has(t);
        const tensUnits = english && prev >= 20 && v >= 1 && v <= 9;
        // Malayalam has words for hundreds and thousands with smaller tails.
        const tail = prev >= 100 && v < prev;
        if (english && i === start + 1 && prev >= 1 && prev <= 9 && v >= 10) {
          current *= 100;
          shorthand = true;
        } else if (!tensUnits && !tail) {
          // Consume the whole span so "do teen sau" has neither a guessed
          // value nor a leftover word that could become a customer name.
          range = true;
        }
      }
      current += v;
      sawWord = true;
      if (!AMBIGUOUS.has(t)) onlyAmbiguous = false;
    } else if (MULTIPLIER.has(t)) {
      const m = MULTIPLIER.get(t);
      if (shorthand) range = true; // "two fifty hundred" has an extra scale
      if (fraction !== null) {
        total += fraction * m;
        fraction = null;
      } else {
        let base = current || 1;
        if (offset) { base += offset; offset = 0; }
        if (m === 100) current = base * 100;
        else { total += base * m; current = 0; }
      }
      sawWord = true;
      sawMultiplier = true;
      onlyAmbiguous = false;
    } else if (FRACTION.has(t)) {
      fraction = FRACTION.get(t);
      sawWord = true;
      onlyAmbiguous = false;
    } else if (OFFSET.has(t)) {
      offset = OFFSET.get(t);
      sawWord = true;
      onlyAmbiguous = false;
    } else if (t === 'and' && sawWord && isNumberWord(tokens[i + 1])) {
      // "two hundred and fifty" is one amount; "two and three" is not.
      if (ADDITIVE.get(tokens[i - 1]) < 100) range = true;
    } else {
      break;
    }
  }

  if (!sawWord) return null;
  if (fraction !== null) total += fraction;
  if (offset) current = (current || 1) + offset;
  return { value: range ? null : total + current, start, end: i - 1, sawMultiplier, onlyAmbiguous };
}

/**
 * Finds the rupee amount in a token list.
 * A number followed by a unit ("2 kilo") is a quantity, never the amount.
 * `groups` counts the separate amounts heard, so "200 udhaar 50 jama" can be
 * told apart from "200".
 * A range has a span but no usable value, even alongside a digit amount.
 * @returns {{value:number|null,start:number,end:number,nearCurrency:boolean,sawMultiplier:boolean,groups:number}|null}
 */
function extractAmount(tokens, { isCurrency = () => false, isUnit = () => false, expectAmount = false } = {}) {
  const used = new Set();
  // 1. Digits. If there are several ("2 kilo cheeni 90 rupaye"), prefer the
  //    one sitting next to a currency word.
  const digitHits = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!isDigits(tokens[i])) continue;
    let value = Number(tokens[i]);
    let end = i;
    if (MULTIPLIER.has(tokens[i + 1])) {
      const m = MULTIPLIER.get(tokens[i + 1]);
      value *= m;
      end = i + 1;
      // "2 hazaar 500" / "2 hazaar 5 sau" / "2 hazaar paanch sau"
      const next = isDigits(tokens[end + 1]) ? Number(tokens[end + 1]) : null;
      const m2 = MULTIPLIER.get(tokens[end + 2]);
      if (next !== null && m2 && m2 < m && next * m2 < m) {
        value += next * m2;
        end += 2;
      } else if (next !== null && next < m) {
        value += next;
        end += 1;
      } else {
        const tail = readNumberWords(tokens, end + 1);
        if (tail && tail.value > 0 && tail.value < m && !tail.onlyAmbiguous) {
          value += tail.value;
          end = tail.end;
        }
      }
    }
    for (let k = i; k <= end; k++) used.add(k);
    if (!isUnit(tokens[end + 1])) {
      const nearCurrency = isCurrency(tokens[end + 1]) || isCurrency(tokens[i - 1]);
      digitHits.push({ value, start: i, end, nearCurrency, sawMultiplier: end > i });
    }
    i = end;
  }

  // 2. Number words.
  const wordHits = [];
  for (let i = 0; i < tokens.length; i++) {
    if (used.has(i)) continue;
    const r = readNumberWords(tokens, i);
    if (!r) continue;
    i = r.end;
    if (isUnit(tokens[r.end + 1])) continue;
    const nearCurrency = isCurrency(tokens[r.end + 1]) || isCurrency(tokens[r.start - 1]);
    if (r.value === null) return { ...r, nearCurrency, groups: 1 };
    const trusted = r.sawMultiplier || !r.onlyAmbiguous || nearCurrency || expectAmount;
    if (trusted && r.value > 0) wordHits.push({ value: r.value, start: r.start, end: r.end, nearCurrency, sawMultiplier: r.sawMultiplier });
  }

  const hits = digitHits.length ? digitHits : wordHits;
  if (!hits.length) return null;
  const hit = hits.find((h) => h.nearCurrency) || hits[0];
  return { ...hit, groups: digitHits.length + wordHits.length };
}

module.exports = { extractAmount, readNumberWords, isNumberWord, AMBIGUOUS, HINDI_1_TO_99 };
