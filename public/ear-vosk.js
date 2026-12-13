/* Munshi's offline ear: Vosk (Kaldi in WebAssembly) hearing Hindi on the device.
 * One download (the vosk-browser library ~6 MB + the small Hindi model ~42 MB),
 * then it works with no network. vosk-browser keeps the unpacked model in
 * IndexedDB by itself; the library script is kept here in the Cache API.
 * Same shape as the browser recogniser: partial text while speaking, then a final.
 *
 * The model (44 MB) is served from here, not kept in git: alphacephei.com sends
 * no CORS header and vosk-browser's demo has no Hindi. scripts/fetch-model.js
 * (the Vercel buildCommand; locally `npm run build:model`) writes it. */
(() => {
  'use strict';

  const VOSK_JS = 'https://cdn.jsdelivr.net/npm/vosk-browser@0.0.8/dist/vosk.js';
  const MODEL_URL = new URL('/models/vosk-model-small-hi-0.22.tar.gz', location.href).href;
  const CACHE = 'munshi-ear-vosk-v1';
  const READY_KEY = 'munshi.ear.vosk';
  const RATE = 16000;

  // Words a shop sentence is made of, as the Hindi model spells them. Used only
  // when a grammar is asked for; words the model does not know are skipped by Vosk.
  const SHOP_WORDS = (
    'एक दो तीन चार पाँच पांच छह छः सात आठ नौ दस बीस तीस चालीस पचास साठ सत्तर अस्सी नब्बे सौ हज़ार हजार लाख ' +
    'डेढ़ ढाई साढ़े सवा पौने ग्यारह बारह पंद्रह पच्चीस ' +
    'को ने का की के से है हैं था थे थी और या ' +
    'रुपये रुपए रुपया उधार उधारी जमा दिए दिया दिये दी दे लिया लिए ली ले चुकाया चुकाए वापस मिले मिला भेजे भेजा ' +
    'कितना कितने कितनी क्या किसका कौन बाकी बकाया हिसाब कुल सबका सब लिखो लिख जोड़ो डालो गलत हटाओ नहीं पूरा याद ' +
    'रमेश सुरेश अनिल सुनीता राजू मोहन गीता सीता राम श्याम'
  ).split(' ');

  let model = null;
  let preparing = null;
  let session = null;

  function status() {
    if (model) return 'ready';
    if (preparing) return 'downloading';
    try { return localStorage.getItem(READY_KEY) === MODEL_URL ? 'ready' : 'none'; } catch (_) { return 'none'; }
  }

  async function loadLibrary() {
    if (window.Vosk) return;
    let res = null;
    if (window.caches) {
      try {
        const cache = await caches.open(CACHE);
        res = await cache.match(VOSK_JS);
        if (!res) {
          res = await fetch(VOSK_JS);
          if (res.ok) await cache.put(VOSK_JS, res.clone());
        }
      } catch (_) { res = null; }
    }
    if (!res) res = await fetch(VOSK_JS);
    if (!res.ok) throw new Error('vosk library: HTTP ' + res.status);
    const url = URL.createObjectURL(await res.blob());
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.onload = resolve;
      s.onerror = () => reject(new Error('vosk library failed to run'));
      document.head.appendChild(s);
    });
  }

  function prepare(onProgress) {
    if (model) return Promise.resolve();
    if (preparing) return preparing;
    const say = (stage) => { try { if (onProgress) onProgress(stage); } catch (_) { /* ui only */ } };
    const t0 = performance.now();
    preparing = (async () => {
      say('library');
      await loadLibrary();
      say('model');
      // ponytail: no byte progress; the worker fetches the model itself. Add a
      // pre-fetch with a progress reader if the wait needs a percentage.
      model = await window.Vosk.createModel(MODEL_URL, -1);
      try { localStorage.setItem(READY_KEY, MODEL_URL); } catch (_) { /* private mode */ }
      prepare.loadMs = Math.round(performance.now() - t0);
      say('ready');
    })().catch((err) => { model = null; throw err || new Error('vosk model failed to load'); })
      .finally(() => { preparing = null; });
    return preparing;
  }

  // The speech level of the sentence being heard: its last ~8 s of audio blocks
  // (2048 samples at 16 kHz each). null without vad.js.
  const MAX_LEVELS = 64;
  const SETTLE_SAMPLES = RATE * 0.15; // ~150 ms after the mic opens: the earcon, not speech
  const level = (s) => (window.MunshiVAD ? window.MunshiVAD.speechLevel(s.levels) : null);

  // How sure Vosk is of the money in a final: the lowest confidence among the
  // number words and the word just before each (a misheard "डेढ़" sits next to
  // "सौ": "भी सौ"); the mean of all words when there is no number. null when
  // Vosk gave no word results.
  const NUMBER = new Set(SHOP_WORDS.slice(0, SHOP_WORDS.indexOf('को')));
  function confidence(words) {
    if (!Array.isArray(words) || !words.length) return null;
    const near = [];
    words.forEach((w, i) => {
      if (NUMBER.has(w.word) || /\d/.test(w.word) || window.MunshiCore?.isNumberWord?.(w.word)) {
        near.push(w.conf);
        if (i) near.push(words[i - 1].conf);
      }
    });
    const list = near.length ? near : words.map((w) => w.conf);
    return near.length ? Math.min(...list) : list.reduce((a, b) => a + b, 0) / list.length;
  }

  function stopAudio(s) {
    if (s.processor) { s.processor.onaudioprocess = null; try { s.processor.disconnect(); } catch (_) { /* gone */ } }
    if (s.stream) s.stream.getTracks().forEach((tr) => tr.stop());
    if (s.context) s.context.close().catch(() => {});
    s.processor = null; s.stream = null; s.context = null;
  }

  function finish(s) {
    if (s.done) return;
    s.done = true;
    stopAudio(s);
    setTimeout(() => { try { s.recognizer.remove(); } catch (_) { /* gone */ } }, 0);
    if (session === s) session = null;
  }

  /**
   * Start hearing one sentence. `grammar: true` limits Vosk to shop words plus
   * `names` (in Devanagari) and "[unk]". `continuous: true` hears sentence after
   * sentence (each through onFinal) until stop().
   * onPartial(text, { level }), onFinal(text, { level, confidence }): level is
   * the sentence's speech level (see level()), confidence see confidence().
   * `raw: true` turns the browser's noise / echo / gain filters off (the wake word).
   * `only`: hear just these words (and "[unk]" for anything else): the wake word.
   */
  async function start({ names = [], grammar = false, only = null, continuous = false, raw = false, onPartial, onFinal, onError } = {}) {
    stop();
    const s = { done: false, recognizer: null, stream: null, context: null, processor: null, stopAt: 0, levels: [], fed: 0 };
    session = s;
    try {
      await prepare();
      const words = only ? only.concat(['[unk]']) : grammar ? SHOP_WORDS.concat(names.filter((n) => /[ऀ-ॿ]/.test(n)), ['[unk]']) : null;
      s.recognizer = words ? new model.KaldiRecognizer(RATE, JSON.stringify(words)) : new model.KaldiRecognizer(RATE);
      // Per-word confidences in each final, for confidence().
      if (typeof s.recognizer.setWords === 'function') s.recognizer.setWords(true);
      let last = '';
      s.recognizer.on('partialresult', (m) => {
        const text = (m.result.partial || '').replace(/\[unk\]/g, ' ').replace(/\s+/g, ' ').trim();
        // While a cut() is on its way, partials are still the utterance it took.
        if (s.done || s.skip || !text || text === last) return;
        last = text;
        if (onPartial) onPartial(text, { level: level(s) });
      });
      s.recognizer.on('result', (m) => {
        if (s.done) return;
        // The end of an utterance cut() took already: drop it, keep listening.
        if (s.skip && !s.stopAt) { s.skip = false; s.levels = []; last = ''; return; }
        const text = (m.result.text || '').replace(/\[unk\]/g, ' ').replace(/\s+/g, ' ').trim();
        // Vosk ends an utterance at its own silence point; an empty one is just a pause.
        if (!text && !s.stopAt) { s.levels = []; return; }
        // Continuous (hands-free): every sentence comes out, and it keeps listening.
        const info = { level: level(s), confidence: confidence(m.result.result) };
        if (continuous && !s.stopAt) {
          s.levels = []; last = '';
          if (onFinal) onFinal(text, info);
          return;
        }
        s.finalMs = s.stopAt ? Math.round(performance.now() - s.stopAt) : null;
        finish(s);
        if (onFinal) onFinal(text, info);
      });
      if (s.done) return;
      s.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: !raw, noiseSuppression: !raw, autoGainControl: !raw, channelCount: 1 },
      });
      if (s.done) { stopAudio(s); return; }
      const Ctx = window.AudioContext || window.webkitAudioContext;
      s.context = new Ctx({ sampleRate: RATE });
      // ponytail: ScriptProcessor is deprecated but still everywhere; an
      // AudioWorklet saves a little main-thread time if that ever matters.
      s.processor = s.context.createScriptProcessor(2048, 1, 1);
      s.processor.onaudioprocess = (e) => {
        if (s.done) return;
        const samples = e.inputBuffer.getChannelData(0);
        // The first moment after the mic opens is the "listening" beep (card.js):
        // heard as silence, so it is never a word nor the owner's level.
        if (s.fed < SETTLE_SAMPLES) {
          samples.fill(0, 0, Math.min(samples.length, SETTLE_SAMPLES - s.fed));
          s.fed += samples.length;
          if (s.fed <= SETTLE_SAMPLES) { s.recognizer.acceptWaveformFloat(samples, s.context.sampleRate); return; }
        }
        // Loudness of each block, for "how loud was this sentence" (the far-voice check).
        let sum = 0;
        for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
        s.levels.push(Math.sqrt(sum / samples.length));
        window.MunshiLevel = { v: s.levels[s.levels.length - 1], t: performance.now() }; // the mic pill's bars
        if (s.levels.length > MAX_LEVELS) s.levels.shift();
        s.recognizer.acceptWaveformFloat(samples, s.context.sampleRate);
      };
      s.context.createMediaStreamSource(s.stream).connect(s.processor);
      s.processor.connect(s.context.destination);
    } catch (err) {
      finish(s);
      if (onError) onError(err);
    }
  }

  // Stop listening: whatever was heard so far comes back through onFinal.
  function stop() {
    const s = session;
    if (!s || s.done) return;
    stopAudio(s);
    s.stopAt = performance.now();
    if (s.recognizer) s.recognizer.retrieveFinalResult();
    else finish(s);
  }

  // Continuous mode, for hands-free. In a crowd Vosk hears no silence, so it
  // never ends an utterance by itself: the app ends it here when the words
  // already make an entry. What Vosk then makes of it is dropped.
  function cut() {
    const s = session;
    if (!s || s.done || !s.recognizer) return;
    s.skip = true;
    s.levels = [];
    s.recognizer.retrieveFinalResult();
  }
  // The wake word was just heard: measure the speech level from about here (~1 s back).
  function markStart() { if (session) session.levels = session.levels.slice(-8); }

  window.MunshiOfflineEar = { name: 'vosk', sizeMB: 48, status, prepare, start, stop, cut, markStart, SHOP_WORDS, modelUrl: MODEL_URL };

  // The download control, in the footer: one tap, then Hindi works offline.
  const LABEL = { none: `Offline hearing · ऑफ़लाइन सुनना (48 MB)`, downloading: 'Downloading… · डाउनलोड हो रहा है…',
    ready: 'Offline hearing ready · ऑफ़लाइन तैयार', failed: 'Download failed, tap to retry · फिर से' };
  function mountButton() {
    const foot = document.querySelector('.foot');
    if (!foot || !window.Worker || !window.WebAssembly) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'link';
    b.id = 'offlineEarButton';
    const show = (key) => { b.textContent = LABEL[key]; b.disabled = key === 'downloading' || key === 'ready'; };
    show(status());
    b.addEventListener('click', () => {
      show('downloading');
      prepare().then(() => show('ready'), () => show('failed'));
    });
    foot.appendChild(b);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountButton);
  else mountButton();
  // Warm the model before the first press, so the first words are not lost.
  if (status() === 'ready' && (navigator.onLine === false || /[?&]speech=offline\b/.test(location.search))) {
    prepare().catch(() => {});
  }
})();
