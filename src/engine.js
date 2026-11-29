'use strict';

/**
 * The conversation loop: heard sentence -> frame -> ledger change -> spoken reply.
 *
 * Voice input is messy, so two things make it forgiving:
 *  1. Slot filling. If something is missing ("Ramesh ko udhaar likho") the app
 *     asks one short question ("कितने रुपये?") and the next sentence only has
 *     to carry the missing piece. The unfinished frame travels with the client
 *     as `pending`, so the server stays stateless between requests.
 *  2. Alternatives. The browser's recogniser returns several guesses; the
 *     first one that forms a complete, valid command wins.
 */

const { parseUtterance, INTENTS } = require('./parser');
const { reply, LANGS } = require('./replies');
const { Ledger } = require('./store');
const { nameForReply } = require('./translit');

const ENTRY_INTENTS = new Set([INTENTS.CREDIT, INTENTS.PAYMENT]);
const MAX_ALTERNATIVES = 5;
const MAX_TEXT_LENGTH = 300;

const CONFIRMABLE = new Set([INTENTS.CREDIT, INTENTS.PAYMENT, INTENTS.BALANCE]);

function cleanPending(pending) {
  if (!pending || typeof pending !== 'object') return null;
  const out = {};
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : null);
  if (['name', 'amount', 'type', 'confirm'].includes(pending.ask)) out.ask = pending.ask;
  const allowed = out.ask === 'confirm' || out.ask === 'name' ? CONFIRMABLE : ENTRY_INTENTS;
  if (allowed.has(pending.intent)) out.intent = pending.intent;
  if (text(pending.name)) out.name = text(pending.name);
  if (text(pending.spoken)) out.spoken = text(pending.spoken);
  if (Ledger.validAmount(pending.amount)) out.amount = pending.amount;
  if (pending.full === true) out.full = true;
  return Object.keys(out).length ? out : null;
}

/** Fill the gaps of a new frame from the question we asked a moment ago. */
function mergeWithPending(frame, pending) {
  if (!pending || pending.ask === 'confirm') return frame;
  const isFreshCommand = frame.intent && !ENTRY_INTENTS.has(frame.intent);
  if (isFreshCommand) return frame;
  // A full new entry ("Sunita ko 50 udhaar") replaces the unfinished one.
  if (frame.intent && frame.name && frame.amount) return frame;
  // The answer to "whose account?" is just a name, the answer to "how much?"
  // is just a number, the answer to "credit or payment?" is just a verb.
  return {
    ...frame,
    intent: frame.intent || pending.intent || null,
    name: frame.name || pending.name || null,
    amount: frame.amount || pending.amount || null,
  };
}

function completeness(frame) {
  if (ENTRY_INTENTS.has(frame.intent)) return frame.name && (frame.amount || frame.full) ? 3 : 2;
  if (frame.intent === INTENTS.BALANCE) return frame.name ? 3 : 2;
  if (frame.intent) return 3;
  if (frame.name && frame.amount) return 2;
  return frame.name || frame.amount ? 1 : 0;
}

function understand(candidates, pending) {
  let best = null;
  for (const text of candidates) {
    const parsed = parseUtterance(text, { expectAmount: Boolean(pending && pending.ask === 'amount') });
    const frame = mergeWithPending(parsed, pending);
    const score = completeness(frame);
    if (!best || score > best.score) best = { frame, score, text };
    if (score === 3) break;
  }
  return best;
}

/**
 * The answer to "did you mean Ramesh?". Returns the frame to act on, or null
 * when the reply was neither yes nor no nor a new command.
 */
function answerToConfirm(frame, pending) {
  const saysSomethingNew = frame.name || frame.amount;
  if (saysSomethingNew && frame.intent) return frame;                 // moved on to a new command
  const meant = { intent: pending.intent, amount: pending.amount || null, full: Boolean(pending.full), tokens: [] };
  if (frame.no) return { ...meant, name: pending.spoken, newAccount: true, declined: true };
  if (frame.yes) return { ...meant, name: pending.name };
  return saysSomethingNew || frame.intent ? frame : null;
}

function handleUtterance(input, ledger) {
  const lang = LANGS.includes(input && input.lang) ? input.lang : 'hi';
  const pending = cleanPending(input && input.pending);
  const candidates = [input && input.text, ...((input && Array.isArray(input.alternatives)) ? input.alternatives : [])]
    .filter((s) => typeof s === 'string' && s.trim())
    .map((s) => s.trim().slice(0, MAX_TEXT_LENGTH))
    .slice(0, MAX_ALTERNATIVES);

  // Names are written the way the reply's voice can read them.
  const spoken = (data) => {
    const out = { ...data };
    for (const field of ['name', 'suggestion', 'spoken']) {
      if (out[field]) out[field] = nameForReply(out[field], lang);
    }
    if (out.top) out.top = { ...out.top, name: nameForReply(out.top.name, lang) };
    return out;
  };

  const done = (action, key, data = {}, extra = {}) => ({
    ok: true,
    lang,
    heard: extra.heard || candidates[0] || '',
    action,
    reply: reply(lang, key, spoken(data)),
    pending: extra.pending ? cleanPending(extra.pending) : null,
    entry: extra.entry || null,
    focus: extra.focus || null,
  });

  if (!candidates.length) return done('unknown', 'unknown');

  const understood = understand(candidates, pending);
  const heard = understood.text;
  let frame = understood.frame;

  if (pending && pending.ask === 'confirm') {
    const answer = answerToConfirm(frame, pending);
    // Neither yes nor no: ask the same thing again rather than guess.
    if (!answer) return done('ask', 'confirmName', { name: pending.name, spoken: pending.spoken }, { heard, pending });
    frame = answer;
  }

  const { intent, name } = frame;
  let { amount } = frame;

  if (intent === INTENTS.HELP) return done('help', 'help', {}, { heard });

  if (intent === INTENTS.UNDO) {
    const undone = ledger.undoLast();
    if (!undone) return done('nothing_to_undo', 'nothingToUndo', {}, { heard });
    return done('undone', 'undone', undone.entry, { heard, focus: undone.entry.name });
  }

  const total = () => {
    const s = ledger.summary();
    return done('total', 'total', { total: s.totalOutstanding, count: s.customersWithDues, top: s.top }, { heard });
  };
  if (intent === INTENTS.TOTAL) return total();

  // Which account does the spoken name mean? An exact or contained match is
  // used straight away. A near miss ("Remesh" for Ramesh) is never guessed:
  // the app asks, and the answer is yes or no.
  const account = !name ? null : (frame.newAccount ? ledger.findCustomer(name) : ledger.resolve(name));
  const nearMiss = name && !account && !frame.newAccount ? ledger.suggest(name) : null;
  const askWhichAccount = (forIntent) => done('ask', 'confirmName', { name: nearMiss, spoken: name }, {
    heard,
    pending: { ask: 'confirm', intent: forIntent, name: nearMiss, spoken: name, amount, full: frame.full },
  });
  const notFound = () => done('not_found', 'notFound', { name }, { heard });

  // A bare name ("Ramesh") is read as "what is Ramesh's balance?".
  if (intent === INTENTS.BALANCE || (!intent && name && (!amount || frame.isQuestion))) {
    if (account) {
      return done('balance', 'balance', { name: account.name, balance: ledger.balanceOf(account.name) }, { heard, focus: account.name });
    }
    if (nearMiss) return askWhichAccount(INTENTS.BALANCE);
    // "sabka milakar kitna": a question about everyone, with a stray word in it.
    if (frame.asksTotal) return total();
    // "How much does": a question with nobody in it. Ask, do not guess.
    if (!name) return done('ask', 'askWhose', {}, { heard, pending: { intent: INTENTS.BALANCE, ask: 'name' } });
    // Words we do not know that match no customer are noise, not a name.
    return intent ? notFound() : done('unknown', 'unknown', {}, { heard });
  }

  if (ENTRY_INTENTS.has(intent)) {
    // "Ramesh ne paise nahi diye": nothing happened, so nothing is written.
    if (frame.negated) return done('negated', 'negated', {}, { heard });

    if (!name) return done('ask', 'askName', {}, { heard, pending: { intent, amount, ask: 'name' } });

    // A payment from someone who is not in the book is far more likely a
    // misheard name than a real advance, so no account is opened for it.
    if (intent === INTENTS.PAYMENT && !account) return nearMiss ? askWhichAccount(intent) : notFound();
    // Credit for an unknown name opens an account, unless the name is one
    // letter away from an existing one: then ask first.
    if (intent === INTENTS.CREDIT && !account && nearMiss) return askWhichAccount(intent);

    // "Sunita ne poora paisa de diya": the amount is whatever she owes.
    if (intent === INTENTS.PAYMENT && frame.full && !amount) {
      const due = ledger.balanceOf(account.name);
      if (due <= 0) return done('balance', 'balance', { name: account.name, balance: due }, { heard, focus: account.name });
      amount = due;
    }

    if (!amount) return done('ask', 'askAmount', { name: account ? account.name : name }, { heard, pending: { intent, name: account ? account.name : name, ask: 'amount' } });
    if (!Ledger.validAmount(amount)) return done('ask', 'badAmount', {}, { heard, pending: { intent, name: account ? account.name : name, ask: 'amount' } });

    const type = intent === INTENTS.CREDIT ? 'credit' : 'payment';
    const result = ledger.addEntry({ name: account ? account.name : name, type, amount, heard, lang });
    return done(type, type, { name: result.customer.name, amount, balance: result.balance, isNew: result.isNew }, {
      heard, entry: result.entry, focus: result.customer.name,
    });
  }

  if (name && amount) {
    const known = account ? account.name : name;
    return done('ask', 'askType', { name: known, amount }, { heard, pending: { name: known, amount, ask: 'type' } });
  }
  if (amount) return done('ask', 'askName', {}, { heard, pending: { amount, ask: 'name' } });
  return done('unknown', 'unknown', {}, { heard });
}

module.exports = { handleUtterance, mergeWithPending, cleanPending };
