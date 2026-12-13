import { randomInt } from 'node:crypto';
import { Ledger } from '../../src/store.js';
import demo from '../../public/demo-sentences.json' with { type: 'json' };
import offscript from '../offscript-sentences.json' with { type: 'json' };
import heldout from '../offscript-heldout.json' with { type: 'json' };
import { run } from './chrome.mjs';
import { readBook, report, score, stats } from './report.mjs';

const credit = (name, amount) => ({ name, amount, type: 'credit' });
const payment = (name, amount) => ({ name, amount, type: 'payment' });
const old = new Date(Date.now() - 86400000).toISOString();
const shop = new Ledger({ seedDemo: true });
shop.addEntry({ ...credit('Suresh', 300), at: old }); // demo includes Suresh payments
const demoWrites = demo.sentences.filter(s => ['CREDIT', 'PAYMENT'].includes(s.expect.intent))
  .map(({ say, tag, expect }) => ({
    text: say, lang: tag === 'English' ? 'en' : 'hi',
    expected: [{ name: expect.name, type: expect.intent.toLowerCase(),
      amount: expect.full ? shop.balanceOf(expect.name) : expect.amount }],
  }));

// Match offscript.test.js's opening balances, including full settlements.
const book = new Ledger();
for (const [name, amount] of Object.entries({
  Ramesh: 300, Suresh: 250, Imran: 200, 'Anil Kumar': 150, 'Anil Sharma': 100,
})) {
  for (const entry of [credit(name, amount), credit(name, 100), payment(name, 50)]) {
    book.addEntry({ ...entry, at: old });
  }
}
function sample(items) {
  const writes = items.filter(s => s.expect.kind === 'write');
  // Evenly spaced across the Hindi, Hinglish and English groups.
  return Array.from({ length: 15 }, (_, i) => {
    const { text, lang, expect } = writes[Math.round(i * (writes.length - 1) / 14)];
    return { text, lang, expected: [expect], opening: book.toData() };
  });
}
const late = [
  ['Ramesh ko 200 udhaar nahi diya'],
  ['Suresh ko 500 udhaar nahi nahi 300', credit('Suresh', 300)],
  ['Ramesh ko 200 udhaar aur Suresh ko 100', credit('Ramesh', 200), credit('Suresh', 100)],
  ['Imran ko 300 udhaar kal dega'],
  ['Sunita ne 100 diye nahi diye'],
  ['Ramesh ko 200 udhaar nahi nahi 250', credit('Ramesh', 250)],
  ['Suresh ne 300 jama nahi kiye'],
  ['Imran ne 200 diye nahi nahi 150', payment('Imran', 150)],
  ['Ramesh ko 200 udhaar 50 jama', credit('Ramesh', 200), payment('Ramesh', 50)],
  ['Mohan ko 150 udhaar likh do', credit('Mohan', 150)],
].map(([text, ...expected]) => ({ text, expected, optional: expected.length > 1 }));
const cases = [...demoWrites, ...sample(offscript), ...sample(heldout), ...late];

// The independent word source runs to completion even if the app aborts
// recognition mid-sentence. No further results reach an aborted recogniser.
function installFake() {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const now = () => Math.round(performance.now());
  let turns;
  window.SpeechRecognition = window.webkitSpeechRecognition = class {
    start() {
      this.onstart();
      let turn;
      if (!turns[0].started) turn = turns[0];
      else if (turns.length === 1 && /नया खाता खोल|open a new account/i.test(document.querySelector('#replyText').textContent)) {
        turn = { parts: [[180, 'haan']], finalDelay: window.answerDelay };
        turns.push(turn);
      } else {
        this.abort();
        return;
      }
      turn.started = true;
      turn.done = this.play(turn);
    }
    async play(turn) {
      this.onspeechstart?.();
      // Chrome can throttle timers in background targets. Report any drift
      // without subtracting it from the app's measured latency.
      turn.slip = 0;
      const delayFor = async ms => {
        const start = now();
        await sleep(ms);
        turn.slip = Math.max(turn.slip, now() - start - ms);
      };
      for (const [delay, text] of turn.parts) {
        await delayFor(delay);
        turn.sourceEnd = now();
        if (this.ended) continue;
        this.text = text;
        turn.emitted = now();
        this.emit(false);
      }
      if (!this.ended) {
        await delayFor(turn.finalDelay);
        if (!this.ended) this.stop();
      }
    }
    emit(isFinal) {
      const result = Object.assign([{ transcript: this.text, confidence: 1 }], { isFinal });
      this.onresult({ resultIndex: 0, results: [result] });
    }
    stop() {
      if (!this.ended && this.text) this.emit(true);
      this.abort();
    }
    abort() {
      if (this.ended) return;
      this.ended = true;
      this.onend();
    }
  };

  window.saySentence = async (plan, answerDelay) => {
    turns = [plan];
    window.answerDelay = answerDelay;
    const timings = () => JSON.parse(localStorage.getItem('munshi.timings') || '[]');
    document.querySelector('#micButton').click();
    if (!plan.started) throw new Error('Mic did not start the fake recogniser');
    await plan.done;
    const deadline = now() + 6000;
    while (!timings().length || (/नया खाता खोल|open a new account/i.test(document.querySelector('#replyText').textContent)
      && timings().length === 1)) {
      if (now() > deadline) throw new Error('No result for ' + JSON.stringify(plan.parts));
      await sleep(25);
    }
    await turns.at(-1).done;
    await sleep(3100); // include the full 3 s correction window
    const log = timings();
    const last = log.at(-1);
    return {
      heard: log.map(t => t.heard).join(' → '), action: log.map(t => t.action).join(' → '),
      revised: log.some(t => t.revised),
      hidden: document.hidden, slip: Math.max(...turns.map(t => t.slip)),
      app: last.heardToWrittenMs, written: last.stages.written,
      emitted: turns.at(-1).emitted, sourceEnd: turns.at(-1).sourceEnd,
      truncated: plan.sourceEnd > plan.emitted, confirmed: turns.length > 1,
    };
  };
}

async function speed(page, server) {
  // Replay a failing schedule with MUNSHI_SEED=<printed seed>.
  const seed = Number(process.env.MUNSHI_SEED ?? randomInt(2 ** 32));
  let state = seed;
  const random = n => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * n);
  };
  console.log(`Speed | ${page.version} | seed ${seed} | ${demoWrites.length} demo + 15 off-script + 15 held-out + ${late.length} late`);
  await page.inject(`(${installFake})()`);
  await page.load(server.url);
  const rows = [];
  for (const [index, item] of cases.entries()) {
    const opening = item.opening || shop.toData();
    await page.evaluate(`
      localStorage.setItem('munshi.ledger', ${JSON.stringify(JSON.stringify(opening))});
      localStorage.setItem('munshi.lang', '${item.lang || 'hi'}');
      localStorage.removeItem('munshi.timings');
    `);
    await page.load();
    const before = await readBook(page);
    const words = item.text.split(/\s+/);
    const parts = [];
    for (let i = 0; i < words.length;) {
      i += random(5) === 0 ? 2 : 1;
      parts.push([120 + random(201), words.slice(0, i).join(' ')]);
    }
    const plan = { parts, finalDelay: 300 + random(401) };
    const timing = await page.evaluate(`saySentence(${JSON.stringify(plan)}, ${300 + random(401)})`);
    const result = score(item, before, await readBook(page));
    const { written, emitted, sourceEnd } = timing;
    rows.push({ id: index + 1, text: item.text, ...timing, ...result,
      fake: written == null ? null : written - emitted,
      source: written == null ? null : written - sourceEnd });
    if (rows.length % 10 === 0) console.error(`Completed ${rows.length}/${cases.length}`);
  }
  console.log(`${rows.length} sentences, ${rows.filter(r => r.confirmed).length} new-account confirmations, ${rows.filter(r => r.truncated).length} cut short`);
  const app = stats('heardToWrittenMs', rows, 'app');
  console.log(`${rows.filter(r => r.hidden).length} ended hidden, max recogniser timer drift ${Math.max(...rows.map(r => r.slip))} ms`);
  const fake = stats('Written minus last emitted partial', rows, 'fake');
  stats('Written minus end of word source (including aborted tails)', rows, 'source');
  for (const row of rows.filter(r => r.app >= 200)) {
    console.log(`Slow #${row.id} (${row.app} ms, drift ${row.slip} ms): ${row.text} → heard "${row.heard}"`);
  }
  const revised = rows.filter(row => row.revised);
  console.log(`Revised by late words (${revised.length})`);
  for (const row of revised) {
    console.log(`#${row.id} ${row.text} → heard "${row.heard}" (${row.action}), final ${row.actual} [${row.status}]`);
  }
  report(rows);
  if (!(app < 200 && fake < 200)) process.exitCode = 1;
  console.log(process.exitCode ? 'FAIL' : 'PASS');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await run(speed);
