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
    if (li.classList.contains('is-focus')) details.open = true;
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

  async function api(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // `state` is ignored by a server that stores the ledger itself.
      body: JSON.stringify({ ...body, state: state.store }),
    });
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      try { error.data = await res.json(); } catch (_) { error.data = null; }
      throw error;
    }
    const data = await res.json();
    state.storage = data.storage === 'browser' ? 'browser' : 'server';
    if (state.storage === 'browser') {
      state.store = data.state;
      try { localStorage.setItem(STORE_KEY, JSON.stringify(data.state)); } catch (_) { /* private mode: kept in memory */ }
    }
    return data;
  }

  async function loadLedger() {
    try {
      const data = await api('/api/ledger', {});
      state.ledger = data;
      state.speech = data.speech && data.speech.server && canRecord() ? 'server' : 'browser';
      el.shopName.textContent = data.shopName;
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

  const SPEECH_LEVEL = 0.012;    // loudness that counts as someone speaking
  const MIN_RECORDING_MS = 400;  // shorter than this is a slip of the finger
  const SILENCE_MS = 1200;       // stop this long after they finish
  const NO_SPEECH_MS = 6000;     // give up if nobody speaks
  const MAX_RECORDING_MS = 15000;

  function canRecord() {
    return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  }

  function stopRecording(byHand) {
    const rec = state.recorder;
    if (!rec || rec.media.state === 'inactive') return;
    // A tap on the mic means "I am done": send it even if the loudness meter
    // never fired (a quiet voice or a quiet microphone).
    if (byHand && performance.now() - rec.startedAt > MIN_RECORDING_MS) rec.spoke = true;
    rec.media.stop();
  }

  async function startRecording() {
    if (state.listening) { stopRecording(true); return; }
    if (state.busy) return;
    if (synth) synth.cancel();
    showNotice('');

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (err) {
      showNotice(t(err && err.name === 'NotFoundError' ? 'micMissing' : 'micBlocked'));
      el.typing.open = true;
      return;
    }

    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
      .find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const media = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
    const startedAt = performance.now();
    const rec = { media, chunks: [], spoke: false, timer: null, context: null, startedAt };
    state.recorder = rec;

    media.ondataavailable = (event) => { if (event.data && event.data.size) rec.chunks.push(event.data); };
    media.onstop = () => {
      clearTimeout(rec.timer);
      stream.getTracks().forEach((track) => track.stop());
      if (rec.context) rec.context.close().catch(() => {});
      state.recorder = null;
      state.listening = false;
      renderMic();
      if (!rec.spoke || !rec.chunks.length) { showNotice(t('micNoSpeech')); return; }
      submitVoice(new Blob(rec.chunks, { type: media.mimeType || mime || 'audio/webm' }));
    };

    // Watch the loudness so the recording ends by itself when they stop talking.
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      rec.context = new AudioContextClass();
      const analyser = rec.context.createAnalyser();
      analyser.fftSize = 2048;
      rec.context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let lastLoud = startedAt;
      const watch = () => {
        if (media.state === 'inactive') return;
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
        const now = performance.now();
        if (Math.sqrt(sum / samples.length) > SPEECH_LEVEL) { rec.spoke = true; lastLoud = now; }
        const finished = rec.spoke && now - lastLoud > SILENCE_MS;
        const nobodySpoke = !rec.spoke && now - startedAt > NO_SPEECH_MS;
        if (finished || nobodySpoke || now - startedAt > MAX_RECORDING_MS) { stopRecording(false); return; }
        rec.timer = setTimeout(watch, 50);
      };
      watch();
    } else {
      // No loudness meter: record until the mic is tapped again or time runs out.
      rec.spoke = true;
      rec.timer = setTimeout(() => stopRecording(false), MAX_RECORDING_MS);
    }

    media.start();
    state.listening = true;
    renderMic();
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  async function submitVoice(blob) {
    if (state.busy) return;
    state.busy = true;
    state.lastSource = 'voice';
    renderMic();
    try {
      const result = await api('/api/voice', {
        audio: await blobToBase64(blob), mime: blob.type, lang: state.lang, pending: state.pending,
      });
      if (result.action === 'no_speech') { showNotice(t('micNoSpeech')); return; }
      applyResult(result, 'voice');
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
    if (state.recorder) { state.recorder.chunks.length = 0; state.recorder.spoke = false; stopRecording(false); }
    if (synth) synth.cancel();
    try { localStorage.setItem('munshi.lang', lang); } catch (_) { /* private mode */ }
    renderStaticText();
    renderLedger();
    showVoiceSupportNotice();
  }

  el.mic.addEventListener('click', useMic);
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
