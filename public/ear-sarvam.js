/* Munshi's streaming ear: Sarvam realtime speech-to-text through our relay
 * (relay/sarvam-relay.js holds the key). For iPhone, Safari and Firefox, which
 * have no live recogniser of their own. Same shape as ear-vosk.js: partial text
 * while speaking, then a final. One socket per sentence.
 *
 * A partial only paints the card. Flush at a clear pause, then require both
 * local confirmation and a final. If the pause was mid-sentence or the socket
 * fails, the batch ear gets the complete WAV instead. */
(() => {
  'use strict';

  const RELAY_URL = 'wss://munshi-sarvam-relay.fuadsanin2665.workers.dev';
  const RATE = 16000;
  const CHUNK = 1600;            // 100 ms of 16 kHz audio per message (Sarvam: ~100 ms, under 16 kB)
  const BLOCK = 1024;            // input samples per loudness reading (~21 ms at 48 kHz)
  const FINAL_WAIT_MS = 1500;    // from the confirmed local endpoint, even if partials arrived
  const SPARE_MS = 55000;        // live idle close at ~60 s (1008), before the relay's 90 s cap
  const MAX_QUERY = 3900;        // the relay keeps 4000 characters of query string
  const VAD = window.MunshiVAD;

  // One AudioContext for the page: iOS only lets a tap start one, and the app
  // reopens the mic by itself (follow-up questions) with no tap.
  let ctx = null;
  let session = null;
  let spare = null;
  let refreshTimer = null;

  const WORKLET = `registerProcessor('munshi-tap', class extends AudioWorkletProcessor {
    constructor() { super(); this.buf = new Float32Array(${BLOCK}); this.n = 0; }
    process(inputs) {
      const ch = inputs[0] && inputs[0][0];
      if (ch) for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === ${BLOCK}) { this.port.postMessage(this.buf); this.buf = new Float32Array(${BLOCK}); this.n = 0; }
      }
      return true;
    }
  });`;

  function status() {
    const ok = VAD && RELAY_URL && window.WebSocket && navigator.mediaDevices && navigator.mediaDevices.getUserMedia
      && (window.AudioContext || window.webkitAudioContext);
    return ok ? 'ready' : 'none';
  }

  function b64(int16) {
    const u8 = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
    return btoa(String.fromCharCode.apply(null, u8));
  }

  function wav(chunks) {
    const bytes = chunks.reduce((n, chunk) => n + chunk.byteLength, 0);
    const h = new DataView(new ArrayBuffer(44));
    const str = (o, s) => { for (let i = 0; i < s.length; i++) h.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); h.setUint32(4, 36 + bytes, true); str(8, 'WAVE'); str(12, 'fmt ');
    h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
    h.setUint32(24, RATE, true); h.setUint32(28, RATE * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true);
    str(36, 'data'); h.setUint32(40, bytes, true);
    return new Blob([h.buffer, ...chunks], { type: 'audio/wav' }); // Int16Array is little-endian on every phone
  }

  function query(lang, names) {
    const q = new URLSearchParams({
      // auto: the words come out in the language spoken (Hindi in Devanagari, English in Latin), whatever the tab.
      language_code: 'auto', model: 'saaras:v4', encoding: 'linear16',
      sample_rate: String(RATE), stream_type: 'fast', endpointing: 'manual',
    });
    // Balances reorder the customer list after most writes. Keep the same
    // handshake when the set of names hasn't changed.
    let terms = [...new Set(names.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim().slice(0, 64)))].slice(0, 50).sort();
    // Devanagari percent-encodes to 9 characters a letter: drop names until it fits the relay.
    while (terms.length) {
      q.set('keyterms', JSON.stringify(terms));
      if (q.toString().length <= MAX_QUERY) break;
      terms = terms.slice(0, -1);
    }
    if (!terms.length) q.delete('keyterms');
    return q.toString();
  }

  function disconnect(ws) {
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    try {
      if (ws.readyState === 1) ws.send('{"event":"end"}');
      ws.close(1000);
    } catch (_) { /* already closed */ }
  }

  function clearSpare() {
    clearTimeout(refreshTimer);
    if (spare) disconnect(spare.ws);
    spare = null;
  }

  function reusable(params) {
    return spare && spare.params === params && spare.ws.readyState < 2
      && performance.now() - spare.created < SPARE_MS;
  }

  // No mic access here. A tap can claim the connection even mid-handshake.
  function warm(opts) {
    if (!opts) return clearSpare();
    if (session && !session.requested) return;
    const params = query(opts.lang, opts.names);
    if (reusable(params)) return;
    clearSpare();
    const retry = () => {
      clearSpare();
      refreshTimer = setTimeout(() => warm(opts), 5000);
    };
    try {
      const ws = new WebSocket(RELAY_URL + '?' + params);
      spare = { ws, params, created: performance.now(), beginAt: null };
      ws.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch (_) { return; }
        if (m.event === 'session.begin') spare.beginAt = performance.now();
        else if (m.event === 'error' || m.event === 'session.end') retry();
      };
      ws.onerror = ws.onclose = retry;
      refreshTimer = setTimeout(() => { clearSpare(); warm(opts); }, SPARE_MS);
    } catch (_) { retry(); }
  }

  function attach(s) {
    const params = query(s.opts.lang, s.opts.names || []);
    if (reusable(params)) {
      s.ws = spare.ws;
      s.beginAt = spare.beginAt;
      spare = null;
    }
    clearSpare();
    if (!s.ws) s.ws = new WebSocket(RELAY_URL + '?' + params);
    s.ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch (_) { return; }
      onMessage(s, m);
    };
    s.ws.onerror = () => degrade(s, 'socket error');
    s.ws.onclose = (e) => degrade(s, 'socket closed ' + e.code);
    if (s.beginAt !== null) sessionReady(s, s.beginAt);
  }

  function releaseMic(s) {
    if (s.stream) s.stream.getTracks().forEach((tr) => tr.stop());
    s.stream = null;
    s.nodes.forEach((n) => n.disconnect());
    s.nodes = [];
    if (s.node && s.node.port) s.node.port.onmessage = null;
    else if (s.node) s.node.onaudioprocess = null;
  }

  function finish(s) {
    s.done = true;
    clearTimeout(s.finalTimer);
    releaseMic(s);
    disconnect(s.ws);
    if (session === s) session = null;
  }

  function finalize(s, text) {
    finish(s);
    s.opts.onFinal(text);
  }

  // A broken socket must not stop the recording. Deliver the WAV once, only
  // when the local endpointer (or the user's tap) has stopped the microphone.
  function degrade(s, why) {
    if (s.done || s.fallback) return;
    console.warn('[munshi] stream ear: falling back to batch,', why);
    s.fallback = true;
    disconnect(s.ws);
    s.ws = null;
    if (s.vadDone) sendRecording(s);
  }

  function sendRecording(s) {
    const { lastLoud } = s.detector.state();
    finish(s);
    s.opts.onFallback({
      blob: wav(s.chunks), spokeUntil: lastLoud === null ? null : Math.round(lastLoud),
    });
  }

  // A cold or still-opening socket drains the same queue, including a pending
  // flush. Send speech_start before the first sample so no onset is clipped.
  function drain(s) {
    if (s.beginAt === null || s.fallback || s.flushed || s.done) return;
    try {
      if (!s.sent && s.chunks.length) s.ws.send('{"event":"speech_start"}');
      while (s.sent < s.chunks.length) {
        s.ws.send(JSON.stringify({ event: 'audio_input', audio: b64(s.chunks[s.sent++]) }));
      }
      if (s.requested) {
        s.ws.send('{"event":"flush"}');
        s.flushed = true;
      }
    } catch (_) {
      degrade(s, 'send failed');
    }
  }

  function sessionReady(s, at) {
    s.beginAt = at;
    if (s.opts.onSession) s.opts.onSession(Math.round(s.t0), Math.round(at));
    drain(s);
  }

  function onMessage(s, m) {
    if (s.done || s.fallback) return;
    if (m.event === 'session.begin') {
      sessionReady(s, performance.now());
    } else if (m.event === 'transcript.final') {
      const said = String(m.text || '').trim();
      if (!s.flushed || !said) return degrade(s, 'premature or empty final');
      s.final = said;
      if (s.vadDone) finalize(s, said);
    } else if (m.event === 'transcript.partial' && !s.final) {
      const said = String(m.text || '').trim();
      if (!said || s.text.startsWith(said)) return;
      s.text = said;
      s.opts.onPartial(said);
    } else if (m.event === 'session.end' || (m.event === 'error' && m.is_fatal !== false)) {
      degrade(s, m.message || m.event);
    }
  }

  function requestFinal(s) {
    if (s.requested || s.fallback) return;
    s.requested = true;
    s.saveTail();
    drain(s);
    // Hide the next handshake behind this turn's final decode and VAD check.
    if (s.opts.onFlush) s.opts.onFlush();
  }

  function endSpeech(s) {
    if (s.done || s.vadDone) return;
    s.vadDone = true;
    releaseMic(s);
    s.saveTail();
    if (!s.chunks.length) return finalize(s, '');
    if (s.fallback) return sendRecording(s);
    if (s.final) return finalize(s, s.final);
    s.finalTimer = setTimeout(() => degrade(s, 'no final'), FINAL_WAIT_MS);
    requestFinal(s);
  }

  function listen(s, level, t) {
    for (const ev of s.detector.push(level, t)) {
      // Overlap the final decode with the remaining silence, as in the batch
      // ear. Keep recording. A soft last word invalidates the early final too.
      if (ev === 'early') requestFinal(s);
      if ((ev === 'resume' || ev === 'murmur') && s.requested) degrade(s, 'speech after pause');
      if (ev === 'done') return endSpeech(s);
      // At the hard limit the speaker may still be talking. Never book a prefix.
      if (ev === 'nospeech' || ev === 'max') return finalize(s, '');
    }
  }

  async function wire(s, stream) {
    if (s.done) { stream.getTracks().forEach((tr) => tr.stop()); return; }
    s.stream = stream;
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    const step = ctx.sampleRate / RATE; // 48 kHz on iPhones, 44.1 kHz on some Macs: carry the fraction
    let acc = 0; let accN = 0; let phase = 0;
    let out = new Int16Array(CHUNK); let outN = 0;
    s.saveTail = () => {
      if (!outN) return;
      s.chunks.push(out.slice(0, outN));
      out = new Int16Array(CHUNK); outN = 0;
    };
    const feed = (block) => {
      if (s.done || s.vadDone) return;
      let sq = 0;
      for (let i = 0; i < block.length; i++) sq += block[i] * block[i];
      window.MunshiLevel = { v: Math.sqrt(sq / block.length), t: performance.now() }; // the mic pill's bars
      for (let i = 0; i < block.length; i++) {
        acc += block[i]; accN += 1;
        if (++phase >= step) {
          phase -= step;
          const v = Math.max(-1, Math.min(1, acc / accN));
          out[outN++] = v < 0 ? v * 0x8000 : v * 0x7fff;
          acc = 0; accN = 0;
          if (outN === CHUNK) {
            s.chunks.push(out); out = new Int16Array(CHUNK); outN = 0;
            drain(s);
          }
        }
      }
      listen(s, VAD.loudness(block), performance.now());
    };
    const src = ctx.createMediaStreamSource(stream);
    let node = null;
    try {
      if (!ctx.munshiTap) ctx.munshiTap = ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' })));
      await ctx.munshiTap;
      if (s.done) { stream.getTracks().forEach((tr) => tr.stop()); return; }
      node = new AudioWorkletNode(ctx, 'munshi-tap');
      node.port.onmessage = (e) => feed(e.data);
    } catch (_) {
      node = ctx.createScriptProcessor(BLOCK, 1, 1);
      node.onaudioprocess = (e) => feed(e.inputBuffer.getChannelData(0));
    }
    s.node = node;
    s.nodes = [src, node];
    src.connect(node);
    node.connect(ctx.destination); // silent; some browsers only run connected nodes
  }

  /** Hear one sentence. onFallback({blob, spokeUntil}) when the batch path must take it. */
  function start(opts = {}) {
    cancel();
    const s = {
      opts: { onPartial() {}, onFinal() {}, onError() {}, onFallback() {}, ...opts },
      done: false, ws: null, stream: null, node: null, nodes: [], chunks: [], sent: 0,
      text: '', final: '', beginAt: null, t0: performance.now(),
      detector: VAD.createEndpointer(), fallback: false, vadDone: false,
      requested: false, flushed: false, saveTail() {},
    };
    session = s;
    // Before any await: iOS starts audio only inside the tap.
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!ctx || ctx.state === 'closed') ctx = new Ctx();
    ctx.resume().catch(() => {});
    try { attach(s); } catch (_) { degrade(s, 'socket refused'); }
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
    }).then((stream) => wire(s, stream)).catch((err) => {
      if (s.done) return;
      finish(s);
      s.opts.onError(err);
    });
  }

  // Tapping stop requests a final too. A partial is never an answer.
  function stop() {
    const s = session;
    if (!s || s.done || s.vadDone) return;
    const st = s.detector.state();
    if (!st.spoke && st.loudest <= 0.006) return finalize(s, '');
    endSpeech(s);
  }

  // Drop the sentence without a result (the app already has what it needs).
  function cancel() {
    if (session) finish(session);
  }

  window.MunshiStreamEar = { name: 'sarvam', status, warm, start, stop, cancel, relayUrl: RELAY_URL };
})();
