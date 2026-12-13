'use strict';

/**
 * What the app says back, in the language the shopkeeper is speaking.
 * Every reply is a full sentence because it is read aloud, not just shown.
 */

const { nameForReply } = require('./translit');
const LANGS = ['hi', 'en'];

// Plain digits with no thousands separator: a speech voice reads "1200"
// correctly but can stumble on "1,200". The ledger on screen formats its own.
function money(amount) {
  return String(Math.round(amount * 100) / 100);
}

function balanceLine(lang, name, balance) {
  const b = money(Math.abs(balance));
  if (lang === 'en') {
    if (balance > 0) return `${name} now owes ${b} rupees.`;
    if (balance < 0) return `${name} has ${b} rupees in advance.`;
    return `${name}'s account is settled.`;
  }
  if (balance > 0) return `अब कुल बाकी ${b} रुपये।`;
  if (balance < 0) return `${name} के ${b} रुपये एडवांस जमा हैं।`;
  return `${name} का हिसाब बराबर हो गया।`;
}

const entryLabel = {
  hi: { credit: 'उधार', payment: 'जमा', opening: 'पुराना बकाया' },
  en: { credit: 'credit', payment: 'payment', opening: 'Old balance' },
};

const PERIOD_NAMES = {
  hi: { today: 'आज', yesterday: 'कल', week: 'इस हफ्ते', month: 'इस महीने' },
  en: { today: 'Today', yesterday: 'Yesterday', week: 'This week', month: 'This month' },
};

// The exchange shows ₹ and Indian digit grouping. For the voice use plain
// numbers and let the labels separate them without an extra pause each time.
function summaryReply(lang, report, spoken = false) {
  const en = lang === 'en';
  const amount = spoken ? money : n => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  const { kind, count, customers } = report;
  if (kind === 'outstanding') {
    const total = amount(report.total);
    if (en) return `${count} ${count === 1 ? 'customer owes' : 'customers owe'} ${total}${spoken ? ' rupees' : ''}.`;
    return `${count} ${count === 1 ? 'ग्राहक' : 'ग्राहकों'} पर ${total}${spoken ? ' रुपये' : ''} बाकी।`;
  }
  if (customers) {
    if (!customers.length) {
      if (kind === 'overdue') return en ? 'No balances overdue.' : 'कोई पुराना बाकी नहीं।';
      return en ? 'Nobody owes anything.' : 'किसी पर बाकी नहीं।';
    }
    return customers.map(({ name, balance }) => spoken
      ? `${nameForReply(name, lang)} ${money(balance)}`
      : `${name}, ${money(balance)} ${en ? 'rupees' : 'रुपये'}`).join(spoken ? ' ' : en ? '. ' : '। ');
  }

  const period = PERIOD_NAMES[lang][kind];
  const credit = `${amount(report.credit)} ${en ? 'credit' : 'उधार'}`;
  const payment = `${amount(report.payment)} ${en ? 'paid' : 'जमा'}`;
  const entries = `${count} ${spoken && !en ? 'एंट्री' : count === 1 ? 'entry' : 'entries'}`;
  return spoken ? `${period} ${credit} ${payment} ${entries}` : `${period}: ${credit}, ${payment}, ${entries}`;
}

const TEMPLATES = {
  hi: {
    opening: ({ name, amount, balance, isNew }) =>
      `${isNew ? `${name} का नया खाता खोला। ` : ''}${name} का ${money(amount)} रुपये पुराना बकाया जोड़ दिया। ${balanceLine('hi', name, balance)}`,
    confirmOpening: ({ name, amount, newAccount }) => newAccount
      ? `${name} का ${money(amount)} रुपये पुराना बकाया है। नया खाता खोलूं? हां या नहीं बोलिए।`
      : `${name} के खाते में ${money(amount)} रुपये पुराना बकाया जोड़ूं? हां या नहीं बोलिए।`,
    summary: (data) => summaryReply('hi', data),
    incompleteLedger: () => 'कुछ एंट्री नहीं पढ़ पाया। हिसाब अधूरा है।',
    credit: ({ name, amount, balance, isNew }) =>
      `${isNew ? `${name} का नया खाता खोला। ` : ''}${name} के खाते में ${money(amount)} रुपये उधार लिख दिया। ${balanceLine('hi', name, balance)}`,
    payment: ({ name, amount, balance }) =>
      `${name} से ${money(amount)} रुपये जमा कर लिए। ${balanceLine('hi', name, balance)}`,
    paidSoFar: ({ name, paid, balance }) => `${name} ने अब तक ${money(paid)} रुपये जमा किए। ${balanceLine('hi', name, balance)}`,
    tookSoFar: ({ name, credit, balance }) => `${name} ने कुल ${money(credit)} रुपये उधार लिए। ${balanceLine('hi', name, balance)}`,
    balance: ({ name, balance }) => {
      if (balance > 0) return `${name} का ${money(balance)} रुपये बाकी है।`;
      if (balance < 0) return `${name} के ${money(-balance)} रुपये एडवांस जमा हैं।`;
      return `${name} का कोई बाकी नहीं है।`;
    },
    total: ({ total, count, top }) =>
      count === 0
        ? 'किसी पर कोई बाकी नहीं है।'
        : `कुल ${count} ग्राहकों पर ${money(total)} रुपये बाकी हैं।${top && count > 1 ? ` सबसे ज़्यादा ${top.name} पर, ${money(top.balance)} रुपये।` : ''}`,
    undone: ({ name, amount, type }) =>
      `पिछली एंट्री हटा दी: ${name}, ${money(amount)} रुपये ${entryLabel.hi[type]}।`,
    nothingToUndo: () => 'हटाने के लिए कोई एंट्री नहीं है।',
    notFoundAsk: ({ name }) => `${name} नाम का कोई खाता नहीं मिला। नाम फिर से बोलिए?`,
    notFound: ({ name, suggestion }) =>
      `${name} नाम का कोई खाता नहीं मिला।${suggestion ? ` क्या आपका मतलब ${suggestion} था?` : ''}`,
    confirmName: ({ name, spoken }) => `${spoken} नाम का कोई खाता नहीं है। क्या आपका मतलब ${name} है? हां या नहीं बोलिए।`,
    askAmount: ({ name }) => (name ? `${name} के लिए कितने रुपये?` : 'कितने रुपये?'),
    askName: () => 'किसके खाते में?',
    again: ({ q }) => (q ? `माफ़ कीजिए, फिर से — ${q}` : 'माफ़ कीजिए, समझ नहीं आया। फिर से बोलिए?'),
    askWhose: () => 'किसका हिसाब देखना है?',
    confirmNew: ({ name }) => `${name} का नया खाता खोलूं? हां या नहीं बोलिए।`,
    cancelled: () => 'ठीक है, सवाल छोड़ दिया। कुछ नहीं लिखा।',
    corrected: ({ name, amount, type, balance }) =>
      `ठीक किया: ${name}, ${money(amount)} रुपये ${entryLabel.hi[type]}। ${balanceLine('hi', name, balance)}`,
    twoAmounts: ({ name }) => `${name ? `${name}, ` : ''}दो रकम सुनीं। एक एंट्री के कितने रुपये?`,
    confirmRepeat: ({ name, amount, intent }) =>
      `${name}, ${money(amount)} रुपये ${entryLabel.hi[intent.toLowerCase()]} अभी लिखा था। दोबारा लिखूं? हां या नहीं बोलिए।`,
    whichOne: ({ name, options }) => `कौन से ${name}? ${options.join(' या ')}?`,
    confirmEntry: ({ name, amount, intent }) =>
      `${name}, ${money(amount)} रुपये ${entryLabel.hi[intent.toLowerCase()]}, सही है? हां या नहीं बोलिए।`,
    confirmSet: ({ name, from, to, amount, intent }) =>
      `${name} का बाकी ${money(from)} से ${money(to)} रुपये कर दूं? ${money(amount)} रुपये ${entryLabel.hi[intent.toLowerCase()]} लिखूंगा। हां या नहीं?`,
    setSame: ({ name, balance }) => `${name} का बाकी पहले से ${money(balance)} रुपये है।`,
    confirmHearing: ({ name, amount, intent, newAccount, amendId }) => {
      const entry = `${name}, ₹${money(amount)} ${entryLabel.hi[intent.toLowerCase()]}`;
      if (amendId) return `पिछली एंट्री बदलकर ${entry} लिखूँ?`;
      if (newAccount) return `${name} का नया खाता खोलकर ₹${money(amount)} उधार लिखूँ?`;
      return `${entry} — सही है?`;
    },
    askType: ({ name, amount }) => `${name}, ${money(amount)} रुपये। उधार या जमा?`,
    badAmount: () => 'यह रकम सही नहीं लग रही। रकम दोबारा बोलिए।',
    negated: () => 'मैंने कुछ नहीं लिखा। जो हुआ वह बोलिए, जैसे: रमेश ने 100 रुपये दिए।',
    unknown: () => 'समझ नहीं आया। ऐसे बोलिए: रमेश को 200 रुपये उधार।',
    remind: ({ name, balance }) => `${name} का ${money(balance)} रुपये बाकी है। याद दिलाने के लिए WhatsApp पर भेजें दबाइए।`,
    remindShort: ({ name, balance }) => `${name}, ${money(balance)} बाकी। WhatsApp पर भेजें।`,
    remindNothing: ({ name, balance }) =>
      `${balance < 0 ? `${name} के ${money(-balance)} रुपये एडवांस जमा हैं` : `${name} का कोई बाकी नहीं है`}, याद दिलाने को कुछ नहीं।`,
    help: () => 'आप बोल सकते हैं: रमेश को 200 रुपये उधार। रमेश ने 100 रुपये दिए। रमेश ने पूरा पैसा दे दिया। रमेश का कितना बाकी है। या, पिछली एंट्री हटाओ।',
  },
  en: {
    opening: ({ name, amount, balance, isNew }) =>
      `${isNew ? `Opened a new account for ${name}. ` : ''}Old balance of ${money(amount)} rupees added for ${name}. ${balanceLine('en', name, balance)}`,
    confirmOpening: ({ name, amount, newAccount }) =>
      `Old balance of ${money(amount)} rupees for ${name}. ${newAccount ? 'Open a new account' : 'Add it to the existing account'}? Say yes or no.`,
    summary: (data) => summaryReply('en', data),
    incompleteLedger: () => 'Some entries could not be read. The ledger is incomplete.',
    credit: ({ name, amount, balance, isNew }) =>
      `${isNew ? `Opened a new account for ${name}. ` : ''}Wrote ${money(amount)} rupees credit for ${name}. ${balanceLine('en', name, balance)}`,
    payment: ({ name, amount, balance }) =>
      `Received ${money(amount)} rupees from ${name}. ${balanceLine('en', name, balance)}`,
    paidSoFar: ({ name, paid, balance }) => `${name} has paid ${money(paid)} rupees so far. ${balanceLine('en', name, balance)}`,
    tookSoFar: ({ name, credit, balance }) => `${name} took ${money(credit)} rupees on credit in all. ${balanceLine('en', name, balance)}`,
    balance: ({ name, balance }) => {
      if (balance > 0) return `${name} owes ${money(balance)} rupees.`;
      if (balance < 0) return `${name} has ${money(-balance)} rupees in advance.`;
      return `${name} owes nothing.`;
    },
    total: ({ total, count, top }) =>
      count === 0
        ? 'Nobody owes anything right now.'
        : `${count} ${count === 1 ? 'customer owes' : 'customers owe'} ${money(total)} rupees in total.${top && count > 1 ? ` The highest is ${top.name}, ${money(top.balance)} rupees.` : ''}`,
    undone: ({ name, amount, type }) =>
      `Removed the last entry: ${name}, ${money(amount)} rupees ${entryLabel.en[type]}.`,
    nothingToUndo: () => 'There is no entry to remove.',
    notFoundAsk: ({ name }) => `I couldn't find an account for ${name}. Say the name again?`,
    notFound: ({ name, suggestion }) =>
      `I could not find an account for ${name}.${suggestion ? ` Did you mean ${suggestion}?` : ''}`,
    confirmName: ({ name, spoken }) => `There is no account for ${spoken}. Did you mean ${name}? Say yes or no.`,
    askAmount: ({ name }) => (name ? `How many rupees for ${name}?` : 'How many rupees?'),
    askName: () => 'Whose account?',
    again: ({ q }) => (q ? `Sorry, once more: ${q}` : "Sorry, I didn't catch that. Please say it again?"),
    askWhose: () => 'Whose account do you want to see?',
    confirmNew: ({ name }) => `Open a new account for ${name}? Say yes or no.`,
    cancelled: () => 'Okay, I dropped that question. Nothing was written.',
    corrected: ({ name, amount, type, balance }) =>
      `Corrected: ${name}, ${money(amount)} rupees ${entryLabel.en[type]}. ${balanceLine('en', name, balance)}`,
    twoAmounts: ({ name }) => `I heard two amounts${name ? ` for ${name}` : ''}. How many rupees for this entry?`,
    confirmRepeat: ({ name, amount, intent }) =>
      `I just wrote ${money(amount)} rupees ${entryLabel.en[intent.toLowerCase()]} for ${name}. Write it again? Say yes or no.`,
    whichOne: ({ name, options }) => `Which ${name}: ${options.join(' or ')}?`,
    confirmEntry: ({ name, amount, intent }) =>
      `${name}, ${money(amount)} rupees ${entryLabel.en[intent.toLowerCase()]}. Is that right? Say yes or no.`,
    confirmSet: ({ name, from, to, amount, intent }) =>
      `Change ${name}'s balance from ${money(from)} to ${money(to)} rupees? I'll write ${money(amount)} rupees ${entryLabel.en[intent.toLowerCase()]}. Yes or no?`,
    setSame: ({ name, balance }) => `${name}'s balance is already ${money(balance)} rupees.`,
    confirmHearing: ({ name, amount, intent, newAccount, amendId }) => {
      const sum = `₹${money(amount)}`;
      const paid = intent === 'PAYMENT';
      if (amendId) return `Change the last entry for ${name} to a ${sum} ${entryLabel.en[intent.toLowerCase()]}?`;
      if (newAccount) return `Open a new account for ${name} with ${sum} credit?`;
      return paid ? `${name} paid ${sum} — right?` : `${sum} credit for ${name} — right?`;
    },
    askType: ({ name, amount }) => `${name}, ${money(amount)} rupees. Is that credit or a payment?`,
    badAmount: () => 'That amount does not look right. Please say the amount again.',
    negated: () => 'I did not write anything. Tell me what did happen, for example: Ramesh paid 100 rupees.',
    unknown: () => 'Sorry, I did not get that. Try: Ramesh took 200 rupees on credit.',
    remind: ({ name, balance }) => `${name} owes ${money(balance)} rupees. Tap Send on WhatsApp to remind them.`,
    remindShort: ({ name, balance }) => `${name}, ${money(balance)} due. Send on WhatsApp.`,
    remindNothing: ({ name, balance }) =>
      `${balance < 0 ? `${name} has ${money(-balance)} rupees in advance` : `${name} owes nothing`}, so there is nothing to remind them about.`,
    help: () => 'You can say: Ramesh took 200 rupees on credit. Ramesh paid 100 rupees. Ramesh paid in full. How much does Ramesh owe? Or, undo the last entry.',
  },
};

function reply(lang, key, data = {}) {
  const table = TEMPLATES[LANGS.includes(lang) ? lang : 'hi'];
  return table[key](data);
}

/** A few words for a routine entry: "Ramesh, 200 उधार। कुल 650।" */
function shortReply(lang, { name, amount, type, balance }) {
  const en = lang === 'en';
  // Say which way the money went, or the reply sounds cut off: "Suraj, 200 credit. Total 700."
  const paid = type === 'payment' ? (en ? ' paid' : ' जमा') : (en ? ' credit' : ' उधार');
  const left = balance < 0
    ? (en ? `Advance ${money(-balance)}.` : `एडवांस ${money(-balance)}।`)
    : (en ? `Total ${money(balance)}.` : `कुल ${money(balance)}।`);
  return en ? `${name}, ${money(amount)}${paid}. ${left}` : `${name}, ${money(amount)}${paid}। ${left}`;
}

/** The WhatsApp message itself: written, not spoken, so it uses ₹ and commas. */
const statementDate = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit' });
function reminderText(lang, { name, balance, shop, payUrl, entries = [] }) {
  const en = lang === 'en';
  const rupees = amount => `₹${Number(amount).toLocaleString('en-IN', {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2,
  })}`;
  const lines = [];
  if (name) lines.push(en ? `Hello ${name},` : `नमस्ते ${name} जी,`);
  for (const entry of entries.slice(-3)) {
    const at = Date.parse(entry.at);
    const date = Number.isFinite(at) ? statementDate.format(at) : '—';
    lines.push(`${date} ${rupees(entry.amount)} ${entryLabel[en ? 'en' : 'hi'][entry.type]}`);
  }
  const sign = shop ? ` — ${shop}` : '';
  lines.push(`${en ? 'Total due' : 'कुल बकाया'} ${rupees(balance)}${sign}`);
  // The link goes last: anything after it on the line would become part of it.
  if (payUrl) lines.push(`${en ? 'Pay by UPI' : 'UPI से भेजें'}: ${payUrl}`);
  return lines.join('\n');
}

module.exports = { reply, shortReply, summaryReply, reminderText, money, LANGS };
