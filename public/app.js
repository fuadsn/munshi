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
    reset: $('resetButton'), storageNote: $('storageNote'),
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
    const key = !SpeechRecognition ? 'micUnsupported' : isBrave ? 'micBrave' : null;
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
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
      state.pending = result.pending;
      state.focus = result.focus;
      state.ledger = { ...state.ledger, ...result.ledger };
      showExchange(result.heard, result.reply, false);
      renderLedger();
      // When the app asked a question, open the mic again for the answer,
      // but only if the person was already talking to it.
      const followUp = result.pending && source === 'voice' ? () => startListening() : null;
      speak(result.reply, followUp);
    } catch (_) {
      showNotice(t('serverError'));
    } finally {
      state.busy = false;
      renderMic();
    }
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

  // ---------- events ----------

  function setLanguage(lang) {
    if (!LANGS.includes(lang)) return;
    state.lang = lang;
    state.pending = null;
    stopListening();
    if (synth) synth.cancel();
    try { localStorage.setItem('munshi.lang', lang); } catch (_) { /* private mode */ }
    renderStaticText();
    renderLedger();
    showVoiceSupportNotice();
  }

  el.mic.addEventListener('click', startListening);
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
      startListening();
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
