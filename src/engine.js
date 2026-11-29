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

function cleanPending(pending) {
  if (!pending || typeof pending !== 'object') return null;
  const out = {};
  if (ENTRY_INTENTS.has(pending.intent)) out.intent = pending.intent;
  if (typeof pending.name === 'string' && pending.name.trim()) out.name = pending.name.trim().slice(0, 60);
  if (Ledger.validAmount(pending.amount)) out.amount = pending.amount;
  if (['name', 'amount', 'type'].includes(pending.ask)) out.ask = pending.ask;
  return Object.keys(out).length ? out : null;
}

/** Fill the gaps of a new frame from the question we asked a moment ago. */
function mergeWithPending(frame, pending) {
  if (!pending) return frame;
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
    if (out.name) out.name = nameForReply(out.name, lang);
    if (out.suggestion) out.suggestion = nameForReply(out.suggestion, lang);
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

  const { frame, text: heard } = understand(candidates, pending);
  const { intent, name } = frame;
  let { amount } = frame;

  if (intent === INTENTS.HELP) return done('help', 'help', {}, { heard });

  if (intent === INTENTS.UNDO) {
    const undone = ledger.undoLast();
    if (!undone) return done('nothing_to_undo', 'nothingToUndo', {}, { heard });
    return done('undone', 'undone', undone.entry, { heard, focus: undone.entry.name });
  }

  if (intent === INTENTS.TOTAL) {
    const s = ledger.summary();
    return done('total', 'total', { total: s.totalOutstanding, count: s.customersWithDues, top: s.top }, { heard });
  }

  const lookup = () => {
    const customer = ledger.findCustomer(name);
    if (customer) return { customer };
    return { missing: done('not_found', 'notFound', { name, suggestion: ledger.suggest(name) }, { heard }) };
  };

  // A bare name ("Ramesh") is read as "what is Ramesh's balance?".
  if (intent === INTENTS.BALANCE || (!intent && name && (!amount || frame.isQuestion))) {
    const { customer, missing } = lookup();
    // Words we do not know that also match no customer are noise, not a name.
    if (missing && !intent && !ledger.suggest(name)) return done('unknown', 'unknown', {}, { heard });
    if (missing) return missing;
    return done('balance', 'balance', { name: customer.name, balance: ledger.balanceOf(customer.name) }, { heard, focus: customer.name });
  }

  if (ENTRY_INTENTS.has(intent)) {
    // "Ramesh ne paise nahi diye": nothing happened, so nothing is written.
    if (frame.negated) return done('negated', 'negated', {}, { heard });

    // "Sunita ne poora paisa de diya": the amount is whatever she owes.
    if (intent === INTENTS.PAYMENT && frame.full && name && !amount) {
      const { customer, missing } = lookup();
      if (missing) return missing;
      const due = ledger.balanceOf(customer.name);
      if (due <= 0) return done('balance', 'balance', { name: customer.name, balance: due }, { heard, focus: customer.name });
      amount = due;
    }

    if (!name) return done('ask', 'askName', {}, { heard, pending: { intent, amount, ask: 'name' } });
    if (!amount) return done('ask', 'askAmount', { name }, { heard, pending: { intent, name, ask: 'amount' } });
    if (!Ledger.validAmount(amount)) return done('ask', 'badAmount', {}, { heard, pending: { intent, name, ask: 'amount' } });

    let displayName = name;
    if (intent === INTENTS.PAYMENT) {
      // A payment from someone who is not in the book is far more likely a
      // misheard name than a real advance, so do not create an account for it.
      const { customer, missing } = lookup();
      if (missing) return missing;
      displayName = customer.name;
    } else {
      const existing = ledger.findCustomer(name);
      if (existing) displayName = existing.name;
    }

    const type = intent === INTENTS.CREDIT ? 'credit' : 'payment';
    const result = ledger.addEntry({ name: displayName, type, amount, heard, lang });
    return done(type, type, { name: result.customer.name, amount, balance: result.balance, isNew: result.isNew }, {
      heard, entry: result.entry, focus: result.customer.name,
    });
  }

  if (name && amount) return done('ask', 'askType', { name, amount }, { heard, pending: { name, amount, ask: 'type' } });
  if (amount) return done('ask', 'askName', {}, { heard, pending: { amount, ask: 'name' } });
  return done('unknown', 'unknown', {}, { heard });
}

module.exports = { handleUtterance, mergeWithPending, cleanPending };
