/* Munshi front end: microphone in, spoken reply out, ledger on screen. */
(() => {
  'use strict';

  const I18N = window.MUNSHI_I18N;
  const LANGS = Object.keys(I18N);
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis || null;
  // Brave ships the speech recognition API but no speech service behind it,
  // so every attempt ends in a "network" error even when the internet is fine.
  const isBrave = Boolean(navigator.brave);

  const state = {
    lang: 'hi',
    pending: null,       // unfinished entry the app asked a question about
    listening: false,
    busy: false,
    speakOn: true,
    ledger: null,
    focus: null,         // customer to highlight after an action
    recognition: null,
    lastSource: null,    // 'voice' | 'typed' | 'chip'
    storage: 'server',   // 'browser' on hosts with no disk: the ledger lives here
    store: null,         // the ledger data this browser holds in that mode
    speech: 'browser',   // 'server' when the server has a speech key: record and upload
    recorder: null,      // the recording in progress in that mode
    opening: false,      // waiting for the browser to hand over the microphone
    rev: 0,              // goes up every time the ledger changes
  };

  const STORE_KEY = 'munshi.ledger';
  try { state.store = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (_) { state.store = null; }

  const $ = (id) => document.getElementById(id);
  const el = {
    shopName: $('shopName'), langSwitch: $('langSwitch'), mic: $('micButton'), micLabel: $('micLabel'),
    micStatus: $('micStatus'), exchange: $('exchange'), heard: $('heardText'), reply: $('replyText'),
    notice: $('notice'), chips: $('chips'), typing: $('typing'), typeForm: $('typeForm'),
    typeInput: $('typeInput'), speakToggle: $('speakToggle'), total: $('totalAmount'), totalSub: $('totalSub'),
    undo: $('undoButton'), demoNote: $('demoNote'), customers: $('customers'), recent: $('recent'),
    reset: $('resetButton'), storageNote: $('storageNote'), footNote: $('footNote'),
  };

  const t = (key, ...args) => {
    const value = I18N[state.lang][key];
    return typeof value === 'function' ? value(...args) : value;
  };

  const rupees = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

  function timeAgo(iso) {
    const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
    const steps = [['day', 86400], ['hour', 3600], ['minute', 60]];
    try {
      const fmt = new Intl.RelativeTimeFormat(state.lang, { numeric: 'auto' });
      for (const [unit, size] of steps) {
        if (Math.abs(seconds) >= size) return fmt.format(Math.round(seconds / size), unit);
      }
      return fmt.format(0, 'minute');
    } catch (_) {
      return new Date(iso).toLocaleString();
    }
  }

  // First visible letter of a name. In Indic scripts that is a whole syllable
  // ("कि" in "किरण"), not just the first code point.
  function firstLetter(name) {
    try {
      const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name);
      for (const part of segments) return part.segment.toUpperCase();
    } catch (_) { /* older browsers */ }
    return (Array.from(name)[0] || '?').toUpperCase();
  }

  function node(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // ---------- rendering ----------

  function renderStaticText() {
    document.documentElement.lang = state.lang;
    document.querySelectorAll('[data-i18n]').forEach((n) => { n.textContent = t(n.dataset.i18n); });
    el.footNote.textContent = t(state.speech === 'server' ? 'footNoteServer' : 'footNoteBrowser');
    el.storageNote.hidden = state.storage !== 'browser';
    el.typeInput.placeholder = t('typePlaceholder');
    el.langSwitch.querySelectorAll('button').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.lang === state.lang));
    });
    el.chips.replaceChildren(...t('examples').map((text) => {
      const chip = node('button', 'chip', text);
      chip.type = 'button';
      chip.addEventListener('click', () => submitUtterance(text, [], 'chip'));
      return chip;
    }));
    renderMic();
  }

  function renderMic() {
    el.mic.classList.toggle('is-listening', state.listening);
    el.mic.classList.toggle('is-busy', state.busy);
    el.mic.setAttribute('aria-pressed', String(state.listening));
    const status = state.listening ? t('listening') : state.busy ? t('working') : t('tapToSpeak');
    el.micStatus.textContent = status;
    el.micLabel.textContent = state.listening ? t('tapToStop') : t('tapToSpeak');
  }

  function entryRow(entry, showName) {
    const li = node('li', `entry entry-${entry.type}`);
    const sign = entry.type === 'credit' ? '+' : '−';
    const main = node('div', 'entry-main');
    main.append(
      node('span', 'badge', t(entry.type)),
      node('span', 'entry-name', showName ? entry.name : ''),
      node('span', 'entry-amount', `${sign} ${rupees(entry.amount)}`),
    );
    const meta = node('div', 'entry-meta');
    meta.append(node('span', 'entry-time', timeAgo(entry.at)));
    if (entry.heard) meta.append(node('span', 'entry-heard', `“${entry.heard}”`));
    li.append(main, meta);
    return li;
  }

  function customerRow(customer) {
    const li = node('li', 'customer');
    if (state.focus && customer.name === state.focus) li.classList.add('is-focus');
    const details = node('details');
    const summary = node('summary');
    const avatar = node('span', 'avatar', firstLetter(customer.name));
    const name = node('span', 'customer-name', customer.name);

    let label = t('settled');
    let cls = 'pill pill-settled';
    if (customer.balance > 0) { label = `${rupees(customer.balance)} ${t('owes')}`; cls = 'pill pill-owes'; }
    if (customer.balance < 0) { label = `${rupees(-customer.balance)} ${t('advance')}`; cls = 'pill pill-advance'; }

    summary.append(avatar, name, node('span', cls, label));
    const list = node('ul', 'entries nested');
    customer.entries.forEach((e) => list.append(entryRow(e, false)));
    details.append(summary, list);
    li.append(details);
    return li;
  }

  function renderLedger() {
    const ledger = state.ledger;
    if (!ledger) return;
    el.total.textContent = rupees(ledger.summary.totalOutstanding);
    el.totalSub.textContent = t('owingCount', ledger.summary.customersWithDues);
    el.undo.disabled = ledger.summary.entryCount === 0;

    el.demoNote.hidden = !ledger.demo;
    el.demoNote.textContent = ledger.demo ? t('demoNote') : '';

    el.customers.replaceChildren(...(ledger.customers.length
      ? ledger.customers.map(customerRow)
      : [node('li', 'empty', t('noCustomers'))]));
    el.recent.replaceChildren(...(ledger.recent.length
      ? ledger.recent.map((e) => entryRow(e, true))
      : [node('li', 'empty', t('noEntries'))]));
  }

  function showExchange(heard, replyText, interim) {
    el.exchange.hidden = false;
    el.heard.textContent = heard;
    el.heard.classList.toggle('interim', Boolean(interim));
    el.reply.textContent = replyText || '';
  }

  function showNotice(text) {
    el.notice.hidden = !text;
    el.notice.textContent = text || '';
  }

  // Shown up front when this browser cannot do voice input at all.
  function showVoiceSupportNotice() {
    let key = null;
    if (state.speech !== 'server') key = !SpeechRecognition ? 'micUnsupported' : isBrave ? 'micBrave' : null;
    showNotice(key ? t(key) : '');
    if (key) el.typing.open = true;
  }

  // ---------- talking to the server ----------

  // Ask the server, without keeping anything it says.
  async function post(path, body, signal) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // `state` is ignored by a server that stores the ledger itself.
      body: JSON.stringify({ ...body, state: state.store }),
      signal,
    });
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      try { error.data = await res.json(); } catch (_) { error.data = null; }
      throw error;
    }
    return res.json();
  }

  // Keep an answer: on hosts with no disk the ledger it carries is now the ledger.
  function adopt(data) {
    state.rev += 1;
    state.storage = data.storage === 'browser' ? 'browser' : 'server';
    if (state.storage === 'browser') {
      state.store = data.state;
      try { localStorage.setItem(STORE_KEY, JSON.stringify(data.state)); } catch (_) { /* private mode: kept in memory */ }
    }
    return data;
  }

  const api = async (path, body) => adopt(await post(path, body));

  async function loadLedger() {
    try {
      const data = await api('/api/ledger', {});
      state.ledger = data;
      state.speech = data.speech && data.speech.server && canRecord() ? 'server' : 'browser';
      el.shopName.textContent = data.shopName;
      warmServer();
      return data;
    } catch (_) {
      showNotice(t('serverError'));
      return null;
    }
  }

  async function submitUtterance(text, alternatives, source) {
    const clean = (text || '').trim();
    if (!clean || state.busy) return;
    state.busy = true;
    state.lastSource = source;
    showNotice('');
    showExchange(clean, '', false);
    renderMic();
    try {
      const result = await api('/api/utterance', {
        text: clean, alternatives, lang: state.lang, pending: state.pending,
      });
      applyResult(result, source);
    } catch (_) {
      showNotice(t('serverError'));
    } finally {
      state.busy = false;
      renderMic();
    }
  }

  function applyResult(result, source) {
    state.pending = result.pending;
    state.focus = result.focus;
    state.ledger = { ...state.ledger, ...result.ledger };
    showExchange(result.heard, result.reply, false);
    renderLedger();
    // When the app asked a question, open the mic again for the answer,
    // but only if the person was already talking to it.
    const followUp = result.pending && source === 'voice' ? () => useMic() : null;
    speak(result.reply, followUp);
  }

  // ---------- speech out ----------

  function pickVoice(langCode) {
    if (!synth) return { voice: null, known: false };
    const voices = synth.getVoices();
    if (!voices.length) return { voice: null, known: false };
    const want = langCode.toLowerCase();
    const norm = (v) => v.lang.replace('_', '-').toLowerCase();
    const voice = voices.find((v) => norm(v) === want) || voices.find((v) => norm(v).startsWith(want.slice(0, 2)));
    return { voice: voice || null, known: true };
  }

  function speak(text, onDone) {
    const finish = () => { if (onDone) onDone(); };
    if (!synth || !state.speakOn || !text) { if (onDone) setTimeout(finish, 400); return; }
    const langCode = t('speech');
    const { voice, known } = pickVoice(langCode);
    if (known && !voice) {
      // Reading Malayalam with an English voice is worse than staying quiet.
      showNotice(t('noVoice'));
      if (onDone) setTimeout(finish, 400);
      return;
    }
    let called = false;
    const once = () => { if (!called) { called = true; finish(); } };
    try {
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = langCode;
      if (voice) utterance.voice = voice;
      utterance.rate = 0.95;
      utterance.onend = once;
      utterance.onerror = once;
      synth.speak(utterance);
    } catch (_) {
      // A broken speech engine must never block the ledger: the reply is on screen.
      once();
    }
  }

  // ---------- speech in ----------

  const MIC_ERRORS = {
    'not-allowed': 'micBlocked',
    'service-not-allowed': 'micBlocked',
    'no-speech': 'micNoSpeech',
    network: 'micNetwork',
    'audio-capture': 'micMissing',
  };

  function stopListening() {
    if (state.recognition) {
      try { state.recognition.stop(); } catch (_) { /* already stopped */ }
    }
  }

  function startListening() {
    if (!SpeechRecognition) {
      showNotice(t('micUnsupported'));
      el.typing.open = true;
      el.typeInput.focus();
      return;
    }
    if (state.listening) { stopListening(); return; }
    if (state.busy) return;
    if (synth) synth.cancel();
    showNotice('');

    const recognition = new SpeechRecognition();
    recognition.lang = t('speech');
    recognition.interimResults = true;
    recognition.maxAlternatives = 4;
    recognition.continuous = false;
    let sent = false;
    let heardAnything = false;
    let failed = false;

    recognition.onstart = () => { state.listening = true; renderMic(); };
    recognition.onresult = (event) => {
      const result = event.results[event.results.length - 1];
      const best = result[0].transcript.trim();
      heardAnything = true;
      showExchange(best, '', !result.isFinal);
      if (result.isFinal && !sent) {
        sent = true;
        const alternatives = Array.from(result).slice(1).map((a) => a.transcript.trim());
        submitUtterance(best, alternatives, 'voice');
      }
    };
    recognition.onerror = (event) => {
      let key = MIC_ERRORS[event.error];
      if (key === 'micNetwork' && isBrave) key = 'micBrave';
      failed = true;
      if (key) showNotice(t(key));
      if (key && key !== 'micNoSpeech') el.typing.open = true;
    };
    recognition.onend = () => {
      state.listening = false;
      state.recognition = null;
      // The recogniser can stop without a result or an error (silence, a tab
      // switch). Never leave the person looking at a mic that did nothing.
      if (!heardAnything && !failed) showNotice(t('micNoSpeech'));
      renderMic();
    };

    state.recognition = recognition;
    try {
      recognition.start();
    } catch (_) {
      state.recognition = null;
      showNotice(t('micBlocked'));
    }
  }

  // ---------- speech in, server side: record the sentence and upload it ----------
  // Used when the server has a speech key. Works in every browser that can record.
  //
  // Speed is the point of this section. Three things keep the wait short:
  //   1. The recording ends by itself about 0.8 s after the last word (vad.js
  //      decides, and follows the room's noise instead of a fixed loudness).
  //   2. At the first clear pause the sentence so far is already sent off. If
  //      the speaker says nothing more, that answer is used, so the 0.8 s wait
  //      and the trip to the server overlap instead of adding up.
  //   3. The microphone and the server are woken up when the mic button is
  //      pressed, not when the sentence is ready.
  // Being fast must never mean answering half a sentence: a recording is only
  // sent if real speech was heard in it, and an early answer is only used if
  // there was no sound at all after it.

  const VAD = window.MunshiVAD;
  const MIN_RECORDING_MS = 400;  // shorter than this is a slip of the finger
  const LEVEL_EVERY_MS = 30;     // how often the loudness is read
  const SOUND_LEVEL = 0.006;     // loudness that means "there was some sound"
  const MAX_EARLY_SENDS = 3;     // per sentence, so a hesitant speaker does not flood the server
  const MAX_AUTO_RETRIES = 1;    // times the mic reopens by itself after a noise was taken for speech
  const MIC_WARM_MS = 20000;     // on a computer, keep the mic ready this long for the next sentence
  const WARM_EVERY_MS = 20000;
  // On phones an open microphone changes how the spoken reply sounds, so there
  // the mic is closed again after every sentence.
  const isPhone = Boolean(navigator.userAgentData && navigator.userAgentData.mobile)
    || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1); // iPad

  function canRecord() {
    return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  }

  // --- the microphone, kept open between sentences where that is safe ---

  const mic = { stream: null, opening: null, context: null, analyser: null, samples: null, timer: null };

  function micIsLive() {
    return Boolean(mic.stream) && mic.stream.getAudioTracks().some((track) => track.readyState === 'live');
  }

  function openMic() {
    clearTimeout(mic.timer);
    if (micIsLive()) return Promise.resolve(mic.stream);
    if (mic.opening) return mic.opening;
    releaseMic();
    mic.opening = navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    }).then((stream) => {
      mic.stream = stream;
      // A loudness meter on the same stream, so the recording can end by itself.
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass && VAD) {
        try {
          mic.context = new AudioContextClass();
          mic.analyser = mic.context.createAnalyser();
          mic.analyser.fftSize = 2048;
          mic.context.createMediaStreamSource(stream).connect(mic.analyser);
          mic.samples = new Float32Array(mic.analyser.fftSize);
        } catch (_) {
          mic.context = null; mic.analyser = null; mic.samples = null;
        }
      }
      return stream;
    }).finally(() => { mic.opening = null; });
    return mic.opening;
  }

  function releaseMic() {
    clearTimeout(mic.timer);
    if (mic.stream) mic.stream.getTracks().forEach((track) => track.stop());
    if (mic.context) mic.context.close().catch(() => {});
    mic.stream = null; mic.context = null; mic.analyser = null; mic.samples = null;
  }

  function releaseMicLater(after) {
    clearTimeout(mic.timer);
    mic.timer = setTimeout(() => { if (!state.recorder && !state.opening) releaseMic(); }, after);
  }

  // After a sentence: close the mic (phones) or keep it ready for a while.
  function restMic() {
    if (isPhone) releaseMic();
    else releaseMicLater(MIC_WARM_MS);
  }

  // --- the server, woken up before the sentence arrives ---

  let lastVoiceCall = -Infinity;

  function warmServer() {
    if (state.speech !== 'server' || performance.now() - lastVoiceCall < WARM_EVERY_MS) return;
    lastVoiceCall = performance.now();
    fetch('/api/voice', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"warm":true}',
    }).catch(() => { /* only a head start: the real request will report any problem */ });
  }

  // Pressing the mic button (before the click lands) is enough to start getting ready.
  function getReady() {
    if (state.speech !== 'server' || state.listening || state.busy || state.opening) return;
    warmServer();
    // If the press never becomes a click, the mic is closed again shortly.
    openMic().then(() => { if (!state.recorder && !state.opening) releaseMicLater(4000); }, () => {});
  }

  // --- one recording ---

  function stopRecording(byHand) {
    const rec = state.recorder;
    if (!rec || rec.media.state === 'inactive') return;
    // A tap on the mic means "I am done": send it even if no clear speech was
    // found (a quiet voice or a quiet microphone), but not if there was
    // nothing but silence. An empty recording gets a made-up answer from the
    // speech service.
    if (byHand && !rec.spoke && performance.now() - rec.startedAt > MIN_RECORDING_MS) {
      rec.spoke = !rec.detector || rec.detector.state().loudest > SOUND_LEVEL;
    }
    rec.media.stop();
  }

  function cancelRecording() {
    const rec = state.recorder;
    if (!rec) return;
    rec.cancelled = true;
    dropEarly(rec);
    if (rec.media.state !== 'inactive') rec.media.stop();
  }

  // The sentence so far, sent at the first pause (see point 2 above).
  function requestEarly(rec) {
    if (!rec.canSendEarly || rec.earlySends >= MAX_EARLY_SENDS || rec.media.state !== 'recording') return;
    rec.wantSnapshot = true;
    try { rec.media.requestData(); } catch (_) { rec.wantSnapshot = false; }
  }

  function sendEarly(rec) {
    dropEarly(rec);
    if (!rec.chunks.length) return;
    rec.earlySends += 1;
    lastVoiceCall = performance.now();
    const blob = new Blob(rec.chunks, { type: rec.mime });
    const controller = new AbortController();
    const early = { controller, rev: state.rev, lang: state.lang };
    // Nothing is kept from this answer unless the sentence really ended here.
    early.outcome = blobToBase64(blob)
      .then((audio) => post('/api/voice', {
        audio, mime: blob.type, lang: state.lang, pending: state.pending, dryRun: true,
      }, controller.signal))
      .then((data) => ({ data }), (error) => ({ error }));
    rec.early = early;
  }

  function dropEarly(rec) {
    rec.wantSnapshot = false;
    if (rec.early) { rec.early.controller.abort(); rec.early = null; }
  }

  function watchLoudness(rec) {
    if (!mic.analyser) {
      // No loudness meter: record until the mic is tapped again or time runs out.
      rec.spoke = true;
      rec.timer = setTimeout(() => stopRecording(false), VAD ? VAD.DEFAULTS.maxMs : 12000);
      return;
    }
    if (mic.context.state === 'suspended') mic.context.resume().catch(() => {});
    const detector = VAD.createEndpointer();
    rec.detector = detector;
    const tick = () => {
      if (rec.media.state === 'inactive') return;
      const now = performance.now();
      if (mic.context.state !== 'running') {
        // The browser has not started the loudness meter. Wait a moment, then
        // carry on without it: the mic is tapped again to finish.
        if (now - rec.startedAt > 600) {
          rec.spoke = true;
          rec.timer = setTimeout(() => stopRecording(false), VAD.DEFAULTS.maxMs);
          return;
        }
        rec.timer = setTimeout(tick, LEVEL_EVERY_MS);
        return;
      }
      mic.analyser.getFloatTimeDomainData(mic.samples);
      const events = detector.push(VAD.loudness(mic.samples), now);
      for (const event of events) {
        if (event === 'start') rec.spoke = true;
        if (event === 'start' || event === 'resume') rec.spokeUntil = null;
        if (event === 'early') { rec.spokeUntil = detector.state().lastLoud; requestEarly(rec); }
        // They carried on, or there was a faint sound after the pause: what
        // was sent early may be missing the end of the sentence.
        if (event === 'resume' || event === 'murmur') dropEarly(rec);
        if (event === 'nospeech' || event === 'max') {
          // No clear sentence was found. If there was sound all along (a noisy
          // shop), let the speech service decide instead of giving up.
          if (!rec.spoke && detector.state().average > SOUND_LEVEL) rec.spoke = true;
        }
        if (event === 'done' || event === 'nospeech' || event === 'max') { stopRecording(false); return; }
      }
      rec.timer = setTimeout(tick, LEVEL_EVERY_MS);
    };
    tick();
  }

  let autoRetries = 0;

  /** @param {boolean} [again] true when the app reopens the mic by itself after a false start */
  async function startRecording(again) {
    if (state.listening) { stopRecording(true); return; }
    if (state.busy || state.opening) return;
    if (again !== true) autoRetries = 0;
    if (synth) synth.cancel();
    showNotice('');
    warmServer();

    let stream;
    state.opening = true;
    try {
      stream = await openMic();
    } catch (err) {
      showNotice(t(err && err.name === 'NotFoundError' ? 'micMissing' : 'micBlocked'));
      el.typing.open = true;
      return;
    } finally {
      state.opening = false;
    }

    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
      .find((m) => MediaRecorder.isTypeSupported(m)) || '';
    let media;
    try {
      media = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
    } catch (_) {
      releaseMic();
      showNotice(t('micBlocked'));
      el.typing.open = true;
      return;
    }
    const rec = {
      media,
      mime: media.mimeType || mime || 'audio/webm',
      chunks: [],
      spoke: false,
      cancelled: false,
      timer: null,
      startedAt: performance.now(),
      detector: null,        // the end-of-speech detector, while there is a loudness meter
      spokeUntil: null,      // when the last word ended, to measure how long the answer took
      early: null,           // the request sent at the first pause, if still good
      earlySends: 0,
      wantSnapshot: false,
      // A recording cut off part-way is only a valid file in these formats.
      canSendEarly: Boolean(VAD) && /webm|ogg/.test(media.mimeType || mime),
    };
    state.recorder = rec;

    media.ondataavailable = (event) => {
      if (event.data && event.data.size) rec.chunks.push(event.data);
      if (rec.wantSnapshot) { rec.wantSnapshot = false; sendEarly(rec); }
    };
    media.onstop = () => {
      clearTimeout(rec.timer);
      rec.wantSnapshot = false;
      restMic();
      state.recorder = null;
      state.listening = false;
      const early = rec.early;
      rec.early = null;
      if (rec.cancelled || !rec.spoke || !rec.chunks.length) {
        if (early) early.controller.abort();
        renderMic();
        if (!rec.cancelled) showNotice(t('micNoSpeech'));
        return;
      }
      submitVoice(new Blob(rec.chunks, { type: rec.mime }), early, rec.spokeUntil);
    };

    media.start();
    state.listening = true;
    renderMic();
    // Only after start(): the loudness watcher stops as soon as the recorder is idle.
    watchLoudness(rec);
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  /**
   * @param {Blob} blob        the whole recording
   * @param {object|null} early the request already sent at the first pause
   * @param {number|null} spokeUntil when the last word ended
   */
  async function submitVoice(blob, early, spokeUntil) {
    if (state.busy) { if (early) early.controller.abort(); return; }
    state.busy = true;
    state.lastSource = 'voice';
    renderMic();
    lastVoiceCall = performance.now();
    let reopen = false;
    try {
      let result = null;
      let usedEarly = false;
      // The early answer counts only if nothing changed while it was on its way.
      if (early && early.rev === state.rev && early.lang === state.lang) {
        const { data } = await early.outcome;
        if (data && data.action === 'no_speech') {
          // Nothing was said, and there was no sound after this was sent, so
          // the whole recording holds nothing more. (Nothing to keep either.)
          result = data;
        } else if (data) {
          usedEarly = true;
          // A server that keeps the ledger itself only listened: now it writes.
          result = data.dryRun
            ? await api('/api/utterance', { text: data.heard, alternatives: [], lang: state.lang, pending: state.pending })
            : adopt(data);
          if (data.timing) result.timing = data.timing;
        }
      } else if (early) {
        early.controller.abort();
      }
      if (!result) {
        result = await api('/api/voice', {
          audio: await blobToBase64(blob), mime: blob.type, lang: state.lang, pending: state.pending,
        });
      }
      if (result.action === 'no_speech') {
        // A cough or a rustle was taken for the start of a sentence. Listen
        // again, once, instead of making them tap a second time.
        if (autoRetries < MAX_AUTO_RETRIES) { autoRetries += 1; reopen = true; } else showNotice(t('micNoSpeech'));
        return;
      }
      applyResult(result, 'voice');
      if (spokeUntil !== null) {
        // For anyone tuning the speed: last word to answer on screen.
        console.debug('[munshi] voice', JSON.stringify({
          answerMs: Math.round(performance.now() - spokeUntil), early: usedEarly, ...(result.timing || {}),
        }));
      }
    } catch (err) {
      // The speech service failed. Say why, and fall back to the browser's own
      // speech recognition where there is one, so the mic keeps working.
      const reason = err.data && err.data.reason;
      const canFallBack = Boolean(SpeechRecognition) && !isBrave;
      if (canFallBack) state.speech = 'browser';
      const specific = { invalid_key: 'speechKeyRejected', no_credit: 'speechNoCredit' }[reason];
      showNotice(`${t(specific || 'speechFailed')} ${t(canFallBack ? 'speechFallback' : 'speechTypeInstead')}`);
      if (!canFallBack) el.typing.open = true;
      renderStaticText();
    } finally {
      state.busy = false;
      renderMic();
    }
    if (reopen) startRecording(true);
  }

  // The mic button: record for the server, or use the browser's speech engine.
  function useMic() {
    if (state.speech === 'server') startRecording();
    else startListening();
  }

  // ---------- events ----------

  function setLanguage(lang) {
    if (!LANGS.includes(lang)) return;
    state.lang = lang;
    state.pending = null;
    stopListening();
    cancelRecording();
    if (synth) synth.cancel();
    try { localStorage.setItem('munshi.lang', lang); } catch (_) { /* private mode */ }
    renderStaticText();
    renderLedger();
    showVoiceSupportNotice();
  }

  el.mic.addEventListener('click', useMic);
  el.mic.addEventListener('pointerdown', getReady);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !state.recorder) releaseMic();
  });
  el.langSwitch.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-lang]');
    if (button) setLanguage(button.dataset.lang);
  });
  el.typeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = el.typeInput.value;
    el.typeInput.value = '';
    submitUtterance(text, [], 'typed');
  });
  el.speakToggle.addEventListener('change', () => {
    state.speakOn = el.speakToggle.checked;
    if (!state.speakOn && synth) synth.cancel();
  });
  el.undo.addEventListener('click', async () => {
    try {
      const result = await api('/api/undo', { lang: state.lang });
      state.ledger = { ...state.ledger, ...result.ledger };
      state.pending = null;
      state.focus = null;
      showExchange(t('undoLast'), result.reply, false);
      renderLedger();
      speak(result.reply);
    } catch (_) {
      showNotice(t('serverError'));
    }
  });
  el.reset.addEventListener('click', async () => {
    if (!window.confirm(t('confirmReset'))) return;
    try {
      const result = await api('/api/reset', { confirm: true });
      state.ledger = { ...state.ledger, ...result.ledger };
      state.pending = null;
      state.focus = null;
      el.exchange.hidden = true;
      renderLedger();
    } catch (_) {
      showNotice(t('serverError'));
    }
  });
  document.addEventListener('keydown', (event) => {
    const typingNow = /^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY)$/.test(document.activeElement.tagName);
    if (event.code === 'Space' && !typingNow && !event.repeat) {
      event.preventDefault();
      useMic();
    }
  });
  if (synth && typeof synth.addEventListener === 'function') {
    synth.addEventListener('voiceschanged', () => {}); // makes Chrome load its voice list early
  }

  // ---------- start ----------

  (async function init() {
    let saved = null;
    try { saved = localStorage.getItem('munshi.lang'); } catch (_) { /* private mode */ }
    const data = await loadLedger();
    state.lang = LANGS.includes(saved) ? saved : (data && LANGS.includes(data.defaultLang) ? data.defaultLang : 'hi');
    renderStaticText();
    renderLedger();
    showVoiceSupportNotice();
  })();
})();
