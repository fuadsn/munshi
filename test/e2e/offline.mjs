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

  window.playRecording = async base64 => {
    const context = new AudioContext({ sampleRate: 16000 });
    try {
      await context.resume();
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const buffer = await context.decodeAudioData(bytes.buffer);
      if (!buffer.getChannelData(0).some(v => Math.abs(v) > 0.001)) throw new Error('Silent fixture');
      input = { context, buffer };
      const prior = timings().length;
      const deadline = performance.now() + buffer.duration * 1000 + 8000;
      mic().click();
      while (!input.audioEnd) {
        if (performance.now() > deadline) {
          throw new Error('Audio never finished, mic opened: ' + !!input.playing + ', ' +
            document.querySelector('#notice').textContent);
        }
        await sleep(25);
      }
      await sleep(1500);
      // Ask Vosk for its final result if it didn't detect the silence.
      if (timings().length === prior && mic().matches('.is-listening')) mic().click();
      while (timings().length === prior && mic().matches('.is-listening') && performance.now() < deadline) {
        await sleep(25);
      }
      if (timings().length === prior && mic().matches('.is-listening')) throw new Error('Vosk did not finish');
      const last = timings().slice(prior).at(-1);
      return {
        heard: last?.heard || '', action: last?.action || 'no speech',
        latency: last?.stages.written == null ? null : last.stages.written - input.audioEnd,
      };
    } finally {
      await context.close();
    }
  };
}

async function reloadOffline(page) {
  await page.load();
  const fromWorker = await page.evaluate(`!navigator.onLine && !!navigator.serviceWorker.controller &&
    performance.getEntriesByType('navigation')[0].workerStart > 0`);
  if (!fromWorker) throw new Error('Expected offline service worker navigation');
}

async function offline(page, server) {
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
  const rows = [];
  console.log('# | Voice | Sentence | Heard | Action | Expected | Ledger change | End to write (ms) | Result');
  for (const [index, item] of cases.entries()) {
    // Discard a pending question and its open follow-up mic between trials.
    if (rows.at(-1)?.action === 'ask') await reloadOffline(page);
    await page.waitFor("MunshiOfflineEar.status() === 'ready' && MunshiOfflineEar.prepare.loadMs != null");
    const before = await readBook(page);
    const timing = await page.evaluate(`playRecording(${JSON.stringify(audio(item))})`);
    const result = score(item, before, await readBook(page));
    const row = { id: index + 1, ...item, ...timing, ...result };
    rows.push(row);
    console.log([row.id, row.voice, row.text, row.heard || '—', row.action, row.wanted, row.actual,
      row.latency ?? '—', row.status].join(' | '));
  }
  stats('Audio end to write', rows, 'latency');
  report(rows);
  console.log(process.exitCode ? 'FAIL' : 'PASS');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await run(offline);
