import { Ledger } from '../../src/store.js';
import { audio, cases } from './audio.mjs';
import { run } from './chrome.mjs';
import { readBook, report, score, stats } from './report.mjs';

// Use the real relay. Observe the socket that actually carries this turn's
// audio, since the next spare can open before we read back the result.
export function installMic(mode) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const timings = () => JSON.parse(localStorage.getItem('munshi.timings') || '[]');
  let input;
  window.WebSocket = class extends WebSocket {
    constructor(url, protocols) {
      const target = new URL(url);
      if (mode && target.searchParams.has('stream_type')) target.searchParams.set('stream_type', mode);
      super(target, protocols);
      this.created = performance.now();
      this.addEventListener('message', ({ data }) => {
        const m = JSON.parse(data);
        if (m.event === 'session.begin') this.begin = performance.now();
        if (m.event === 'error') this.error = m.message;
        if (m.event === 'transcript.partial' && m.text && !this.flushAt) {
          this.firstPartial ??= performance.now();
          if (!this.partial?.startsWith(m.text.trim())) this.partial = m.text.trim();
        }
        if (m.event === 'transcript.final') this.finalAt = performance.now();
      });
    }
    send(data) {
      const { event } = JSON.parse(data);
      if (event === 'audio_input' && !input.socket) input.socket = this;
      if (event === 'flush') this.flushAt = performance.now();
      super.send(data);
    }
  };

  navigator.mediaDevices.getUserMedia = async () => {
    const { context, buffer, last } = input;
    const dest = context.createMediaStreamDestination();
    if (input.playing) return dest.stream; // never replay the fixture as a follow-up answer
    input.playing = true;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(dest);
    const start = context.currentTime + 0.2;
    source.onended = () => {
      // Translate the last nonzero PCM sample into the app's performance clock.
      input.audioEnd = performance.now() + (start + last / buffer.sampleRate - context.currentTime) * 1000;
    };
    source.start(start);
    return dest.stream; // silence continues until the ear stops the track
  };

  window.playRecording = async base64 => {
    const context = new AudioContext({ sampleRate: 16000 });
    try {
      await context.resume();
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const buffer = await context.decodeAudioData(bytes.buffer);
      const last = buffer.getChannelData(0).findLastIndex(v => v !== 0);
      if (last < 0) throw new Error('Silent fixture');
      const prior = timings().length;
      input = { context, buffer, last, tap: performance.now() };
      const mic = document.querySelector('#micButton');
      mic.click();
      while (!input.audioEnd) {
        if (performance.now() > input.tap + buffer.duration * 1000 + 4000) throw new Error('Mic playback failed');
        await sleep(20);
      }
      await sleep(1500);
      while (timings().length === prior && mic.matches('.is-listening, .is-busy')
        && performance.now() < input.audioEnd + 22000) await sleep(25);
      const turn = timings()[prior];
      const ws = input.socket;
      const sinceEnd = t => t == null ? null : Math.round(t - input.audioEnd);
      return {
        heard: turn?.heard || '', action: turn?.action || ws?.error || 'no result', path: turn?.path,
        warm: ws?.begin <= input.tap ? 'warm' : 'cold',
        setup: ws?.begin == null ? null : Math.round(ws.begin - ws.created),
        ready: ws?.begin == null ? null : Math.round(ws.begin - input.tap),
        latency: sinceEnd(turn?.stages.written), partial: ws?.partial || '',
        flush: sinceEnd(ws?.flushAt), final: sinceEnd(ws?.finalAt), first: sinceEnd(ws?.firstPartial),
      };
    } finally {
      await context.close();
    }
  };
}

async function stream(page, server) {
  const mode = process.env.MUNSHI_STREAM_TYPE;
  if (mode && !['fast', 'balanced'].includes(mode)) throw new Error('Use fast or balanced');
  console.log(`Stream | ${page.version} | ${mode || 'app default'} | Hindi + Hinglish`);
  const book = new Ledger({ seedDemo: true });
  book.addEntry({ name: 'Suresh', type: 'credit', amount: 300, at: new Date(Date.now() - 86400000).toISOString() });
  await page.inject(`(${installMic})(${JSON.stringify(mode)});
    if (!localStorage.getItem('munshi.ledger')) localStorage.setItem('munshi.ledger', ${JSON.stringify(JSON.stringify(book.toData()))});
    localStorage.setItem('munshi.lang', 'hi');`);
  await page.load(server.url + '/?speech=stream');
  const rows = [];
  console.log('# | Voice | Sentence | Heard | Action | Expected | Ledger change | End to write (ms) | Socket | Result | Last partial before flush | End to flush / final (ms)');
  for (const [index, item] of cases.entries()) {
    if (rows.at(-1)?.action === 'ask' || (index && !rows.at(-1).path)) await page.load();
    const before = await readBook(page);
    const timing = await page.evaluate(`playRecording(${JSON.stringify(audio(item))})`);
    const result = score(item, before, await readBook(page));
    const row = { id: index + 1, ...item, ...timing, ...result };
    rows.push(row);
    console.log([row.id, row.voice, row.text, row.heard || '—', row.action, row.wanted, row.actual,
      row.latency ?? '—', row.warm, row.status, row.partial || '—', [row.flush ?? '—', row.final ?? '—'].join(' / ')].join(' | '));
  }
  const words = text => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  const streamed = rows.filter(r => r.path === 'stream' && r.heard);
  const complete = streamed.filter(r => words(r.partial).join(' ') === words(r.heard).join(' '));
  const count = field => streamed.reduce((n, r) => n + words(r[field]).length, 0);
  console.log(`${streamed.length}/${rows.length} streamed, ${complete.length} matching pre-flush partials, ${count('partial')} partial words vs ${count('heard')} final words`);
  const hindi = streamed.filter(r => r.voice === 'Lekha');
  // Compare with the spoken text, before the final converts numbers to digits.
  const matched = hindi.filter(r => words(r.partial).at(-1) === words(r.text).at(-1));
  console.log(`${matched.length}/${hindi.length} Hindi partials reached the last word, ${rows.filter(r => r.warm === 'warm').length} warm sessions`);
  stats('Socket creation to session.begin', rows, 'setup');
  stats('Session ready relative to mic tap', rows, 'ready');
  stats('First nonempty partial relative to audio end', rows, 'first');
  stats('Audio end to write', rows, 'latency');
  stats('Audio end to final', rows, 'final');
  report(rows);
  if (rows.some(r => !r.heard || r.latency < 0 || (r.actual !== '—' && r.latency == null)) || !streamed.length) process.exitCode = 1;
  console.log(process.exitCode ? 'FAIL' : 'PASS');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await run(stream);
