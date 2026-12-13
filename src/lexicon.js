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
  'rupaye rupay rupaya rupiya rupiye rupaiye rupees rupee rs inr bucks ' +
  'रुपये रुपए रुपया रुपयों रुपे रुपय रूपये रूपए रूपया रूपी रुपी रुपीस रुपीज़ रूपीज़',
  ['രൂപ'],
);

const UNDO = wordClass(
  'undo cancel galat galti hatao hata hatado mitao mita delete remove erase wrong mistake ' +
  'radd गलत गलती हटाओ हटा मिटाओ मिटा कैंसिल कैंसल रद्द डिलीट अनडू തെറ്റ് മായ്ക്കൂ മായ്ക്കുക റദ്ദാക്കൂ ക്യാൻസൽ ഡിലീറ്റ്',
);

const TOTAL = wordClass(
  'total kul sabka sabki sabke sab sabhi sabse everyone everybody all overall altogether most highest ' +
  'कुल सबका सबकी सबके सब सभी सबसे टोटल',
  ['ആകെ', 'മൊത്ത', 'എല്ലാവര', 'എല്ലാം', 'ടോട്ടൽ'],
);

const QUESTION = wordClass(
  'kitna kitne kitni how what whats kya who whose kiska kiski kiske kaun ' +
  'कितना कितने कितनी क्या किसका किसकी किसके कौन',
  ['എത്ര', 'എപ്പോൾ', 'എന്ത്', 'ആരാണ്', 'ആർക്ക്', 'ആരുടെ', 'എങ്ങനെ'],
);

const BALANCE = wordClass(
  'balance baaki baki bakaya bakaaya hisaab hisab owe owes due dues pending outstanding collect remaining ' +
  'बाकी बकाया हिसाब बैलेंस',
  ['ബാക്കി', 'കണക്ക', 'കിട്ടാന', 'തരാന', 'ബാലൻസ്'],
);

// These mark an earlier debt only alongside a balance or credit word.
const OPENING = wordClass('purana puraana purani puraani purane puraane पुराना पुरानी पुराने already opening old പഴയ');

// The customer handed money to the shop.
const PAY_STRONG = wordClass(
  'jama chukaya chukaye chukai chuka chukta wapas vapas waapas lautaya lautaye lauta mile mila mili mil ' +
  'paid pays pay paying payment received receive repaid repay returned return settled settle cleared deposit deposited ' +
  'aaye aaya aagaye aagaya bhugtan sent transferred transfer bheje bheja bhej ' +
  'जमा चुकाया चुकाए चुकाई चुका चुकता वापस लौटाया लौटाए लौटा मिले मिला मिली मिल पेमेंट पेड रिसीव रिसीव्ड आए आया ' +
  'भुगतान भेजे भेजा भेज ट्रांसफर തന്നു കിട്ടി അടച്ചു വരവ് തിരിച്ചുതന്നു തിരിച്ചടച്ചു',
);

// The customer took goods without paying.
// Deliberately NOT here: "karza" (debt). It is the word a shop teaches Munshi
// (finale spec 4): "Ramesh ko 200 karza" asks "udhaar ya jama?", the answer is
// remembered in the ledger's memory.words, and the next "karza" needs no question.
const CREDIT_STRONG = wordClass(
  'udhaar udhar udhari udhaari udaar udhra उदार credit loan loans borrowed borrow borrows borrowing charge charged charges debit debited उधार उधारी क्रेडिट लोन കടം പറ്റ് പറ്റിൽ പറ്റു',
);

// "gave" is a payment or a credit depending on who gave to whom.
const GIVE = wordClass(
  'diya diye diyaa di de dee dekar gave give gives giving given दिया दिए दिये दी दे देकर गेव കൊടുത്തു',
);
// Only these say the giving has already happened. A bare "give" or "de" may be
// a request, a promise or an obligation, so it is never read as money received.
const GIVE_DONE = wordClass('diya diye diyaa di dekar gave given giving दिया दिए दिये दी देकर गेव കൊടുത്തു');
// "de gaya" (gave and left), "de chuka" (has given), "de raha hai" (is giving right now)
const DONE_AFTER_STEM = wordClass(
  'gaya gayi gaye chuka chuki chuke raha rahi rahe गया गई गयी गए चुका चुकी चुके रहा रही रहे',
);

// ---- money that is still to come: "Ramesh has to give me 100", "रमेश ने 100 रुपये देने हैं" ----
// These describe a debt, not a payment, however much they talk about paying.
const LATER_WORD = wordClass('should must will would shall gonna gotta ll');
const LATER_BEFORE_TO = wordClass('has have had needs need got supposed going yet still ought promised promise promises');
// "de jayega" (will come and give): giving that has not happened yet.
const WILL_GO = wordClass('jayega jaayega jaega jayegi jaayegi jaegi jayenge jaenge जाएगा जायेगा जाएगी जायेगी जाएंगे जायेंगे');
// Promise words: a promise to pay writes nothing.
const PROMISE = wordClass('promised promise promises vaada vada waada wada वादा');
// A day still to come: "Imran pays 200 on Friday", "agle hafte 500 de". Not
// "kal": it is yesterday and tomorrow, so "kal 200 diye" stays a payment.
// (parso is both too, but only ever counts with an unfinished verb.)
const FUTURE_TIME = wordClass(
  'tomorrow tmrw tomorow tommorow tommorrow later baad baadme baadmein agle agli agla next parso parson weekend ' +
  'monday tuesday wednesday thursday friday saturday sunday somvar somwar mangalvar mangalwar budhvar budhwar ' +
  'guruvar guruwar shukravar shukrawar shanivar shaniwar ravivar raviwar itvaar itwar ' +
  'बाद अगले अगली अगला परसों परसो सोमवार मंगलवार बुधवार गुरुवार बृहस्पतिवार शुक्रवार शनिवार रविवार इतवार',
);
// The paying verb in a form that has not happened yet ("pay", "de", "dena").
const PAY_UNFINISHED = wordClass(
  'pay pays paying give gives send sends repay repays return returns settle settles clear clears deposit deposits ' +
  'transfer transfers de dee dena dene deni bhej bhejna bhejne chukana chukane lautana lautane bharna bharne ' +
  'दे देना देने देनी भेज भेजना चुकाना चुकाने लौटाना लौटाने भरना भरने',
);
// Words that say it already happened: "jama kiye", "jama hua", "did pay", "aaye".
const DONE_WORD = wordClass('kiya kiye kiyaa kia kie hua hue hui did aaye aaya aagaye aagaya किया किए किये हुआ हुए हुई आए आया');
const HINDI_TO_GIVE = wordClass(
  'dena dene deni chukana chukane lautana lautane bharna bharne ' +
  'देना देने देनी चुकाना चुकाने लौटाना लौटाने भरना भरने',
);
const HINDI_TO_RECEIVE = wordClass('lena lene leni aana aane milna milne लेना लेने लेनी आना आने मिलना मिलने');
const HINDI_AUX = wordClass(
  'hai hain he hein hoga honge padega padenge baaki baki tha thi है हैं होगा होंगे पड़ेगा पड़ेंगे बाकी था थे थी',
);
const HINDI_WILL_GIVE = wordClass(
  'dega degi denge dengi dunga dungi doonga doongi deunga deungi doge dogi ' +
  'karega karegi karenge karengi karunga karungi karoonga karoongi ' +
  'chukayega chukaega chukayegi chukaegi chukayenge chukaenge chukaunga chukaungi ' +
  'lautayega lautaega lautayegi lautaegi lautayenge lautaenge lautaunga lautaungi ' +
  'bharega bharegi bharenge bharunga bharungi bhejega bhejegi bhejenge bhejunga bhejungi ' +
  'देगा देगी देंगे देंगी दूँगा दूँगी दोगे दोगी करेगा करेगी करेंगे करेंगी करूँगा करूँगी ' +
  'चुकाएगा चुकायेगा चुकाएगी चुकायेगी चुकाएंगे चुकाऊँगा चुकाऊँगी ' +
  'लौटाएगा लौटायेगा लौटाएगी लौटायेगी लौटाएंगे लौटाऊँगा लौटाऊँगी ' +
  'भरेगा भरेगी भरेंगे भरूँगा भरूँगी भेजेगा भेजेगी भेजेंगे भेजूँगा भेजूँगी',
);
const HINDI_WILL_RECEIVE = wordClass(
  'milega milegi milenge milengi aayega aayegi aayenge lega legi lenge lengi lunga lungi loonga loongi ' +
  'मिलेगा मिलेगी मिलेंगे मिलेंगी आएगा आएगी आएंगे लेगा लेगी लेंगे लेंगी लूँगा लूँगी',
);
const RECEIVE = wordClass('take collect get receive recover');
// Completed verbs can refer to an earlier transaction in a promise to repay.
const ENGLISH_PAID = 'paid gave given received returned repaid settled deposited cleared sent transferred';
const ENGLISH_DONE = wordClass(ENGLISH_PAID + ' took taken bought purchased borrowed charged debited');
const TOOK_ALREADY = wordClass('liya liye li लिया लिए लिये ली');
const WENT = wordClass('gaya gayi gaye गया गई गयी गए');
const PAID_ALREADY = wordClass(
  ENGLISH_PAID + ' dekar देकर ' +
  'diya diye diyaa di mila mile mili chukaya chukaye lautaya lautaye ' +
  'दिया दिए दिये दी मिला मिले मिली चुकाया चुकाए लौटाया लौटाए',
);
const FIRST_PERSON = wordClass(
  'i me we us mujhe mujhko mujhse hume humein hamein hamko humko main mai hum maine mene humne hamne ' +
  'मुझे मुझको मुझसे हमें हमको मैं हम मैंने मैने हमने',
);

// "took" is a credit, unless it is "took from <customer>".
const TAKE = wordClass(
  'liya liye li le lee took take taken bought buy purchased kharida kharide kharidi got ' +
  'लिया लिए लिये ली ले खरीदा खरीदे खरीदी വാങ്ങി എടുത്തു',
);

// "write it down" style verbs: a credit unless something stronger says otherwise.
const CREDIT_WEAK = wordClass(
  'likho likh likhna likhiye likhdo add put jodo jod chadhao chadha daalo dalo daal note ' +
  'लिखो लिख लिखना लिखिए जोड़ो जोड़ चढ़ाओ चढ़ा डालो डाल नोट ऐड एड എഴുതൂ ചേർക്കൂ',
);

const HELP = wordClass('help madad मदद हेल्प', ['സഹായ']);

// "Sunita ne poora paisa de diya": pay off whatever is due, no amount spoken.
const FULL = wordClass(
  'poora pura poore puri poori saara sara saare saari sab sabhi full fully entire everything complete all whole ' +
  'पूरा पूरे पूरी सारा सारे सारी सब सभी फुल മുഴുവൻ മുഴുവനും',
);
const SETTLE = wordClass('chukta settled settle cleared clear khatam khatm barabar चुकता खत्म बराबर क्लियर सेटल തീർത്തു കൊടുത്തുതീർത്തു');
// Answers to "did you mean Ramesh?"
const YES = wordClass('yes yeah yep yup haan han ha ji sahi theek thik correct right ok okay bilkul हां जी सही ठीक बिल्कुल അതെ ശരി ഉവ്വ് ആം');
const NO = wordClass('no nope nahi nahin galat wrong नहीं ना गलत ഇല്ല വേണ്ട അല്ല');
// "naya khata Ramesh Kumar": open a separate account even if a similar one exists.
const NEW_ACCOUNT = wordClass('new naya nayi नया नई');
// "clear hai" describes the account; it is not an instruction to settle it.
const STATE_AFTER_SETTLE = wordClass('hai hain he है हैं');
// A question about the book must never change the book.
const QUESTION_START = wordClass('is are was were did does has have had kya क्या'); // never 'do': Hinglish "do sau" is 200
// ...but "Can you add 200 to Ramesh?" is a request, whatever its punctuation.
const REQUEST_START = wordClass('can could would will please kindly');

// "Ramesh ne paise nahi diye": something did NOT happen, so nothing is written.
const NEGATION = wordClass('nahi nahin not never didn hasn doesn wasn don mat नहीं मत ഇല്ല വേണ്ട അല്ല തന്നില്ല അടച്ചില്ല കൊടുത്തില്ല വാങ്ങിയില്ല കിട്ടിയില്ല തീർത്തില്ല');

// Units: "2 kilo chawal" is a quantity of goods, never an amount of money.
const UNIT = wordClass(
  'kilo kilos kg kgs kilogram kilograms gram grams gm gms gram litre liter litres liters ltr ml packet packets ' +
  'pack packs packet dozen darjan piece pieces pc pcs bori theli thaili bag bags bottle bottles botal dabba dabbe dibba box ' +
  'किलो केजी ग्राम लीटर पैकेट दर्जन बोरी थैली बोतल डब्बा डिब्बा पीस',
);
// Words for goods themselves: "4 items", "do cheezein". Right after a bare
// count they count goods; "200 ka saamaan" (with ka) is still money.
const GOODS = wordClass(
  'item items thing things stuff goods product products cheez cheezein cheezen cheeze cheezon saman saamaan samaan maal ' +
  'सामान माल चीज़ चीज चीज़ें चीजें',
);
// "35 rupees each", "55 rupaye kilo ke bhaav se": the amount is a unit price.
const PER = wordClass('each per prati har bhaav bhav bhaw rate हर प्रति भाव रेट');
// "Ramesh aur Suresh": two people in one sentence.
const AND = wordClass('aur and or ya और या');

// Spoken corrections: "500, nahi nahi 300", "took 500, no no, 300", "I mean".
// A lone "nahi"/"no" counts only when an amount follows it straight away,
// because "Ramesh ne paise nahi diye" is a negation, not a correction.
const CORRECTION_PAIRS = new Set(['nahi nahi', 'nahin nahin', 'नहीं नहीं', 'no no', 'i mean', 'sorry sorry']);
const CORRECTION_WORDS = wordClass('sorry matlab मतलब सॉरी सारी');
const CORRECTION_WEAK = wordClass('nahi nahin no नहीं');

// "Ramesh ko yaad dilao", "remind Ramesh": a payment reminder. Never money.
const REMIND = wordClass(
  'remind reminds reminder reminders tagada tagaada yaad yad याद रिमाइंड रिमाइंडर तगादा ഓർമ്മിപ്പിക്കൂ ഓർമിപ്പിക്കൂ ഓർമ്മിപ്പിക്കുക ഓർമിപ്പിക്കുക',
);

// "galat" / "wrong" right after an entry takes that entry back.
const REVERSE = wordClass('galat galti wrong mistake गलत गलती');

// Case markers. Hindi ones follow the name, English ones come before it.
const MARKERS = {
  recipientAfter: wordClass('ko को'),
  recipientBefore: wordClass('to'),
  agentAfter: wordClass('ne ने'),
  sourceAfter: wordClass('se से'),
  sourceBefore: wordClass('from'),
  possessiveAfter: wordClass('ka ki ke का की के'),
  otherBefore: wordClass('of for by'),
  // "Imran's account", "Ramesh khata": the account named is the customer.
  accountAfter: wordClass('account tab khata khaata khate khaate hisaab hisab खाता खाते हिसाब अकाउंट'),
};

// Function words and shop filler that can never be part of a customer name.
const STOPWORDS = wordClass(
  // English
  'i me my mine we our us you your a an the of in on at is are was were am be been has have had does do did ' +
  'to from for by with and or but please pls kindly write record put enter entry entries account ledger khata ' +
  'book his her their him he she they it its this that these those more worth goods items item stuff things ' +
  'today yesterday now just again last previous latest recent tell show say much many money amount cash before pehle pahle पहले ' +
  'shaam sham subah subha raat dopahar शाम सुबह रात दोपहर ' +
  'towards against as new customer shop okay ok hey hello hi back up down out off them will can could should ' +
  'would there here yes no not so then also too only still name named called one mr mrs sir madam some ' +
  'whom which maximum max least t m d ll ve re tomorrow later soon ' +
  'uh um umm uhh uhm er erm hmm hm ah oh like well actually basically via through thru using directly immediately ' +
  'turant turat jaldi foran fauran seedha sidha ' +
  'made make makes making done doing getting taking came come went said says want wants wanted ' +
  'people customers log logon grahak grahakon online upi gpay paytm phonepe cash ' +
  'advance half rest remaining left extra another less bill tab khaata time day week month hafte hafta mahine mahina morning evening night already ' +
  // things money is spent on, never a customer: "bijli ka bill 500"
  'bijli bijlee light electricity kiraya kiraaya kiraye rent dukaan dukan shop gas paani pani water ' +
  'recharge salary tankhwah emi fees fee ' +
  'बिजली किराया किराए दुकान बिल गैस पानी रिचार्ज सैलरी तनख्वाह फीस ' +
  'because if when his hers total sum together altogether please thanks thank ' +
  // Hindi, romanised
  'ko ne ka ki ke se mein me main par pe hai hain tha thi ho hoga hua hui kar karo karna kardo kiya kiye ' +
  'dijiye dena batao bata bataiye dikhao dikha aaj kal abhi phir aur bhi ye yeh wo woh is us iska uska unka ' +
  'inka mera meri mere hamara apna saaman saman samaan maal paisa paise khate khaate pichla pichhla pichli ' +
  'aakhri aakhiri wala wali wale gaya gayi gaye raha rahi tak ab haan nahi nahin ji zara jara naam rakh ' +
  'rakho ek do upar baar toh to hi na zyada jyada jyaada zyaada kis kaunsa bhai bhaiya sahab saab saheb ' +
  'yaar arre arey achha accha acha matlab bas parso baad mujhe mujhko mujhse hume humein hamein hamko humko mai hum ' +
  'naya nayi milakar milake jodkar jodke kuch thoda thode sirf bhi wapis diya hua hue ho gaya gayi gaye raha rahi rahe aa ' +
  'kiya kiye karke kardiya kardo dijiye lijiye ' +
  // the verbs around a reminder: "yaad dilao", "reminder bhejo", "send a reminder about"
  'dila dilao dilaao dilado dilana dilaana dilaiye dilwao bhejo bhejdo bhejna bhejiye send about rakhna rakhiye ' +
  'दिला दिलाओ दिलादो दिलाना दिलाइए भेजो भेजदो भेजना भेजिए ' +
  // Hindi, Devanagari
  'को ने का की के से में मे मैं पर पे है हैं था थी थे हो होगा हुआ हुई कर करो करना करदो किया किए ' +
  'दीजिए देना बताओ बता बताइए दिखाओ दिखा आज कल अभी फिर और भी ये यह वो वह इस उस इसका उसका उनका इनका ' +
  'मेरा मेरी मेरे हमारा अपना सामान माल पैसा पैसे खाते खाता अकाउंट एंट्री पिछला पिछली आखिरी आख़िरी ' +
  'वाला वाली वाले गया गई गयी गए रहा रही तक अब हां नहीं जी ज़रा नाम रख रखो एक दो ऊपर बार तो ही ना ' +
  'ज़्यादा किस कौनसा भाई भैया साहब साब मैडम लास्ट प्लीज ओके ' +
  'अरे अच्छा मतलब बस यार उम्म हम्म परसों बाद मुझे मुझको मुझसे हमें हमको हम ' +
  'नया नई मिलाकर मिलाके जोड़कर जोड़के कुछ थोड़ा थोड़े सिर्फ हुआ हुए चुकी दिया आ ' +
  'लोग लोगों ग्राहक ग्राहकों कस्टमर कस्टमर्स ' +
  // English words as Hindi speech-to-text spells them
  'मनी इन एडवांस अमाउंट हाफ बिल टाइम मेड मेक डन गिव टेक ओन ऑन द ऑफ फॉर टू फ्रॉम हैज है़ज ' +
  // Malayalam (exact forms)
  'നിന്ന് നിന്നും ആണ് ആണോ ഉണ്ട് ഉണ്ടോ ഇന്ന് ഇന്നലെ ഇപ്പോൾ പണം പൈസ ഈ ആ ഒരു ഞാൻ എന്റെ എനിക്ക് ' +
  'വീണ്ടും കൂടി ആയി എന്ന പേരിൽ അവസാന ഇതുവരെ ഇതു വരെ ഇന്നത്തെ തിരിച്ചു തിരികെ കടത്തിൽ കടത്തിൽനിന്ന് ആക്കൂ ആക്കുക തന്നിട്ടുണ്ട് അടച്ചിട്ടുണ്ട് കൊടുത്തിട്ടുണ്ട്',
  // Malayalam (prefixes)
  ['സാധന', 'അക്കൗണ്ട', 'എൻട്രി', 'അവസാനത്ത', 'കഴിഞ്ഞ', 'പറയ', 'കാണിക്ക', 'വേണ'],
);

// "Ramesh ke udhaar se 100 cut karo": take money off the balance, i.e. a payment.
const REDUCE = wordClass(
  'cut kaat kaato kaatna katna kato kat katt katauti katoti katwa kam ghata ghatao ghatana ghatado minus reduce deduct subtract off less ' +
  'clear clr hatao hata hatado hatana remove maaf maf ' +
  'कट काट काटो काटना कटौती कटवा कम घटा घटाओ घटाना माइनस हटा हटाओ हटाना माफ क्लियर കുറയ്ക്കൂ കുറക്കൂ കുറയ്ക്കുക',
);

// "set / change Ramesh's balance to 300": never part of a name.
const SET_WORDS = wordClass('set change make update correct');
// Malayalam "clear it" verbs and "his / her / them": never part of a name.
const ML_CLEAR = wordClass('ക്ലിയർ ചെയ്യൂ ചെയ്യ് ചെയ്യുക ചെയ്യണം ചെയ്തേക്ക് ചെയ്തോ ആക്കൂ ആക്ക് ആക്കുക തീർക്കൂ തീർക്കുക തീർത്തേക്ക് ' +
  'അവന്റെ അവളുടെ അവളിന്റെ അയാളുടെ അവരുടെ അദ്ദേഹത്തിന്റെ അവന് അവൾക്ക് അയാൾക്ക് അവർക്ക് അവൻ അവൾ അയാൾ അവർ ' +
  'ഇന്നലെ ആ'); // "yesterday" and a leading "ആ" change nothing

module.exports = {
  REDUCE,
  SET_WORDS,
  ML_CLEAR,
  matches, CURRENCY, UNDO, TOTAL, QUESTION, BALANCE, OPENING, PAY_STRONG, CREDIT_STRONG,
  GIVE, GIVE_DONE, DONE_AFTER_STEM, TAKE, CREDIT_WEAK, HELP, FULL, SETTLE, YES, NO, NEW_ACCOUNT, STATE_AFTER_SETTLE,
  QUESTION_START, REQUEST_START, NEGATION,
  LATER_WORD, LATER_BEFORE_TO, HINDI_TO_GIVE, HINDI_TO_RECEIVE, HINDI_AUX, HINDI_WILL_GIVE,
  HINDI_WILL_RECEIVE, RECEIVE, PAID_ALREADY, ENGLISH_DONE, TOOK_ALREADY, WENT, FIRST_PERSON, MARKERS, STOPWORDS,
  UNIT, AND, CORRECTION_PAIRS, CORRECTION_WORDS, CORRECTION_WEAK, REVERSE, REMIND, WILL_GO, PROMISE, PER,
  FUTURE_TIME, PAY_UNFINISHED, DONE_WORD, GOODS,
};
