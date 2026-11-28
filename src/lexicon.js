'use strict';

/**
 * Word lists the parser matches against. One shared lexicon for all three
 * languages on purpose: real shop talk is code-mixed ("Ramesh ko 200 rupees
 * credit likh do"), so the parser never assumes a sentence is in one language.
 *
 * Hindi and English words are matched exactly. Malayalam is agglutinative
 * ("ബാക്കി", "ബാക്കിയുണ്ട്", "ബാക്കിയുണ്ടോ"), so Malayalam entries can also be
 * given as prefixes.
 */

const { normalizeText, isMalayalam } = require('./normalize');

function wordClass(exact, prefixes = []) {
  return {
    exact: new Set(exact.split(/\s+/).map(normalizeText).filter(Boolean)),
    prefixes: prefixes.map(normalizeText),
  };
}

function matches(cls, token) {
  if (!token) return false;
  if (cls.exact.has(token)) return true;
  return isMalayalam(token) && cls.prefixes.some((p) => token.startsWith(p));
}

const CURRENCY = wordClass(
  'rupaye rupay rupaya rupiya rupiye rupaiye rupees rupee rs inr bucks रुपये रुपए रुपया रुपयों रुपे रुपय',
  ['രൂപ'],
);

const UNDO = wordClass(
  'undo cancel galat galti hatao hata hatado mitao mita delete remove erase गलत गलती हटाओ हटा मिटाओ मिटा कैंसिल डिलीट',
  ['തെറ്റ', 'മായ്ക്ക', 'മായ്ച്ച', 'റദ്ദാക്ക', 'ക്യാൻസൽ', 'ഡിലീറ്റ്'],
);

const TOTAL = wordClass(
  'total kul sabka sabki sabke sab sabhi everyone everybody all overall altogether कुल सबका सबकी सबके सब सभी टोटल',
  ['ആകെ', 'മൊത്ത', 'എല്ലാവര', 'എല്ലാം', 'ടോട്ടൽ'],
);

const QUESTION = wordClass(
  'kitna kitne kitni how what whats kya कितना कितने कितनी क्या',
  ['എത്ര'],
);

const BALANCE = wordClass(
  'balance baaki baki bakaya bakaaya hisaab hisab owe owes due dues pending outstanding बाकी बकाया हिसाब बैलेंस',
  ['ബാക്കി', 'കണക്ക', 'കിട്ടാന', 'തരാന', 'ബാലൻസ്'],
);

// The customer handed money to the shop.
const PAY_STRONG = wordClass(
  'jama chukaya chukaye chukai chuka chukta wapas vapas waapas lautaya lautaye lauta mile mila mili ' +
  'paid pays pay payment received receive repaid repay returned return settled settle deposit deposited ' +
  'जमा चुकाया चुकाए चुकाई चुका चुकता वापस लौटाया लौटाए लौटा मिले मिला मिली पेमेंट',
  ['തന്ന', 'കിട്ടി', 'അടച്ച', 'തിരിച്ച', 'തിരികെ', 'വരവ'],
);

// The customer took goods without paying.
const CREDIT_STRONG = wordClass(
  'udhaar udhar udhari udhaari credit उधार उधारी क्रेडिट',
  ['കടം', 'കടമ', 'പറ്റ്', 'പറ്റിൽ', 'പറ്റില'],
);

// "gave" is a payment or a credit depending on who gave to whom.
const GIVE = wordClass(
  'diya diye diyaa di de dee gave give given दिया दिए दिये दी दे',
  ['കൊടുത്ത'],
);

// "took" is a credit, unless it is "took from <customer>".
const TAKE = wordClass(
  'liya liye li le lee took take taken bought buy purchased kharida kharide kharidi got ' +
  'लिया लिए लिये ली ले खरीदा खरीदे खरीदी',
  ['വാങ്ങി', 'എടുത്ത'],
);

// "write it down" style verbs: a credit unless something stronger says otherwise.
const CREDIT_WEAK = wordClass(
  'likho likh likhna likhiye likhdo add jodo jod chadhao chadha note लिखो लिख लिखना लिखिए जोड़ो जोड़ चढ़ाओ चढ़ा नोट',
  ['എഴുത', 'ചേർക്ക'],
);

const HELP = wordClass('help madad मदद हेल्प', ['സഹായ']);

// Case markers. Hindi ones follow the name, English ones come before it.
const MARKERS = {
  recipientAfter: wordClass('ko को'),
  recipientBefore: wordClass('to'),
  agentAfter: wordClass('ne ने'),
  sourceAfter: wordClass('se से'),
  sourceBefore: wordClass('from'),
  possessiveAfter: wordClass('ka ki ke का की के'),
  otherBefore: wordClass('of for by'),
};

// Function words and shop filler that can never be part of a customer name.
const STOPWORDS = wordClass(
  // English
  'i me my mine we our us you your a an the of in on at is are was were am be been has have had does do did ' +
  'to from for by with and or but please pls kindly write record put enter entry entries account ledger khata ' +
  'book his her their him he she they it its this that these those more worth goods items item stuff things ' +
  'today yesterday now just again last previous latest recent tell show say much many money amount cash ' +
  'towards against as new customer shop okay ok hey hello hi back up down out off them will can could should ' +
  'would there here yes no not so then also too only still name named called one mr mrs sir madam some ' +
  // Hindi, romanised
  'ko ne ka ki ke se mein me main par pe hai hain tha thi ho hoga hua hui kar karo karna kardo kiya kiye ' +
  'dijiye dena batao bata bataiye dikhao dikha aaj kal abhi phir aur bhi ye yeh wo woh is us iska uska unka ' +
  'inka mera meri mere hamara apna saaman saman samaan maal paisa paise khate khaate pichla pichhla pichli ' +
  'aakhri aakhiri wala wali wale gaya gayi gaye raha rahi tak ab haan nahi nahin ji zara jara naam rakh ' +
  'rakho ek do upar baar toh to hi na ' +
  // Hindi, Devanagari
  'को ने का की के से में मे मैं पर पे है हैं था थी थे हो होगा हुआ हुई कर करो करना करदो किया किए ' +
  'दीजिए देना बताओ बता बताइए दिखाओ दिखा आज कल अभी फिर और भी ये यह वो वह इस उस इसका उसका उनका इनका ' +
  'मेरा मेरी मेरे हमारा अपना सामान माल पैसा पैसे खाते खाता अकाउंट एंट्री पिछला पिछली आखिरी आख़िरी ' +
  'वाला वाली वाले गया गई गयी गए रहा रही तक अब हां नहीं जी ज़रा नाम रख रखो एक दो ऊपर बार तो ही ना ' +
  // Malayalam (exact forms)
  'നിന്ന് നിന്നും ആണ് ആണോ ഉണ്ട് ഉണ്ടോ ഇന്ന് ഇന്നലെ ഇപ്പോൾ പണം പൈസ ഈ ആ ഒരു ഞാൻ എന്റെ എനിക്ക് ' +
  'വീണ്ടും കൂടി ആയി എന്ന പേരിൽ അവസാന',
  // Malayalam (prefixes)
  ['സാധന', 'അക്കൗണ്ട', 'എൻട്രി', 'അവസാനത്ത', 'കഴിഞ്ഞ', 'പറയ', 'കാണിക്ക', 'വേണ'],
);

module.exports = {
  matches, CURRENCY, UNDO, TOTAL, QUESTION, BALANCE, PAY_STRONG, CREDIT_STRONG,
  GIVE, TAKE, CREDIT_WEAK, HELP, MARKERS, STOPWORDS,
};
