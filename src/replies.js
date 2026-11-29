'use strict';

/**
 * What the app says back, in the language the shopkeeper is speaking.
 * Every reply is a full sentence because it is read aloud, not just shown.
 */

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

const TEMPLATES = {
  hi: {
    credit: ({ name, amount, balance, isNew }) =>
      `${isNew ? `${name} का नया खाता खोला। ` : ''}${name} के खाते में ${money(amount)} रुपये उधार लिख दिया। ${balanceLine('hi', name, balance)}`,
    payment: ({ name, amount, balance }) =>
      `${name} से ${money(amount)} रुपये जमा कर लिए। ${balanceLine('hi', name, balance)}`,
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
      `पिछली एंट्री हटा दी: ${name}, ${money(amount)} रुपये ${type === 'credit' ? 'उधार' : 'जमा'}।`,
    nothingToUndo: () => 'हटाने के लिए कोई एंट्री नहीं है।',
    notFound: ({ name, suggestion }) =>
      `${name} नाम का कोई खाता नहीं मिला।${suggestion ? ` क्या आपका मतलब ${suggestion} था?` : ''}`,
    confirmName: ({ name, spoken }) => `${spoken} नाम का कोई खाता नहीं है। क्या आपका मतलब ${name} है? हां या नहीं बोलिए।`,
    askAmount: ({ name }) => (name ? `${name} के लिए कितने रुपये?` : 'कितने रुपये?'),
    askName: () => 'किसके खाते में?',
    askWhose: () => 'किसका हिसाब देखना है?',
    askType: ({ name, amount }) => `${name}, ${money(amount)} रुपये। उधार या जमा?`,
    badAmount: () => 'यह रकम सही नहीं लग रही। रकम दोबारा बोलिए।',
    negated: () => 'मैंने कुछ नहीं लिखा। जो हुआ वह बोलिए, जैसे: रमेश ने 100 रुपये दिए।',
    unknown: () => 'समझ नहीं आया। ऐसे बोलिए: रमेश को 200 रुपये उधार।',
    help: () => 'आप बोल सकते हैं: रमेश को 200 रुपये उधार। रमेश ने 100 रुपये दिए। रमेश ने पूरा पैसा दे दिया। रमेश का कितना बाकी है। या, पिछली एंट्री हटाओ।',
  },
  en: {
    credit: ({ name, amount, balance, isNew }) =>
      `${isNew ? `Opened a new account for ${name}. ` : ''}Wrote ${money(amount)} rupees credit for ${name}. ${balanceLine('en', name, balance)}`,
    payment: ({ name, amount, balance }) =>
      `Received ${money(amount)} rupees from ${name}. ${balanceLine('en', name, balance)}`,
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
      `Removed the last entry: ${name}, ${money(amount)} rupees ${type === 'credit' ? 'credit' : 'payment'}.`,
    nothingToUndo: () => 'There is no entry to remove.',
    notFound: ({ name, suggestion }) =>
      `I could not find an account for ${name}.${suggestion ? ` Did you mean ${suggestion}?` : ''}`,
    confirmName: ({ name, spoken }) => `There is no account for ${spoken}. Did you mean ${name}? Say yes or no.`,
    askAmount: ({ name }) => (name ? `How many rupees for ${name}?` : 'How many rupees?'),
    askName: () => 'Whose account?',
    askWhose: () => 'Whose account do you want to see?',
    askType: ({ name, amount }) => `${name}, ${money(amount)} rupees. Is that credit or a payment?`,
    badAmount: () => 'That amount does not look right. Please say the amount again.',
    negated: () => 'I did not write anything. Tell me what did happen, for example: Ramesh paid 100 rupees.',
    unknown: () => 'Sorry, I did not get that. Try: Ramesh took 200 rupees on credit.',
    help: () => 'You can say: Ramesh took 200 rupees on credit. Ramesh paid 100 rupees. Ramesh paid in full. How much does Ramesh owe? Or, undo the last entry.',
  },
};

function reply(lang, key, data = {}) {
  const table = TEMPLATES[LANGS.includes(lang) ? lang : 'hi'];
  return table[key](data);
}

module.exports = { reply, money, LANGS };
