'use strict';

/**
 * Reads spoken amounts: digits first, then number words in English, Hindi
 * (Devanagari and romanised) and Malayalam.
 *
 * Examples that resolve correctly:
 *   "200", "₹1,200", "2 hazaar", "do sau pachas", "ढाई सौ", "साढ़े तीन हज़ार",
 *   "two hundred and fifty", "ഇരുനൂറ്റി അമ്പത്"
 */

const { normalizeText, isDigits, isMalayalam } = require('./normalize');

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
  // Hindi Vosk often transliterates English instead of returning digits.
  ['zero जीरो', 0], ['one वन', 1], ['two टू तू', 2], ['three थ्री थ्रि', 3],
  ['four फोर', 4], ['five फाइव', 5], ['six सिक्स', 6], ['seven सेवन', 7],
  ['eight एट', 8], ['nine नाइन', 9], ['ten टेन', 10], ['eleven इलेवन', 11],
  ['twelve ट्वेल्व ट्वेलव', 12], ['thirteen थर्टीन', 13], ['fourteen फोर्टीन', 14],
  ['fifteen फिफ्टीन', 15], ['sixteen सिक्सटीन', 16], ['seventeen सेवेंटीन सेवन्टीन', 17],
  ['eighteen एटीन', 18], ['nineteen नाइनटीन', 19], ['twenty ट्वेंटी ट्वेन्टी', 20],
  ['thirty थर्टी', 30], ['forty fourty फोर्टी', 40], ['fifty फिफ्टी', 50],
  ['sixty सिक्सटी', 60], ['seventy सेवेंटी सेवन्टी', 70], ['eighty एटी', 80], ['ninety नाइंटी नाइनटी', 90],
];
const ENGLISH_VALUES = table(ENGLISH);

const ADDITIVE = table([
  ...ENGLISH,
  // Hindi, romanised (the forms people actually type and STT actually emits)
  ['shunya', 0], ['ek', 1], ['do', 2], ['teen tin', 3], ['char chaar', 4],
  ['panch paanch', 5], ['chhe chhey chhai che chah chhah chha', 6], ['saat', 7], ['aath ath', 8],
  ['nau', 9], ['das dus', 10], ['gyarah gyaarah gyara', 11], ['barah baarah', 12],
  ['terah', 13], ['chaudah chaudha', 14], ['pandrah pandra', 15], ['solah sola', 16],
  ['satrah satra', 17], ['atharah athara attharah', 18], ['unnis unis unnees unees', 19], ['bees bis', 20],
  ['ikkis ikkees ikis', 21], ['bais baais baees', 22], ['teis teyis teiis teees', 23], ['chaubis chaubees', 24],
  ['pachees pachis pacchis pacchees pachchees pachchis', 25], ['chhabbis chhabbees chabbis', 26],
  ['sattais sattaees sattayis', 27], ['atthais atthayis atthaees athais', 28], ['untis untees', 29], ['tees tis', 30],
  ['iktis iktees', 31], ['battis battees', 32], ['taintis taintees', 33], ['chauntis chauntees chautis', 34],
  ['paintis paintees', 35], ['chhattis chhattees chattis', 36], ['saintis saintees', 37],
  ['adtis adtees artis artees', 38], ['untalis untaalis untalees untaalees', 39],
  ['chalis chaalis chalees chaalees', 40], ['iktalis iktalees iktaalis iktaalees', 41],
  ['bayalis bayaalis bayalees byalis', 42], ['taintalis taintalees taintaalis', 43],
  ['chawalis chaualis chawwalis chawalees chauvalis chauvalees chauwaalis', 44], ['paintalis paintalees paintaalis', 45],
  ['chhiyalis chhiyalees chiyalis chhiyaalis', 46], ['saintalis saintalees saintaalis', 47],
  ['adtalis adtalees adtaalis artalis', 48], ['unchas unchaas', 49], ['pachas pachaas', 50],
  ['ikyavan ikyawan ikyaavan ikyaawan', 51], ['bavan bawan baavan baawan', 52],
  ['tirpan tirapan', 53], ['chauvan chauwan chawan', 54], ['pachpan pachapan', 55],
  ['chhappan chappan chhapan', 56], ['sattavan sattawan satavan satawan', 57],
  ['atthavan atthawan athavan athawan', 58], ['unsath unsat', 59], ['saath sath', 60],
  ['iksath iksat', 61], ['basath baasath', 62], ['tirsath tirsat', 63], ['chaunsath chaunsat chausath', 64],
  ['painsath paisath', 65], ['chhiyasath chiyasath', 66], ['sadsath sadsat sarsath', 67],
  ['adsath arsath', 68], ['unhattar unhatar', 69], ['sattar', 70], ['ikhattar ikhatar', 71],
  ['bahattar baahattar bahatar', 72], ['tihattar tihatar', 73], ['chauhattar chauhatar', 74],
  ['pachattar pachhattar pachatar', 75], ['chhihattar chihattar chhiyattar', 76],
  ['satahattar sathattar satattar', 77], ['athahattar athattar atthattar', 78], ['unyasi unyaasi', 79],
  ['assi assee', 80], ['ikyasi ikyaasi', 81], ['bayasi bayaasi byasi', 82], ['tirasi tiraasi', 83],
  ['chaurasi chauraasi', 84], ['pachasi pachaasi', 85], ['chhiyasi chhiyaasi chiyasi', 86],
  ['sattasi sattaasi', 87], ['atthasi atthaasi athasi', 88], ['navasi nawasi nawaasi navaasi', 89],
  ['nabbe navve', 90], ['ikyanve ikyanwe ikyaanve', 91], ['banve banwe baanve baanwe', 92],
  ['tiranve tiranwe', 93], ['chauranve chauranwe', 94], ['panchanve panchanwe pachanve', 95],
  ['chhiyanve chhiyanwe chiyanve', 96], ['sattanve satanve sattanwe', 97], ['atthanve atthanwe athanve', 98],
  ['ninyanve ninyanway ninyanvey ninyanwe ninnayanve', 99],

  // Hindi, Devanagari extras and spelling variants
  ['शून्य', 0], ['छः छे', 6], ['पन्द्रह', 15],
  ...HINDI_1_TO_99.map((w, i) => [w, i]).filter(([w]) => w),

  // Malayalam (standalone and combining forms are simply added together)
  ['ഒന്ന് ഒരു', 1], ['രണ്ട്', 2], ['മൂന്ന്', 3], ['നാല്', 4], ['അഞ്ച്', 5],
  ['ആറ്', 6], ['ഏഴ്', 7], ['എട്ട്', 8], ['ഒമ്പത് ഒൻപത്', 9], ['പത്ത്', 10],
  ['പതിനൊന്ന്', 11], ['പന്ത്രണ്ട്', 12], ['പതിമൂന്ന്', 13], ['പതിനാല്', 14],
  ['പതിനഞ്ച്', 15], ['പതിനാറ്', 16], ['പതിനേഴ്', 17], ['പതിനെട്ട്', 18],
  ['പത്തൊമ്പത് പത്തൊൻപത്', 19], ['ഇരുപത്', 20], ['ഇരുപത്തിയഞ്ച് ഇരുപത്തഞ്ച്', 25],
  ['മുപ്പത്', 30], ['നാല്പത് നാൽപത് നാൽപ്പത്', 40], ['അമ്പത്', 50], ['അറുപത്', 60],
  ['എഴുപത്', 70], ['എൺപത്', 80], ['തൊണ്ണൂറ്', 90],
  ['നൂറ് നൂറ്റി', 100], ['ഇരുനൂറ് ഇരുന്നൂറ് ഇരുനൂറ്റി ഇരുന്നൂറ്റി', 200],
  ['മുന്നൂറ് മുന്നൂറ്റി', 300], ['നാനൂറ് നാന്നൂറ് നാനൂറ്റി നാന്നൂറ്റി', 400],
  ['അഞ്ഞൂറ് അഞ്ഞൂറ്റി', 500], ['അറുനൂറ് അറുന്നൂറ് അറുനൂറ്റി അറുന്നൂറ്റി', 600],
  ['എഴുനൂറ് എഴുന്നൂറ് എഴുനൂറ്റി എഴുന്നൂറ്റി', 700], ['എണ്ണൂറ് എണ്ണൂറ്റി', 800],
  ['തൊള്ളായിരം തൊള്ളായിരത്തി', 900], ['ആയിരം ആയിരത്തി', 1000],
  ['രണ്ടായിരം രണ്ടായിരത്തി', 2000], ['മൂവായിരം മൂവായിരത്തി', 3000],
  ['നാലായിരം നാലായിരത്തി', 4000], ['അയ്യായിരം അയ്യായിരത്തി', 5000],
  ['ആറായിരം ആറായിരത്തി', 6000], ['ഏഴായിരം ഏഴായിരത്തി', 7000],
  ['എട്ടായിരം എട്ടായിരത്തി', 8000], ['ഒമ്പതിനായിരം ഒൻപതിനായിരം', 9000], ['പതിനായിരം', 10000],
]);

// Malayalam tens join the unit (അമ്പത്തഞ്ച്, ഇരുപത്തിരണ്ട്).
for (const [i, stem] of ['ഇരുപത്ത', 'മുപ്പത്ത', 'നാൽപ്പത്ത', 'അമ്പത്ത', 'അറുപത്ത', 'എഴുപത്ത', 'എൺപത്ത', 'തൊണ്ണൂറ്റ'].entries()) {
  for (const [j, suffix] of ['ൊന്ന്', 'ിരണ്ട്', 'ിമൂന്ന്', 'ിനാല്', 'ഞ്ച്', 'ാറ്', 'േഴ്', 'െട്ട്', 'ൊമ്പത്'].entries()) {
    ADDITIVE.set(stem + suffix, (i + 2) * 10 + j + 1);
  }
}

// Both split and joined spellings occur in transcripts, as do the
// final vowels in നൂറു രൂപ and അമ്പതു രൂപ.
for (const [word, value] of ADDITIVE) {
  if (!isMalayalam(word)) continue;
  if (word.endsWith('റ്റി') && value >= 100) ADDITIVE.set(word.slice(0, -1) + 'മ്പത്', value + 50);
  if (word.endsWith('്') && value >= 10) ADDITIVE.set(word.slice(0, -1) + 'ു', value);
}

const MULTIPLIER = table([
  ['hundred hundreds हंड्रेड हन्ड्रेड हंडरेड sau सौ', 100],
  ['thousand thousands k hazaar hazar hajar hajaar हज़ार थाउजेंड थाउजंड थाउजैंड थाउजन्ड', 1000],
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
  ['ek', 'do', 'das', 'dus', 'saath', 'sath', 'tin', 'char', 'che', 'ath', 'bis', 'tis',
    'one', 'एक', 'दो', 'ഒന്ന്', 'ഒരു'].map(normalizeText),
);

const isNumberWord = (t) =>
  ADDITIVE.has(t) || MULTIPLIER.has(t) || FRACTION.has(t) || OFFSET.has(t);

function readNumberWords(tokens, start, isCurrency = () => false) {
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
    // तू also means "you". Even an explicit request for an amount is
    // insufficient without an adjacent number word or currency marker.
    if (t === 'तू' && ![tokens[i - 1], tokens[i + 1]].some(w => isNumberWord(w) || isCurrency(w))) break;
    if (ADDITIVE.has(t)) {
      const v = ADDITIVE.get(t);
      const prev = i > start ? ADDITIVE.get(tokens[i - 1]) : undefined;
      if (prev !== undefined) {
        // Hindi 1–99 are whole words. English can join tens and units or
        // omit "hundred" in "two fifty" and "three seventy five".
        const english = ENGLISH_VALUES.has(tokens[i - 1]) && ENGLISH_VALUES.has(t);
        const tensUnits = english && prev >= 20 && v >= 1 && v <= 9;
        // Malayalam has words for hundreds and thousands with smaller tails.
        // Only a combining form joins two Malayalam numbers. Never add
        // "അഞ്ഞൂറ് ഇരുന്നൂറ്" as if it meant a single 700.
        const tail = isMalayalam(tokens[i - 1]) || isMalayalam(t)
          ? /ത്തി$|റ്റി$/.test(tokens[i - 1]) && isMalayalam(t) && v < (prev >= 1000 ? 1000 : 100)
          : prev >= 100 && v < prev;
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
    } else if ((t === 'and' || t === 'एंड') && sawWord && isNumberWord(tokens[i + 1])) {
      // "two hundred and fifty" is one amount; "two and three" is not.
      if (ADDITIVE.get(tokens[i - 1]) < 100) range = true;
    } else {
      break;
    }
  }

  if (!sawWord) return null;
  if (/(?:ത്തി|റ്റി)$/.test(tokens[i - 1])) range = true; // unfinished compound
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
        const tail = readNumberWords(tokens, end + 1, isCurrency);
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
    const r = readNumberWords(tokens, i, isCurrency);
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
