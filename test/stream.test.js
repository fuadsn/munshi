'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const MunshiVAD = require('../public/vad');

const script = fs.readFileSync(require.resolve('../public/ear-sarvam'), 'utf8');
const options = { lang: 'hi', names: ['Sunita', 'Ramesh'] };
const prefix = 'रमेश को दो सौ रुपये उधार';

// Real detector and sample conversion, deterministic clock, mic and relay.
function harness(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1 });
  const sockets = [], finals = [], partials = [], recordings = [], timings = [];
  class WebSocket {
    constructor(url) {
      this.query = new URL(url).searchParams;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
    }
    emit(event, text) {
      if (event === 'session.begin') this.readyState = 1;
      this.onmessage?.({ data: JSON.stringify({ event, text }) });
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; }
  }
  const node = { connect() {}, disconnect() {} };
  class AudioContext {
    sampleRate = 16000;
    state = 'running';
    async resume() {}
    createMediaStreamSource() { return node; }
    createScriptProcessor() { return node; }
  }
  let live = false;
  const navigator = { mediaDevices: { async getUserMedia() {
    live = true;
    return { getTracks: () => [{ stop() { live = false; } }] };
  } } };
  const window = { MunshiVAD, AudioContext, WebSocket };
  vm.runInNewContext(script, { window, navigator, WebSocket, URLSearchParams, Blob, btoa,
    performance: { now: Date.now }, setTimeout, clearTimeout }, { filename: 'ear-sarvam.js' });
  const ear = window.MunshiStreamEar;
  async function start(onFlush) {
    ear.start({ ...options, onFlush, onPartial: text => partials.push(text), onFinal: text => finals.push(text),
      onSession: (...args) => timings.push(args), onFallback: r => recordings.push(r) });
    await Promise.resolve();
    return sockets.at(-1);
  }
  const tick = ms => t.mock.timers.tick(ms);
  function feed(count, level = 0) {
    const samples = new Float32Array(1024).fill(level);
    for (let i = 0; i < count && live; i++) {
      tick(64);
      node.onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
    }
  }
  return { ear, sockets, finals, partials, recordings, timings, tick, start, feed, live: () => live };
}

test('one spare rotates, respects language and keyterms, and never requests the mic', async t => {
  const h = harness(t);
  h.ear.warm(options);
  h.ear.warm({ ...options, names: [...options.names].reverse() });
  assert.equal(h.sockets.length, 1);
  h.tick(59000); // upstream can close an idle connection at 60 s
  assert.equal(h.sockets.length, 2);
  assert.equal(h.sockets[0].readyState, 3);
  // Sarvam detects the language spoken, so switching the tab keeps the same warm socket.
  assert.equal(h.sockets[1].query.get('language_code'), 'auto');
  h.ear.warm({ ...options, lang: 'en' });
  assert.equal(h.sockets.length, 2);
  assert.notEqual(h.sockets[1].readyState, 3);
  h.ear.warm(null);
  h.tick(90000);
  assert.equal(h.sockets.length, 2);
  assert.equal(h.sockets[1].readyState, 3);
  assert.equal(h.live(), false);
});

test('a ready socket flushes once and holds the final until the pause is confirmed', async t => {
  const h = harness(t);
  h.ear.warm(options);
  const ws = h.sockets[0];
  ws.emit('session.begin');
  h.tick(900);
  assert.equal(await h.start(() => h.ear.warm(options)), ws);
  assert.deepEqual(h.timings, [[901, 1]]);
  assert.equal(ws.query.get('endpointing'), 'manual');
  assert.equal(ws.query.get('stream_type'), 'fast');
  h.feed(18, .15);
  ws.emit('transcript.partial', prefix);
  h.feed(6);
  assert.equal(ws.sent[0].event, 'speech_start');
  assert.ok(ws.sent.slice(1, -1).every(m => m.event === 'audio_input'));
  assert.equal(ws.sent.at(-1).event, 'flush');
  assert.equal(h.sockets.length, 2);
  const next = h.sockets[1];
  next.emit('session.begin');
  ws.emit('transcript.final', prefix + ' नहीं दिया');
  assert.deepEqual(h.finals, []);
  h.feed(8);
  assert.deepEqual(h.finals, [prefix + ' नहीं दिया']);
  assert.equal(ws.sent.filter(m => m.event === 'flush').length, 1);
  assert.equal(h.live(), false);
  h.tick(2000);
  assert.equal(h.recordings.length, 0);
  h.ear.warm(options);
  assert.equal(await h.start(), next);
  assert.equal(h.sockets.length, 2);
  h.ear.cancel();
});

test('a partial cannot beat the 1.5 s final timeout and the WAV includes the last short block', async t => {
  const h = harness(t);
  const ws = await h.start();
  ws.emit('session.begin');
  h.feed(36, .15); // over 1.5 s of speech without words
  ws.emit('transcript.partial', prefix);
  assert.deepEqual(h.partials, [prefix]);
  h.feed(13); // 832 ms since last loud block
  assert.equal(h.live(), false);
  h.tick(1499);
  assert.equal(h.recordings.length, 0);
  h.tick(1);
  ws.emit('transcript.final', prefix);
  assert.deepEqual(h.finals, []);
  assert.equal(h.recordings.length, 1);
  const wav = Buffer.from(await h.recordings[0].blob.arrayBuffer());
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(40), 49 * 1024 * 2);
  assert.equal(wav.length, 44 + wav.readUInt32LE(40));
});

test('speech after a speculative final sends both parts to batch and never books the prefix', async t => {
  const h = harness(t);
  const ws = await h.start();
  ws.emit('session.begin');
  h.feed(18, .15);
  h.feed(6);
  ws.emit('transcript.final', prefix);
  h.feed(10, -.2);
  assert.equal(h.recordings.length, 0);
  h.feed(13);
  assert.equal(h.recordings.length, 1);
  const wav = Buffer.from(await h.recordings[0].blob.arrayBuffer());
  assert.ok(wav.readInt16LE(44) > 0);
  assert.ok(wav.readInt16LE(44 + 25 * 1024 * 2) < 0);
  assert.deepEqual(h.finals, []);
});

test('a tap during connection queues all audio and a flush, never an interim commit', async t => {
  const h = harness(t);
  h.ear.warm(options);
  const ws = await h.start();
  assert.equal(h.sockets.length, 1);
  h.feed(13, .1);
  h.ear.stop();
  h.ear.stop();
  assert.equal(ws.sent.length, 0);
  ws.emit('session.begin');
  assert.equal(ws.sent.at(-1).event, 'flush');
  const pcm = ws.sent.filter(m => m.audio).map(m => Buffer.from(m.audio, 'base64'));
  assert.equal(Buffer.concat(pcm).length, 13 * 1024 * 2);
  ws.emit('transcript.partial', prefix);
  assert.deepEqual(h.finals, []);
  ws.emit('transcript.final', prefix);
  assert.deepEqual(h.finals, [prefix]);
});

test('neither cancellation nor the recording limit writes an unfinished sentence', async t => {
  for (const cancel of [true, false]) {
    const h = harness(t);
    const ws = await h.start();
    ws.emit('session.begin');
    h.feed(15, .1);
    ws.emit('transcript.partial', prefix);
    if (cancel) h.ear.cancel();
    else h.feed(200, .1);
    ws.emit('transcript.final', prefix);
    h.tick(2000);
    assert.equal(h.live(), false);
    assert.deepEqual(h.finals.filter(Boolean), []);
    assert.equal(h.recordings.length, 0);
    t.mock.timers.reset();
  }
});
