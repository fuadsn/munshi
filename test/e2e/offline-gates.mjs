// No model needed here. Control final confidence and level independently,
// including the case where a complete partial is followed by no final text.
import assert from 'node:assert/strict';
import { run } from './chrome.mjs';
import { readBook, score } from './report.mjs';
import { Ledger } from '../../src/store.js';

function install() {
  window.replies = [];
  Object.defineProperty(window, 'speechSynthesis', { value: {
    getVoices: () => [], cancel() {}, speak: u => replies.push(u.text),
  } });
  window.ticks = 0;
  window.listen = text => {
    MunshiCard.tick = () => ticks++;
    MunshiOfflineEar.start = options => { window.ear = options; };
    if (!speakToggle.checked) speakToggle.click();
    micButton.click();
    ear.onPartial(text, { level: 0.12 });
  };
}

async function gates(page, server) {
  const book = new Ledger({ seedDemo: true }).toData();
  await page.inject(`(${install})(); localStorage.setItem('munshi.ledger', ${JSON.stringify(JSON.stringify(book))});`);
  const command = 'रमेश को दो सौ रुपये उधार';
  const money = [{ name: 'Ramesh', type: 'credit', amount: 200 }];
  const feedback = () => page.evaluate('({ ticks, replies })');
  for (const [final, confidence, writes] of [
    ['', 1, false], [command + ' नहीं दिया', 1, false], [command, .6, false], [command, 1, true],
  ]) {
    await page.load(server.url + '/?speech=offline');
    await page.evaluate(`listen('${command}'); new Promise(resolve => setTimeout(resolve, 300))`);
    assert.deepEqual(await readBook(page), book);
    assert.deepEqual(await feedback(), { ticks: 0, replies: [] });
    await page.evaluate(`ear.onFinal('${final}', { level: 0.12, confidence: ${confidence} })`);
    const result = score({ expected: writes ? money : [] }, book, await readBook(page));
    assert.equal(result.status, 'OK', result.actual);
    const { ticks, replies } = await feedback();
    assert.equal(ticks, Number(writes));
    assert.equal(replies.length, final ? 1 : 0);
    if (confidence < .85) assert.match(replies[0], /सही है/);
  }
  console.log('PASS | offline preview, empty final, negation, read-back and accepted write');
  await page.inject(`localStorage.setItem('munshi.voice', JSON.stringify({ levels: [.12, .12, .12] }));`);
  for (const ratio of [.49, .50, .60, .70, .71, 1]) {
    await page.load();
    await page.evaluate(`listen('${command}'); ear.onFinal('${command}', { level: .12 * ${ratio}, confidence: 1 })`);
    const { ticks, replies } = await feedback();
    assert.equal(ticks, Number(ratio > .70));
    assert.equal(replies.length, Number(ratio >= .50));
    if (ratio <= .70) assert.deepEqual(await readBook(page), book);
    if (ratio < .50) continue;
    if (ratio <= .70) {
      assert.match(replies[0], /सही है/);
      await page.evaluate("listen('हाँ'); ear.onFinal('हाँ', { level: .12, confidence: 1 })");
    }
    assert.equal(score({ expected: money }, book, await readBook(page)).status, 'OK');
    assert.equal((await feedback()).ticks, 1);
  }
  console.log('PASS | 49% ignored, 50–70% await yes, 71–100% write directly');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await run(gates);
