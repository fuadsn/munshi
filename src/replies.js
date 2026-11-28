'use strict';

/**
 * What the app says back, in the language the shopkeeper is speaking.
 * Every reply is a full sentence because it is read aloud, not just shown.
 *
 * Malayalam replies put the name before a colon instead of inflecting it,
 * so no case ending is ever attached to a customer name by code.
 */

const LANGS = ['hi', 'en', 'ml'];

function money(amount) {
  const rounded = Math.round(amount * 100) / 100;
  return rounded.toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

function balanceLine(lang, name, balance) {
  const b = money(Math.abs(balance));
  if (lang === 'en') {
    if (balance > 0) return `${name} now owes ${b} rupees.`;
    if (balance < 0) return `${name} has ${b} rupees in advance.`;
    return `${name}'s account is settled.`;
  }
  if (lang === 'ml') {
    if (balance > 0) return `ഇനി ബാക്കി ${b} രൂപ.`;
    if (balance < 0) return `${b} രൂപ അഡ്വാൻസ് ഉണ്ട്.`;
    return 'കണക്ക് തീർന്നു.';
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
    askAmount: ({ name }) => (name ? `${name} के लिए कितने रुपये?` : 'कितने रुपये?'),
    askName: () => 'किसके खाते में?',
    askType: ({ name, amount }) => `${name}, ${money(amount)} रुपये। उधार या जमा?`,
    badAmount: () => 'यह रकम सही नहीं लग रही। रकम दोबारा बोलिए।',
    unknown: () => 'समझ नहीं आया। ऐसे बोलिए: रमेश को 200 रुपये उधार।',
    help: () => 'आप बोल सकते हैं: रमेश को 200 रुपये उधार। रमेश ने 100 रुपये दिए। रमेश का कितना बाकी है। या, पिछली एंट्री हटाओ।',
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
    askAmount: ({ name }) => (name ? `How many rupees for ${name}?` : 'How many rupees?'),
    askName: () => 'Whose account?',
    askType: ({ name, amount }) => `${name}, ${money(amount)} rupees. Is that credit or a payment?`,
    badAmount: () => 'That amount does not look right. Please say the amount again.',
    unknown: () => 'Sorry, I did not get that. Try: Ramesh took 200 rupees on credit.',
    help: () => 'You can say: Ramesh took 200 rupees on credit. Ramesh paid 100 rupees. How much does Ramesh owe? Or, undo the last entry.',
  },
  ml: {
    credit: ({ name, amount, balance, isNew }) =>
      `${isNew ? `${name}: പുതിയ അക്കൗണ്ട് തുറന്നു. ` : ''}${name}: ${money(amount)} രൂപ കടം എഴുതി. ${balanceLine('ml', name, balance)}`,
    payment: ({ name, amount, balance }) =>
      `${name}: ${money(amount)} രൂപ വരവ് വെച്ചു. ${balanceLine('ml', name, balance)}`,
    balance: ({ name, balance }) => {
      if (balance > 0) return `${name}: ${money(balance)} രൂപ ബാക്കിയുണ്ട്.`;
      if (balance < 0) return `${name}: ${money(-balance)} രൂപ അഡ്വാൻസ് ഉണ്ട്.`;
      return `${name}: ബാക്കി ഒന്നുമില്ല.`;
    },
    total: ({ total, count, top }) =>
      count === 0
        ? 'ആരും ഒന്നും തരാനില്ല.'
        : `ആകെ ${count} പേരിൽ നിന്ന് ${money(total)} രൂപ കിട്ടാനുണ്ട്.${top && count > 1 ? ` ഏറ്റവും കൂടുതൽ ${top.name}: ${money(top.balance)} രൂപ.` : ''}`,
    undone: ({ name, amount, type }) =>
      `അവസാനത്തെ എൻട്രി മായ്ച്ചു: ${name}, ${money(amount)} രൂപ ${type === 'credit' ? 'കടം' : 'വരവ്'}.`,
    nothingToUndo: () => 'മായ്ക്കാൻ എൻട്രി ഒന്നുമില്ല.',
    notFound: ({ name, suggestion }) =>
      `${name} എന്ന പേരിൽ അക്കൗണ്ട് കണ്ടില്ല.${suggestion ? ` ${suggestion} ആണോ ഉദ്ദേശിച്ചത്?` : ''}`,
    askAmount: ({ name }) => (name ? `${name}: എത്ര രൂപ?` : 'എത്ര രൂപ?'),
    askName: () => 'ആരുടെ കണക്കിൽ?',
    askType: ({ name, amount }) => `${name}, ${money(amount)} രൂപ. കടമാണോ, തന്നതാണോ?`,
    badAmount: () => 'ഈ തുക ശരിയല്ലെന്ന് തോന്നുന്നു. തുക വീണ്ടും പറയൂ.',
    unknown: () => 'മനസ്സിലായില്ല. ഇങ്ങനെ പറയൂ: രമേശിന് 200 രൂപ കടം.',
    help: () => 'ഇങ്ങനെ പറയാം: രമേശിന് 200 രൂപ കടം. രമേശ് 100 രൂപ തന്നു. രമേശിന്റെ ബാക്കി എത്ര. അല്ലെങ്കിൽ, അവസാനത്തെ എൻട്രി മായ്ക്കൂ.',
  },
};

function reply(lang, key, data = {}) {
  const table = TEMPLATES[LANGS.includes(lang) ? lang : 'hi'];
  return table[key](data);
}

module.exports = { reply, money, LANGS };
