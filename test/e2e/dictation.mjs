// node test/e2e/dictation.mjs — exercise the real input listener and ledger.
import { run } from './chrome.mjs';
import { readBook, score } from './report.mjs';

const cases = [
  ['रमेश को पचासी रुपये उधार', 'credit', 'Ramesh', 85],
  ['Sunita ne 65 rupaye jama kiye', 'payment', 'Sunita', 65],
  ['Imran took 145 rupees on credit', 'credit', 'Imran', 145],
  ['Ramesh paid me ninety rupees', 'payment', 'Ramesh', 90],
  ['इमरान ने चालीस रुपये दिए', 'payment', 'Imran', 40],
  ['Sunita ko 175 udhaar', 'credit', 'Sunita', 175, true],
];

async function enter(text, hand, chunks) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const timings = () => JSON.parse(localStorage.getItem('munshi.timings') || '[]');
  const prior = timings().length;
  const box = document.querySelector('#typeInput');
  document.querySelector('#typing').open = true;
  box.focus();
  if (box.value) throw new Error('Input already occupied');
  for (const data of hand ? text : chunks ? text.match(/\S+\s*/g) : [text]) {
    if (hand) box.dispatchEvent(new KeyboardEvent('keydown', { key: data, bubbles: true }));
    box.value += data;
    box.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data, bubbles: true }));
    await sleep(45);
  }
  // Longer than both the 250 ms and 700 ms quiet waits.
  await sleep(1400);
  return { value: box.value, turns: timings().slice(prior) };
}

async function dictation(page, server) {
  await page.load(server.url);
  for (const [i, [text, type, name, amount, hand = false]] of cases.entries()) {
    const before = await readBook(page);
    const chunks = i % 2 === 1;
    const { value, turns } = await page.evaluate(`(${enter})(${JSON.stringify(text)}, ${hand}, ${chunks})`);
    const result = score({ expected: hand ? [] : [{ type, name, amount }] }, before, await readBook(page));
    const once = hand ? turns.length === 0 && value === text
      : turns.length === 1 && turns[0].path === 'dictation' && turns[0].heard === text && value === '';
    const ok = once && result.status === 'OK';
    console.log([hand ? 'hand' : chunks ? 'chunks' : 'whole', text, turns.length, result.actual,
      turns[0]?.heardToWrittenMs ?? '—', ok ? 'PASS' : 'FAIL'].join(' | '));
    if (!ok) process.exitCode = 1;
    if (hand && ok) {
      // Positive control: the unchanged text actually would have posted money.
      await page.evaluate("document.querySelector('#typeForm').requestSubmit()");
      const manual = score({ expected: [{ type, name, amount }] }, before, await readBook(page));
      console.log('Manual submit:', manual.actual, manual.status);
      if (manual.status !== 'OK') process.exitCode = 1;
    }
  }
  console.log(process.exitCode ? 'FAIL' : 'PASS');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await run(dictation);
