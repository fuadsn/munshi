'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Ledger } = require('../src/store');
const { handleUtterance } = require('../src/engine');
const { createApp } = require('../server');

function conversation(...names) {
  // Start with just the requested customers, without adding money or undo history.
  const ledger = Ledger.fromData({
    customers: names.map(name => ({ name, key: Ledger.keyFor(name) })),
    entries: [],
  });
  let pending = null;
  const say = (text, lang = 'hi', alternatives = []) => {
    const result = handleUtterance({ text, lang, pending, alternatives }, ledger);
    pending = result.pending;
    return result;
  };
  return { ledger, say };
}

test('credit, payment and balance keep a running total', () => {
  const { ledger, say } = conversation('रमेश');
  assert.equal(say('रमेश को 200 रुपये उधार').action, 'credit');
  assert.equal(say('रमेश को 150 रुपये उधार').action, 'credit');
  assert.equal(say('रमेश ने 100 रुपये दिए').action, 'payment');
  assert.equal(ledger.balanceOf('रमेश'), 250);
  assert.match(say('रमेश का कितना बाकी है').reply, /250/);
});

test('the same person is found again in another language', () => {
  const { ledger, say } = conversation('Ramesh');
  say('Ramesh took 200 rupees on credit', 'en');
  say('रमेश को 50 रुपये उधार', 'hi');
  say('രമേശ് 100 രൂപ തന്നു', 'ml');
  assert.equal(ledger.summary().customerCount, 1);
  assert.equal(ledger.balanceOf('Ramesh'), 150);
});

test('a missing amount is asked for and filled by the next sentence', () => {
  const { ledger, say } = conversation('Kiran');
  const ask = say('Kiran ko udhaar likho');
  assert.equal(ask.action, 'ask');
  assert.equal(ask.pending.ask, 'amount');
  assert.equal(say('do sau').action, 'credit');
  assert.equal(ledger.balanceOf('Kiran'), 200);
});

test('a name and amount without a verb asks credit or payment', () => {
  const { ledger, say } = conversation('Sunita');
  assert.equal(say('Sunita 500').pending.ask, 'type');
  assert.equal(say('udhaar').action, 'credit');
  assert.equal(ledger.balanceOf('Sunita'), 500);
});

test('an amount alone asks whose account, then what kind', () => {
  const { ledger, say } = conversation('Farhan');
  assert.equal(say('300 rupaye').pending.ask, 'name');
  assert.equal(say('Farhan').pending.ask, 'type');
  assert.equal(say('udhaar').action, 'credit');
  assert.equal(ledger.balanceOf('Farhan'), 300);
});

test('credit for a new name waits for haan and writes nothing on nahi', () => {
  const { ledger, say } = conversation();
  const empty = ledger.snapshot();
  const ask = say('Sunita ko 120 udhaar');
  assert.equal(ask.action, 'ask');
  assert.match(ask.reply, /नया खाता/);
  assert.deepEqual(ask.pending, { ask: 'entry', intent: 'CREDIT', name: 'Sunita', amount: 120, newAccount: true });
  assert.deepEqual(ledger.snapshot(), empty);

  const yes = say('haan');
  assert.equal(yes.action, 'credit');
  assert.equal(yes.pending, null);
  const written = ledger.snapshot();
  assert.equal(written.summary.customerCount, 1);
  assert.equal(written.summary.entryCount, 1);
  assert.deepEqual(written.recent.map(({ name, type, amount }) => ({ name, type, amount })),
    [{ name: 'Sunita', type: 'credit', amount: 120 }]);

  const next = say('Farhan ko 250 udhaar');
  assert.equal(next.action, 'ask');
  assert.equal(next.pending.newAccount, true);
  assert.deepEqual(ledger.snapshot(), written);
  const no = say('nahi');
  assert.equal(no.action, 'cancelled');
  assert.equal(no.pending, null);
  assert.deepEqual(ledger.snapshot(), written);
});

test('a payment from an unknown name is not written down', () => {
  const { ledger, say } = conversation('Ramesh');
  assert.equal(say('Ramesh ko 200 udhaar').action, 'credit');
  const before = ledger.snapshot();
  const result = say('Farhan ne 100 diye');
  assert.equal(result.action, 'not_found');
  assert.deepEqual(ledger.snapshot(), before);
  assert.equal(ledger.summary().entryCount, 1);
  assert.equal(ledger.summary().customerCount, 1);
});

test('stray words stuck to a name do not open a second account', () => {
  const { ledger, say } = conversation('Ramesh');
  say('Ramesh ko 300 udhaar');
  // What speech-to-text really produced for "Ramesh gave..." and friends.
  assert.equal(say('Ramesh made 200 rupees credit.', 'en').action, 'credit');
  assert.equal(say('Ramesh maade 50 rupees udhaar', 'en').action, 'credit');
  assert.equal(say('रमेश गेव ₹100', 'hi').action, 'payment');
  assert.equal(say('Ramesh made a payment of 50 rupees.', 'en').action, 'payment');
  assert.equal(ledger.summary().customerCount, 1);
  assert.equal(ledger.balanceOf('Ramesh'), 400);
});

test('a short form finds the one longer account it belongs to', () => {
  const { ledger, say } = conversation('Ramesh Das');
  say('Ramesh Das ko 300 udhaar');
  say('Ramesh ko 100 udhaar');
  assert.equal(ledger.summary().customerCount, 1);
  assert.equal(ledger.balanceOf('Ramesh Das'), 400);
});

test('a near-miss name is confirmed with yes or no, never guessed', () => {
  // yes -> the existing account
  let { ledger, say } = conversation('Ramesh');
  say('Ramesh ko 300 udhaar');
  const asked = say('Remesh ko 200 udhaar');
  assert.equal(asked.action, 'ask');
  assert.equal(asked.pending.ask, 'confirm');
  assert.match(asked.reply, /Ramesh/);
  assert.equal(ledger.summary().entryCount, 1, 'nothing is written while asking');
  assert.equal(say('haan').action, 'credit');
  assert.equal(ledger.summary().customerCount, 1);
  assert.equal(ledger.balanceOf('Ramesh'), 500);

  // no -> confirm the new account before writing the credit
  ({ ledger, say } = conversation('Kiran'));
  say('Kiran ko 300 udhaar');
  const before = ledger.snapshot();
  assert.equal(say('Karan took 200 rupees on credit', 'en').action, 'ask');
  const confirmNew = say('no', 'en');
  assert.equal(confirmNew.action, 'ask');
  assert.equal(confirmNew.pending.newAccount, true);
  assert.equal(confirmNew.pending.name, 'Karan');
  assert.deepEqual(ledger.snapshot(), before);
  assert.equal(say('yes', 'en').action, 'credit');
  assert.equal(ledger.summary().customerCount, 2);
  assert.equal(ledger.balanceOf('Karan'), 200);
  assert.equal(ledger.balanceOf('Kiran'), 300);

  // a payment or a balance question for a near miss asks too
  ({ ledger, say } = conversation('Suresh'));
  say('Suresh ko 200 udhaar');
  assert.equal(say('How much does Sumesh owe', 'en').action, 'ask');
  assert.match(say('yes', 'en').reply, /Suresh owes 200/);
  assert.equal(say('Sumesh paid 50 rupees', 'en').action, 'ask');
  assert.equal(say('no', 'en').action, 'not_found');
  assert.equal(ledger.balanceOf('Suresh'), 200);

  // an unclear answer repeats the question instead of guessing
  assert.equal(say('Sumesh paid 50 rupees', 'en').action, 'ask');
  const again = say('hmm', 'en');
  assert.equal(again.action, 'ask');
  assert.equal(again.pending.ask, 'confirm');
});

test('"naya khata" opens a separate account even when a similar one exists', () => {
  const { ledger, say } = conversation('Ramesh');
  say('Ramesh ko 300 udhaar');
  assert.equal(say('naya khata Ramesh Kumar ko 200 udhaar').action, 'credit');
  assert.equal(ledger.summary().customerCount, 2);
  assert.equal(ledger.balanceOf('Ramesh Kumar'), 200);
  assert.equal(ledger.balanceOf('Ramesh'), 300);
});

test('everyday Hindi and Hinglish that used to fall through', () => {
  const settle = ['रमेश ने फुल पेमेंट कर दिया।', 'रमेश का पूरा हिसाब हो गया।', 'रमेश गेव फुल मनी इन एडवांस।', 'Ramesh ne pura paisa advance de diya.'];
  for (const text of settle) {
    const { ledger, say } = conversation('Ramesh');
    say('Ramesh ko 450 udhaar');
    // Clearing a whole balance with no amount said is read back first.
    assert.equal(say(text).action, 'ask', text);
    assert.equal(ledger.balanceOf('Ramesh'), 450, text);
    assert.equal(say('haan').action, 'payment', text);
    assert.equal(ledger.balanceOf('Ramesh'), 0, text);
  }
  const { ledger, say } = conversation('Ramesh', 'Sunita');
  say('Ramesh ko 450 udhaar');
  say('Sunita ko 120 udhaar');
  assert.equal(say('सबका मिलाकर कितना उधार है?').action, 'total');
  assert.equal(say('Ramesh ne mujhko 200 rupees de raha hai.', 'en').action, 'payment');
  assert.equal(say('रमेश से ₹50 आ गए।').action, 'payment');
  assert.equal(say('Ramesh ko 500 ka loan diya').action, 'credit');
  assert.equal(ledger.balanceOf('Ramesh'), 700);
  assert.equal(ledger.summary().customerCount, 2);
});

test('a wide sample of shop Hindi lands on the right kind of entry', () => {
  const expectations = {
    credit: [
      'रमेश ₹200 का सामान उधार ले गया।', 'रमेश के नाम ₹200 लिख लो।', 'रमेश ने ₹200 का राशन लिया, पैसे बाद में देगा।',
      'आज रमेश ने ₹300 का सामान लिया उधार पर।', 'रमेश के खाते में ₹200 और जोड़ दो।', 'रमेश का उधार ₹200 बढ़ा दो।',
      'Ramesh ko 200 ka saaman diya hai', 'Ramesh ke khate mein 200 chadha do',
    ],
    payment: [
      'रमेश ने ₹100 जमा करा दिए।', 'रमेश ने ₹100 का भुगतान किया।', 'रमेश ने ₹100 UPI कर दिए।', 'रमेश ने ₹100 ऑनलाइन भेज दिए।',
      'रमेश के ₹100 आ गए।', 'रमेश 100 रुपये देकर गया।', 'Ramesh sent 100 rupees', 'Ramesh ne 100 rupaye wapas kar diye hain',
    ],
    settled: [
      'रमेश ने बाकी पैसे दे दिए।', 'रमेश ने बाकी सब चुका दिया।', 'Ramesh paid the balance', 'रमेश का खाता क्लियर हो गया।',
    ],
    question: [
      'रमेश से कितना लेना है?', 'कितने लोगों का उधार बाकी है?', 'कुल मिलाकर कितने पैसे आने हैं?', 'रमेश ने कितना दिया है?',
    ],
    undone: ['कैंसल करो।', 'यह रद्द कर दो।', 'पिछला वाला हटा दो।'],
  };
  for (const [kind, sentences] of Object.entries(expectations)) {
    for (const text of sentences) {
      const { ledger, say } = conversation('Ramesh', 'Sunita');
      say('Ramesh ko 450 udhaar');
      say('Sunita ko 120 udhaar');
      const result = say(text);
      const label = `${kind}: ${text} -> ${result.action}`;
      if (kind === 'question') {
        assert.ok(['balance', 'total'].includes(result.action), label);
        assert.equal(ledger.summary().entryCount, 2, label);
      } else if (kind === 'settled') {
        assert.equal(result.action, 'ask', label); // read back first
        assert.equal(say('haan').action, 'payment', label);
        assert.equal(ledger.balanceOf('Ramesh'), 0, label);
      } else {
        assert.equal(result.action, kind, label);
      }
      assert.equal(ledger.summary().customerCount <= 2, true, `${label}: no stray account`);
    }
  }
});

test('undo removes the last entry and an account left empty', () => {
  const { ledger, say } = conversation('Ramesh');
  say('Ramesh ko 200 udhaar');
  assert.equal(say('Biju ko 80 udhaar').pending.newAccount, true);
  assert.equal(say('haan').action, 'credit');
  assert.equal(ledger.balanceOf('Biju'), 80);
  assert.equal(say('पिछली एंट्री हटाओ').action, 'undone');
  assert.equal(ledger.summary().customerCount, 1);
  assert.equal(ledger.balanceOf('Ramesh'), 200);
  say('undo', 'en');
  assert.equal(say('undo', 'en').action, 'nothing_to_undo');
});

test('totals, settled accounts and advances are reported', () => {
  const { ledger, say } = conversation('Ramesh', 'Sunita');
  say('Ramesh ko 500 udhaar');
  say('Sunita ko 120 udhaar');
  assert.match(say('kul kitna baaki hai').reply, /620/);
  assert.match(say('Sunita paid 120', 'en').reply, /settled/);
  assert.match(say('Sunita paid 30', 'en').reply, /advance/);
  assert.equal(ledger.summary().totalOutstanding, 500);
});

test('a better speech alternative wins over a garbled first guess', () => {
  const { ledger, say } = conversation('Ramesh');
  const result = say('ramesh code to hundred', 'en', ['Ramesh ko 200 rupaye udhaar']);
  assert.equal(result.action, 'credit');
  assert.equal(ledger.balanceOf('Ramesh'), 200);
});

test('noise and oversized amounts change nothing', () => {
  const { ledger, say } = conversation('Ramesh');
  // Not understood: asked again twice, then the example sentence.
  assert.equal(say('blah blah', 'en').action, 'ask');
  assert.equal(say('blah', 'en').action, 'ask');
  assert.equal(say('', 'en').action, 'unknown');
  assert.equal(say('Ramesh ko 99999999 udhaar').action, 'ask');
  assert.equal(ledger.summary().entryCount, 0);
});

test('replies come back in the language that was spoken', () => {
  const { say } = conversation('Ramesh');
  assert.match(say('Ramesh took 200 rupees on credit', 'en').reply, /credit for Ramesh/);
  assert.match(say('रमेश को 200 रुपये उधार', 'hi').reply, /उधार लिख दिया/);
});

test('an English reply spells a Hindi-script name so an English voice can read it', () => {
  const { say } = conversation('इमरान');
  say('इमरान को 1200 रुपये उधार', 'hi');
  const reply = say('How much does Imran owe', 'en').reply;
  assert.equal(reply, 'Imran owes 1200 rupees.');
});

test('"paid everything" settles whatever is due without an amount', () => {
  const { ledger, say } = conversation('Sunita');
  say('Sunita ko 120 udhaar');
  say('Sunita ko 80 udhaar');
  assert.equal(say('Sunita ne poora paisa de diya').action, 'ask'); // read back first
  const paid = say('haan');
  assert.equal(paid.action, 'payment');
  assert.equal(paid.entry.amount, 200);
  assert.equal(ledger.balanceOf('Sunita'), 0);
  // Saying it again writes nothing: there is nothing left to pay.
  assert.equal(say('Sunita cleared her account', 'en').action, 'balance');
  assert.equal(ledger.summary().entryCount, 3);
});

test('"Ramesh paid in full" clears the whole account, in many phrasings', () => {
  const phrasings = [
    ['Oh, Ramesh paid in full', 'en'], ['Ramesh paid all', 'en'], ['Ramesh paid off his credit', 'en'],
    ['Ramesh paid up', 'en'], ['Ramesh has no dues now', 'en'], ['Ramesh cleared everything', 'en'],
    ['रमेश ने पूरा पैसा दे दिया।', 'hi'], ['रमेश ने सब दे दिया', 'hi'], ['रमेश का हिसाब बराबर हो गया', 'hi'],
    ['रमेश का उधार खत्म', 'hi'], ['Ramesh ne sab chuka diya', 'hi'], ['Ramesh ka hisaab clear kar do', 'hi'],
  ];
  for (const [text, lang] of phrasings) {
    const { ledger, say } = conversation('Ramesh', 'Sunita');
    say('Ramesh ko 300 udhaar');
    say('Ramesh ko 150 udhaar');
    say('Sunita ko 120 udhaar');
    assert.equal(say(text, lang).action, 'ask', text); // read back first
    const result = say(lang === 'en' ? 'yes' : 'haan', lang);
    assert.equal(result.action, 'payment', text);
    assert.equal(result.entry.amount, 450, text);
    assert.equal(ledger.balanceOf('Ramesh'), 0, text);
    assert.equal(ledger.balanceOf('Sunita'), 120, `${text}: other accounts are untouched`);
  }
});

test('a question about the book never changes the book', () => {
  const questions = [
    ['Has Ramesh paid in full?', 'en'], ['Is Ramesh account settled?', 'en'], ['Did Ramesh pay 100 rupees?', 'en'],
    ['Did you undo the last entry?', 'en'], ['Ramesh ka hisaab clear hai', 'hi'],
    ['क्या रमेश ने पूरा पैसा दे दिया?', 'hi'], ['रमेश ने 100 रुपये दिए?', 'hi'], ['Ramesh has to pay in full', 'en'],
    ['Ramesh poora paisa dega', 'hi'],
  ];
  for (const [text, lang] of questions) {
    const { ledger, say } = conversation('Ramesh');
    say('Ramesh ko 450 udhaar');
    const result = say(text, lang);
    assert.ok(['balance', 'total'].includes(result.action), `${text} -> ${result.action}`);
    assert.equal(ledger.summary().entryCount, 1, text);
    assert.equal(ledger.balanceOf('Ramesh'), 450, text);
  }
  // A polite request is still a request, even with a question mark.
  const { ledger, say } = conversation('Ramesh');
  say('Ramesh ko 450 udhaar');
  assert.equal(say('Can you add 200 rupees to Ramesh account?', 'en').action, 'credit');
  assert.equal(say('Could you undo the last entry?', 'en').action, 'undone');
  assert.equal(ledger.balanceOf('Ramesh'), 450);
});

test('something that did not happen is never written down', () => {
  const { ledger, say } = conversation('Ramesh');
  say('Ramesh ko 200 udhaar');
  assert.equal(say('Ramesh ne 100 rupaye nahi diye').action, 'negated');
  assert.equal(say('Ramesh did not pay 100 rupees', 'en').action, 'negated');
  assert.equal(ledger.balanceOf('Ramesh'), 200);
});

test('an existing obligation reads the balance without adding to it', () => {
  const { ledger, say } = conversation('Ramesh');
  say('Ramesh ko 250 udhaar');
  const english = say('Ramesh has to give me uh 100 rupees', 'en');
  assert.equal(english.action, 'balance');
  assert.equal(english.reply, 'Ramesh owes 250 rupees.');
  const hindi = say('रमेश को मुझे 100 रुपये देने हैं', 'hi');
  assert.equal(hindi.action, 'balance');
  assert.equal(ledger.balanceOf('Ramesh'), 250);
  // Who owes whom is unclear here, so the app asks instead of guessing.
  assert.equal(say('I have to give Ramesh 100 rupees', 'en').action, 'ask');
  assert.equal(ledger.balanceOf('Ramesh'), 250);
});

test('"who owes the most" answers with the total and the largest account', () => {
  const { say } = conversation('Ramesh', 'Sunita');
  say('Ramesh ko 500 udhaar');
  say('Sunita ko 120 udhaar');
  assert.match(say('Who owes the most', 'en').reply, /Ramesh, 500/);
  assert.match(say('सबसे ज्यादा उधार किसका है').reply, /Ramesh/);
});

test('the ledger survives a restart and a first run seeds demo data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munshi-'));
  const file = path.join(dir, 'ledger.json');
  const first = new Ledger({ file, seedDemo: true });
  assert.equal(first.snapshot().demo, true);
  assert.equal(first.balanceOf('Ramesh'), 450);
  first.addEntry({ name: 'Ramesh', type: 'credit', amount: 50 });

  const second = new Ledger({ file, seedDemo: true });
  assert.equal(second.balanceOf('Ramesh'), 500);
  second.reset();
  assert.equal(new Ledger({ file, seedDemo: true }).summary().entryCount, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('HTTP API: main screen, utterance, undo, reset guard, path traversal', async () => {
  const server = http.createServer(createApp(new Ledger()));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) => fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Munshi/);

    const ask = await (await post('/api/utterance', { text: 'Ramesh ko 200 udhaar', lang: 'hi' })).json();
    assert.equal(ask.action, 'ask');
    assert.equal(ask.pending.newAccount, true);
    assert.equal(ask.ledger.summary.entryCount, 0);
    const said = await (await post('/api/utterance', { text: 'haan', lang: 'hi', pending: ask.pending })).json();
    assert.equal(said.action, 'credit');
    assert.equal(said.ledger.summary.totalOutstanding, 200);

    const undone = await (await post('/api/undo', { lang: 'en' })).json();
    assert.equal(undone.action, 'undone');

    assert.equal((await post('/api/reset', {})).status, 400);
    assert.equal((await fetch(base + '/..%2fpackage.json')).status, 403);
    assert.equal((await fetch(base + '/api/nope')).status, 404);
    assert.equal((await fetch(base + '/healthz')).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('browser storage mode: the visitor carries the ledger, the server keeps nothing', async () => {
  const server = http.createServer(createApp({ stateless: true, seedDemo: true }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (url, body) => (await fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  try {
    // First visit: no saved state, so sample data is handed out.
    const first = await post('/api/ledger', { state: null });
    assert.equal(first.storage, 'browser');
    assert.equal(first.demo, true);
    assert.equal(first.summary.totalOutstanding, 570);

    // The state travels with each request and comes back updated.
    const said = await post('/api/utterance', { text: 'Ramesh ko 200 udhaar', lang: 'hi', state: first.state });
    assert.equal(said.action, 'credit');
    assert.equal(said.ledger.summary.totalOutstanding, 770);

    // A second visitor is not affected by the first one.
    const other = await post('/api/ledger', { state: null });
    assert.equal(other.summary.totalOutstanding, 570);

    const undone = await post('/api/undo', { lang: 'en', state: said.state });
    assert.equal(undone.ledger.summary.totalOutstanding, 570);

    // After "start fresh" the book stays empty instead of being re-seeded.
    const reset = await post('/api/reset', { confirm: true, state: undone.state });
    assert.equal(reset.ledger.summary.entryCount, 0);
    assert.equal((await post('/api/ledger', { state: reset.state })).summary.entryCount, 0);

    // Tampered or broken state never crashes the server.
    const broken = await post('/api/utterance', {
      text: 'kul kitna baaki hai', lang: 'hi',
      state: { customers: [{ key: 'x', name: 'X' }, null, 7], entries: [{ id: 1, key: 'x', type: 'credit', paise: -5 }, 'junk'] },
    });
    assert.equal(broken.action, 'total');
    assert.equal(broken.ledger.summary.entryCount, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a host that pre-parses the request body (Vercel) is handled', async () => {
  const app = require('../src/serverless');
  const call = (url, body) => new Promise((resolve) => {
    const req = { url, method: 'POST', body, on() {} };
    const res = { writeHead(status) { this.status = status; }, end(payload) { resolve({ status: this.status, json: JSON.parse(payload) }); } };
    app(req, res);
  });
  const first = await call('/api/ledger', {});
  assert.equal(first.status, 200);
  assert.equal(first.json.storage, 'browser');
  const ask = await call('/api/utterance', { text: 'Biju took 50 rupees on credit', lang: 'en', state: first.json.state });
  assert.equal(ask.json.action, 'ask');
  assert.equal(ask.json.pending.newAccount, true);
  assert.deepEqual(ask.json.state, first.json.state);
  const said = await call('/api/utterance', { text: 'yes', lang: 'en', pending: ask.json.pending, state: ask.json.state });
  assert.equal(said.json.action, 'credit');
  assert.equal(said.json.entry.name, 'Biju');
  assert.equal(said.json.entry.amount, 50);
  const asString = await call('/api/utterance', JSON.stringify({ text: 'undo', lang: 'en', state: said.json.state }));
  assert.equal(asString.json.action, 'undone');
});

// ---------- server-side speech (Sarvam), tested against a local stand-in ----------

function fakeSarvam(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      const field = (name) => (body.match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`)) || [])[1];
      const request = {
        key: req.headers['api-subscription-key'],
        contentType: req.headers['content-type'],
        model: field('model'), mode: field('mode'), language: field('language_code'), keyterms: field('keyterms'),
        hasFile: /name="file"; filename="speech\.webm"/.test(body),
      };
      seen.push(request);
      const { status, json } = handler(request);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}/speech-to-text` })));
}

test('without a speech key the app says so and changes nothing', async () => {
  delete process.env.SARVAM_API_KEY;
  const server = http.createServer(createApp({ stateless: true, seedDemo: true }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await (await post('/api/ledger', {})).json()).speech.server, false);
    const voice = await post('/api/voice', { audio: 'AAAA', lang: 'hi' });
    assert.equal(voice.status, 503);
    assert.equal((await voice.json()).reason, 'key_not_set');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('with a speech key, recorded audio is transcribed and written to the ledger', async () => {
  const sarvam = await fakeSarvam(() => ({ status: 200, json: { request_id: 'r1', transcript: 'रमेश को 200 रुपये उधार', language_code: 'hi-IN' } }));
  process.env.SARVAM_API_KEY = 'test-key';
  process.env.SARVAM_API_URL = sarvam.url;
  const server = http.createServer(createApp({ stateless: true, seedDemo: true }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (url, body) => (await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  try {
    const first = await post('/api/ledger', {});
    assert.equal(first.speech.server, true);

    const audio = Buffer.from('not really audio, the stand-in does not care').toString('base64');
    const result = await post('/api/voice', { audio, mime: 'audio/webm;codecs=opus', lang: 'hi', state: first.state });
    assert.equal(result.action, 'credit');
    assert.equal(result.heard, 'रमेश को 200 रुपये उधार');
    assert.equal(result.ledger.summary.totalOutstanding, 770);

    // What Sarvam was sent: the key header, the file, Hindi, and the customer names as key terms.
    const sent = sarvam.seen[0];
    assert.equal(sent.key, 'test-key');
    assert.match(sent.contentType, /^multipart\/form-data/);
    assert.equal(sent.hasFile, true);
    assert.equal(sent.model, 'saaras:v4');
    assert.equal(sent.mode, 'transcribe');
    assert.equal(sent.language, 'unknown'); // Sarvam detects the language spoken
    assert.deepEqual(JSON.parse(sent.keyterms).sort(), ['Imran', 'Ramesh', 'Sunita']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => sarvam.server.close(resolve));
    delete process.env.SARVAM_API_KEY;
    delete process.env.SARVAM_API_URL;
  }
});

test('silence and speech-service errors are reported, never written', async () => {
  let mode = 'silence';
  const sarvam = await fakeSarvam(() => {
    if (mode === 'silence') return { status: 200, json: { request_id: 'r2', transcript: '', language_code: null } };
    if (mode === 'badkey') return { status: 403, json: { error: { message: 'Invalid API key', code: 'invalid_api_key_error' } } };
    return { status: 402, json: { error: { message: 'Out of credits', code: 'insufficient_quota_error' } } };
  });
  process.env.SARVAM_API_KEY = 'test-key';
  process.env.SARVAM_API_URL = sarvam.url;
  const ledger = new Ledger();
  const server = http.createServer(createApp(ledger));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) => fetch(base + '/api/voice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const audio = Buffer.from('x').toString('base64');
  try {
    assert.equal((await (await post({ audio, lang: 'en' })).json()).action, 'no_speech');
    mode = 'badkey';
    const rejected = await post({ audio, lang: 'en' });
    assert.equal(rejected.status, 502);
    assert.equal((await rejected.json()).reason, 'invalid_key');
    mode = 'credit';
    assert.equal((await (await post({ audio, lang: 'en' })).json()).reason, 'no_credit');
    assert.equal((await (await post({ audio: '', lang: 'en' })).json()).reason, 'bad_audio');
    assert.equal(ledger.summary().entryCount, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => sarvam.server.close(resolve));
    delete process.env.SARVAM_API_KEY;
    delete process.env.SARVAM_API_URL;
  }
});

test('listening early writes nothing when the server keeps the ledger', async () => {
  const sarvam = await fakeSarvam(() => ({ status: 200, json: { request_id: 'r3', transcript: 'Kiran took 300 rupees on credit', language_code: 'en-IN' } }));
  process.env.SARVAM_API_KEY = 'test-key';
  process.env.SARVAM_API_URL = sarvam.url;
  const ledger = new Ledger();
  const server = http.createServer(createApp(ledger));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (url, body) => (await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const audio = Buffer.from('x').toString('base64');
  try {
    // Waking the function up does not touch the speech service or the ledger.
    assert.deepEqual(await post('/api/voice', { warm: true }), { ok: true, warm: true, region: null });
    assert.equal(sarvam.seen.length, 0);

    // The page sends the sentence at the first pause, before it knows the speaker has finished.
    const early = await post('/api/voice', { audio, lang: 'en', dryRun: true });
    assert.equal(early.dryRun, true);
    assert.equal(early.heard, 'Kiran took 300 rupees on credit');
    assert.equal(typeof early.timing.sttMs, 'number');
    assert.equal(ledger.summary().entryCount, 0);

    // Once the sentence is over, the server still needs consent to open Kiran's account.
    const ask = await post('/api/utterance', { text: early.heard, lang: 'en' });
    assert.equal(ask.action, 'ask');
    assert.match(ask.reply, /open a new account for Kiran/i);
    assert.equal(ask.pending.newAccount, true);
    assert.equal(ledger.summary().entryCount, 0);
    const written = await post('/api/utterance', { text: 'yes', lang: 'en', pending: ask.pending });
    assert.equal(written.action, 'credit');
    assert.equal(ledger.summary().entryCount, 1);
    assert.equal(ledger.balanceOf('Kiran'), 300);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => sarvam.server.close(resolve));
    delete process.env.SARVAM_API_KEY;
    delete process.env.SARVAM_API_URL;
  }
});

test('with browser storage an early answer is complete and still writes nothing on the server', async () => {
  const sarvam = await fakeSarvam(() => ({ status: 200, json: { request_id: 'r4', transcript: 'Kiran took 300 rupees on credit', language_code: 'en-IN' } }));
  process.env.SARVAM_API_KEY = 'test-key';
  process.env.SARVAM_API_URL = sarvam.url;
  const server = http.createServer(createApp({ stateless: true, seedDemo: true }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (url, body) => (await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const audio = Buffer.from('x').toString('base64');
  try {
    const first = await post('/api/ledger', {});
    const early = await post('/api/voice', { audio, lang: 'en', dryRun: true, state: first.state });
    // The whole answer comes back at once: the page keeps it only if the sentence ended there.
    assert.equal(early.action, 'ask');
    assert.match(early.reply, /open a new account for Kiran/i);
    assert.equal(early.pending.newAccount, true);
    assert.equal(early.dryRun, undefined);
    assert.equal(early.ledger.summary.totalOutstanding, 570);
    assert.deepEqual(early.state, first.state);
    const written = await post('/api/utterance', { text: 'yes', lang: 'en', pending: early.pending, state: early.state });
    assert.equal(written.action, 'credit');
    assert.equal(written.entry.name, 'Kiran');
    assert.equal(written.entry.amount, 300);
    assert.equal(written.ledger.summary.entryCount, first.summary.entryCount + 1);
    assert.equal(written.ledger.summary.totalOutstanding, 870);
    // Thrown away by the page, it leaves no trace: the same state gives the same starting ledger.
    const again = await post('/api/ledger', { state: first.state });
    assert.equal(again.summary.totalOutstanding, 570);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => sarvam.server.close(resolve));
    delete process.env.SARVAM_API_KEY;
    delete process.env.SARVAM_API_URL;
  }
});

test('an answer that is only a customer name is heard again without the name hints', async () => {
  // Given silence plus a list of names, the real service answers with one of the names.
  let script = { hinted: 'Ramesh.', plain: '' };
  const sarvam = await fakeSarvam((request) => ({
    status: 200,
    json: { request_id: 'r5', transcript: request.keyterms ? script.hinted : script.plain, language_code: 'en-IN' },
  }));
  process.env.SARVAM_API_KEY = 'test-key';
  process.env.SARVAM_API_URL = sarvam.url;
  const server = http.createServer(createApp({ stateless: true, seedDemo: true }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (url, body) => (await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const audio = Buffer.from('x').toString('base64');
  try {
    const first = await post('/api/ledger', {});
    const say = (lang) => post('/api/voice', { audio, lang, state: first.state });

    // Silence: "Ramesh." with the hints, nothing without them. Nothing was said.
    assert.equal((await say('en')).action, 'no_speech');
    assert.equal(sarvam.seen.length, 2);
    assert.ok(sarvam.seen[0].keyterms && !sarvam.seen[1].keyterms);

    // The same in Hindi, where the service makes up a near-name and then a "yes".
    script = { hinted: 'रमेस।', plain: 'हाँ।' };
    assert.equal((await say('hi')).action, 'no_speech');

    // Someone really said just "Ramesh": heard both times, so it is answered.
    script = { hinted: 'Ramesh.', plain: 'Ramesh' };
    const asked = await say('en');
    assert.equal(asked.action, 'balance');
    assert.equal(asked.reply, 'Ramesh owes 450 rupees.');

    // A different customer the second time is not agreement.
    script = { hinted: 'Ramesh.', plain: 'Sunita.' };
    assert.equal((await say('en')).action, 'no_speech');

    // A whole sentence is not checked twice.
    sarvam.seen.length = 0;
    script = { hinted: 'Ramesh paid 100 rupees', plain: 'never asked' };
    assert.equal((await say('en')).action, 'payment');
    assert.equal(sarvam.seen.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => sarvam.server.close(resolve));
    delete process.env.SARVAM_API_KEY;
    delete process.env.SARVAM_API_URL;
  }
});

test('a question that names nobody is asked back, not answered with a guess', () => {
  const ledger = Ledger.fromData(null, { seedDemo: true });
  const entriesBefore = ledger.summary().entryCount;
  // A sentence cut short after "How much does" used to get the shop's total, which names the biggest debtor.
  for (const text of ['How much does', 'How much?', 'What is', 'What is the']) {
    const cut = handleUtterance({ text, lang: 'en' }, ledger);
    assert.equal(cut.action, 'ask', text);
    assert.equal(cut.reply, 'Whose account do you want to see?');
    assert.deepEqual(cut.pending, { ask: 'name', intent: 'BALANCE' });
  }
  const asked = handleUtterance({ text: 'How much does', lang: 'en' }, ledger);
  assert.equal(handleUtterance({ text: 'Sunita', lang: 'en', pending: asked.pending }, ledger).reply, 'Sunita owes 120 rupees.');
  assert.equal(handleUtterance({ text: 'the total', lang: 'en', pending: asked.pending }, ledger).action, 'total');
  assert.equal(handleUtterance({ text: 'कितना', lang: 'hi' }, ledger).reply, 'किसका हिसाब देखना है?');
  // Questions about everyone are still answered.
  for (const [text, lang] of [['What is the total?', 'en'], ['How much is outstanding?', 'en'], ['कितना बाकी है', 'hi'], ['sabka kitna hua', 'hi']]) {
    assert.equal(handleUtterance({ text, lang }, ledger).action, 'total', text);
  }
  assert.equal(ledger.summary().entryCount, entriesBefore);
});

test('a new name heard in Hindi or Malayalam letters is written in English letters, and found again', () => {
  const { bookName, nameKey } = require('../src/translit');
  for (const [said, shown] of [['कविता', 'Kavita'], ['फैज़ान', 'Faizan'], ['ज़ाकिर', 'Zakir'], ['ഫാത്തിമ', 'Fathima'], ['Ramesh', 'Ramesh']]) {
    assert.equal(bookName(said), shown);
    assert.equal(nameKey(shown), nameKey(said), said);
  }
  const ledger = new Ledger();
  ledger.addEntry({ name: 'कविता', type: 'credit', amount: 100 });
  ledger.addEntry({ name: 'Kavita', type: 'payment', amount: 40 });
  assert.equal(ledger.balanceOf('कविता'), 60);
  assert.deepEqual(ledger.snapshot().customers.map((c) => c.name), ['Kavita']);
});

test('an entry goes to the account that was found, even if two accounts show the same name', () => {
  const ledger = new Ledger();
  ledger.addEntry({ name: 'Chad', type: 'credit', amount: 100 });
  ledger.addEntry({ name: 'चाँद', type: 'credit', amount: 50 });
  const data = ledger.toData();
  const chand = Ledger.keyFor('चाँद');
  data.customers = data.customers.map((c) => (c.key === chand ? { ...c, name: 'Chad' } : c)); // an old version's spelling
  const book = Ledger.fromData(data); // the look-alike gets a name that finds only it
  assert.deepEqual(book.toData().customers.map((c) => c.name).sort(), ['Chad', 'Chad B']);
  assert.notEqual(handleUtterance({ text: 'चाँद ने 20 रुपये दिए', lang: 'hi' }, book).action, 'payment'); // asks first
  assert.equal(book.balancePaise(Ledger.keyFor('Chad')), 10000);
  assert.equal(book.balancePaise(Ledger.keyFor('Chad B')), 5000);
  handleUtterance({ text: 'Chad B ne 20 diye', lang: 'hi' }, book);
  assert.equal(book.balancePaise(Ledger.keyFor('Chad B')), 3000);
  assert.equal(book.balancePaise(Ledger.keyFor('Chad')), 10000);
});
