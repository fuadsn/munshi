'use strict';

/**
 * Turns one spoken sentence into a ledger "frame":
 *
 *   "रमेश को 200 रुपये उधार"          -> { intent: CREDIT,  name: "रमेश",  amount: 200 }
 *   "Ramesh paid 100 rupees"          -> { intent: PAYMENT, name: "Ramesh", amount: 100 }
 *   "രമേശിന്റെ ബാക്കി എത്ര"            -> { intent: BALANCE, name: "രമേശ്" }
 *
 * It is a small rule-based parser on purpose: it runs offline, needs no API
 * key, answers in a few milliseconds and every decision can be explained.
 */

const { tokenize, isDigits, isMalayalam } = require('./normalize');
const { extractAmount, isNumberWord, AMBIGUOUS } = require('./numbers');
const L = require('./lexicon');

const INTENTS = Object.freeze({
  CREDIT: 'CREDIT',
  PAYMENT: 'PAYMENT',
  BALANCE: 'BALANCE',
  TOTAL: 'TOTAL',
  UNDO: 'UNDO',
  HELP: 'HELP',
});

const KEYWORD_CLASSES = [
  L.CURRENCY, L.UNDO, L.TOTAL, L.QUESTION, L.BALANCE, L.PAY_STRONG,
  L.CREDIT_STRONG, L.GIVE, L.TAKE, L.CREDIT_WEAK, L.HELP, L.FULL, L.SETTLE,
  L.NEGATION, L.STOPWORDS,
];

// Whole-sentence ways of asking for help that share words with other intents.
const HELP_PHRASES = [
  'what can i say', 'what can i ask', 'what can you do', 'how do i use', 'how to use',
  'kya bol sakt', 'kya bolu', 'kaise bolu', 'क्या बोल सकत', 'क्या बोलूं', 'कैसे बोलूं',
];

const MAX_NAME_WORDS = 3;

// Malayalam puts case on the name itself: രമേശിന് (to Ramesh), രമേശിന്റെ (Ramesh's).
// [suffix, replacement, role, needsVowelBefore]
const ML_CASE_SUFFIXES = [
  ['വിന്റെ', '', 'possessive', true],
  ['വിന്', '', 'recipient', true],
  ['വിനു', '', 'recipient', true],
  ['യുടെ', '', 'possessive', false],
  ['യ്ക്ക്', '', 'recipient', false],
  ['ിന്റെ', '്', 'possessive', false],
  ['ിന്', '്', 'recipient', false],
  ['ിനു', '്', 'recipient', false],
  ['ക്ക്', '', 'recipient', false],
  ['ന്റെ', 'ൻ', 'possessive', false],
];
const ML_VOWEL_SIGNS = new Set(['ു', 'ൂ', 'ാ', 'ോ', 'ൊ', 'ൗ']);
const ML_CHILLU = { 'ന്': 'ൻ', 'ണ്': 'ൺ', 'ര്': 'ർ', 'ല്': 'ൽ', 'ള്': 'ൾ' };

function stripMalayalamCase(word, nextToken) {
  let base = word;
  let role = null;

  if (nextToken && nextToken.startsWith('നിന്ന') && /(ിൽ|ില്)$/.test(word)) {
    // "രമേശിൽ നിന്ന്" = from Ramesh
    base = word.replace(/(ിൽ|ില്)$/, '്');
    role = 'source';
  } else {
    for (const [suffix, replacement, suffixRole, needsVowel] of ML_CASE_SUFFIXES) {
      if (!word.endsWith(suffix) || word.length <= suffix.length + 1) continue;
      const stem = word.slice(0, -suffix.length);
      if (needsVowel && !ML_VOWEL_SIGNS.has(stem.slice(-1))) continue;
      base = stem + replacement;
      role = suffixRole;
      break;
    }
  }
  // Word-final consonant + virama is written as a chillu letter: അനില് -> അനിൽ
  const tail = base.slice(-2);
  if (ML_CHILLU[tail]) base = base.slice(0, -2) + ML_CHILLU[tail];
  return { base, role };
}

const isKeyword = (t) => KEYWORD_CLASSES.some((cls) => L.matches(cls, t));

function findName(tokens, amount) {
  const free = tokens.map((t, i) => {
    if (amount && i >= amount.start && i <= amount.end) return false;
    if (isDigits(t)) return false;
    if (isKeyword(t)) return false;
    if (isNumberWord(t) && !AMBIGUOUS.has(t)) return false;
    return true;
  });

  // Maximal runs of consecutive free tokens.
  const runs = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!free[i]) continue;
    let j = i;
    while (j + 1 < tokens.length && free[j + 1]) j++;
    runs.push({ start: i, end: j });
    i = j;
  }
  if (!runs.length) return null;

  const M = L.MARKERS;
  const roleOf = (run) => {
    const after = tokens[run.end + 1];
    const before = tokens[run.start - 1];
    if (L.matches(M.recipientAfter, after) || L.matches(M.recipientBefore, before)) return 'recipient';
    if (L.matches(M.agentAfter, after)) return 'agent';
    if (L.matches(M.sourceAfter, after) || L.matches(M.sourceBefore, before)) return 'source';
    if (L.matches(M.possessiveAfter, after) || L.matches(M.otherBefore, before)) return 'possessive';
    return null;
  };

  // A run sitting next to a case marker is almost certainly the name.
  let run = runs.find((r) => roleOf(r)) || runs[0];
  let role = roleOf(run);

  // Keep at most three words: the ones nearest the marker.
  if (run.end - run.start + 1 > MAX_NAME_WORDS) {
    const hindiMarkerFollows = L.matches(M.recipientAfter, tokens[run.end + 1]) ||
      L.matches(M.agentAfter, tokens[run.end + 1]) ||
      L.matches(M.sourceAfter, tokens[run.end + 1]) ||
      L.matches(M.possessiveAfter, tokens[run.end + 1]);
    run = hindiMarkerFollows
      ? { start: run.end - MAX_NAME_WORDS + 1, end: run.end }
      : { start: run.start, end: run.start + MAX_NAME_WORDS - 1 };
  }

  const words = tokens.slice(run.start, run.end + 1);
  const lastIndex = words.length - 1;
  if (isMalayalam(words[lastIndex])) {
    const stripped = stripMalayalamCase(words[lastIndex], tokens[run.end + 1]);
    words[lastIndex] = stripped.base;
    role = role || stripped.role;
  }

  const display = words
    .map((w) => (/^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
  return { name: display, start: run.start, end: run.end, role };
}

/**
 * @param {string} text  what the speech recogniser heard
 * @param {{expectAmount?: boolean}} [opts]  set when the app has just asked "how much?"
 */
function parseUtterance(text, opts = {}) {
  const tokens = tokenize(text);
  const has = (cls) => tokens.some((t) => L.matches(cls, t));
  const indexOf = (cls) => tokens.findIndex((t) => L.matches(cls, t));

  const amount = extractAmount(tokens, {
    isCurrency: (t) => L.matches(L.CURRENCY, t),
    expectAmount: Boolean(opts.expectAmount),
  });
  const found = findName(tokens, amount);
  const name = found ? found.name : null;
  const role = found ? found.role : null;

  let intent = null;
  let full = false;
  const sentence = tokens.join(' ');

  if (!amount) {
    // "Sunita ne poora paisa de diya" / "Sunita cleared her account":
    // a payment of whatever is due, with no amount spoken.
    const paidInFull = name && (has(L.SETTLE) ||
      (has(L.FULL) && (has(L.PAY_STRONG) || (has(L.GIVE) && role !== 'recipient'))));

    if (has(L.UNDO)) intent = INTENTS.UNDO;
    else if (has(L.HELP) || HELP_PHRASES.some((p) => sentence.includes(p))) intent = INTENTS.HELP;
    else if (paidInFull) { intent = INTENTS.PAYMENT; full = true; }
    else if (has(L.QUESTION) || has(L.BALANCE) || has(L.TOTAL)) intent = name ? INTENTS.BALANCE : INTENTS.TOTAL;
    else if (has(L.PAY_STRONG)) intent = INTENTS.PAYMENT;
    else if (has(L.CREDIT_STRONG)) intent = INTENTS.CREDIT;
  } else if (has(L.PAY_STRONG)) {
    intent = INTENTS.PAYMENT;
  } else if (has(L.CREDIT_STRONG)) {
    intent = INTENTS.CREDIT;
  } else if (has(L.TAKE)) {
    // "Ramesh took 200 of goods" is credit, "took 100 from Ramesh" is a payment.
    intent = role === 'source' ? INTENTS.PAYMENT : INTENTS.CREDIT;
  } else if (has(L.GIVE)) {
    // "Ramesh ko 200 diye" (gave to Ramesh) is credit,
    // "Ramesh ne 200 diye" / "Ramesh gave 200" is a payment.
    const verbAt = indexOf(L.GIVE);
    const nameBeforeVerb = found && found.end < verbAt;
    if (role === 'recipient') intent = INTENTS.CREDIT;
    else if (role === 'agent' || role === 'source' || nameBeforeVerb) intent = INTENTS.PAYMENT;
    else intent = INTENTS.CREDIT;
  } else if (has(L.CREDIT_WEAK) || has(L.BALANCE)) {
    intent = INTENTS.CREDIT;
  }

  return {
    intent,
    name,
    amount: amount ? Math.round(amount.value * 100) / 100 : null,
    full,
    negated: has(L.NEGATION),
    tokens,
  };
}

module.exports = { parseUtterance, INTENTS };
