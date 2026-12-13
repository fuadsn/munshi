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
  OPENING: 'OPENING',
  PAYMENT: 'PAYMENT',
  BALANCE: 'BALANCE',
  TOTAL: 'TOTAL',
  UNDO: 'UNDO',
  HELP: 'HELP',
  REMIND: 'REMIND',
});

const KEYWORD_CLASSES = [
  L.CURRENCY, L.REMIND, L.UNDO, L.TOTAL, L.QUESTION, L.BALANCE, L.OPENING, L.PAY_STRONG,
  L.CREDIT_STRONG, L.GIVE, L.TAKE, L.CREDIT_WEAK, L.HELP, L.FULL, L.SETTLE, L.YES, L.NO, L.NEW_ACCOUNT,
  L.NEGATION, L.QUESTION_START, L.REQUEST_START, L.LATER_WORD, L.LATER_BEFORE_TO, L.HINDI_TO_GIVE, L.HINDI_TO_RECEIVE,
  L.HINDI_WILL_GIVE, L.HINDI_WILL_RECEIVE, L.RECEIVE, L.FIRST_PERSON, L.STOPWORDS, L.UNIT, L.WILL_GO, L.PROMISE, L.PER,
  L.FUTURE_TIME, L.AND, L.GOODS, L.REDUCE, L.SET_WORDS, L.ML_CLEAR,
];

// For `why`: the words that can decide each intent, strongest first.
const DECIDERS = {
  OPENING: [L.OPENING, L.BALANCE, L.CREDIT_STRONG],
  CREDIT: [L.CREDIT_STRONG, L.HINDI_TO_GIVE, L.HINDI_WILL_GIVE, L.HINDI_TO_RECEIVE, L.HINDI_WILL_RECEIVE, L.LATER_WORD,
    L.TAKE, L.GIVE, L.CREDIT_WEAK, L.BALANCE],
  PAYMENT: [L.PAY_STRONG, L.SETTLE, L.FULL, L.GIVE, L.TAKE, L.BALANCE],
  BALANCE: [L.BALANCE, L.QUESTION, L.HINDI_TO_GIVE, L.HINDI_TO_RECEIVE],
  TOTAL: [L.TOTAL, L.QUESTION, L.BALANCE],
  UNDO: [L.UNDO],
  HELP: [L.HELP],
  REMIND: [L.REMIND],
};
const INTENT_LABEL = {
  OPENING: 'old balance',
  CREDIT: 'credit', PAYMENT: 'payment', BALANCE: 'balance', TOTAL: 'total', UNDO: 'undo', HELP: 'help', REMIND: 'reminder',
};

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
  ['വിനെ', '', 'recipient', true],
  ['വിന്', '', 'recipient', true],
  ['വിനു', '', 'recipient', true],
  ['യുടെ', '', 'possessive', false],
  ['യെ', '', 'recipient', false],
  ['യ്ക്ക്', '', 'recipient', false],
  ['ിന്റെ', '്', 'possessive', false],
  ['ിനെ', '്', 'recipient', false],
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
  // "1,200 worth of groceries", "2 bags of rice": goods, never a customer.
  const goodsOf = (r) => tokens[r.start - 1] === 'of' && (tokens[r.start - 2] === 'worth' ||
    isDigits(tokens[r.start - 2] || '') || L.matches(L.UNIT, tokens[r.start - 2]) || L.matches(L.CURRENCY, tokens[r.start - 2]));
  for (let k = runs.length - 1; k >= 0; k--) if (goodsOf(runs[k])) runs.splice(k, 1);
  if (!runs.length) return null;

  const M = L.MARKERS;
  const andBetween = (a, b) => b.start === a.end + 2 && L.matches(L.AND, tokens[a.end + 1]);
  const roleOf = (run) => {
    const after = tokens[run.end + 1];
    const before = tokens[run.start - 1];
    if (L.matches(M.recipientAfter, after) || L.matches(M.recipientBefore, before)) return 'recipient';
    if (L.matches(M.agentAfter, after)) return 'agent';
    if (L.matches(M.sourceAfter, after) || L.matches(M.sourceBefore, before)) return 'source';
    if (L.matches(M.possessiveAfter, after) || L.matches(M.otherBefore, before)) return 'possessive';
    return null;
  };

  // A run sitting next to a case marker is almost certainly the name. "for"
  // and "of" are the weakest markers ("65 rupees for soap on Imran's account"),
  // and a run named as an account is the strongest.
  const weak = (r) => roleOf(r) === 'possessive' && !L.matches(M.possessiveAfter, tokens[r.end + 1]);
  // "Suresh ko chaar sabun udhaar", "4 soaps": a count not marked as money
  // (no rupees, sau, hazaar or "ka") right before a word nobody knows counts
  // goods, also before ka/ki/ke ("3 Parle ke biscuit"); before ko/ne/se it is
  // a person. Such a word is a name only when nothing else can be.
  const counted = amount && !amount.nearCurrency && !amount.sawMultiplier;
  const afterCount = (r) => counted && r.start === amount.end + 1 &&
    !['recipient', 'agent', 'source'].includes(roleOf(r));
  let run = runs.find((r) => L.matches(M.accountAfter, tokens[r.end + 1])) ||
    runs.find((r) => roleOf(r) && !weak(r) && !afterCount(r)) ||
    runs.find((r) => roleOf(r) && !weak(r)) || runs.find((r) => roleOf(r)) ||
    runs.find((r) => !afterCount(r)) || runs[0];
  let role = roleOf(run);
  const chosen = run;
  const goodsRun = runs.find((r) => r !== chosen && afterCount(r));
  const goods = goodsRun ? tokens.slice(goodsRun.start, goodsRun.end + 1).join(' ') : null;
  // "Ramesh aur Suresh ko 100": two people, so whose account is unclear.
  const paired = runs.some((r) => r !== chosen && (andBetween(r, chosen) || andBetween(chosen, r)));
  // Words nobody knows that are not the name ("Ramesh ko 200 karza"): the
  // engine may learn what they mean for this shop.
  const unknown = runs.filter((r) => r !== chosen).flatMap((r) => tokens.slice(r.start, r.end + 1));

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
  return { name: display, start: run.start, end: run.end, role, paired, unknown, goods };
}

/**
 * Is the sentence about money that is still to come?
 *   "Ramesh has to give me 100 rupees", "Ramesh will pay tomorrow",
 *   "रमेश ने 100 रुपये देने हैं", "रमेश से 100 रुपये लेने हैं", "रमेश कल देगा"
 * Keep the position of the future verb so a completed transaction can be
 * separated from the promise to repay it.
 */
function moneyStillToCome(tokens) {
  const has = (cls) => tokens.some((t) => L.matches(cls, t));
  for (const [at, t] of tokens.entries()) {
    if (L.matches(L.HINDI_WILL_RECEIVE, t)) return { at, direction: 'receive', future: true };
    if (L.matches(L.PROMISE, t) || L.matches(L.HINDI_WILL_GIVE, t) ||
        (L.matches(L.GIVE, t) && L.matches(L.WILL_GO, tokens[at + 1]))) {
      return { at, direction: 'give', future: true };
    }
    // "likh dena" is a request; "dene hain" is an obligation.
    if (L.matches(L.HINDI_AUX, tokens[at + 1]) || L.matches(L.HINDI_AUX, tokens[at + 2])) {
      if (L.matches(L.HINDI_TO_RECEIVE, t)) return { at, direction: 'receive' };
      if (L.matches(L.HINDI_TO_GIVE, t)) return { at, direction: 'give' };
    }
    if (L.matches(L.LATER_WORD, t) || (L.matches(L.LATER_BEFORE_TO, t) && tokens[at + 1] === 'to')) {
      const receive = has(L.RECEIVE) || has(L.TAKE);
      if (receive || tokens.some(isEntryWord) || has(L.PAY_UNFINISHED)) {
        return { at, direction: receive ? 'receive' : 'give', future: L.matches(L.LATER_WORD, t) || t === 'going' };
      }
    }
  }

  // "Imran pays 200 on Friday", "Ramesh agle hafte 500 de dena".
  if (has(L.FUTURE_TIME) && has(L.PAY_UNFINISHED) &&
      !has(L.GIVE_DONE) && !has(L.DONE_AFTER_STEM) && !has(L.DONE_WORD)) {
    return { at: tokens.findIndex(t => L.matches(L.PAY_UNFINISHED, t)), direction: 'give', future: true };
  }
  return null;
}

// "took 300 and will pay" / "300 liya kal jama karega": only the words
// through the completed transaction decide which way that money moved.
// "paid yesterday and will pay 300" has no completed verb for this amount.
function completedThrough(tokens, amount, found, at) {
  if (!amount || amount.end >= at || amount.groups !== 1) return -1;
  // A name picked from the later clause cannot own the earlier transaction.
  const through = end => found && found.end > end ? -1 : end;
  for (let i = amount.end + 1; i < at; i++) {
    const t = tokens[i], prev = tokens[i - 1];
    if (L.matches(L.AND, t) || ['but', 'lekin', 'लेकिन'].includes(t)) break;
    // "bol diya" (said) and "bata diya" (told) do not move money.
    if (['bol', 'keh', 'kah', 'bata', 'बोल', 'कह', 'बता'].includes(prev)) continue;
    if (['ke', 'के'].includes(prev) && ['liye', 'लिए', 'लिये'].includes(t)) continue; // "for"
    if (L.matches(L.TOOK_ALREADY, t) || L.matches(L.PAID_ALREADY, t) ||
        (L.matches(L.WENT, t) && (L.matches(L.TAKE, prev) || L.matches(L.GIVE, prev))) ||
        (L.matches(L.DONE_WORD, t) && L.matches(L.PAY_STRONG, prev))) return through(i);
  }
  // A verb before the amount needs a direct link to it: "paid me ₹100",
  // "gave Imran 300", "took goods worth 300", "udhaar diya 300".
  for (let i = amount.start - 1; i >= 0; i--) {
    const t = tokens[i], prev = tokens[i - 1];
    if (L.matches(L.CURRENCY, t) || L.matches(L.GOODS, t) ||
        ['me', 'us', 'back', 'for', 'worth', 'of', 'on', 'credit'].includes(t)) continue;
    if (L.matches(L.ENGLISH_DONE, t)) return through(amount.end);
    if (found && i === found.end && ['gave', 'given'].includes(tokens[found.start - 1])) return through(amount.end);
    if ((L.matches(L.PAID_ALREADY, t) || L.matches(L.TOOK_ALREADY, t)) && isEntryWord(prev)) return through(amount.end);
    // "bought rice on credit for 300": the product may be an unknown word.
    if (['bought', 'purchased', 'took'].includes(prev) && ['on', 'worth', 'for'].includes(tokens[i + 1]) &&
        !isKeyword(t)) return through(amount.end);
    break;
  }
  return -1;
}

const amountIn = (tokens, opts = {}) => extractAmount(tokens, {
  isCurrency: (t) => L.matches(L.CURRENCY, t),
  isUnit: (t) => L.matches(L.UNIT, t),
  expectAmount: Boolean(opts.expectAmount),
});

const ENTRY_WORDS = [L.CREDIT_STRONG, L.PAY_STRONG, L.GIVE, L.TAKE, L.CREDIT_WEAK];
const isEntryWord = (t) => ENTRY_WORDS.some((cls) => L.matches(cls, t));

/**
 * "Suresh ko 500, nahi nahi 300 udhaar" -> "suresh ko 300 udhaar".
 * Finds the last correction marker and rebuilds the sentence the speaker
 * meant: what came after the marker replaces the same slot before it.
 * Returns null when there is no correction.
 */
function applyCorrection(tokens) {
  for (let end = tokens.length - 1; end >= 0; end--) {
    const pair = end > 0 && L.CORRECTION_PAIRS.has(`${tokens[end - 1]} ${tokens[end]}`);
    const i = pair ? end - 1 : end;
    const strong = pair || L.matches(L.CORRECTION_WORDS, tokens[i]);
    if (!strong && !L.matches(L.CORRECTION_WEAK, tokens[i])) continue;
    const after = tokens.slice(end + 1);
    const afterAmount = amountIn(after);
    if (!strong && !(afterAmount && afterAmount.start === 0)) continue;
    const afterName = findName(after, afterAmount);
    const afterIntent = after.some(isEntryWord);
    if (!afterAmount && !afterName && !afterIntent) continue;

    const before = tokens.slice(0, i);
    const beforeAmount = amountIn(before);
    const beforeName = findName(before, beforeAmount);
    const drop = new Set();
    const span = (r) => { for (let k = r.start; k <= r.end; k++) drop.add(k); };
    if (afterAmount && beforeAmount) span(beforeAmount);
    if (afterName && beforeName) span(beforeName);
    if (afterIntent) before.forEach((t, k) => { if (isEntryWord(t)) drop.add(k); });
    return {
      tokens: [...before.filter((_, k) => !drop.has(k)), ...after],
      marker: tokens.slice(i, end + 1).join(' '),
      from: beforeAmount ? beforeAmount.value : null,
      last: i === 0, // nothing before the marker: it corrects the entry just written
    };
  }
  return null;
}

// Match the whole question, before looking for a name or an amount. In
// particular, "top 3 baaki" is a ranking, never a ₹3 credit to "Top".
const PERIODS = [
  ['today', ['aaj', 'आज', 'today', 'todays']],
  ['yesterday', ['kal', 'कल', 'yesterday', 'yesterdays']],
  ['week', ['is hafte', 'इस हफ्ते', 'इस सप्ताह', 'this week']],
  ['month', ['is mahine', 'is maheene', 'इस महीने', 'this month']],
];
const ACTIVITY = [
  /^(?:(?:ka )?hisaa?b|(?:का )?हिसाब|summary|how much came in)$/,
  /^(?:how much|what) (?:was |has been |got |did we get |did i get )?(?:paid|collected|received|given|credit(?:ed)?|given on credit)$/,
  /^kitna (?:udhaa?r gaya|aaya|jama hua)$/,
  /^कितना (?:उधार गया|आया|जमा हुआ)$/,
];
const SHOP_QUESTIONS = Object.entries({
  overdue: [
    /^who (?:has not|hasnt) paid in a while$/,
    /^kiska purana baa?ki(?: hai)?$/,
    /^किसका पुराना बाकी(?: है)?$/,
  ],
  top: [
    /^who owes (?:the )?most$/,
    /^(?:sabse [zj]yaa?da kiska baa?ki|kaun sabse [zj]yaa?da udhaa?r (?:mein|me))(?: hai)?$/,
    /^(?:सबसे ज्यादा किसका बाकी|सबसे ज्यादा उधार किसका|कौन सबसे ज्यादा उधार में)(?: है)?$/,
  ],
  outstanding: [
    /^(?:what is )?(?:the )?total outstanding$/,
    /^(?:kul|total) (?:kitna (?:baa?ki|udhaa?r)|udhaa?r kitna)(?: hai)?$/,
    /^sab ?ka (?:milake|milakar) kitna baa?ki(?: hai)?$/,
    /^(?:कुल|टोटल) कितना (?:बाकी|उधार)(?: है)?$/,
    /^सब ?का मिलाकर कितना बाकी(?: है)?$/,
  ],
});

function summaryKind(tokens) {
  // normalizeText has already folded apostrophes, nukta and native digits.
  const s = tokens.join(' ').replace(/^please /, '').replace(/^(?:show me|tell me) /, '')
    .replace(/(?: (?:please|batao|dikhao|बताओ|दिखाओ))+$/, '');
  if (/^എല്ലാവരുടെയും ബാക്കി(?: എത്രയാണ്| എത്ര| പറയൂ| കാണിക്കൂ)?$/.test(s)) return 'all';
  if (/^(?:ഇന്നത്തെ|ഇന്ന്) കണക്ക്(?: പറയൂ| കാണിക്കൂ)?$/.test(s)) return 'today';
  const ranking = s.match(/^(?:the )?(?:top|टॉप) (?:3|three|teen|तीन|थ्री)(?: (.+))?$/);
  if (ranking && (!ranking[1] || /^(?:balances|customers|outstanding(?: balances| customers)?)$/.test(ranking[1]) ||
      /^(?:baa?ki|बाकी|udhaa?r|उधार)(?: (?:hai|hain|है|हैं|wale|वाले|customers))?$/.test(ranking[1]))) return 'top';
  // "how much does each person owe", "har kisi ka kitna baaki", "kaun kitna deta hai": everyone, listed.
  const everyone = /(?:^| )(?:each|every|everyone|everybody|har|harek|sabhi|हर|हरेक|सभी)(?: |$)/.test(s) ||
    /^(?:who owes what|kaun kitna|कौन कितना)/.test(s);
  if (everyone && /(?:^| )(?:paid|pay|diya|diye|jama|chukaya|दिया|दिए|जमा|चुकाया)(?: |$)/.test(s) && !/(?:owe|baa?ki|बाकी|due|dena|देना)/.test(s)) return 'allPaid';
  if (everyone && /(?:owe|owes|baa?ki|बाकी|kitna|कितना|how much|what|due|udhaa?r|उधार|deta|dena|देता|देना)/.test(s)) return 'all';
  // "who has not paid for 30 days", "30 din se kisne nahi diya", "purana baaki kiska hai": old dues.
  // "who hasn't paid": everyone who owes.
  const who = /(?:^| )(?:who|whose|kisne|kiska|kiske|kaun|किसने|किसका|किसके|कौन)(?: |$)/.test(s);
  const old = /(?:^| )(?:purana|puraana|old|पुराना|पुराने|long|while|months?|mahina|mahine|महीना|महीने)(?: |$)/.test(s) ||
    /(?:^| )\d+ (?:days?|din|दिन)(?: |$)/.test(s);
  const unpaid = /(?:not paid|hasnt paid|havent paid|nahi? diy[ae]|nahin diy[ae]|नहीं दिया|नहीं दिए)/.test(s);
  if (who && old && (unpaid || /(?:baa?ki|बाकी|udhaa?r|उधार|owe|owes|due)/.test(s))) return 'overdue';
  if (who && unpaid) return 'all';
  for (const [kind, patterns] of SHOP_QUESTIONS) {
    if (patterns.some(pattern => pattern.test(s))) return kind;
  }
  if (s === 'kitna jama hua' || s === 'कितना जमा हुआ') return 'today';
  for (const [kind, periods] of PERIODS) {
    for (const period of periods) {
      if (s === period && (kind === 'week' || kind === 'month' || s === 'yesterday')) return kind;
      const activity = s.startsWith(period + ' ') ? s.slice(period.length + 1)
        : s.endsWith(' ' + period) ? s.slice(0, -period.length - 1) : '';
      if (activity && ACTIVITY.some(pattern => pattern.test(activity))) return kind;
    }
  }
  return null;
}

// A rank with extra words or another limit is still a question. Do not let
// the fallback entry parser charge an account called Top for the list size.
function parseSummary(tokens) {
  const summary = summaryKind(tokens);
  const otherRanking = !summary && tokens.some((word, i) => {
    if (word !== 'top' && word !== 'टॉप') return false;
    const limit = tokens[i + 1], item = tokens[i + 2];
    return item && (isDigits(limit) || isNumberWord(limit) || limit === 'थ्री') &&
      (L.matches(L.BALANCE, item) || L.matches(L.CREDIT_STRONG, item) || item === 'balances');
  });
  if (!summary && !otherRanking) return null;
  return {
    intent: INTENTS.TOTAL, summary, name: null, amount: null, full: false, isQuestion: true, asksTotal: true,
    tokens, unknown: [], conflicts: [], why: [`'${tokens.join(' ')}' → ${summary || 'shop'} summary`],
  };
}

// A Malayalam verb ending can turn a payment into a question, denial or
// promise. Match the whole remaining phrase after extracting the name and
// amount. Never let an unrecognised ending fall through to a credit keyword.
// Stands for "the customer just talked about" (അവളുടെ, അവന്റെ); the engine puts the name in.
const LAST_CUSTOMER = '@last';

function parseMalayalam(tokens, text, opts) {
  const has = cls => tokens.some(t => L.matches(cls, t));
  const questionWord = t => L.matches(L.QUESTION, t) || /(?:ോ|ല്ലേ)$/.test(t);
  const isQuestion = /[?？]/.test(text) || tokens.some(questionWord) || has(L.QUESTION_START);
  const denied = has(L.NEGATION) || tokens.some(t => /(?:ില്ല|യില്ല|രുത്|േണ്ട|ണ്ടല്ല|ക്കണ്ട|ണ്ട|രുതേ)$/.test(t));
  const amount = amountIn(tokens, opts);
  let found = findName(tokens, amount);
  // "അവളുടെ ക്ലിയർ ചെയ്യൂ": the customer just talked about. The engine fills in who, and reads it back.
  const PRONOUN = {
    'അവന്റെ': 'possessive', 'അവളുടെ': 'possessive', 'അവളിന്റെ': 'possessive', 'അയാളുടെ': 'possessive', 'അവരുടെ': 'possessive',
    'അദ്ദേഹത്തിന്റെ': 'possessive', 'അവന്': 'recipient', 'അവൾക്ക്': 'recipient', 'അയാൾക്ക്': 'recipient', 'അവർക്ക്': 'recipient',
    'അവൻ': null, 'അവൾ': null, 'അയാൾ': null, 'അവർ': null,
  };
  const pronounAt = tokens.findIndex(t => Object.hasOwn(PRONOUN, t));
  if (!found && pronounAt !== -1) found = { name: LAST_CUSTOMER, start: pronounAt, end: pronounAt, role: PRONOUN[tokens[pronounAt]], unknown: [] };
  const name = found?.name || null;
  const frame = {
    tokens, name, amount: amount?.value ?? null, intent: null, full: false, isQuestion,
    asksTotal: has(L.TOTAL), negated: denied, unknown: [], conflicts: [], why: [],
    yes: has(L.YES), no: has(L.NO), affirmed: !isQuestion && tokens.every(t => L.matches(L.YES, t)),
  };
  const result = (intent, extra) => ({ ...frame, intent, ...extra });
  const ask = () => result(null, { unclear: true });
  const sentence = tokens.join(' ');
  if (tokens.every(t => L.matches(L.YES, t) || L.matches(L.NO, t))) {
    return isQuestion || (frame.yes && frame.no) ? ask() : frame;
  }
  if (denied || frame.no) return result(null, { negated: true });
  if (has(L.REMIND)) return result(INTENTS.REMIND);
  if (has(L.HELP)) return result(INTENTS.HELP);
  if (tokens.some(t => ['കിലോ', 'ലിറ്റർ', 'ഗ്രാം', 'പൈസ'].includes(t))) return ask();
  if (isQuestion) {
    if (!has(L.TOTAL) && (!name || tokens.every(questionWord))) return ask();
    return result(has(L.TOTAL) && !name ? INTENTS.TOTAL : INTENTS.BALANCE);
  }
  if (/^(?:തെറ്റ്|(?:(?:അവസാന|അവസാനത്തെ|കഴിഞ്ഞ) എൻട്രി )?(?:മായ്ക്കൂ|മായ്ക്കുക|റദ്ദാക്കൂ))$/.test(sentence)) {
    return result(INTENTS.UNDO);
  }
  if (has(L.TOTAL)) return result(INTENTS.TOTAL);
  if (has(L.UNDO) || frame.yes || found?.unknown.length || (found && found.end !== found.start)) return ask();
  // Normalisation strips punctuation and commas. Refuse malformed
  // groupings, signs and fractions before they can change a figure.
  if (/[-−+]\s*[\d൦-൯]|(?:^|\s)\.[\d൦-൯]|[%½¼¾]/.test(text)) return ask();
  for (const [digits] of text.matchAll(/[0-9൦-൯]+(?:,[0-9൦-൯]+)+/g)) {
    if (!/^[0-9൦-൯]{1,3}(?:,[0-9൦-൯]{2})*,[0-9൦-൯]{3}$/.test(digits)) return ask();
  }

  // An amount must be one complete number, with no stray currency or unit.
  if (amount && (amount.groups !== 1 || amount.value === null || amount.value <= 0 ||
      tokens.some(t => /\.\d{3}/.test(t)))) return ask();
  const rest = tokens.filter((t, i) => {
    if (i === found?.start || ['ഇന്ന്', 'ഇന്നലെ', 'ആ'].includes(t)) return false;
    if (!amount) return true;
    if (i >= amount.start && i <= amount.end) return false;
    return !((i === amount.end + 1 || i === amount.start - 1) && ['രൂപ', 'rupees', 'rs'].includes(t));
  }).join(' ');
  const role = found?.role;
  if (!rest && tokens.includes('ഇന്ന്')) return ask();
  if (!rest) return frame; // a bare name, amount or missing direction
  if (/^(?:പഴയ ബാക്കി|പഴയ കടം)$/.test(rest)) return result(INTENTS.OPENING);
  if (/^(?:ബാക്കി|കടം) (?:ആക്കൂ|ആക്കുക)$/.test(rest)) {
    return name && amount && role !== 'recipient' ? result(null, { setTo: amount.value }) : ask();
  }
  // "രമേശിന്റെ (കടം) ക്ലിയർ ചെയ്യൂ" clears all of it; "50 രൂപ ക്ലിയർ ചെയ്യൂ" clears 50. Read back either way.
  if (/^(?:(?:കടം|ബാക്കി|കണക്ക്|അക്കൗണ്ട്|പറ്റ്|(?:കടത്തിൽ|ബാക്കിയിൽ) ?നിന്ന്) )?(?:മുഴുവൻ |മുഴുവനും )?(?:(?:ക്ലിയർ|clear)(?: (?:ചെയ്യൂ|ചെയ്യ്|ചെയ്യുക|ചെയ്യണം|ചെയ്തേക്ക്|ചെയ്തോ|ആക്കൂ|ആക്ക്|ആക്കുക))?|തീർക്കൂ|തീർക്കുക|തീർത്തേക്ക്)$/.test(rest)) {
    if (role === 'recipient') return ask();
    const who = name ? {} : { name: LAST_CUSTOMER }; // "50 രൂപ ക്ലിയർ ചെയ്യൂ": the customer just talked about
    return amount ? result(INTENTS.PAYMENT, { uncertain: true, ...who }) : result(INTENTS.PAYMENT, { full: true, uncertain: true, ...who });
  }
  if (/^(?:(?:കടത്തിൽ|ബാക്കിയിൽ) ?നിന്ന് )?(?:കുറയ്ക്കൂ|കുറക്കൂ|കുറയ്ക്കുക)$/.test(rest)) {
    return result(INTENTS.PAYMENT, { uncertain: true });
  }
  if (/^(?:ബാക്കി|കണക്ക്|കിട്ടാനുണ്ട്|തരാനുണ്ട്|ബാക്കിയുണ്ട്)$/.test(rest)) {
    return result(name ? INTENTS.BALANCE : INTENTS.TOTAL);
  }
  if (/^(?:(?:കടം|ബാക്കി|കണക്ക്) )?(?:മുഴുവൻ|മുഴുവനും) (?:തീർത്തു|തന്നു|അടച്ചു|കൊടുത്തു തീർത്തു)$/.test(rest)) {
    return !amount && role !== 'recipient' ? result(INTENTS.PAYMENT, { full: true, uncertain: true }) : ask();
  }
  if (/^(?:തന്നു|അടച്ചു|വരവ്|തിരിച്ചു തന്നു|തിരികെ തന്നു|തിരിച്ചുതന്നു|തിരിച്ചടച്ചു|കൊടുത്തു ?തീർത്തു|കിട്ടി)$/.test(rest) ||
      (role === 'source' && /^(?:നിന്ന്|നിന്നും) കിട്ടി$/.test(rest))) {
    return role === 'recipient' ? ask() : result(INTENTS.PAYMENT);
  }
  if (/^(?:കടം|പറ്റ്|പറ്റു|പറ്റിൽ)(?: കൊടുത്തു| വാങ്ങി| എടുത്തു| എഴുതൂ| ചേർക്കൂ)?$/.test(rest) ||
      (amount && rest === 'രൂപയുടെ സാധനം കടം വാങ്ങി') || /^(?:കണക്കിൽ|അക്കൗണ്ടിൽ) (?:എഴുതൂ|ചേർക്കൂ)$/.test(rest)) {
    // "Ramesh's debt is 200" may be an existing balance.
    if (role === 'possessive' && !/എഴുതൂ|ചേർക്കൂ/.test(rest)) return ask();
    if (role === 'source' || (role === 'recipient' && /വാങ്ങി|എടുത്തു/.test(rest))) return ask();
    return result(INTENTS.CREDIT);
  }
  return ask();
}

/**
 * @param {string} text  what the speech recogniser heard
 * @param {{expectAmount?: boolean}} [opts]  set when the app has just asked "how much?"
 */
function parseUtterance(text, opts = {}) {
  const heard = tokenize(text);
  // Keep the shared parser for mixed phrases whose only Malayalam is
  // a number (for example "Imran ko ഇരുനൂറ്റി അമ്പത് udhaar").
  const ml = heard.filter(isMalayalam);
  if (!opts.shared && ml.length && (ml.length === heard.length || ml.some(t => !isNumberWord(t)))) {
    const own = parseSummary(heard) || parseMalayalam(heard, text, opts);
    if (!own.unclear) return own;
    // "രമേശ് paid 125 rupees": what the shared reader makes of it, only ever read back.
    // Not for a promise ("നാളെ 100 pay ചെയ്യും"), a refusal, or a name the shared reader ran into goods ("രമേശിന് milk").
    if (!heard.some(t => /[a-z]/i.test(t))) return own; // all Malayalam: the Malayalam reader's word is final
    if (heard.some(t => /^(?:നാളെ|പിന്നെ|tomorrow|എൻട്രി|മായ്ക്കൂ|പൈസ|കിലോ|ലിറ്റർ|ഗ്രാം)$|(?:ും|ണ്ട|ണ്ട്|ില്ല|രുത്|രുതേ|ാൽ)$|^ചെയ്യാൻ$/.test(t))) return own;
    const shared = parseUtterance(text, { ...opts, shared: true });
    if (!shared.name || /\s/.test(shared.name)) return own;
    if (shared.name && shared.setTo != null) return shared; // "set രമേശിന്റെ balance to 350": asked before anything is written
    return shared.name && shared.amount && (shared.intent === INTENTS.CREDIT || shared.intent === INTENTS.PAYMENT) && !shared.negated
      ? { ...shared, uncertain: true } : own;
  }
  // "Has Ramesh paid in full?" asks about the book. It must not change it.
  const endsAsQuestion = /[?？]\s*["'”’)]*\s*$/.test(String(text || ''));
  const correction = applyCorrection(heard);
  const tokens = correction ? correction.tokens : heard;
  const frame = parseSummary(tokens) || parseTokens(tokens, opts, endsAsQuestion);
  frame.tokens = heard;
  frame.correction = correction
    ? { marker: correction.marker, from: correction.from, last: correction.last }
    : null;
  if (correction) {
    const change = correction.from && frame.amount && correction.from !== frame.amount
      ? `: ${correction.from} → ${frame.amount}` : '';
    frame.why.unshift(`'${correction.marker}' → correction${change}`);
  }
  return frame;
}

function parseTokens(tokens, opts, endsAsQuestion) {
  // "Suresh ne 100 diye kya": a sentence-final "kya" asks, even with no "?".
  // So does a tag after a past or present auxiliary: "de diye the na",
  // "jama kiye the ना", "baaki hai na". ("likh do na" is a request: it writes.)
  const last = tokens[tokens.length - 1];
  const tagged = ['na', 'naa', 'ना', 'नां'].includes(last) &&
    ['the', 'thi', 'tha', 'hai', 'hain', 'थे', 'थी', 'था', 'है', 'हैं'].includes(tokens[tokens.length - 2]);
  const isQuestion = L.matches(L.QUESTION_START, tokens[0]) ||
    (endsAsQuestion && !L.matches(L.REQUEST_START, tokens[0])) ||
    (tokens.length > 1 && (last === 'kya' || last === 'क्या')) || tagged ||
    // "kab diye the", "जमा किए थे क्या जी": asking, not telling
    tokens.some((t) => ['kab', 'कब'].includes(t)) || tokens.some((t, i) => t === 'when' && ['did', 'does', 'do', 'will', 'was', 'is'].includes(tokens[i + 1] || '')) ||
    (tokens.length > 2 && ['kya', 'क्या'].includes(tokens[tokens.length - 2]) && ['ji', 'जी', 'bhai', 'na', 'ना'].includes(last));
  const has = (cls) => tokens.some((t) => L.matches(cls, t));
  const indexOf = (cls) => tokens.findIndex((t) => L.matches(cls, t));

  const amount = amountIn(tokens, opts);
  const found = findName(tokens, amount);
  const name = found ? found.name : null;
  const role = found ? found.role : null;

  // Sarvam hears Hinglish "udhaar" as उद्धार. Only accept the homophone
  // at the end of a directed money phrase, e.g. "रमेश को ₹200 उद्धार".
  const spokenCredit = last === 'उद्धार' && role === 'recipient' && amount && amount.nearCurrency &&
    tokens.slice(amount.end + 1, -1).every(t => L.matches(L.CURRENCY, t));

  let intent = null;
  let full = false;
  let owesStatement = false;
  // "Suraj ko 200 udhaar mila": he got it (credit), not money that came in.
  const GOT = ['mila', 'mile', 'mili', 'mil', 'मिला', 'मिले', 'मिली', 'मिल'];
  const onlyGotToThem = (words) => role === 'recipient' &&
    words.filter((t) => L.matches(L.PAY_STRONG, t)).every((t) => GOT.includes(t));
  // "सूरज 150 उधार ले चुका है": he has taken it. चुका after ले is "already", not "paid".
  const tookAlready = tokens.some((t, i) => ['चुका', 'चुकी', 'चुके', 'chuka', 'chuki', 'chuke'].includes(t) && ['ले', 'le'].includes(tokens[i - 1]));
  // "Suraj owes (me) 200", never "I owe Suraj 200" (the shop owes him).
  const owesAfterName = () => {
    const at = tokens.findIndex((t) => t === 'owes' || t === 'owe');
    return at !== -1 && Boolean(found) && found.end < at &&
      !tokens.slice(0, at).some((t) => L.matches(L.FIRST_PERSON, t));
  };
  const sentence = tokens.join(' ');

  // Money that is still to come ("has to give", "will pay", "देने हैं") is a
  // debt. It must never be written down as money received.
  const timing = moneyStillToCome(tokens);
  const through = timing ? completedThrough(tokens, amount, found, timing.at) : -1;
  const entryWords = through < 0 ? tokens : tokens.slice(0, through + 1);
  const hasEntry = (cls) => entryWords.some(t => L.matches(cls, t));
  const later = timing && through < 0 ? timing.direction : null;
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

  // "500 baaki hai" alone describes the book. Only an explicit earlier
  // debt can propose an opening entry, and even that requires a read-back.
  const historical = has(L.OPENING) || /(?:^| )(?:p[ae]hle se|पहले से|from before)(?: |$)/.test(sentence);
  const oldDebt = historical && (has(L.BALANCE) || has(L.CREDIT_STRONG));
  const lookup = isQuestion || has(L.QUESTION) || tokens.some(t =>
    ['show', 'tell', 'batao', 'bataiye', 'dikhao', 'बताओ', 'बताइए', 'दिखाओ'].includes(t));
  if (oldDebt) {
    const unclear = !amount || lookup || endsAsQuestion || timing || has(L.NEGATION) ||
      has(L.PAY_STRONG) || has(L.GIVE) || has(L.TAKE) || has(L.SETTLE) || has(L.UNDO) ||
      has(L.TOTAL) || has(L.UNIT) || has(L.GOODS) || speakerFirst || fromSpeaker || role === 'recipient';
    intent = unclear ? (name ? INTENTS.BALANCE : INTENTS.TOTAL) : INTENTS.OPENING;
  } else if (!amount) {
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
    // "Suraj ka udhaar pay kiya", "सूरज का उधार चुका दिया": his udhaar was
    // paid off. No amount, so the whole balance; read back before it is written.
    const PAID_OFF = ['pay', 'paid', 'payment', 'chuka', 'chukaya', 'chukaye', 'chukai', 'chukta', 'jama', 'repaid', 'cleared', 'settled',
      'bhugtan', 'चुका', 'चुकाया', 'चुकाए', 'चुकाई', 'चुकता', 'जमा', 'भुगतान', 'पेमेंट', 'पेड'];
    const paidOffCredit = name && !paidInFull && !later && !isQuestion && !has(L.QUESTION) && role !== 'recipient' &&
      has(L.CREDIT_STRONG) && tokens.some((t) => PAID_OFF.includes(t)) && !has(L.NEGATION);

    if (has(L.UNDO)) intent = INTENTS.UNDO;
    else if (has(L.HELP) || HELP_PHRASES.some((p) => sentence.includes(p))) intent = INTENTS.HELP;
    else if (paidInFull) { intent = INTENTS.PAYMENT; full = true; }
    else if (paidOffCredit) { intent = INTENTS.PAYMENT; full = true; owesStatement = true; }
    else if (has(L.QUESTION) || has(L.BALANCE) || has(L.TOTAL)) {
      // "How much does" with nothing after it is a sentence that was cut
      // short, not a question about everyone: with no name and no word about
      // balances or totals, the app asks whose account is meant.
      intent = name || !(has(L.BALANCE) || has(L.TOTAL)) ? INTENTS.BALANCE : INTENTS.TOTAL;
    }
    // "Ramesh has to pay" with no amount: answer with what he owes.
    else if (later) intent = name ? INTENTS.BALANCE : INTENTS.TOTAL;
    else if (has(L.PAY_STRONG) && !onlyGotToThem(tokens)) intent = INTENTS.PAYMENT;
    else if (has(L.CREDIT_STRONG)) intent = INTENTS.CREDIT;
  } else if (later) {
    // A future transfer only looks up the account. An unclear obligation
    // ("I have to give Ramesh 100") still asks who owes whom.
    intent = customerOwes ? INTENTS.CREDIT : timing.future ? INTENTS.BALANCE : null;
  } else if ((hasEntry(L.PAY_STRONG) && !onlyGotToThem(entryWords) && !tookAlready) || cameIn) {
    intent = INTENTS.PAYMENT;
  } else if (hasEntry(L.CREDIT_STRONG) || spokenCredit) {
    intent = INTENTS.CREDIT;
  } else if (hasEntry(L.TAKE)) {
    // "Ramesh took 200 of goods" is credit, "took 100 from Ramesh" is a payment.
    intent = role === 'source' ? INTENTS.PAYMENT : INTENTS.CREDIT;
  } else if (hasEntry(L.GIVE)) {
    // "Ramesh ko 200 diye" (gave to Ramesh) is credit,
    // "Ramesh ne 200 diye" / "Ramesh gave 200" is a payment.
    // Only a finished "gave" counts as a payment; a bare "give" or "de" does not.
    const verbAt = indexOf(L.GIVE);
    const nameBeforeVerb = found && found.end < verbAt;
    const done = hasEntry(L.GIVE_DONE) || entryWords.some((t, i) => L.matches(L.GIVE, t) && L.matches(L.DONE_AFTER_STEM, tokens[i + 1]));
    if (role === 'recipient') intent = INTENTS.CREDIT;
    else if (!done) intent = null;
    else if (role === 'agent' || role === 'source' || nameBeforeVerb) intent = INTENTS.PAYMENT;
    else intent = INTENTS.CREDIT;
  } else if (hasEntry(L.CREDIT_WEAK)) {
    intent = INTENTS.CREDIT;
  } else if (name && !isQuestion && !has(L.QUESTION) && owesAfterName()) {
    // "Suraj owes 200": English for udhaar. It can also state a balance, so
    // it is read back ("₹200 credit for Suraj — right?") before it is written.
    intent = INTENTS.CREDIT;
    owesStatement = true;
  } else if (hasEntry(L.BALANCE)) {
    intent = name ? INTENTS.BALANCE : INTENTS.TOTAL;
  }

  // The shop itself borrowing or paying out is not a customer entry, and "ko"
  // with a paid word has no clear direction. These ask "credit or payment?":
  //   "Maine Suraj se 150 udhaar liya", "I borrowed 150 from Ramesh", "Mujhe Suraj se udhaar mila"
  //   "I paid Suraj 150", "Suraj ko maine 150 pay kiya", "मैंने सूरज का 150 का उधार चुका दिया"
  //   "Suraj ko 150 udhaar chuka diya"
  const SPEAKER_DOES = ['i', 'we', 'maine', 'mene', 'humne', 'hamne', 'मैंने', 'मैने', 'हमने'];
  const speakerDoes = tokens.some((t) => SPEAKER_DOES.includes(t));
  const speakerGot = tokens.some((t) => ['mujhe', 'mujhko', 'hume', 'humein', 'hamein', 'मुझे', 'मुझको', 'हमें'].includes(t));
  // "Suraj se 140 ka udhaar vasool kiya": collected, so money came in. Only once it
  // is done: "vasool karne hain" is still owed, which stays credit.
  const VASOOL = ['vasool', 'wasool', 'vasul', 'वसूल', 'collected', 'recovered'];
  const DONE = ['kiya', 'kiye', 'liya', 'liye', 'lie', 'hua', 'hue', 'gaya', 'gaye', 'किया', 'किए', 'किये', 'लिया', 'लिए', 'हुआ', 'हुए', 'गया', 'गए', 'लिये', 'collected', 'recovered'];
  const LATER = ['jayega', 'jaayega', 'jayegi', 'jaenge', 'jayenge', 'hoga', 'honge', 'karna', 'karne', 'karenge', 'karunga', 'lena', 'lene', 'lenge', 'jana', 'jaana', 'jani', 'जाएगा', 'जायेगा', 'होगा', 'होंगे', 'करना', 'करने', 'करेंगे', 'करूंगा', 'लेना', 'लेने', 'लेंगे', 'जाना', 'जानी', 'जाने', 'jaane', 'jane', 'जाएंगे', 'जायेंगे', 'जाएगी', 'जायेगी', 'jaayenge', 'jaayega', 'will', 'yet', 'pending'];
  const vasool = tokens.some((t) => VASOOL.includes(t));
  if (vasool && (intent === INTENTS.CREDIT || intent === INTENTS.PAYMENT || (!intent && name)) && role !== 'recipient') {
    // Done: money came in. Still to come ("vasool karna hai", "kal vasool ho jayega"): ask.
    const toBe = tokens.some((t, i) => t === 'to' && tokens[i + 1] === 'be'); // "still to be collected"
    intent = tokens.some((t) => DONE.includes(t)) && !toBe && !tokens.some((t) => LATER.includes(t)) ? INTENTS.PAYMENT : null;
  }

  // Udhaar *from* someone is the shop borrowing ("Ramesh se 120 udhaar liya / laaye / mila",
  // "I borrowed 150 from Ramesh"), unless it is coming back ("udhaar wapas mila", "vasool").
  const BACK = ['wapas', 'vapas', 'वापस', 'vasool', 'wasool', 'वसूल', 'back', 'returned', 'return', 'recovered', 'collected',
    'chukaya', 'chukaye', 'chuka', 'चुकाया', 'चुकाए', 'चुका', 'jama', 'जमा'];
  const creditFrom = (intent === INTENTS.CREDIT || intent === INTENTS.PAYMENT) && role === 'source' &&
    (has(L.CREDIT_STRONG) || tokens.some((t) => ['borrowed', 'borrow', 'took', 'loan'].includes(t))) &&
    !tokens.some((t) => BACK.includes(t));
  const shopPays = intent === INTENTS.PAYMENT && !cameIn && role !== 'source' && (speakerDoes || role === 'recipient');
  // "मैंने रमेश को 150 पे कर दिए": पे कर दिए to someone is paying them out.
  const paidOut = intent === INTENTS.CREDIT && role === 'recipient' && !has(L.CREDIT_STRONG) &&
    tokens.some((t, i) => ['पे', 'pe', 'pay'].includes(t) && ['कर', 'kar', 'किया', 'किए', 'kiya', 'kiye'].includes(tokens[i + 1]));
  if (creditFrom || shopPays || paidOut) {
    intent = null;
    full = false;
  }
  // "Suraj ke naam pe 150 ka udhaar hai": describes the book, like "500 baaki hai".
  const onTheBook = tokens.some((t, i) => ['naam', 'नाम', 'khate', 'खाते', 'account'].includes(t) && ['pe', 'par', 'पे', 'पर'].includes(tokens[i + 1]));
  if (intent === INTENTS.CREDIT && onTheBook && ['hai', 'है', 'hain', 'हैं'].includes(tokens[tokens.length - 1])) intent = name ? INTENTS.BALANCE : INTENTS.TOTAL;

  // "Ramesh ka udhaar se 100 cut karo", "100 kam karo", "reduce Ramesh by 100": off the balance,
  // so a payment, always read back first.
  // Only as an instruction: "100 cut karo / kaat do / kam kar do", "cut 100 from Ramesh", "Ramesh minus 100",
  // "take 100 off". Not "kam daam pe", "bijli cut hai", "hair cut on credit".
  const DO_IT = ['karo', 'kar', 'kardo', 'kariye', 'kijiye', 'kijie', 'karna', 'do', 'de', 'dena', 'dijiye', 'lo', 'lijiye', 'le',
    'करो', 'कर', 'करना', 'कीजिए', 'दो', 'दे', 'देना', 'दीजिए', 'लो', 'लीजिए', 'ले',
    'ho', 'hua', 'hue', 'kiya', 'kiye', 'diya', 'diye', 'हो', 'हुआ', 'हुए', 'किया', 'किए', 'दिया', 'दिए'];
  // "300 na karna", "50 na kaatna", "ना लिखो": told not to.
  // "na kijiye", "न देना": any kar- / likh- / de- / kaat- verb after na.
  const NA_VERB = /^(kar|kr|kij|kari|lik|de|di|do|kaat|kat|undo|chadh|chad|jod|jor|daal|dal|add|rakh|bhar|badh|करो|करना|कर|करें|कीज|करि|लिख|दे|दी|दो|काट|कट|चढ़|चढ|जोड़|जोड|डाल|रख|भर|बढ़|बढ)/;
  const naDenied = tokens.some((t, i) => (t === 'na' || t === 'ना' || t === 'न') && NA_VERB.test(tokens[i + 1] || ''));
  const FROM = ['se', 'से', 'from'];
  const GAVE = ['took', 'bought', 'purchased', 'diya', 'diye', 'दिया', 'दिए', 'liya', 'liye', 'लिया', 'लिए', 'gaya', 'गया'];
  const money = (t) => Boolean(t) && (isDigits(t) || isNumberWord(t) || L.matches(L.CURRENCY, t));
  // "please", "zara", "ji" around the instruction change nothing.
  const FILLER = ['please', 'plz', 'pls', 'zara', 'jara', 'ji', 'bhai', 'bhaiya', 'yaar', 'yar', 'जी', 'ज़रा', 'जरा', 'भाई', 'भैया', 'प्लीज', 'प्लीज़', 'यार'];
  const reduceAt = tokens.findIndex((t, i) => {
    if (!L.matches(L.REDUCE, t)) return false;
    const before = tokens.slice(0, i).filter((w) => !FILLER.includes(w));
    const after = tokens.slice(i + 1).filter((w) => !FILLER.includes(w));
    return before.length === 0 ||                                       // "cut 100 from Ramesh", "please remove 100 from Ramesh"
      before.some((w) => FROM.includes(w)) ||                           // "udhaar se 100 cut karo", "khate se 100 kam"
      (t === 'off' && money(tokens[i - 1])) ||                          // "take 100 off Ramesh"
      ((t === 'minus' || t === 'माइनस') && (money(tokens[i + 1]) || money(tokens[i - 1]))) || // "Ramesh minus 100"
      ((after.length === 0 || DO_IT.includes(after[0])) &&             // "Ramesh ka 100 cut karo", "100 hatao please"
        !tokens.some((w, k) => GAVE.includes(w) && (k < i || k > i + 2))); // ...but not "kapda kaat kar udhaar diya"
  });
  // Any denial beside a cut word ("90 kam na karna", "mat kaato", "don't take 70 off"): nothing is written.
  const NOT = ['na', 'ना', 'mat', 'मत', 'nahi', 'नहीं', 'not', 'dont', "don't", 'never'];
  const reduceDenied = has(L.REDUCE) && (tokens.some((t) => NOT.includes(t)) || naDenied);
  let reduced = false;
  if (name && reduceDenied && (reduceAt !== -1 || tokens.some((t) => FROM.includes(t)))) {
    intent = null; full = false;
  } else if (name && reduceAt !== -1 && !(full && !amount) && (intent === INTENTS.CREDIT || intent === INTENTS.PAYMENT || !intent ||
    intent === INTENTS.UNDO || // "Ramesh ka udhaar hatao": about Ramesh's udhaar, never "undo the last entry"
    (intent === INTENTS.BALANCE && amount))) {
    intent = INTENTS.PAYMENT; full = false; reduced = true;
  }

  // "I owe Suraj 200", "note I owe Suraj", "what we owe Suraj": the shop owes him. Never an entry.
  const owedBySpeaker = tokens.findIndex((t) => t === 'owe' || t === 'owes');
  if (owedBySpeaker !== -1 && tokens.slice(0, owedBySpeaker).some((t) => L.matches(L.FIRST_PERSON, t)) &&
    (intent === INTENTS.CREDIT || intent === INTENTS.PAYMENT)) {
    intent = name ? INTENTS.BALANCE : INTENTS.TOTAL;
    full = false;
  }

  // "...100 chukaye to ab kitna baaki hai", "what does Ramesh still owe after paying 50":
  // a how-much with a still-owed word is a question, with or without the "?".
  // Any "how much" is a question: "...ab kitna dena hai", "how much more does he have to pay".
  const asksBalance = tokens.some((t) => ['kitna', 'kitne', 'kitni', 'कितना', 'कितने', 'कितनी'].includes(t)) ||
    tokens.some((t, i) => t === 'how' && ['much', 'many'].includes(tokens[i + 1])) ||
    (tokens.includes('what') && tokens.some((t) => ['owe', 'owes', 'due', 'left', 'balance', 'outstanding', 'remaining', 'pending'].includes(t)));
  // A question gets an answer (the balance or the total), never an entry or an undo.
  if ((isQuestion || asksBalance) && (intent === INTENTS.CREDIT || intent === INTENTS.PAYMENT || intent === INTENTS.UNDO)) {
    intent = name ? INTENTS.BALANCE : INTENTS.TOTAL;
    full = false;
  }

  // "Ramesh ko yaad dilao", "Ramesh ko 500 ka reminder bhejo": a reminder
  // outranks every money word in the sentence, so it can never write money.
  // ("yaad rakhna" is "remember", not a reminder.)
  if (tokens.some((t, i) => L.matches(L.REMIND, t) && !/^(rakh|रख)/.test(tokens[i + 1] || ''))) {
    intent = INTENTS.REMIND;
    full = false;
  }

  // "Ramesh's udhaar is 300 instead of 700", "Ramesh ka baaki 300 kar do", "set Ramesh's balance to 300":
  // the whole balance becomes this figure. The engine reads the change back before it writes the difference.
  let setTo = null;
  // Money already handed over in this sentence ("paid", "diye", "jama kiye", "cash").
  const paidPast = tokens.some((t) => ['paid', 'gave', 'diye', 'diya', 'दिए', 'दिया', 'दिये', 'kiye', 'kiya', 'किए', 'किया', 'किये',
    'cash', 'कैश', 'नकद', 'nakad'].includes(t));
  // "order cancel hone ke baad", "UPI fail hone pe", "after the order was cancelled": about something else.
  const aside = (i) => ['hone', 'hua', 'होने', 'हुआ', 'hote'].includes(tokens[i + 1] || '') || ['was', 'got', 'had'].includes(tokens[i - 1] || '');
  let creditAfterBalance = false; // "Ramesh ka udhaar 300 likh do": a credit said oddly, read back
  const BAL_WORD = ['baaki', 'baki', 'बाकी', 'balance', 'total', 'kul', 'कुल', 'टोटल', 'due', 'dues', 'outstanding', 'hisaab', 'hisab', 'हिसाब', 'owes'];
  const UDH_WORD = ['udhaar', 'udhar', 'udhari', 'उधार', 'उधारी', 'credit'];
  const balWordAt = tokens.findIndex((t) => BAL_WORD.includes(t) || UDH_WORD.includes(t));
  // Only the customer's own balance: "Ramesh ka udhaar", "Ramesh's udhaar", "Ramesh ka baaki" -- never
  // "Ramesh ko ... udhaar" (an entry) or "I owe Suraj" (the shop's own debt).
  const nameLast = name ? name.toLowerCase().split(' ').pop() : '';
  // "kul / total" in an entry is the bill's total ("Ramesh ko doodh kul 56 udhaar"), never the balance.
  const TOTALISH = ['total', 'kul', 'कुल', 'टोटल'];
  const ownBalance = balWordAt > 0 && !TOTALISH.includes(tokens[balWordAt]);
  const possHi = ownBalance && ['ka', 'ke', 'ki', 'का', 'के', 'की'].includes(tokens[balWordAt - 1]); // "Ramesh ka udhaar"
  const possEn = ownBalance && tokens[balWordAt - 1] === nameLast;                                  // "Ramesh's udhaar"
  const SET_EN = ['set', 'change', 'make', 'update', 'correct', 'fix'];
  const setEnSaid = tokens.some((t) => SET_EN.includes(t)) || tokens.some((t, i) => t === 'should' && tokens[i + 1] === 'be');
  const balanceTalk = possHi || possEn || (ownBalance && setEnSaid);
  if (name && amount && amount.value !== null && balanceTalk && !isQuestion && !asksBalance && intent !== INTENTS.REMIND &&
      (!reduced || tokens[amount.start - 1] === 'to') && !naDenied && !tokens.some((t) => L.matches(L.FIRST_PERSON, t))) {
    const digitAt = (i) => i >= 0 && i < tokens.length && isDigits(tokens[i]);
    // A figure said and taken back: "700 nahi", "not 700", "instead of 700".
    const NO = ['nahi', 'nahin', 'नहीं', 'not'];
    const noAt = tokens.findIndex((t) => NO.includes(t) || t === 'instead');
    let dropped = -1;
    if (noAt !== -1) {
      // English takes the figure back after the word ("not 700", "instead of 700"), Hindi before it ("700 nahi").
      if (tokens[noAt] === 'instead') dropped = digitAt(noAt + 2) ? noAt + 2 : digitAt(noAt + 1) ? noAt + 1 : -1;
      else if (tokens[noAt] === 'not') dropped = digitAt(noAt + 1) ? noAt + 1 : -1;
      else dropped = digitAt(noAt - 1) ? noAt - 1 : -1;
    }
    const kept = dropped !== -1 ? amountIn(tokens.filter((_, i) => i !== dropped)) : null;
    // "set / change / make ... balance (to) 300", "balance should be 300".
    const setEn = setEnSaid || (reduced && tokens[amount.start - 1] === 'to');
    // "Ramesh ka udhaar 300 (hi / bas / abhi) kar do / rakho / rakh dijiye", "Ramesh's udhaar is now 500":
    // a figure AFTER the customer's balance word is what the balance should be -- unless the sentence
    // also adds ("likho", "jodo", "aur", "diya"): then it is a credit, read back.
    const ADD = ['likho', 'likh', 'likhna', 'likhdo', 'jodo', 'jod', 'jodna', 'add', 'plus', 'aur', 'more', 'extra', 'zyada', 'jyada',
      'chadhao', 'chadha', 'chadhana', 'daalo', 'daal', 'badhao', 'badha', 'badhado', 'diya', 'diye', 'liya', 'liye',
      'लिखो', 'लिख', 'लिखना', 'जोड़ो', 'जोड़', 'जोडो', 'जोड', 'और', 'ज़्यादा', 'ज्यादा', 'चढ़ाओ', 'चढ़ा', 'चढाओ', 'चढा', 'डालो', 'डाल',
      'बढ़ाओ', 'बढ़ा', 'बढाओ', 'बढा', 'दिया', 'दिए', 'लिया', 'लिए'];
    const afterBalance = amount.start > balWordAt;
    const STRONG_ADD = /^(badh|jod|chadh|add|plus|बढ़|बढ|जोड़|जोड|चढ़|चढ)/;
    const adds = tokens.some((t) => ADD.includes(t) || STRONG_ADD.test(t) || ['additional', 'another', 'extra', 'more'].includes(t));
    // "udhaar 700 se 300 kar do": from one figure to the next.
    const fromTo = afterBalance && ['se', 'से'].includes(tokens[amount.end + 1]) ? amountIn(tokens.slice(amount.end + 2)) : null;
    // "Ramesh's udhaar" reads the same as "Ramesh udhaar" once the 's is gone, so English needs
    // a set verb after the figure ("300 kar do") or "is" ("Ramesh's udhaar is now 500").
    const SET_HI = ['kar', 'karo', 'kardo', 'karna', 'karde', 'kr', 'krdo', 'karen', 'karein', 'kijiye', 'kariye', 'hai', 'he', 'rakho', 'rakh',
      'rakhna', 'hona', 'set', 'कर', 'करो', 'करदो', 'करना', 'करें', 'कीजिए', 'करिए', 'है', 'रखो', 'रख', 'होना'];
    let k = (fromTo ? amount.end + 2 + fromTo.end : amount.end) + 1;
    while (tokens[k] && L.matches(L.CURRENCY, tokens[k])) k++;
    const saysSet = possHi || (possEn && (SET_HI.includes(tokens[k] || '') || tokens[balWordAt + 1] === 'is' ||
      (tokens[balWordAt] === 'owes' && !has(L.REDUCE))));
    const setHi = afterBalance && saysSet && !adds && (!intent || intent === INTENTS.CREDIT || intent === INTENTS.BALANCE);
    // "udhaar 200 badha do / jodo / add": plainly more udhaar. Only the looser ones ("aur", "diya") are read back.
    creditAfterBalance = afterBalance && possHi && adds && !tokens.some((t) => STRONG_ADD.test(t));
    // "from 700 to 300": the figure after "to".
    const toAt = tokens.lastIndexOf('to');
    const toAmount = setEn && toAt !== -1 ? amountIn(tokens.slice(toAt + 1)) : null;
    if (kept && kept.value !== null) setTo = kept.value;
    else if (dropped === -1 && !has(L.NEGATION) && (setEn || setHi)) {
      setTo = toAmount && toAmount.value !== null ? toAmount.value : fromTo && fromTo.value !== null ? fromTo.value : amount.value;
    }
    if (setTo !== null) { intent = null; full = false; }
  }
  // "set Ramesh's balance to zero", "Ramesh ka udhaar zero kar do".
  const ZERO = ['zero', 'shunya', 'sifar', 'शून्य', 'जीरो', 'ज़ीरो'];
  const zeroAt = tokens.findIndex((t) => ZERO.includes(t));
  if (setTo === null && name && !amount && zeroAt > balWordAt && balanceTalk && !isQuestion && !naDenied && !has(L.NEGATION)) {
    setTo = 0; intent = null; full = false;
  }

  // Money gate: things that make a single entry a guess.
  const conflicts = [];
  const range = amount && amount.value === null;
  if (range) conflicts.push('ambiguous_amount');
  const unitAt = tokens.findIndex((t, i) => i > 0 && L.matches(L.UNIT, t) &&
    (isDigits(tokens[i - 1]) || isNumberWord(tokens[i - 1])));
  // "2 kilo 80 rupaye kilo ke hisaab se", "35 rupees each", "55 rupaye kilo ke
  // bhaav se", "ek ka": the amount is a unit price. The total is read back as
  // quantity x price; with no quantity it is asked for. Never written as is.
  const rest = amount ? tokens.slice(amount.end + 1) : [];
  const counted = (t) => Boolean(t) && (isDigits(t) || isNumberWord(t));
  const perUnit = Boolean(amount) && !range && rest.some((t, k) => L.matches(L.PER, t) ||
    (L.matches(L.UNIT, t) && !counted(rest[k - 1])) ||
    ((t === 'ek' || t === 'एक') && (rest[k + 1] === 'ka' || rest[k + 1] === 'का')) ||
    (['hisaab', 'hisab', 'हिसाब'].includes(t) && (rest[k + 1] === 'se' || rest[k + 1] === 'से')));
  // Only beside a money word: in "Ramesh ko 200 karza" the unknown word may
  // be the shop's own word for credit (spec 4), so it is asked and learned.
  const bareCount = amount && !amount.nearCurrency && !amount.sawMultiplier;
  const goodsWord = bareCount && L.matches(L.GOODS, tokens[amount.end + 1]) ? tokens[amount.end + 1] : null;
  const goods = Boolean(intent) && ((found && found.goods) || goodsWord);
  if (perUnit || goods || (unitAt !== -1 && !(amount && amount.nearCurrency))) conflicts.push('quantity');
  if (amount && amount.groups > 1 && setTo === null) conflicts.push('two_amounts');
  if (found && found.paired) conflicts.push('two_names');

  let value = amount && !range ? Math.round(amount.value * 100) / 100 : null;
  const quantity = perUnit && unitAt !== -1 && unitAt < amount.start && isDigits(tokens[unitAt - 1])
    ? Number(tokens[unitAt - 1]) : null;
  const unitPrice = value;
  if (quantity) value = Math.round(quantity * unitPrice * 100) / 100;
  else if (perUnit || goods) value = null; // a unit price or a count: the total is unknown, so ask
  const why = [];
  if (intent) {
    const word = (DECIDERS[intent] || []).map((cls) => entryWords.find((t) => L.matches(cls, t))).find(Boolean);
    why.push(word ? `'${word}' → ${INTENT_LABEL[intent]}` : `→ ${INTENT_LABEL[intent]}`);
  }
  if (name) why.push(`'${name}' → name`);
  const spoken = amount ? tokens.slice(amount.start, amount.end + 1).join(' ') : '';
  if (range) why.push(`'${spoken}' → unclear amount`);
  else if (goods && !quantity) why.push(`'${spoken} ${goods}' → a count of goods, not money → asked`);
  else if (amount) why.push(`'${spoken}' → ${perUnit ? unitPrice : value}`);
  if (quantity) why.push(`'${tokens[unitAt - 1]} ${tokens[unitAt]}' × ${unitPrice} → ${value}, read back`);
  else if (perUnit) why.push(`${unitPrice} is a price per unit; total not said → asked`);
  else if (unitAt !== -1) why.push(`'${tokens[unitAt - 1]} ${tokens[unitAt]}' → quantity, not money`);
  if (conflicts.includes('two_amounts')) why.push('two amounts heard');
  if (conflicts.includes('two_names')) why.push('two names heard');

  return {
    intent,
    name,
    amount: value,
    full,
    negated: has(L.NEGATION) || naDenied || (reduceDenied && !intent),
    // The frame describes a debt. The engine only reads the account.
    promise: Boolean(later) && (!intent || intent === INTENTS.CREDIT),
    isQuestion,
    asksTotal: has(L.TOTAL),
    newAccount: has(L.NEW_ACCOUNT),
    yes: has(L.YES),
    affirmed: !isQuestion && tokens.length > 0 && tokens.every(t => L.matches(L.YES, t)),
    no: has(L.NO),
    reverse: has(L.REVERSE),
    tokens,
    unknown: found ? found.unknown.filter((t) => !goods || !goods.split(' ').includes(t)) : [],
    conflicts,
    why,
    ...(owesStatement && (intent === INTENTS.CREDIT || intent === INTENTS.PAYMENT) ? { uncertain: true } : {}),
    ...(reduced && intent === INTENTS.PAYMENT ? { uncertain: true } : {}),
    ...(setTo !== null ? { setTo } : {}),
    // Credit in a sentence that also says cut / kam / hatao / clear: read back, never written blind.
    ...(intent === INTENTS.CREDIT && (has(L.REDUCE) || creditAfterBalance) ? { uncertain: true } : {}),
    // "payment due tomorrow" has not been paid yet: read back, never written blind.
    ...(intent === INTENTS.PAYMENT && tokens.some((t) => ['due', 'tomorrow', 'pending'].includes(t)) ? { intent: null, negated: true } : {}),
    // "sau rupaye kam diye": paid short. Not a payment of 100: nothing written.
    ...(tokens.some((t, i) => ['kam', 'कम', 'less'].includes(t) && ['diye', 'diya', 'दिए', 'दिये', 'दिया', 'di', 'दी', 'paid', 'gave'].includes(tokens[i + 1] || ''))
      ? { intent: null, negated: true } : {}),
    // Cancelled or refused: nothing happened. Not when it is about something else that got
    // cancelled or failed ("order cancel hone ke baad 150 diye", "after the order was cancelled").
    ...((intent === INTENTS.CREDIT || intent === INTENTS.PAYMENT) && (
      tokens.some((t) => ['refused', 'refuse', 'refuses', 'mana', 'मना', 'inkaar', 'इनकार'].includes(t)) ||
      tokens.some((t, i) => ['cancel', 'cancelled', 'radd', 'रद्द'].includes(t) && !aside(i)))
      ? { intent: null, negated: true } : {}),
    // A failed payment, unless money was paid another way ("cash mein diye, UPI fail ho gaya").
    ...(intent === INTENTS.PAYMENT && !paidPast &&
      tokens.some((t, i) => ['failed', 'fail', 'फेल', 'declined', 'bounce', 'bounced'].includes(t) && !aside(i))
      ? { intent: null, negated: true } : {}),
    // Maybe, or still to be done ("may pay 50", "jama karwana hai", "udhaar dena hai"): nothing yet; say the balance.
    ...((intent === INTENTS.CREDIT || intent === INTENTS.PAYMENT) && !paidPast && (
      tokens.some((t, i) => ['may', 'might'].includes(t) && ['pay', 'give', 'take', 'return', 'clear'].includes(tokens[i + 1] || '')) ||
      tokens.some((t) => ['maybe', 'shayad', 'शायद'].includes(t)) ||
      tokens.some((t, i) => /^(kar|karw|le|de|lauta|chuka|jama|कर|ले|दे|लौटा|चुका)\S*(na|ना)$/.test(t) && ['hai', 'hain', 'है', 'हैं'].includes(tokens[i + 1] || '')))
      ? (name ? { intent: INTENTS.BALANCE } : { intent: null, negated: true }) : {}),
    // "Suresh owes 100 less than before": 100 off, read back.
    ...(intent === INTENTS.CREDIT && tokens.includes('less') ? { intent: INTENTS.PAYMENT, uncertain: true } : {}),
    // "dikhao / show / batao": look it up, never write it.
    ...((intent === INTENTS.CREDIT || intent === INTENTS.PAYMENT) && name &&
      tokens.some((t) => ['show', 'dikhao', 'dikha', 'दिखाओ', 'दिखा', 'batao', 'बताओ', 'check'].includes(t)) ? { intent: INTENTS.BALANCE } : {}),
    // "Ramesh was paid 100 by me": the shop paid him, not the other way. Ask which.
    ...(intent === INTENTS.PAYMENT && tokens.some((t, i) => t === 'was' && tokens[i + 1] === 'paid') ? { intent: null } : {}),
    // Clearing a whole balance with no amount said ("Imran cleared", "udhaar chukta") always reads back first.
    ...(intent === INTENTS.PAYMENT && full && !amount ? { uncertain: true } : {}),
  };
}

module.exports = { parseUtterance, INTENTS, LAST_CUSTOMER };
