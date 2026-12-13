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

const { parseUtterance, INTENTS, LAST_CUSTOMER } = require('./parser');
const { reply, shortReply, summaryReply, reminderText, LANGS } = require('./replies');
const { shopSummary } = require('./hisaab');
const { Ledger } = require('./store');
const { paymentNote } = require('./pay-note');
const { nameForReply } = require('./translit');

const ENTRY_INTENTS = new Set([INTENTS.CREDIT, INTENTS.PAYMENT, INTENTS.OPENING]);
const MAX_ALTERNATIVES = 5;
const MAX_TEXT_LENGTH = 300;
// "Just after an entry": a spoken correction only reaches back this far.
const RECENT_MS = 5 * 60 * 1000;
// The same entry again within this long is probably said twice, so ask first.
// ponytail: fixed 20 s window; tune with real shop timings.
const REPEAT_MS = 20 * 1000;

const CONFIRMABLE = new Set([...ENTRY_INTENTS, INTENTS.BALANCE, INTENTS.REMIND]);
// The server's placeholder shop name: a reminder signed "My Shop" is worse than none.
const PLACEHOLDER_SHOP = 'My Shop';

// A UPI ID (VPA) like "ramesh.kirana@okaxis"; public/pay.html checks the same.
const UPI_ID = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
const MAX_PAY_RUPEES = 1000000; // the pay page refuses more, so no link above it

// The reminder's one-tap pay link: this app's /pay page, which opens the
// payer's own UPI app. null without a valid UPI ID and an http(s) origin.
function payLink(input, shop, balance, note) {
  const vpa = typeof input.upiId === 'string' ? input.upiId.trim() : '';
  const base = typeof input.payBase === 'string' ? input.payBase.trim().replace(/\/+$/, '') : '';
  if (!UPI_ID.test(vpa) || !/^https?:\/\/[^\s/?#]+$/.test(base)) return null;
  if (!(balance > 0 && balance <= MAX_PAY_RUPEES)) return null;
  const q = (v) => encodeURIComponent(v);
  return `${base}/pay?pa=${q(vpa)}&pn=${q(shop)}&am=${q(Number(balance).toFixed(2))}&tn=${q(note)}`;
}

// Reuse the resolved customer, statement and balance when a shop changes UPI
// on an open card. No ledger access or replay of the original command.
function buildReminder({ name, balance, entries = [] }, input) {
  const { lang } = input;
  const typedShop = typeof input.shopName === 'string' ? input.shopName.trim().slice(0, 60).replace(/[\ud800-\udbff]$/, '') : '';
  const shop = typedShop === PLACEHOLDER_SHOP ? '' : typedShop;
  const details = { name: nameForReply(name, lang), balance, entries, shop };
  const note = paymentNote(shop, name);
  let payUrl = payLink(input, shop, balance, note);
  let text = reminderText(lang, { ...details, payUrl });
  // A long percent-encoded Hindi shop name can fill the entire message.
  // /pay falls back to the UPI ID when pn is empty. Never cut a URL or sum.
  if (text.length >= 600 && payUrl) {
    payUrl = payLink(input, '', balance, note);
    text = reminderText(lang, { ...details, payUrl });
  }
  if (text.length >= 600) text = reminderText(lang, { balance, entries, payUrl });
  if (text.length >= 600) {
    payUrl = null; // even the address and total cannot fit with this origin
    text = reminderText(lang, details);
  }
  const reminder = { name, balance, entries, text, url: `https://wa.me/?text=${encodeURIComponent(text)}` };
  if (payUrl) reminder.payUrl = payUrl;
  return reminder;
}

function cleanPending(pending) {
  if (!pending || typeof pending !== 'object') return null;
  const out = {};
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : null);
  // 'entry' is a yes/no check on a whole entry before it is written.
  if (['name', 'amount', 'type', 'confirm', 'entry', 'again'].includes(pending.ask)) out.ask = pending.ask;
  // How many times this question was asked again after an answer we did not get.
  if (Number.isSafeInteger(pending.tries) && pending.tries > 0 && pending.tries < 5) out.tries = pending.tries;
  const allowed = out.ask === 'confirm' || out.ask === 'name' ? CONFIRMABLE : ENTRY_INTENTS;
  if (allowed.has(pending.intent)) out.intent = pending.intent;
  if (text(pending.name)) out.name = text(pending.name);
  if (text(pending.spoken)) out.spoken = text(pending.spoken);
  if (Ledger.validAmount(pending.amount)) out.amount = pending.amount;
  if (pending.full === true) out.full = true;
  if (out.ask === 'entry' && Number.isFinite(pending.fromBalance)) out.fromBalance = pending.fromBalance;
  if (pending.newAccount === true) out.newAccount = true;
  if (pending.uncertain === true) out.uncertain = true;
  if (out.uncertain && ['entry', 'amount'].includes(out.ask) && Number.isSafeInteger(pending.amendId) && pending.amendId > 0) {
    out.amendId = pending.amendId;
  }
  // The one unknown word in "Ramesh ko 200 karza", learned from the answer.
  if (out.ask === 'type' && text(pending.word)) out.word = text(pending.word).slice(0, 40);
  // A whole-balance change waiting for a yes: the figure asked for and the balance it was asked against.
  if (out.ask === 'entry' && Number.isFinite(pending.setTo) && pending.setTo >= 0 && Number.isFinite(pending.from)) {
    out.setTo = pending.setTo;
    out.from = pending.from;
  }
  return Object.keys(out).length ? out : null;
}

/** Fill the gaps of a new frame from the question we asked a moment ago. */
function mergeWithPending(frame, pending) {
  if (frame.unclear || frame.isQuestion || frame.setTo || frame.negated) return frame;
  if (!pending || pending.ask === 'confirm' || pending.ask === 'entry') return frame;
  const isFreshCommand = frame.intent && !ENTRY_INTENTS.has(frame.intent);
  if (isFreshCommand) return frame;
  // A full new entry ("Sunita ko 50 udhaar") replaces the unfinished one.
  if (frame.intent && frame.name && frame.amount) return frame;
  // An answer must answer the question that was asked. "aaj dukaan band hai"
  // after "Ramesh, 500: udhaar ya jama?" is a new sentence, and another
  // person's name is never glued onto the old question.
  const answered = { name: frame.name, amount: frame.amount, type: frame.intent }[pending.ask];
  const otherName = frame.name && pending.name && pending.ask !== 'name' &&
    Ledger.keyFor(frame.name) !== Ledger.keyFor(pending.name);
  if ((pending.ask && !answered) || otherName) return frame;
  // The answer to "whose account?" is just a name, the answer to "how much?"
  // is just a number, the answer to "credit or payment?" is just a verb.
  return {
    ...frame,
    intent: frame.intent || pending.intent || null,
    name: frame.name || pending.name || null,
    amount: frame.amount || pending.amount || null,
    uncertain: frame.uncertain || pending.uncertain,
    full: frame.full || pending.full,
    amendId: pending.amendId,
  };
}

function completeness(frame) {
  if (ENTRY_INTENTS.has(frame.intent)) return frame.name && (frame.amount || frame.full) ? 3 : 2;
  if (frame.intent === INTENTS.BALANCE || frame.intent === INTENTS.REMIND) return frame.name ? 3 : 2;
  if (frame.intent) return 3;
  if (frame.name && frame.amount) return 2;
  return frame.name || frame.amount ? 1 : 0;
}

function understand(candidates, pending, malayalam) {
  let best = null;
  const complete = [];
  let allAffirmed = true;
  for (const text of candidates) {
    const parsed = parseUtterance(text, { expectAmount: Boolean(pending && pending.ask === 'amount') });
    allAffirmed &&= parsed.affirmed;
    // Never upgrade a Malayalam denial, question or uncertain fragment
    // to a write by choosing a more complete speech alternative.
    if (malayalam) {
      if (parsed.unclear || parsed.negated || parsed.no || parsed.isQuestion) return { frame: parsed, text };
      if (/[?？]/.test(text)) return { frame: { ...parsed, unclear: true }, text };
    }
    // Resolve debts as lookups before filling slots, confirming names or
    // amending an entry. No later answer can turn the promise into a write.
    if (parsed.promise && parsed.intent) {
      parsed.intent = parsed.name ? INTENTS.BALANCE : INTENTS.TOTAL;
      parsed.why.push('money still owed → balance only');
    }
    // An explicit range in the best transcript cannot be filled in by an
    // old amount or silently replaced by a lower-ranked speech guess.
    if (!best && parsed.conflicts.includes('ambiguous_amount')) return { frame: parsed, text };
    const frame = parsed.promise ? parsed : mergeWithPending(parsed, pending);
    const score = completeness(frame);
    // A less complete hypothesis might be the one with a missing amount
    // or a different command. Ask for the whole sentence again.
    if (malayalam && best && (score !== best.score || frame.intent !== best.frame.intent ||
        frame.setTo !== best.frame.setTo || frame.affirmed !== best.frame.affirmed)) {
      return { frame: { ...best.frame, unclear: true }, text: best.text };
    }
    if (!best || score > best.score) best = { frame, score, text };
    if (score === 3 && ENTRY_INTENTS.has(frame.intent)) complete.push(frame);
  }
  // A late name or a competing "no" must override a provisional "yes".
  if (pending?.ask === 'entry' || pending?.ask === 'confirm') best.frame.affirmed = allAffirmed;
  // The recogniser's guesses disagree on who, how much or which way
  // ("200" / "2000"): read the best one back instead of picking it.
  const key = (f) => `${f.intent}|${Ledger.keyFor(f.name || '')}|${f.amount}`;
  const other = complete.find((f) => key(f) !== key(complete[0]));
  if (other && best.frame === complete[0]) {
    best.frame = { ...best.frame, unsure: true, why: [...best.frame.why, `speech guesses disagree: ${other.name}, ${other.amount}`] };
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
  if (frame.yes) return frame.affirmed ? { ...meant, name: pending.name, accepted: pending.spoken } : null;
  return saysSomethingNew || frame.intent ? frame : null;
}

/**
 * The answer to a yes/no check on a whole entry ("Ramesh, 3000 udhaar?").
 * Returns the frame to act on, { cancelled: true }, or null when unclear.
 */
function answerToCheck(frame, pending) {
  if ((frame.name || frame.amount) && frame.intent) return frame;      // a new command
  // An amount alone, "yes?", or "haan, Sunita" cannot approve old debt.
  if (pending.intent === INTENTS.OPENING) {
    if (frame.no) return { cancelled: true };
    if (!frame.affirmed) return null;
  }
  if (pending.uncertain && frame.name && Ledger.keyFor(frame.name) !== Ledger.keyFor(pending.name)) return frame;
  const meant = {
    intent: pending.intent, name: pending.name, amount: pending.amount || null, full: Boolean(pending.full),
    newAccount: Boolean(pending.newAccount), amendId: pending.amendId, checked: true, tokens: [], conflicts: [],
  };
  // "nahi, 300": the number said in answer is the amount meant.
  if (frame.amount && (!frame.name || pending.uncertain)) {
    return { ...meant, amount: frame.amount, uncertain: pending.uncertain };
  }
  if (frame.no) return { cancelled: true };
  if (frame.yes) return frame.affirmed ? meant : null;
  return frame.name || frame.intent ? frame : null;
}

// The question to ask again when its answer was not understood.
function askAgain(p) {
  if (p.ask === 'amount') return ['askAmount', { name: p.name }];
  if (p.ask === 'name') return [p.intent === INTENTS.BALANCE ? 'askWhose' : 'askName', {}];
  if (p.ask === 'type' && p.name && p.amount) return ['askType', { name: p.name, amount: p.amount }];
  return null;
}

function handleUtterance(input, ledger) {
  const lang = LANGS.includes(input && input.lang) ? input.lang : 'hi';
  let uncertain = input?.uncertain === true;
  const pending = cleanPending(input && input.pending);
  const transcripts = [input && input.text, ...((input && Array.isArray(input.alternatives)) ? input.alternatives : [])]
    .filter((s) => typeof s === 'string' && s.trim())
    .map(s => s.trim()).slice(0, MAX_ALTERNATIVES);
  const candidates = transcripts.map(s => s.slice(0, MAX_TEXT_LENGTH));

  // `why`: short notes on which words decided the result, for the screen.
  let why = [];
  let learned = null;
  const done = (action, key, data = {}, extra = {}) => {
    // Carry low confidence through missing slots and name disambiguation (below).
    // Sentences we could not understand are kept, so the shop's way of
    // talking can be studied and taught later.
    if (action === 'unknown' && candidates.length) ledger.remember('unparsed', { heard: extra.heard || candidates[0] });
    // Not understood: ask again (the same question if one was open), twice, before the example sentence.
    const tries = (pending && pending.tries) || 0;
    if (action === 'unknown' && tries < 2) {
      const asked = pending && askAgain(pending);
      action = 'ask';
      key = 'again';
      data = { q: asked ? reply(lang, asked[0], asked[1]) : '' };
      extra = { heard: extra.heard, pending: { ...(pending || { ask: 'again' }), tries: tries + 1 } };
    }
    if (uncertain && extra.pending) extra.pending = { ...extra.pending, uncertain: true };
    return build(action, key, data, extra);
  };
  const build = (action, key, data, extra) => ({
    ok: true,
    lang,
    heard: extra.heard || candidates[0] || '',
    action,
    reply: reply(lang, key, data),
    pending: extra.pending ? cleanPending(extra.pending) : null,
    entry: extra.entry || null,
    focus: extra.focus || null,
    // Routine entry to a known account: "Ramesh, 200. Kul 650." (`reply` keeps the full read-back.)
    short: ['credit', 'payment', 'corrected'].includes(action) && !data.isNew && data.type !== 'opening'
      ? shortReply(lang, { ...data, type: data.type || action })
      : action === 'remind' ? reply(lang, 'remindShort', data) : null,
    // { name, balance, text, url }: a WhatsApp message for the shopkeeper to send.
    reminder: extra.reminder || null,
    why,
    learned,
  });

  // "Ramesh ka baaki 700 se 300 kar dun?": the difference, as one entry, after a yes.
  const askSet = (name, from, to) => {
    const diff = Math.round((to - from) * 100) / 100;
    if (!diff) return done('balance', 'setSame', { name, balance: from }, { heard: candidates[0], focus: name });
    const entry = { name, amount: Math.abs(diff), intent: diff < 0 ? INTENTS.PAYMENT : INTENTS.CREDIT };
    return done('ask', 'confirmSet', { ...entry, from, to }, { heard: candidates[0], focus: name, pending: { ask: 'entry', ...entry, setTo: to, from } });
  };

  if (!candidates.length) return done('unknown', 'unknown');

  const malayalam = lang === 'ml' || transcripts.some(text => /[ഀ-ൿ]/.test(text));
  if (malayalam && transcripts.some(t => t.length > MAX_TEXT_LENGTH)) return done('ask', 'again');
  const understood = understand(candidates, pending, malayalam);
  const heard = understood.text;
  let frame = understood.frame;
  // "അവളുടെ ക്ലിയർ ചെയ്യൂ": the customer on screen last. Always read back with the name said aloud.
  if (frame.name === LAST_CUSTOMER) {
    const last = typeof input?.last === 'string' && input.last.trim() ? ledger.resolve(input.last.trim()) : null;
    frame = { ...frame, name: last ? last.name : null, uncertain: true };
  }
  uncertain ||= frame.uncertain === true;
  why = [...(frame.why || [])];

  if (malayalam) {
    if (frame.no && pending && frame.tokens.length === 1) return done('cancelled', 'cancelled', {}, { heard });
    if (frame.unclear || (frame.isQuestion && ![INTENTS.BALANCE, INTENTS.TOTAL, INTENTS.REMIND].includes(frame.intent))) {
      return done('ask', 'again', {}, { heard });
    }
    if (frame.negated || frame.no) {
      return done('negated', 'negated', {}, { heard });
    }
    // A stray figure, question or extra words cannot approve a read-back.
    if (pending?.ask === 'entry' && !frame.intent && !frame.setTo && !frame.affirmed) {
      return done('ask', 'again', {}, { heard });
    }
  }

  // A shop question supersedes even a pending confirmation or correction.
  if (frame.summary) {
    // Keep the legacy total response for a damaged book. Showing a precise
    // figure after restore rejected transactions could understate a balance.
    if (ledger.skippedEntries) return done('total', 'incompleteLedger', {}, { heard });
    const summary = shopSummary(ledger, frame.summary);
    return {
      ...done('summary', 'summary', summary, { heard }),
      summary, short: summaryReply(lang, summary, true),
    };
  }

  // "Ramesh ka udhaar 300 kar do": the balance becomes 300. The difference is written as
  // one entry (so "galat" undoes it), only after a yes.
  if (frame.setTo != null && frame.name) {
    const account = ledger.resolve(frame.name);
    if (!account) {
      const entry = { name: frame.name, amount: frame.setTo, intent: INTENTS.OPENING, newAccount: true };
      return done('ask', 'confirmOpening', entry, { heard, pending: { ask: 'entry', ...entry } });
    }
    const from = ledger.balanceOf(account.name);
    const diff = Math.round((frame.setTo - from) * 100) / 100;
    if (!diff) return done('balance', 'setSame', { name: account.name, balance: from }, { heard, focus: account.name });
    return askSet(account.name, from, frame.setTo);
  }

  // A yes to "Ramesh ka baaki 700 se 300 kar dun?" writes the difference, checked again against the
  // book at that moment. A number in answer ("nahi, 900") is a new figure: asked afresh, never written blind.
  if (pending && pending.ask === 'entry' && pending.setTo != null && !(frame.intent && (frame.name || frame.amount)) && !frame.summary) {
    const account = ledger.resolve(pending.name);
    const from = account ? ledger.balanceOf(account.name) : 0;
    if (frame.amount != null && !frame.name) return askSet(pending.name, from, frame.amount);
    if (frame.no || frame.negated) return done('cancelled', 'cancelled', {}, { heard }); // "nahi", "mat karo", "na karna"
    if (frame.yes && frame.affirmed && account) {
      if (from !== pending.from) return askSet(account.name, from, pending.setTo); // the book changed meanwhile
      frame = { intent: pending.intent, name: account.name, amount: pending.amount, checked: true, tokens: [], conflicts: [] };
    } else {
      const tries = pending.tries || 0;
      if (tries >= 2) return done('cancelled', 'cancelled', {}, { heard });
      return done('ask', 'confirmSet', { name: pending.name, from: pending.from, to: pending.setTo, amount: pending.amount, intent: pending.intent },
        { heard, pending: { ...pending, tries: tries + 1 } });
    }
  }

  const readBack = (entry) => {
    why.push('low speech confidence → read back before writing');
    return done('ask', 'confirmHearing', entry, { heard, pending: { ask: 'entry', ...entry } });
  };

  const unclearAmount = frame.conflicts.includes('ambiguous_amount') ||
    (pending?.uncertain && frame.conflicts.includes('two_amounts'));
  if (unclearAmount && (!frame.intent || ENTRY_INTENTS.has(frame.intent))) {
    const sameName = !frame.name || Ledger.keyFor(frame.name) === Ledger.keyFor(pending?.name);
    const previous = sameName && pending && ['amount', 'entry'].includes(pending.ask) ? pending : null;
    uncertain ||= previous?.uncertain === true;
    const name = frame.conflicts.includes('two_names') ? null : frame.name || previous?.name;
    const intent = frame.intent || previous?.intent;
    return done('ask', 'askAmount', { name }, { heard, pending: { ask: 'amount', name, intent, amendId: previous?.amendId } });
  }

  // "I have to give Imran 100": unclear direction. An open question or a
  // learned word must not supply a transaction for an existing obligation.
  if (frame.promise && !frame.intent) {
    return done('ask', 'askType', frame, { heard, pending: { ask: 'type', name: frame.name, amount: frame.amount } });
  }

  // "cancel" while a question is open drops the question. It never deletes a
  // saved entry. ("galat" in answer to a yes/no question is a plain no.)
  const yesNo = pending && (pending.ask === 'confirm' || pending.ask === 'entry');
  if (pending && pending.ask !== 'again' && frame.intent === INTENTS.UNDO && !(yesNo && frame.no)) {
    why.push('open question dropped; saved entries untouched');
    return done('cancelled', 'cancelled', {}, { heard });
  }

  if (pending && pending.ask === 'confirm') {
    const answer = answerToConfirm(frame, pending);
    // Neither yes nor no: ask the same thing again rather than guess.
    if (!answer) return done('ask', 'confirmName', { name: pending.name, spoken: pending.spoken }, { heard, pending });
    if (answer !== frame) {
      uncertain ||= pending.uncertain === true;
      why.push(answer.declined ? `no → not ${pending.name}` : `yes → ${pending.name}`);
    }
    // "No, it is not Ramesh": a new account is opened only after one more yes.
    if (answer.declined && answer.intent === INTENTS.CREDIT && !uncertain) {
      return done('ask', 'confirmNew', { name: answer.name, amount: answer.amount }, {
        heard, pending: { ask: 'entry', intent: answer.intent, name: answer.name, amount: answer.amount, newAccount: true },
      });
    }
    // "Remesh" -> yes, Ramesh: remember it, so the next "Remesh" needs no question.
    // Only a yes that writes money teaches a name; a yes to a balance question does not.
    if (!uncertain && answer.accepted && answer.intent !== INTENTS.OPENING && ENTRY_INTENTS.has(answer.intent) && ledger.learnAlias(answer.accepted, answer.name)) {
      learned = { kind: 'name', from: answer.accepted, to: answer.name, applied: false };
      why.push(`learned: '${answer.accepted}' means ${answer.name}`);
    }
    frame = answer;
  }

  // "Ramesh ko 200 karza" -> "udhaar ya jama?" -> "udhaar": karza means credit here.
  if (!uncertain && pending && pending.ask === 'type' && pending.word && ENTRY_INTENTS.has(frame.intent) &&
      frame.name === pending.name && frame.amount === pending.amount && ledger.learnWord(pending.word, frame.intent)) {
    learned = { kind: 'word', from: pending.word, to: frame.intent.toLowerCase(), applied: false };
    why.push(`learned: '${pending.word}' means ${frame.intent.toLowerCase()}`);
  }

  // A word this shop taught us decides the intent when nothing else does.
  if (!frame.intent && !frame.isQuestion) {
    const word = (frame.tokens || []).find((t) => ledger.wordIntent(t));
    if (word) {
      const learnedIntent = ledger.wordIntent(word);
      const rest = frame.name ? frame.name.split(' ').filter((w) => w.toLowerCase() !== word).join(' ') : '';
      frame = { ...frame, intent: learnedIntent, name: rest || null };
      learned = { kind: 'word', from: word, to: learnedIntent.toLowerCase(), applied: true };
      why.unshift(`'${word}' → ${learnedIntent.toLowerCase()} (learned)`);
    }
  }

  if (pending && pending.ask === 'entry') {
    const answer = answerToCheck(frame, pending);
    if (!answer) {
      // Asked twice already with no clear yes or no: write nothing and let the question go.
      if ((pending.tries || 0) >= 2) return done('cancelled', 'cancelled', {}, { heard });
      const key = pending.intent === INTENTS.OPENING ? 'confirmOpening' :
        pending.uncertain ? 'confirmHearing' : pending.newAccount ? 'confirmNew' : 'confirmEntry';
      return done('ask', key, pending, { heard, pending: { ...pending, tries: (pending.tries || 0) + 1 } });
    }
    // Another turn may have changed the balance used to calculate a
    // settlement or adjustment. A yes only approves that original figure.
    const stale = answer.checked && pending.fromBalance !== undefined &&
      ledger.balanceOf(pending.name) !== pending.fromBalance;
    if (stale || answer.cancelled) return done('cancelled', 'cancelled', {}, { heard });
    uncertain ||= answer.uncertain === true;
    if (answer.checked && !uncertain) why.push(`confirmed: ${answer.name}, ${answer.amount}`);
    frame = answer;
  }

  const { intent, name } = frame;
  let { amount } = frame;

  if (intent === INTENTS.HELP) return done('help', 'help', {}, { heard });

  if (intent === INTENTS.UNDO) {
    // A distant or misheard "galat" must not silently delete real money.
    if (uncertain) return done('unknown', 'unknown', {}, { heard });
    // "undo mat karo", "galat nahi hai", "don't undo": told not to.
    if (frame.negated) return done('negated', 'negated', {}, { heard });
    // "Ramesh wala galat": only if the last entry is Ramesh's. Never someone else's.
    const last = ledger.entries[ledger.entries.length - 1];
    if (name && last) {
      const named = ledger.resolve(name);
      if (!named || named.key !== last.key) return done('nothing_to_undo', 'nothingToUndo', {}, { heard });
    }
    const undone = ledger.undoLast();
    if (!undone) return done('nothing_to_undo', 'nothingToUndo', {}, { heard });
    // "galat" / "wrong": the entry just written was a mistake.
    why.push(`removed ${undone.entry.name}'s ${undone.entry.amount} ${undone.entry.type}`);
    if (frame.reverse) ledger.remember('corrections', { heard, name: undone.entry.name, from: undone.entry.amount, to: null });
    return done(frame.reverse ? 'reversed' : 'undone', 'undone', undone.entry, { heard, focus: undone.entry.name });
  }

  const total = () => {
    const s = ledger.summary();
    return done('total', 'total', { total: s.totalOutstanding, count: s.customersWithDues, top: s.top }, { heard });
  };
  if (intent === INTENTS.TOTAL) return total();

  // Money gate: a sentence that could mean two different entries gets one
  // short question, never a guess.
  const conflicts = frame.conflicts || [];
  if (conflicts.includes('two_names')) {
    return done('ask', 'askName', {}, { heard, pending: { intent, amount, ask: 'name' } });
  }

  // Which account does the spoken name mean? An exact or contained match is
  // used straight away. A near miss ("Remesh" for Ramesh) is never guessed:
  // the app asks, and the answer is yes or no.
  let account = !name ? null : (frame.newAccount ? ledger.findCustomer(name) : ledger.resolve(name));
  // A near miss the shop already confirmed once ("Remesh" is Ramesh).
  const alias = name && !account && !frame.newAccount ? ledger.aliasFor(name) : null;
  if (alias) {
    account = alias;
    learned = { kind: 'name', from: name, to: alias.name, applied: true };
  }
  const nearMiss = name && !account && !frame.newAccount ? ledger.suggest(name) : null;
  const askWhichAccount = (forIntent) => done('ask', 'confirmName', { name: nearMiss, spoken: name }, {
    heard,
    pending: { ask: 'confirm', intent: forIntent, name: nearMiss, spoken: name, amount, full: frame.full },
  });
  // A name not in the book: say so and ask for the name again (twice at most), keeping the rest of the sentence.
  const notFound = () => {
    const tries = (pending && pending.ask === 'name' && pending.tries) || 0;
    // Money for a name we never found is read back once the name is said again.
    const again = tries < 2 ? { ask: 'name', intent, amount, tries: tries + 1, ...(amount ? { uncertain: true } : {}) } : null;
    return done('not_found', again ? 'notFoundAsk' : 'notFound', { name }, { heard, pending: again });
  };
  // "'Ramesh' → name" becomes "'Ramesh' → existing account" once it is looked up.
  const noteName = (text) => {
    const at = why.findIndex((w) => w.endsWith('→ name'));
    if (at !== -1) why[at] = why[at].replace(/→ name$/, text);
    else if (name) why.push(`'${name}' ${text}`);
  };
  if (account) noteName(Ledger.keyFor(account.name) === Ledger.keyFor(name) ? '→ existing account' : `→ ${account.name}'s account`);
  else if (nearMiss) noteName(`→ no account; close to ${nearMiss}`);
  if (alias) why.push(`'${name}' → ${alias.name} (learned)`);

  // "Anil" when the book has Anil Kumar and Anil Sharma: ask which one.
  const several = name && !account && !frame.newAccount ? ledger.sharing(name) : [];
  if (several.length > 1) {
    why.push(`'${name}' matches ${several.map((c) => c.name).join(', ')}`);
    return done('ask', 'whichOne', { name, options: several.map((c) => c.name) }, {
      heard, pending: { intent, amount, ask: 'name' },
    });
  }

  // "Ramesh ko yaad dilao": a WhatsApp message to send. Nothing is ever written.
  // Unknown names are handled like a balance question.
  if (intent === INTENTS.REMIND) {
    if (!name) return done('ask', 'askName', {}, { heard, pending: { intent, ask: 'name' } });
    if (!account) return nearMiss ? askWhichAccount(intent) : notFound();
    const balance = ledger.balanceOf(account.name);
    if (balance <= 0) return done('balance', 'remindNothing', { name: account.name, balance }, { heard, focus: account.name });
    const entries = ledger.statement(account.key);
    const reminder = buildReminder({ name: account.name, balance, entries }, { ...input, lang });
    return done('remind', 'remind', { name: account.name, balance }, { heard, focus: account.name, reminder });
  }

  // "nahi nahi 300" / "sorry, jama" straight after an entry: fix that entry.
  // Only the newest entry, only if recent, and never another customer's.
  const correctLast = !pending && frame.correction?.last && !frame.negated && intent !== INTENTS.OPENING &&
    (!intent || ENTRY_INTENTS.has(intent));
  if (correctLast || frame.amendId) {
    const last = ledger.recentEntry(RECENT_MS);
    const sameCustomer = last && (!name || (account && account.key === last.key));
    // A delayed yes must never change a newer entry or add a second one.
    if (frame.amendId && (!sameCustomer || last.id !== frame.amendId)) {
      return done('cancelled', 'cancelled', {}, { heard });
    }
    const newType = intent === INTENTS.CREDIT ? 'credit' : intent === INTENTS.PAYMENT ? 'payment' : null;
    if (sameCustomer && (amount || newType)) {
      const was = ledger.publicEntry(last);
      if (uncertain && Ledger.validAmount(amount || was.amount)) {
        return readBack({ name: was.name, amount: amount || was.amount, intent: intent || was.type.toUpperCase(), amendId: last.id });
      }
      const fixed = ledger.amendEntry(last.id, { type: newType || was.type, amount: amount || was.amount });
      if (fixed) {
        ledger.remember('corrections', { heard, name: was.name, from: was.amount, to: fixed.entry.amount });
        why.push(`changed ${was.name}'s last entry: ${was.amount} ${was.type} → ${fixed.entry.amount} ${fixed.entry.type}`);
        return done('corrected', 'corrected', { ...fixed.entry, balance: fixed.balance }, {
          heard, entry: fixed.entry, focus: fixed.entry.name,
        });
      }
    }
  }

  // "Ramesh ko 200 udhaar 50 jama": which amount is this entry?
  if (conflicts.includes('two_amounts') && amount && (!intent || ENTRY_INTENTS.has(intent)) && !frame.isQuestion) {
    const who = account ? account.name : name;
    return done('ask', 'twoAmounts', { name: who }, { heard, pending: { name: who, ask: 'amount' } });
  }

  // A bare name ("Ramesh") is read as "what is Ramesh's balance?".
  if (intent === INTENTS.BALANCE || (!intent && name && (!amount || frame.isQuestion))) {
    if (account) {
      const balance = ledger.balanceOf(account.name);
      // "Imran ne kitna diya", "how much has Imran paid": what came in, then what is left.
      const words = frame.tokens || [];
      const asked = words.some((t) => t.startsWith('എത്ര') || ['kitna', 'kitne', 'kitni', 'कितना', 'कितने', 'कितनी', 'much'].includes(t));
      const owed = words.some((t) => /^(ബാക്കി|തരാന|കിട്ടാന)/.test(t) || ['owe', 'owes', 'baaki', 'baki', 'बाकी', 'bakaya', 'बकाया', 'due', 'left', 'dena', 'dene', 'देना', 'देने'].includes(t)) ||
        words.some((t, i) => t === 'to' && ['pay', 'give'].includes(words[i + 1])); // "has to pay" is what is due
      if (asked && !owed) {
        const key = (ledger.findCustomer(account.name) || {}).key;
        const sum = (types) => ledger.entries.filter((e) => e.key === key && types.includes(e.type)).reduce((n, e) => n + e.paise, 0) / 100;
        if (words.some((t) => /^(തന്ന|അടച്ച|കൊടുത്ത|തിരിച്ചടച്ച|തിരിച്ചുതന്ന|വരവ്)/.test(t) || ['paid', 'pay', 'diya', 'diye', 'di', 'jama', 'chukaya', 'chukaye', 'दिया', 'दिए', 'दी', 'जमा', 'चुकाया', 'चुकाए', 'gave', 'given', 'returned', 'repaid', 'kam', 'कम', 'cut', 'kata', 'kate', 'कटा', 'कटे', 'katauti', 'कटौती'].includes(t))) {
          return done('balance', 'paidSoFar', { name: account.name, paid: sum(['payment']), balance }, { heard, focus: account.name });
        }
        if (words.some((t) => /^(വാങ്ങി|എടുത്ത)/.test(t) || ['took', 'taken', 'take', 'liya', 'liye', 'li', 'लिया', 'लिए', 'ली'].includes(t))) {
          return done('balance', 'tookSoFar', { name: account.name, credit: sum(['credit', 'opening']), balance }, { heard, focus: account.name });
        }
      }
      return done('balance', 'balance', { name: account.name, balance }, { heard, focus: account.name });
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

    if (!name) return done('ask', 'askName', {}, { heard, pending: { intent, amount, full: frame.full, ask: 'name' } });

    // A payment from someone who is not in the book is far more likely a
    // misheard name than a real advance, so no account is opened for it.
    if (intent === INTENTS.PAYMENT && !account) return nearMiss ? askWhichAccount(intent) : notFound();
    // Credit for an unknown name opens an account, unless the name is one
    // letter away from an existing one: then ask first.
    if (!account && nearMiss) return askWhichAccount(intent);

    // "Sunita ne poora paisa de diya": the amount is whatever she owes.
    if (intent === INTENTS.PAYMENT && frame.full && !amount) {
      const due = ledger.balanceOf(account.name);
      if (due <= 0) return done('balance', 'balance', { name: account.name, balance: due }, { heard, focus: account.name });
      amount = due;
    }

    if (!amount) return done('ask', 'askAmount', { name: account ? account.name : name }, { heard, pending: { intent, name: account ? account.name : name, ask: 'amount' } });
    if (!Ledger.validAmount(amount)) return done('ask', 'badAmount', {}, { heard, pending: { intent, name: account ? account.name : name, ask: 'amount' } });

    const who = account ? account.name : name;
    const newAccount = !account;
    if (intent === INTENTS.OPENING && (!frame.checked || uncertain || frame.newAccount !== newAccount)) {
      // Always read the amount back, including a new account explicitly
      // requested by name. Recheck if the account changed while we asked.
      const entry = { name: who, amount, intent, newAccount };
      why.push('old balance → confirm before adding to the account');
      return done('ask', 'confirmOpening', entry, { heard, pending: { ask: 'entry', ...entry } });
    }
    if (uncertain) {
      const entry = { name: who, amount, intent, newAccount: !account };
      if (malayalam && frame.full) entry.fromBalance = amount;
      return readBack(entry);
    }

    // A name that is not in the book never opens an account on its own
    // ("sarson ka tel", "cash drawer" are not customers): ask first, and a yes
    // writes the entry. "naya khata ..." said outright is that yes.
    if (!account && !frame.checked && !frame.newAccount) {
      why.push(`'${name}' is not in the book → asked before opening an account`);
      return done('ask', 'confirmNew', { name, amount }, {
        heard, pending: { ask: 'entry', intent, name, amount, newAccount: true },
      });
    }

    // Read back before writing when: "2 kilo chawal 200 ka" (check the money,
    // not the kilos); an amount far above this customer's usual; the same
    // entry again seconds later; or the recogniser's guesses disagree.
    const type = intent.toLowerCase();
    const unusual = account && !frame.full && ledger.unusualAmount(account.key, amount);
    const repeat = account && ledger.repeats(account.key, type, amount, heard, REPEAT_MS);
    if (!frame.checked && (conflicts.includes('quantity') || unusual || repeat || frame.unsure)) {
      if (unusual) why.push(`${amount} is far above ${who}'s usual → read back first`);
      if (repeat) why.push('same entry was written seconds ago → asked before writing it twice');
      return done('ask', repeat ? 'confirmRepeat' : 'confirmEntry', { name: who, amount, intent }, {
        heard, pending: { ask: 'entry', intent, name: who, amount, newAccount: frame.newAccount === true },
      });
    }

    const result = ledger.addEntry({ name: who, key: account ? account.key : null, type, amount, heard, lang });
    if (frame.correction) ledger.remember('corrections', { heard, name: who, from: frame.correction.from, to: amount });
    if (result.isNew) noteName('→ new account');
    return done(type, type, { name: result.customer.name, amount, balance: result.balance, isNew: result.isNew }, {
      heard, entry: result.entry, focus: result.customer.name,
    });
  }

  // "Ramesh ke udhaar se 50 na kaatna": told not to, so nothing is written.
  if (frame.negated && name) return done('negated', 'negated', {}, { heard });
  if (name && amount) {
    const known = account ? account.name : name;
    // One word we do not know ("karza"): the answer will teach us what it means.
    const strange = (frame.unknown || []).filter((w) => w.length >= 3 && !/\d/.test(w) && !ledger.findCustomer(w));
    const word = frame.unknown && frame.unknown.length === 1 && strange.length === 1 ? strange[0] : undefined;
    return done('ask', 'askType', { name: known, amount }, { heard, pending: { name: known, amount, ask: 'type', word } });
  }
  if (amount) return done('ask', 'askName', {}, { heard, pending: { amount, ask: 'name' } });
  return done('unknown', 'unknown', {}, { heard });
}

module.exports = { buildReminder, handleUtterance, mergeWithPending, cleanPending, UPI_ID };
