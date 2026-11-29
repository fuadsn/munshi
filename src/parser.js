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
  L.CREDIT_STRONG, L.GIVE, L.TAKE, L.CREDIT_WEAK, L.HELP, L.FULL, L.SETTLE, L.YES, L.NO, L.NEW_ACCOUNT,
  L.NEGATION, L.QUESTION_START, L.REQUEST_START, L.LATER_WORD, L.LATER_BEFORE_TO, L.HINDI_TO_GIVE, L.HINDI_TO_RECEIVE,
  L.HINDI_WILL_GIVE, L.HINDI_WILL_RECEIVE, L.RECEIVE, L.FIRST_PERSON, L.STOPWORDS,
];

// Ways of saying "paid everything" that no single word carries.
const SETTLE_PHRASES = [
  'paid off', 'paid up', 'pay off', 'pays off', 'no dues', 'nothing due', 'nothing left', 'nothing pending',
  'hisaab ho gaya', 'hisab ho gaya', 'hisaab poora', 'hisab pura', 'हिसाब हो गया', 'हिसाब पूरा', 'हिसाब साफ',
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
 * Is the sentence about money that is still to come?
 *   "Ramesh has to give me 100 rupees", "Ramesh will pay tomorrow",
 *   "रमेश ने 100 रुपये देने हैं", "रमेश से 100 रुपये लेने हैं", "रमेश कल देगा"
 * Returns null, or which way the verb points: 'give' or 'receive'.
 */
function moneyStillToCome(tokens) {
  const has = (cls) => tokens.some((t) => L.matches(cls, t));
  if (has(L.PAID_ALREADY)) return null;   // "Ramesh paid 100 and will pay the rest later"

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const followedByAux = L.matches(L.HINDI_AUX, tokens[i + 1]) || L.matches(L.HINDI_AUX, tokens[i + 2]);
    if (L.matches(L.HINDI_TO_RECEIVE, t) && followedByAux) return 'receive';
    if (L.matches(L.HINDI_WILL_RECEIVE, t)) return 'receive';
    // "likh dena" is a request; "dene hain" is an obligation.
    if (L.matches(L.HINDI_TO_GIVE, t) && followedByAux) return 'give';
    if (L.matches(L.HINDI_WILL_GIVE, t)) return 'give';
  }

  const english = tokens.some((t, i) =>
    L.matches(L.LATER_WORD, t) || (L.matches(L.LATER_BEFORE_TO, t) && tokens[i + 1] === 'to'));
  if (!english) return null;
  if (has(L.RECEIVE) || has(L.TAKE)) return 'receive';
  if (has(L.PAY_STRONG) || has(L.GIVE)) return 'give';
  return null;
}

/**
 * @param {string} text  what the speech recogniser heard
 * @param {{expectAmount?: boolean}} [opts]  set when the app has just asked "how much?"
 */
function parseUtterance(text, opts = {}) {
  const tokens = tokenize(text);
  // "Has Ramesh paid in full?" asks about the book. It must not change it.
  const endsAsQuestion = /[?？]\s*["'”’)]*\s*$/.test(String(text || ''));
  const isQuestion = L.matches(L.QUESTION_START, tokens[0]) ||
    (endsAsQuestion && !L.matches(L.REQUEST_START, tokens[0]));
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

  // Money that is still to come ("has to give", "will pay", "देने हैं") is a
  // debt. It must never be written down as money received.
  const later = has(L.CREDIT_STRONG) ? null : moneyStillToCome(tokens);
  const speakerAt = indexOf(L.FIRST_PERSON);
  const speakerFirst = speakerAt !== -1 && found && speakerAt < found.start;
  const fromSpeaker = tokens.some((t, i) =>
    t === 'mujhse' || t === 'मुझसे' || (t === 'from' && L.matches(L.FIRST_PERSON, tokens[i + 1])));
  // "Ramesh has to give me 100" -> Ramesh owes.  "I have to give Ramesh 100" -> he does not.
  const customerOwes = later === 'receive'
    ? role !== 'recipient' && !fromSpeaker
    : later === 'give' && !speakerFirst;

  // "रमेश से 50 रुपये आ गए": the money has come in.
  const cameIn = tokens.some((t, i) => (t === 'आ' || t === 'aa') && L.matches(L.DONE_AFTER_STEM, tokens[i + 1]));

  if (!amount) {
    // "Sunita ne poora paisa de diya" / "Sunita cleared her account":
    // a payment of whatever is due, with no amount spoken.
    const gaveAlready = has(L.GIVE_DONE) ||
      tokens.some((t, i) => L.matches(L.GIVE, t) && L.matches(L.DONE_AFTER_STEM, tokens[i + 1]));
    const settleWord = tokens.some((t, i) => L.matches(L.SETTLE, t) && !L.matches(L.STATE_AFTER_SETTLE, tokens[i + 1])) ||
      SETTLE_PHRASES.some((p) => sentence.includes(p));
    // "paid the balance", "बाकी पैसे दे दिए": what was left has been paid.
    const paidTheRest = has(L.BALANCE) && (has(L.PAID_ALREADY) || gaveAlready) && role !== 'recipient';
    const paidInFull = name && !later && !isQuestion && !has(L.QUESTION) && (settleWord || paidTheRest ||
      (has(L.FULL) && (has(L.PAY_STRONG) || (gaveAlready && role !== 'recipient'))));

    if (has(L.UNDO)) intent = INTENTS.UNDO;
    else if (has(L.HELP) || HELP_PHRASES.some((p) => sentence.includes(p))) intent = INTENTS.HELP;
    else if (paidInFull) { intent = INTENTS.PAYMENT; full = true; }
    else if (has(L.QUESTION) || has(L.BALANCE) || has(L.TOTAL)) {
      // "How much does" with nothing after it is a sentence that was cut
      // short, not a question about everyone: with no name and no word about
      // balances or totals, the app asks whose account is meant.
      intent = name || !(has(L.BALANCE) || has(L.TOTAL)) ? INTENTS.BALANCE : INTENTS.TOTAL;
    }
    // "Ramesh has to pay" with no amount: answer with what he owes.
    else if (later) intent = name ? INTENTS.BALANCE : INTENTS.TOTAL;
    else if (has(L.PAY_STRONG)) intent = INTENTS.PAYMENT;
    else if (has(L.CREDIT_STRONG)) intent = INTENTS.CREDIT;
  } else if (later) {
    // If it is the shopkeeper who owes ("I have to give Ramesh 100"), do not
    // guess: intent stays empty and the app asks.
    intent = customerOwes ? INTENTS.CREDIT : null;
  } else if (has(L.PAY_STRONG) || cameIn) {
    intent = INTENTS.PAYMENT;
  } else if (has(L.CREDIT_STRONG)) {
    intent = INTENTS.CREDIT;
  } else if (has(L.TAKE)) {
    // "Ramesh took 200 of goods" is credit, "took 100 from Ramesh" is a payment.
    intent = role === 'source' ? INTENTS.PAYMENT : INTENTS.CREDIT;
  } else if (has(L.GIVE)) {
    // "Ramesh ko 200 diye" (gave to Ramesh) is credit,
    // "Ramesh ne 200 diye" / "Ramesh gave 200" is a payment.
    // Only a finished "gave" counts as a payment; a bare "give" or "de" does not.
    const verbAt = indexOf(L.GIVE);
    const nameBeforeVerb = found && found.end < verbAt;
    const done = has(L.GIVE_DONE) || tokens.some((t, i) => L.matches(L.GIVE, t) && L.matches(L.DONE_AFTER_STEM, tokens[i + 1]));
    if (role === 'recipient') intent = INTENTS.CREDIT;
    else if (!done) intent = null;
    else if (role === 'agent' || role === 'source' || nameBeforeVerb) intent = INTENTS.PAYMENT;
    else intent = INTENTS.CREDIT;
  } else if (has(L.CREDIT_WEAK) || has(L.BALANCE)) {
    intent = INTENTS.CREDIT;
  }

  // A question gets an answer (the balance or the total), never an entry or an undo.
  if (isQuestion && (intent === INTENTS.CREDIT || intent === INTENTS.PAYMENT || intent === INTENTS.UNDO)) {
    intent = name ? INTENTS.BALANCE : INTENTS.TOTAL;
    full = false;
  }

  return {
    intent,
    name,
    amount: amount ? Math.round(amount.value * 100) / 100 : null,
    full,
    negated: has(L.NEGATION),
    isQuestion,
    asksTotal: has(L.TOTAL),
    newAccount: has(L.NEW_ACCOUNT),
    yes: has(L.YES),
    no: has(L.NO),
    tokens,
  };
}

module.exports = { parseUtterance, INTENTS };
