// Drive the real app one recogniser event at a time. Check storage before
// the final, as well as the eventual ledger and any transient writes.
import assert from 'node:assert/strict';
import { run } from './chrome.mjs';
import { score } from './report.mjs';
import { Ledger } from '../../src/store.js';

function install() {
  window.SpeechRecognition = class {
    start() { window.rec = this; this.onstart(); }
    emit(words, isFinal = false, alternatives = []) {
      if (this.ended) throw new Error('Ear stopped before the last word');
      const guesses = [words, ...alternatives].map(transcript => ({ transcript, confidence: 1 }));
      this.onresult({ results: [Object.assign(guesses, { isFinal })] });
    }
    abort() {
      if (this.ended) return;
      this.ended = true;
      this.onend();
    }
    stop() { this.abort(); }
  };

  window.trial = async ({ prompt, partial, tail, final, alternatives, fail }) => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    if (prompt) {
      typeInput.value = prompt;
      typeForm.requestSubmit();
      await sleep(0);
    }
    const read = () => JSON.parse(localStorage.getItem('munshi.ledger'));
    const before = read();
    let ticks = 0;
    MunshiCard.tick = () => ticks++;
    micButton.click();
    rec.emit(partial);
    await sleep(45);
    const early = read();
    if (tail) rec.emit(tail);
    await sleep(145);
    const provisional = read();
    const reply = replyText.textContent;
    if (fail) rec.onerror({ error: 'network' });
    else rec.emit(final ?? tail ?? partial, true, alternatives);
    rec.abort();
    return { before, early, provisional, reply, after: read(), ticks };
  };
}

async function partials(page, server) {
  const book = new Ledger({ seedDemo: true }).toData();
  await page.inject(`(${install})(); localStorage.setItem('munshi.ledger', ${JSON.stringify(JSON.stringify(book))});`);
  const credit = amount => [{ name: 'Mohan', type: 'credit', amount }];
  const paid = amount => [{ name: 'Ramesh', type: 'payment', amount }];
  const prompt = 'Mohan ko 123 udhaar';
  const cases = [
    ...['haan', 'haan ji', 'yes', 'हाँ जी'].map(partial => ({ prompt, partial, interim: credit(123) })),
    ...['nahi', 'no', 'नहीं'].map(partial => ({ prompt, partial, interim: [], cancelled: true })),
    { prompt, partial: 'haan', tail: 'haan nahi', interim: [] },
    { prompt, partial: 'haan', final: 'haan Suresh', interim: credit(123), expected: [] },
    { prompt, partial: 'haan', alternatives: ['no'], interim: credit(123), expected: [] },
    { prompt, partial: 'no', final: 'no 300', interim: [], expected: credit(300) },
    { partial: 'Ramesh paid 2', tail: 'Ramesh paid 2 thousand', interim: paid(2000) },
    { partial: 'Ramesh paid 2', final: 'Ramesh paid 2 thousand', interim: paid(2), expected: paid(2000) },
    { partial: 'Ramesh paid ₹99.50', interim: paid(99.5) },
    { partial: 'Ramesh paid 200', alternatives: ['Ramesh paid 2000'], interim: paid(200), expected: [] },
    { partial: 'Ramesh paid 2', final: '', interim: paid(2), expected: [] },
    { partial: 'Ramesh paid 2', fail: true, interim: paid(2), expected: [] },
  ];
  for (const item of cases) {
    await page.load(server.url + '/?speech=browser');
    const row = await page.evaluate(`trial(${JSON.stringify(item)})`);
    const label = JSON.stringify(item);
    assert.deepEqual(row.early, row.before, label);
    const check = (expected, after) => {
      const result = score({ expected }, row.before, after);
      assert.equal(result.status, 'OK', label + ' got ' + result.actual);
    };
    check(item.interim, row.provisional);
    if (item.cancelled) assert.match(row.reply, /सवाल छोड़|cancel/i);
    check(item.expected ?? item.interim, row.after);
    if (item.tail) assert.equal(row.ticks, item.interim.length, label);
  }
  console.log('PASS | ' + cases.length + ' partial, confirmation, revision and withdrawal checks');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await run(partials);
