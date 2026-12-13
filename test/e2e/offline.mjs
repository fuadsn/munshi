import assert from 'node:assert/strict';
import { run } from './chrome.mjs';
import { audio, cases } from './audio.mjs';
import { readBook, report, score, stats } from './report.mjs';
import { Ledger } from '../../src/store.js';

// Only replace the microphone. The app does the model download, cache,
// recognition (including partials), turn taking and ledger writes.
function installMic() {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const mic = () => document.querySelector('#micButton');
  const timings = () => JSON.parse(localStorage.getItem('munshi.timings') || '[]');
  let input;
  navigator.mediaDevices.getUserMedia = async () => {
    const { context, buffer } = input;
    const dest = context.createMediaStreamDestination();
    // A question can reopen the mic. Never replay an utterance as its answer.
    if (input.playing) return dest.stream;
    input.playing = true;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(dest);
    const start = context.currentTime + 0.2; // let the ear attach its processor
    const end = start + buffer.duration;
    source.onended = () => {
      // Convert the end of the decoded WAV from the audio clock to the
      // performance.now() time base used by munshi.timings, even on early abort.
      input.audioEnd = Math.round(performance.now() + (end - context.currentTime) * 1000);
    };
    source.start(start);
    return dest.stream; // produces silence after the source finishes
  };

  window.playRecording = async (base64, handsFree = false) => {
    const context = new AudioContext({ sampleRate: 16000 });
    const toggle = document.querySelector('#handsFreeToggle');
    const ear = window.MunshiOfflineEar;
    const start = ear.start;
    const finals = [];
    const tick = MunshiCard.tick;
    let ticks = 0;
    let premature = false;
    MunshiCard.tick = () => {
      if (!finals.length) premature = true;
      ticks++;
    };
    // A later correction can remove a provisional write from the final book.
    const saves = [];
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      setItem.call(this, key, value);
      if (key === 'munshi.ledger') {
        if (!finals.length) premature = true;
        saves.push(value);
      }
    };
    // Also observe what Vosk heard when a gate suppresses the whole turn.
    ear.start = options => start({
      ...options,
      onFinal(text, info) {
        if (text) finals.push({ text, ...info });
        options.onFinal(text, info);
      },
    });
    try {
      await context.resume();
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const buffer = await context.decodeAudioData(bytes.buffer);
      if (!buffer.getChannelData(0).some(v => Math.abs(v) > 0.001)) throw new Error('Silent fixture');
      input = { context, buffer };
      const prior = timings().length;
      const deadline = performance.now() + buffer.duration * 1000 + 8000;
      (handsFree ? toggle : mic()).click();
      while (!input.audioEnd) {
        if (performance.now() > deadline) {
          throw new Error('Audio never finished, mic opened: ' + !!input.playing + ', ' +
            document.querySelector('#notice').textContent);
        }
        await sleep(25);
      }
      await sleep(1500);
      if (handsFree) {
        if (!toggle.checked) throw new Error('Hands-free stopped during playback');
        toggle.click();
        await sleep(250);
      }
      // Ask Vosk for its final result if it didn't detect the silence.
      if (timings().length === prior && mic().matches('.is-listening')) mic().click();
      while (timings().length === prior && mic().matches('.is-listening') && performance.now() < deadline) {
        await sleep(25);
      }
      if (timings().length === prior && mic().matches('.is-listening')) throw new Error('Vosk did not finish');
      const last = timings().slice(prior).at(-1);
      return {
        heard: last?.heard || '', action: last?.action || 'no speech',
        finals, saves, premature, ticks, reply: document.querySelector('#replyText').textContent,
        notice: document.querySelector('#notice').textContent,
        latency: last?.stages.written == null ? null : last.stages.written - input.audioEnd,
      };
    } finally {
      MunshiCard.tick = tick;
      Storage.prototype.setItem = setItem;
      ear.start = start;
      await context.close();
    }
  };
}

export async function reloadOffline(page) {
  await page.load();
  const fromWorker = await page.evaluate(`!navigator.onLine && !!navigator.serviceWorker.controller &&
    performance.getEntriesByType('navigation')[0].workerStart > 0`);
  if (!fromWorker) throw new Error('Expected offline service worker navigation');
}

export async function prepareOffline(page, server) {
  console.log(`Offline | ${page.version}`);
  const ledger = new Ledger({ seedDemo: true });
  ledger.addEntry({ name: 'Suresh', type: 'credit', amount: 300, at: new Date(Date.now() - 86400000).toISOString() });
  await page.inject(`(${installMic})();
    if (navigator.onLine) localStorage.setItem('munshi.ledger', ${JSON.stringify(JSON.stringify(ledger.toData()))});`);
  await page.load(server.url + '/?speech=offline');
  await page.evaluate("document.querySelector('#offlineEarButton').click()");
  await page.waitFor("MunshiOfflineEar.status() === 'ready' || !document.querySelector('#offlineEarButton').disabled", 120000);
  if (await page.evaluate("MunshiOfflineEar.status() !== 'ready'")) {
    throw new Error('Offline ear download failed. Check the local Hindi model and access to jsDelivr.');
  }
  await page.waitFor('navigator.serviceWorker.controller');
  await page.offline();
  await server.stop();
  try {
    await reloadOffline(page);
  } catch (error) {
    console.log('Page loads offline: no');
    throw error;
  }
  console.log('Page loads offline: yes (service worker, network disabled, Node stopped)');
}

export async function play(page, recording, handsFree = false) {
  await page.waitFor("MunshiOfflineEar.status() === 'ready' && MunshiOfflineEar.prepare.loadMs != null");
  const turn = await page.evaluate(`playRecording(${JSON.stringify(recording)}, ${handsFree})`);
  if (!handsFree) {
    assert.equal(turn.premature, false, 'Ledger save or tick before Vosk final');
    assert.equal(turn.ticks, turn.latency === null ? 0 : 1, 'Only a committed entry should tick');
  }
  return turn;
}

export function provisional(turn, before, result) {
  const actual = turn.saves.map(save => score({ expected: [] }, before, JSON.parse(save)).actual);
  return [...new Set(actual.filter(value => value !== '—' && value !== result.actual))];
}

// No 'haan' WAV in the fixture set. Answer via the page's text form, then
// restore the first-turn ledger before the next trial, as for unanswered asks.
async function confirmReadback(page, item, before, after) {
  await page.evaluate(`{
    const input = document.querySelector('#typeInput');
    input.value = 'haan';
    input.form.requestSubmit();
  }`);
  await page.waitFor("document.querySelector('#heardText').textContent === 'haan' && document.querySelector('#replyText').textContent");
  const result = score(item, before, await readBook(page));
  console.log(`  typed haan → ${result.actual} [${result.status}]`);
  if (result.status !== 'OK') process.exitCode = 1;
  await page.evaluate(`localStorage.setItem('munshi.ledger', ${JSON.stringify(JSON.stringify(after))})`);
}

async function offline(page, server) {
  await prepareOffline(page, server);
  const rows = [];
  console.log('# | Voice | Sentence | Heard | Action | Expected | Ledger change | End to write (ms) | Result');
  for (const [index, item] of cases.entries()) {
    // Discard a pending question and its open follow-up mic between trials.
    if (rows.at(-1)?.action === 'ask') await reloadOffline(page);
    const before = await readBook(page);
    const timing = await play(page, audio(item));
    const after = await readBook(page);
    const result = score(item, before, after);
    const row = { id: index + 1, ...item, ...timing, ...result };
    rows.push(row);
    console.log([row.id, row.voice, row.text, row.heard || '—', row.action, row.wanted, row.actual,
      row.latency ?? '—', row.status].join(' | '));
    const earlier = provisional(timing, before, result);
    assert.deepEqual(earlier, [], 'Withdrawn entry reached storage');
    if (row.action === 'ask') {
      console.log('  ' + row.reply, JSON.stringify(row.finals));
      if (row.reply.includes('₹')) await confirmReadback(page, item, before, after);
    }
  }
  stats('Audio end to write', rows, 'latency');
  report(rows);
  console.log(process.exitCode ? 'FAIL' : 'PASS');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await run(offline);
