/* Munshi front end: microphone in, spoken reply out, ledger on screen. */
(() => {
  'use strict';

  const I18N = window.MUNSHI_I18N;
  const LANGS = Object.keys(I18N);
  let SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis || null;
  // Brave ships the speech recognition API but no speech service behind it,
  // so every attempt ends in a "network" error even when the internet is fine.
  const isBrave = Boolean(navigator.brave);
  // On iPhones and iPads every browser is Safari underneath, and its recogniser
  // gives no useful partial results; desktop Safari's is no better.
  const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const isSafari = /^((?!chrome|chromium|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent);

  // Sarvam (saaras) hears Hindi and Hinglish far better than the browser, and is
  // told the shop's customer names. `?speech=browser` keeps Chrome's own recogniser.
  const STREAM_DEFAULT = true;

  /**
   * Which ear to use. Chrome and Edge (desktop and Android): the browser's own
   * recogniser, which hears the sentence as it is spoken. iOS, Safari, Firefox,
   * Brave: record and send it to the server. `?speech=stream|server|browser` overrides.
   */
  const EAR_KEY = 'munshi.ear';
  const isDesktop = () => typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 900px)').matches;

  function chooseSpeech() {
    let want = null;
    try { want = new URLSearchParams(window.location.search).get('speech'); } catch (_) { /* old browser */ }
    // The desktop's Chrome | Sarvam switch.
    if (!want && isDesktop()) { try { want = localStorage.getItem(EAR_KEY); } catch (_) { /* private mode */ } }
    const ear = window.MunshiOfflineEar;
    if (ear && (want === 'offline' || (navigator.onLine === false && ear.status() === 'ready'))) return 'offline';
    const stream = window.MunshiStreamEar && window.MunshiStreamEar.status() === 'ready';
    if (want === 'stream' && stream) return 'stream';
    if (want === 'server' && state.serverSpeech) return 'server';
    if (want === 'browser' && SpeechRecognition) return 'browser';
    if (STREAM_DEFAULT && state.serverSpeech && stream && navigator.onLine !== false) return 'stream';
    if (SpeechRecognition && !isBrave && !isIOS && !isSafari) return 'browser';
    return state.serverSpeech ? 'server' : 'browser';
  }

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
    speech: 'browser',   // 'server': record and upload (see chooseSpeech)
    serverSpeech: false, // the server has a speech key and this browser can record
    recorder: null,      // the recording in progress in that mode
    opening: false,      // waiting for the browser to hand over the microphone
    rev: 0,              // goes up every time the ledger changes
  };

  const STORE_KEY = 'munshi.ledger';
  try { state.store = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (_) { state.store = null; }
  const onboarding = window.MunshiOnboarding;
  let settingUp = false;
  let deviceOnly = Boolean(state.store?.deviceOnly);
  let firstSetupId = null;

  // "Your shop": name and UPI ID, under their own key so "Start fresh" keeps them.
  const SHOP_KEY = 'munshi.shop';
  const { UPI_ID } = window.MunshiUpi;
  let shop = {};
  try { shop = JSON.parse(localStorage.getItem(SHOP_KEY) || '{}') || {}; } catch (_) { shop = {}; }
  let serverShopName = '';
  // For the engine: the name that signs a reminder, and the UPI ID that adds a pay link.
  const shopInput = () => ({
    ...(shop.name ? { shopName: shop.name } : {}),
    ...(shop.upi && UPI_ID.test(shop.upi) ? { upiId: shop.upi, payBase: location.origin } : {}),
  });

  const $ = (id) => document.getElementById(id);
  const el = {
    shopName: $('shopName'), langSwitch: $('langSwitch'), mic: $('micButton'), micLabel: $('micLabel'),
    micStatus: $('micStatus'), exchange: $('exchange'), heard: $('heardText'), reply: $('replyText'),
    notice: $('notice'), chips: $('chips'), typing: $('typing'), typeForm: $('typeForm'),
    typeInput: $('typeInput'), speakToggle: $('speakToggle'), total: $('totalAmount'), totalSub: $('totalSub'),
    undo: $('undoButton'), demoNote: $('demoNote'), customers: $('customers'), recent: $('recent'),
    reset: $('resetButton'), storageNote: $('storageNote'), footNote: $('footNote'),
    shopForm: $('shopForm'), shopSummary: $('shopSummary'), shopSaved: $('shopSaved'),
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

  const emit = (name, detail) => { try { document.dispatchEvent(new CustomEvent('munshi:' + name, { detail })); } catch (_) { /* the view is optional */ } };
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
    el.footNote.textContent = t(state.speech === 'server' ? 'footNoteServer'
      : state.serverSpeech ? 'footNoteBrowserBackup' : 'footNoteBrowser');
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

  let micWasOn = false;
  function renderMic() {
    // A soft beep as the mic opens, unless replies are muted.
    if (state.listening && !micWasOn && state.speakOn) {
      try { if (window.MunshiCard && window.MunshiCard.chime) window.MunshiCard.chime('open'); } catch (_) { /* no sound is fine */ }
    }
    if (micWasOn && !state.listening) { micOffAt = now(); checkRoute(); }
    micWasOn = state.listening;
    el.mic.classList.toggle('is-listening', state.listening);
    el.mic.classList.toggle('is-busy', state.busy);
    el.mic.setAttribute('aria-pressed', String(state.listening));
    const status = state.listening ? t('listening') : state.busy ? t('working') : t('tapToSpeak');
    el.micStatus.textContent = status;
    el.micLabel.textContent = state.listening ? t('tapToStop') : t('tapToSpeak');
    emit('mic', { listening: state.listening, busy: state.busy, ear: state.speech });
    syncHandsFree();
  }

  function entryRow(entry, showName) {
    const li = node('li', `entry entry-${entry.type}`);
    const sign = entry.type === 'payment' ? '−' : '+';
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
    warmStream();
    el.total.textContent = rupees(ledger.summary.totalOutstanding);
    el.totalSub.textContent = t('owingCount', ledger.summary.customersWithDues);
    el.undo.disabled = ledger.summary.entryCount === 0;
    emit('ledger', { ledger, focus: state.focus });

    el.demoNote.hidden = !ledger.demo;
    el.demoNote.textContent = ledger.demo ? t('demoNote') : '';

    el.customers.replaceChildren(...(ledger.customers.length
      ? ledger.customers.map(customerRow)
      : [node('li', 'empty', t('noCustomers'))]));
    el.recent.replaceChildren(...(ledger.recent.length
      ? ledger.recent.map((e) => entryRow(e, true))
      : [node('li', 'empty', t('noEntries'))]));
    if (firstSetupId !== null) {
      // Use committed rows, so questions never appear and corrections replace the old amount.
      $('setupEntries').replaceChildren(...ledger.recent
        .filter(e => e.id >= firstSetupId).map(e => entryRow(e, true)));
    }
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
    el.notice.classList.toggle('ready', text === t('setupReady'));
  }

  // Shown up front when this browser cannot do voice input at all.
  function showVoiceSupportNotice() {
    let key = null;
    if (state.speech !== 'server' && state.speech !== 'stream') key = !SpeechRecognition ? 'micUnsupported' : isBrave ? 'micBrave' : null;
    showNotice(key ? t(key) : '');
    if (key) el.typing.open = true;
  }

  // ---------- talking to the server ----------

  // Ask the server, without keeping anything it says.
  async function post(path, body, signal) {
    if (settingUp || (deviceOnly && !(path === '/api/voice' && body.dryRun))) {
      throw new Error('This ledger stays on this device');
    }
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // showReminder builds the pay link locally. Neither shop field has
      // to travel with a command. A private ledger stays here too.
      body: JSON.stringify(deviceOnly ? { ...body, pending: null } : { ...body, state: state.store }),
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

  // ---------- the engine in this browser (public/core.js) ----------
  // Used when the ledger lives in this browser anyway (the hosted demo): then
  // understanding and writing a sentence need no network at all. A server that
  // keeps the ledger on its own disk (Docker) is still asked, since only it has the data.

  const core = () => window.MunshiCore || null;
  const useLocal = () => Boolean(core()) && state.storage === 'browser';

  // Run the engine here on `store`, keeping nothing. Throws if core.js fails.
  function engineHere(input, store) {
    // The shop's name signs a payment reminder; its UPI ID adds a pay link.
    const out = core().handle({
      lang: state.lang, pending: state.pending, last: lastCustomer, shopName: el.shopName.textContent, ...shopInput(), ...input,
    }, store);
    // out.result carries `ledger` (the snapshot), like /api/utterance
    if (!out.result || !out.result.ledger || !out.ledgerData) throw new Error('core.js returned no ledger');
    return out;
  }

  // Keep what it wrote. Saving it to this browser (persist) comes after the card.
  function keepHere(out) {
    state.rev += 1;
    state.store = out.ledgerData;
    return out.result;
  }

  const runLocal = (input) => keepHere(engineHere(input, state.store));

  // Another tab of this shop wrote: take its book, so this tab never writes over that entry.
  window.addEventListener('storage', (e) => {
    if (e.key !== STORE_KEY || !e.newValue || state.storage !== 'browser' || !core()) return;
    try {
      state.store = JSON.parse(e.newValue);
      state.ledger = core().handle({ text: '' }, state.store).result.ledger;
      renderLedger();
    } catch (_) { /* keep this tab's copy */ }
  });

  function persist() {
    if (state.storage !== 'browser') return;
    // Only a written balance should switch a disk-backed host to this
    // browser's ledger. Leave an unanswered question out of storage.
    if (firstSetupId !== null && !deviceOnly) {
      if (!state.ledger.recent.some(e => e.id >= firstSetupId)) return;
      deviceOnly = true;
    }
    if (deviceOnly) state.store.deviceOnly = true;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state.store)); } catch (_) { /* private mode: kept in memory */ }
  }

  /** One sentence to a result: here when possible, else on the server. */
  async function understand(text, alternatives, uncertain) {
    const doubt = uncertain ? { uncertain: true } : {};
    if (useLocal()) {
      try {
        return runLocal({ text, alternatives, ...doubt });
      } catch (err) {
        console.warn('[munshi] local engine failed, asking the server', err);
      }
    }
    return api('/api/utterance', { text, alternatives, lang: state.lang, pending: state.pending, last: lastCustomer, ...doubt });
  }

  async function loadLedger() {
    try {
      // Discover storage mode and any pre-existing disk entries without
      // uploading a shop name, UPI ID or the contents of localStorage.
      const response = await fetch('/api/ledger');
      if (!response.ok) throw new Error('Ledger unavailable');
      const data = await response.json();
      if (deviceOnly || (data.storage === 'browser' && state.store && core())) {
        state.storage = 'browser';
        state.ledger = core().handle({ text: '' }, state.store).result.ledger;
      } else if (data.storage === 'browser' && state.store) {
        state.ledger = await api('/api/ledger', {});
      } else {
        state.ledger = adopt(data);
      }
      state.serverSpeech = Boolean(data.speech && data.speech.server && canRecord());
      state.speech = chooseSpeech();
      el.shopName.textContent = data.shopName;
      return data;
    } catch (_) {
      // No network: a ledger this browser already holds still works with the local engine.
      if (core() && state.store) {
        try {
          // An empty sentence changes nothing; its result carries the ledger's snapshot.
          state.ledger = core().handle({ text: '' }, state.store).result.ledger;
          state.storage = 'browser';
          return null;
        } catch (_) { /* fall through to the error */ }
      }
      showNotice(t('serverError'));
      return null;
    }
  }

  // ---------- the entry card (public/card.js) ----------
  // Fills in while the sentence is spoken, turns amber when written (the grace
  // window, when "nahi nahi 300" or "galat" still fixes it), then green.
  // Without card.js the exchange text above does the job alone.

  const GRACE_MS = 3000;
  const ENTRY_TYPES = { CREDIT: 'credit', PAYMENT: 'payment', OPENING: 'opening' };
  let graceTimer = null;

  const cardBox = () => (window.MunshiCard ? document.getElementById('entryCard') : null);

  /** Shows a card model; false when there is no card to show it on. */
  function showCard(model) {
    clearTimeout(graceTimer);
    const box = cardBox();
    if (!box) return false;
    try {
      window.MunshiCard.render(box, { why: [], learned: null, question: null, live: '', timingMs: null, ...model });
      emit('card', { why: [], live: '', timingMs: null, ...model });
      return true;
    } catch (err) {
      console.warn('[munshi] card', err);
      return false;
    }
  }

  function clearCard() {
    clearTimeout(graceTimer);
    const box = cardBox();
    if (box) { try { window.MunshiCard.clear(box); } catch (_) { /* card.js broke: the exchange text remains */ } }
    emit('card', null);
  }

  function tick() {
    try { if (window.MunshiCard) window.MunshiCard.tick(); } catch (_) { /* no sound is fine */ }
  }

  function parsePartial(text) {
    try { return core() ? core().parse(text, {}) : null; } catch (_) { return null; }
  }

  function showPartial(words, frame) {
    // The entry forms on the card while the sentence is still being spoken.
    const balance = peekBalance(words, frame);
    showCard(balance
      ? { state: 'forming', name: balance.name, amount: balance.balance, type: null, live: words, why: (frame && frame.why) || [] }
      : {
        state: 'forming', live: words, why: (frame && frame.why) || [],
        name: (frame && frame.name) || null, amount: (frame && frame.amount) || null, type: (frame && ENTRY_TYPES[frame.intent]) || null,
      });
    return balance;
  }

  // A browser partial can be revised. A hands-free cut or a handoff to a
  // disk ledger cannot, so those still need a word after the amount.
  // "Ramesh ne poora hisaab chuka diya" names no amount: the whole balance is meant.
  function isCompleteEntry(f, text, revisable = false) {
    if (!(f && ENTRY_TYPES[f.intent] && f.name && (f.amount || f.full) && !f.negated && !f.isQuestion
      && !(Array.isArray(f.conflicts) && f.conflicts.length))) return false;
    if (revisable || !f.amount) return true;
    const shorter = parsePartial(text.split(/\s+/).slice(0, -1).join(' '));
    return Boolean(shorter) && shorter.amount === f.amount;
  }

  // "Ramesh ka kitna…": a known customer's balance, before the question is
  // finished. The engine runs on a copy of the ledger; nothing is kept.
  function peekBalance(text, frame) {
    if (!frame || frame.intent !== 'BALANCE' || !frame.name || !state.ledger) return null;
    let name = frame.name;
    if (useLocal()) {
      try {
        const out = core().handle({ text, lang: state.lang }, JSON.parse(JSON.stringify(state.store)));
        name = out.result.action === 'balance' ? out.result.focus : null;
      } catch (_) { /* fall back to the name as heard */ }
    }
    const said = String(name || '').toLowerCase();
    const customer = said && state.ledger.customers.find((c) => c.name.toLowerCase() === said);
    return customer ? { name: customer.name, balance: customer.balance } : null;
  }

  const WRITES = ['credit', 'payment', 'opening', 'corrected'];
  const wroteEntry = (result) => Boolean(result.entry) && WRITES.includes(result.action);

  function showResultCard(result, turn) {
    const base = { why: result.why || [], learned: result.learned || null, live: result.heard || '' };
    const entry = result.entry;
    if (wroteEntry(result)) {
      const s = turn ? turn.stages : null;
      const from = s ? (s.lastPartial !== null ? s.lastPartial : s.speechEnd) : null;
      const timingMs = s && from !== null && s.written !== null ? s.written - from : null;
      const model = { ...base, name: entry.name, amount: entry.amount, type: entry.type, graceMs: GRACE_MS, timingMs };
      if (showCard({ ...model, state: 'provisional' })) {
        graceTimer = setTimeout(() => showCard({ ...model, state: 'final' }), GRACE_MS);
      }
      return;
    }
    // "Ramesh ko yaad dilao": the message and a WhatsApp link to tap. Nothing was written: no tick, no grace window.
    const r = result.reminder;
    if (r) {
      activeReminder = { ...base, state: 'remind', name: r.name, amount: r.balance, reminder: r };
      resetInline({});
      showReminder();
      return;
    }
    if (result.action === 'summary') {
      showCard({ state: 'summary', summary: result.summary, question: result.reply });
      return;
    }
    const customer = result.action === 'balance' && state.ledger
      && state.ledger.customers.find((c) => c.name === result.focus);
    // An answer, not an entry: never 'final', whose card carries an undo button.
    if (customer) { showCard({ ...base, state: 'answer', question: result.reply, name: customer.name, amount: customer.balance, type: null }); return; }
    const p = result.pending;
    if (p) {
      showCard({ ...base, state: 'asking', ask: p.ask, question: result.reply, name: p.name || null, amount: p.amount || null, type: ENTRY_TYPES[p.intent] || null });
      return;
    }
    if (['unknown', 'not_found', 'negated'].includes(result.action)) { showCard({ ...base, state: 'error', question: result.reply }); return; }
    clearCard();
    // Any other answer (undo, an empty list) still shows its words on the new screen.
    if (result.reply) emit('card', { state: 'note', question: result.reply });
  }

  // ---------- timing: every stage of every spoken sentence ----------
  // One record per sentence in localStorage['munshi.timings'] (last 200), read by /demo.
  //   heardToWrittenMs = written - lastPartial (the last word heard), or - speechEnd if unknown
  //   understandMs     = understood - speechEnd (server path: speech-to-text + engine)

  const TIMINGS_KEY = 'munshi.timings';
  const now = () => Math.round(performance.now());
  const newTurn = (path) => ({
    path, stages: { speechStart: null, lastPartial: null, speechEnd: null, understood: null, written: null, replyStart: null },
  });
  const CORRECTIONS = ['corrected', 'reversed', 'undone'];
  const NOT_RIGHT = ['ask', 'unknown', 'not_found', 'negated', 'nothing_to_undo', ...CORRECTIONS];

  function readTimings() {
    try { return JSON.parse(localStorage.getItem(TIMINGS_KEY) || '[]') || []; } catch (_) { return []; }
  }

  function writeTimings(list) {
    try { localStorage.setItem(TIMINGS_KEY, JSON.stringify(list.slice(-200))); } catch (_) { /* private mode */ }
  }

  // The last entry written was not right after all (corrected, reversed or undone).
  function markLastWrong() {
    const list = readTimings();
    for (let i = list.length - 1; i >= 0; i--) {
      if (WRITES.includes(list[i].action)) {
        list[i].firstTimeRight = false;
        list[i].wrong = true; // /demo counts these: wrong entries that were saved
        writeTimings(list);
        return;
      }
    }
  }

  function logTurn(turn, result) {
    const s = turn.stages;
    const from = s.lastPartial !== null ? s.lastPartial : s.speechEnd;
    const corrected = CORRECTIONS.includes(result.action);
    if (corrected) markLastWrong();
    const list = readTimings();
    list.push({
      at: new Date().toISOString(),
      lang: state.lang,
      path: turn.path,
      heard: result.heard || '',
      action: result.action || null,
      stages: s,
      heardToWrittenMs: s.written !== null && from !== null ? s.written - from : null,
      understandMs: s.understood !== null && s.speechEnd !== null ? s.understood - s.speechEnd : null,
      corrected,
      // Later words in the same sentence changed what was written first.
      revised: Boolean(turn.revised),
      firstTimeRight: !turn.revised && !NOT_RIGHT.includes(result.action),
    });
    writeTimings(list);
  }

  /** @param {object} [turn] the timing record of a spoken sentence */
  async function submitUtterance(text, alternatives, source, turn) {
    const clean = (text || '').trim();
    // Even a high-confidence Vosk wake phrase must be read back before writing.
    const uncertain = source === 'handsfree' || (source === 'voice' && owner.uncertain);
    owner.uncertain = false;
    if (!clean || state.busy) return;
    state.busy = true;
    state.lastSource = source;
    showNotice('');
    showExchange(clean, '', false);
    renderMic();
    try {
      const result = await understand(clean, alternatives, uncertain);
      if (turn) turn.stages.understood = now();
      applyResult(result, source, turn);
    } catch (_) {
      clearCard();
      showNotice(t('serverError'));
    } finally {
      state.busy = false;
      renderMic();
    }
  }

  function applyResult(result, source, turn) {
    showResult(result, turn, source);
    settleUi(result);
    answer(result, source, turn);
  }

  // The entry is in the ledger (here or on the server): stamp it, show the card.
  // Nothing slow goes before this. Only a real write gets a "written" time;
  // answers and questions would skew the scoreboard.
  function showResult(result, turn, source) {
    const wrote = wroteEntry(result);
    if (turn && wrote) turn.stages.written = now();
    if (wrote) state.lastWriteTimed = Boolean(turn);
    if (CORRECTIONS.includes(result.action)) forgetVoice();
    if (wrote) learnVoice(source === 'typed' || source === 'chip' ? null : owner.heard);
    owner.heard = null;
    state.pending = result.pending;
    state.focus = result.focus;
    if (result.focus) lastCustomer = result.focus; // "her / his" next time
    state.ledger = { ...state.ledger, ...result.ledger };
    showResultCard(result, turn);
  }

  // After the card: the tick, the ledger on screen, the copy saved in this browser.
  function settleUi(result, sound = true) {
    if (sound && wroteEntry(result)) tick();
    showExchange(result.heard, result.reply, false);
    renderLedger();
    persist();
  }

  // When the sentence is over: say it, and log its timings for /demo.
  function answer(result, source, turn) {
    // When the app asked a question, open the mic again for the answer,
    // but only if the person was already talking to it.
    // The owner may dismiss the question before the reply finishes.
    // A question, or a "sorry, say it again": the mic opens again by itself. Without an open
    // question that happens twice in a row at most, so a noisy shop never keeps it open for ever.
    const again = result.pending ? result.pending.ask === 'again' : ['ask', 'unknown', 'not_found'].includes(result.action);
    const sorry = again && sorryLeft > 0;
    if (again) sorryLeft = Math.max(0, sorryLeft - 1);
    else sorryLeft = 2; // a real question or a written entry
    const followUp = ((result.pending && !again) || sorry) && (source === 'voice' || source === 'handsfree') ? () => {
      if (source === 'handsfree' && !handsFree.on) return;
      if ((state.pending || null) === (result.pending || null) && micAvailable()) useMic();
    } : null;
    if (turn) turn.stages.replyStart = now();
    // Say less when sure: the engine's two-word reply if it has one.
    speak(result.short || result.reply, followUp);
    if (turn) logTurn(turn, result);
  }

  // ---------- speech out ----------

  function pickVoice(langCode) {
    if (!synth) return { voice: null, known: false };
    const voices = synth.getVoices();
    if (!voices.length) return { voice: null, known: false };
    const want = langCode.toLowerCase();
    const norm = (v) => v.lang.replace('_', '-').toLowerCase();
    // Prefer a natural voice: the compact system ones (Rishi, Veena) sound robotic.
    const good = (v) => /google|natural|neural|enhanced|premium|siri/i.test(v.name);
    const exact = voices.filter((v) => norm(v) === want);
    const near = voices.filter((v) => norm(v).startsWith(want.slice(0, 2)));
    const voice = exact.find(good) || (want.startsWith('en') && near.find(good)) || exact[0] || near.find(good) || near[0];
    return { voice: voice || null, known: true };
  }

  // The reply must never be clipped. Three things clip it:
  //  - starting while the sound is still switching back from the mic (worst on
  //    Bluetooth, which drops from call mode back to music mode): wait a moment;
  //  - the mic reopening before the last word has played: a gap after it ends;
  //  - Chrome stopping a long utterance (~15 s), or one spoken straight after
  //    cancel(): long replies go a sentence at a time, cancel() only if speaking.
  const SPEAK_LEAD_MS = 250;
  const SPEAK_LEAD_BT_MS = 700;
  const FOLLOW_UP_GAP_MS = 350;
  let micOffAt = -1e9;
  let bluetooth = false;

  function checkRoute() {
    const md = navigator.mediaDevices;
    if (!md || !md.enumerateDevices) return;
    md.enumerateDevices().then((ds) => {
      bluetooth = ds.some((d) => d.kind !== 'videoinput' && /airpods|bluetooth|buds|beats|\bbt\b/i.test(d.label));
    }).catch(() => {});
  }
  checkRoute();
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', checkRoute);

  // Nothing heard after a tap: say so, and listen once more (once per tap, so a quiet shop never loops).
  let sayAgainLeft = 0;
  let lastCustomer = null; // the last customer an answer was about, for "her / his"
  let sorryLeft = 2; // re-opens after a "sorry" with no question open
  function askAgainAloud() {
    if (sayAgainLeft <= 0 || document.hidden) { showNotice(t('micNoSpeech')); return; }
    sayAgainLeft -= 1;
    showNotice(t('sayAgain'));
    speak(t('sayAgain'), () => { if (micAvailable()) useMic(); });
  }

  // Stop the reply, and one about to start (the owner took the mic).
  function hush() {
    speak.current = null;
    clearTimeout(speak.timer);
    speak.timer = null;
    if (synth) { synth.cancel(); }
  }

  function speak(text, onDone) {
    // Hold the wake ear through the lead-in, every part and the final gap.
    // A newer reply or a manual mic tap invalidates the old callback.
    handsFree?.pause();
    const reply = speak.current = { onDone };
    let called = false;
    const once = () => {
      if (called || speak.current !== reply) return;
      called = true;
      speak.timer = setTimeout(() => {
        if (speak.current !== reply) return;
        speak.current = null;
        reply.onDone?.();
        syncHandsFree();
      }, FOLLOW_UP_GAP_MS);
    };
    clearTimeout(speak.timer);
    if (!synth || !state.speakOn || !text) { once(); return; }
    const langCode = t('speech');
    const { voice, known } = pickVoice(langCode);
    if (known && !voice) {
      // Reading Malayalam with an English voice is worse than staying quiet.
      showNotice(t('noVoice'));
      once();
      return;
    }
    const busy = synth.speaking || synth.pending;
    if (busy) synth.cancel();
    // Long replies a piece at a time: at sentence ends, then commas, then every 14 words.
    const parts = text.length <= 140 ? [text] : text.replace(/([.?!।,])\s+/g, '$1\n').split('\n').filter(Boolean)
      .flatMap((p) => { const w = p.split(' '); const out = []; for (let i = 0; i < w.length; i += 14) out.push(w.slice(i, i + 14).join(' ')); return out; });
    const lead = Math.max(busy ? 80 : 0, (bluetooth ? SPEAK_LEAD_BT_MS : SPEAK_LEAD_MS) - (now() - micOffAt));
    if (bluetooth && lead > 0) {
      try { if (window.MunshiCard && window.MunshiCard.chime) window.MunshiCard.chime('wake', lead + 300); } catch (_) { /* no sound is fine */ }
    }
    speak.timer = setTimeout(() => {
      speak.timer = null;
      try {
        // Held here: Chrome drops an utterance nothing holds, cutting it off mid-word.
        reply.parts = parts.map((part, i) => {
          const utterance = new SpeechSynthesisUtterance(part);
          utterance.lang = langCode;
          if (voice) utterance.voice = voice;
          utterance.rate = 0.95;
          if (i === parts.length - 1) utterance.onend = once;
          // Stopped on purpose (the owner took the mic): no follow-up.
          utterance.onerror = (e) => {
            if ((e.error === 'interrupted' || e.error === 'canceled') && !reply.capped) reply.onDone = null;
            if (i === parts.length - 1 || !synth.pending) once();
          };
          synth.speak(utterance);
          return utterance;
        });
        // Some phones never say the reply ended. Without this the wake word would
        // stay asleep for good: once the speaker has been quiet a moment, it is done.
        // And never longer than the words could take (some report "speaking" forever).
        let quiet = 0;
        let ticks = 0;
        const cap = Math.max(4000, text.length * 110) / 400;
        const watch = setInterval(() => {
          if (called || speak.current !== reply) { clearInterval(watch); return; }
          quiet = synth.speaking || synth.pending ? 0 : quiet + 1;
          if (quiet >= 3) { clearInterval(watch); once(); }
          // Out of time: silence it first, so the unfiltered wake ear never hears Munshi itself.
          else if (++ticks > cap) { clearInterval(watch); reply.capped = true; synth.cancel(); once(); }
        }, 400);
      } catch (_) {
        // A broken speech engine must never block the ledger: the reply is on screen.
        once();
      }
    }, lead);
  }

  // ---------- how loud the owner is at the counter ----------
  // NOT speaker recognition: it only learns how loud the owner usually is, from
  // each spoken sentence that was written and not undone (a running median in
  // localStorage['munshi.voice']). Once it knows, a sentence spoken far more
  // quietly (someone across the shop, a customer behind the queue) is ignored and
  // never writes money. Only where we own the audio: the server recording and the
  // offline ear. Chrome's own recogniser gives us no audio to measure.

  const VOICE_KEY = 'munshi.voice';
  const EARCON_MS = 150;         // the mic-open beep: never measured as the owner's voice
  const FAR_VOICE_RATIO = 0.50;  // below this share of the owner's median: ignore
  const UNCERTAIN_VOICE_RATIO = 0.70; // through this share: read money back
  const VOICE_LEARN_AFTER = 3;   // accepted sentences before the check starts
  const VOICE_KEEP = 21;         // the median is over the last this many
  const owner = { levels: [], heard: null, learned: false, uncertain: false };
  try { owner.levels = (JSON.parse(localStorage.getItem(VOICE_KEY) || '{}') || {}).levels || []; } catch (_) { owner.levels = []; }

  const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

  function saveVoice() {
    try { localStorage.setItem(VOICE_KEY, JSON.stringify({ levels: owner.levels, median: median(owner.levels) })); } catch (_) { /* private mode */ }
  }

  function voiceBand(level) {
    if (!Number.isFinite(level) || owner.levels.length < VOICE_LEARN_AFTER) return 'normal';
    const usual = median(owner.levels);
    if (level < usual * FAR_VOICE_RATIO) return 'far';
    return level <= usual * UNCERTAIN_VOICE_RATIO ? 'uncertain' : 'normal';
  }

  // A sentence was written: if it was spoken where we could measure it, its level is the owner's.
  function learnVoice(level) {
    owner.learned = level > 0;
    if (!owner.learned) return;
    owner.levels = owner.levels.concat(level).slice(-VOICE_KEEP);
    saveVoice();
  }

  // The last written sentence was undone or corrected: it does not count.
  function forgetVoice() {
    if (!owner.learned) return;
    owner.learned = false;
    owner.levels = owner.levels.slice(0, -1);
    saveVoice();
  }

  // The offline ear was not sure of the words (the money above all): the engine
  // reads a money write back as a yes/no question instead of writing it.
  const SURE_CONFIDENCE = 0.85;
  const isUnsure = (confidence) => typeof confidence === 'number' && confidence < SURE_CONFIDENCE;

  function ignoreFarVoice() {
    clearCard();
    showNotice(t('farVoice'));
  }

  // ---------- speech in ----------

  const SETTLE_MS = 120;          // unchanged amount or bare confirmation
  const COMMIT_AFTER_MS = 250;    // a question or an answer unchanged this long is the end of the sentence
  const GIVE_UP_AFTER_MS = 2500;  // no new words this long: take what was heard

  // "Ramesh ko 200 udhaar", "Suresh ne 100 de diye", "likh do": the last word
  // closes a credit or payment sentence. A bare "de" or "give" does not (the
  // parser reads those as unfinished), and "do" alone is also "two".
  const AFTER_CLOSING = new Set(['do', 'दो', 'dijiye', 'दीजिए']);
  const BEFORE_DO = new Set(['kar', 'कर', 'de', 'दे']);
  function endsClosed(frame) {
    const L = core() && core().lexicon;
    const tokens = (frame && frame.tokens) || [];
    if (!L || !tokens.length) return false;
    const closing = (w) => [L.CREDIT_STRONG, L.PAY_STRONG, L.GIVE_DONE, L.CREDIT_WEAK].some((cls) => L.matches(cls, w));
    const last = tokens[tokens.length - 1];
    const before = tokens[tokens.length - 2];
    return closing(last) || (AFTER_CLOSING.has(last) && Boolean(before) && (closing(before) || BEFORE_DO.has(before)));
  }

  const sameResult = (a, b) => a.action === b.action && a.reply === b.reply;

  function bareAnswer(frame, pending) {
    return (pending?.ask === 'entry' || pending?.ask === 'confirm') && frame && !frame.isQuestion &&
      /^(?:haan(?: ji)?|yes|nahi|no|हां(?: जी)?|नहीं)$/.test(frame.tokens.join(' '));
  }

  // A balance answer from a partial needs a question in it ("kitna", "kya",
  // "how much", "?", "... baaki hai"), and no "ne"/"ko" still waiting for its
  // verb: "Ramesh ne poora hisaab ..." goes on to "chuka diya".
  function asksBalance(frame, words) {
    const L = core() && core().lexicon;
    const tokens = (frame && frame.tokens) || [];
    if (!L || !tokens.length) return false;
    if (tokens.some((w) => L.matches(L.MARKERS.agentAfter, w) || L.matches(L.MARKERS.recipientAfter, w))) return false;
    const last = tokens[tokens.length - 1];
    const before = tokens[tokens.length - 2];
    return /[?？]\s*$/.test(words) || tokens.some((w) => L.matches(L.QUESTION, w))
      || (L.matches(L.BALANCE, before) && ['hai', 'hain', 'है', 'हैं'].includes(last));
  }

  // "Anil" with Anil Kumar and Anil Sharma in the book: wait for the next word.
  function sharedName(frame) {
    const said = String((frame && frame.name) || '').toLowerCase();
    if (!said || !state.ledger) return false;
    return state.ledger.customers.filter((c) => {
      const name = c.name.toLowerCase();
      return name === said || name.startsWith(`${said} `);
    }).length > 1;
  }

  /**
   * One spoken sentence from the browser, offline or streaming ear:
   *   const s = hearSentence('browser', stopEar);
   *   s.partial(text, isFinal, alternatives)  every partial, and the final words
   *   s.end(failed)                           the ear has stopped; true if anything was handled
   *   stopEar(true) drops what the ear still holds, stopEar(false) lets it deliver its final words.
   *
   * When it writes (only with the engine here, see useLocal): a complete entry
   * whose last word closes the sentence at once, any other complete entry
   * after SETTLE_MS. A bare yes or no to a confirmation uses the same window
   * so "nahi, 300" can still answer the original question.
   *
   * After the write the ear stays open until it ends or the grace window does.
   * Later words ("... nahi diya", "... nahi nahi 300", "... aur Suresh ko 100")
   * are handled together with the whole sentence, once, on the ledger as it was
   * before the write, so the end state is what the whole sentence means. If the
   * engine is unsure of the whole, its question replaces the entry. Nothing is
   * said aloud until the ear has stopped: its own reply would come back as words.
   */
  function hearSentence(path, stopEar) {
    const turn = newTurn(path);
    let text = '';         // the words so far
    let heardAt = null;    // when they changed last
    let wait = null;
    let stale = null;
    let graceStop = null;
    let done = null;       // { before, rev, text, result }: handled here, ear still open
    let handedOver = false;
    let over = false;      // nothing more is taken from the ear
    let revised = false;   // later words changed what was written
    let receivedFinal = false;

    // An error or a retracted transcript isn't Android's normal end without
    // a final. Discard this turn's provisional result, never a subsequent edit.
    const withdraw = () => {
      if (!done || state.rev !== done.rev) return;
      state.rev++;
      Object.assign(state, done.before);
      done = null;
      clearTimeout(graceStop);
      clearCard();
      el.exchange.hidden = true;
      renderLedger();
      persist();
    };

    // The old, patient way: a server keeps the ledger, or the engine here failed.
    const handOver = (alternatives) => {
      clearTimeout(wait);
      clearTimeout(stale);
      if (over || done || !text) return;
      over = true;
      handedOver = true;
      turn.stages.speechEnd = now();
      turn.stages.lastPartial = heardAt;
      stopEar(true);
      submitUtterance(text, alternatives, 'voice', turn);
    };

    // `last`: these are all the words there will be (final, silence, the ear ended).
    const settle = (alternatives, last, confirmation = false) => {
      clearTimeout(wait);
      // Only the final carries the ear's confidence.
      const doubt = Boolean(last && owner.uncertain);
      if (over || !text || (done && text === done.text && !doubt && !alternatives.length)) return;
      if (!useLocal()) { handOver(alternatives); return; }
      // The ledger changed under us (a tap, a typed line, undo): leave it alone.
      if (done && state.rev !== done.rev) { over = true; stopEar(true); return; }
      const { store, pending } = done ? done.before : state;
      let out;
      try {
        out = engineHere({ text, alternatives, pending, uncertain: doubt }, store);
      } catch (err) {
        console.warn('[munshi] local engine failed', err);
        if (!done) handOver(alternatives);
        else if (last) { withdraw(); over = true; }
        return;
      }
      owner.uncertain = false;
      const result = out.result;
      const wrote = wroteEntry(result);
      // A negative answer may cancel or ask about a different account.
      // Keep listening so later words can replace that decision too.
      if (!wrote && !last && !confirmation) return;
      if (!done) {
        const { ledger, focus, lastWriteTimed } = state;
        done = { before: { store, pending, ledger, focus, lastWriteTimed }, rev: 0, text: '', result: null };
        turn.stages.speechEnd = now();
      } else if (sameResult(result, done.result)) {
        // The same entry, now with all the words: keep it quietly.
        keepHere(out);
        Object.assign(done, { text, result, rev: state.rev });
        state.pending = result.pending;
        state.ledger = { ...state.ledger, ...result.ledger };
        settleUi(result, false);
        return;
      } else {
        revised = true;
      }
      turn.stages.lastPartial = heardAt;
      keepHere(out);
      showResult(result, turn);
      if (!wrote) {
        turn.stages.written = null;
        state.lastWriteTimed = done.before.lastWriteTimed;
      }
      settleUi(result);
      Object.assign(done, { text, result, rev: state.rev });
      clearTimeout(graceStop);
      if (wrote || !last) graceStop = setTimeout(() => stopEar(false), GRACE_MS);
      else { over = true; stopEar(true); } // a question or nothing to write: the sentence is over
    };

    return {
      turn,
      partial(words, isFinal, alternatives) {
        if (over) return;
        if (!words) {
          clearTimeout(wait);
          clearTimeout(stale);
          text = '';
          withdraw();
          return;
        }
        if (isFinal) receivedFinal = true;
        if (turn.stages.speechStart === null) turn.stages.speechStart = now();
        if (!done) showExchange(words, '', !isFinal);
        // Only the browser ear can commit a partial. Vosk supplies the level
        // and confidence check on its final. Until then keep the live card
        // out of the ledger, voice profile, tick and reply, even on timeout.
        // In Malayalam the last syllable can reverse a payment or make
        // it a question. Keep interim guesses out of the saved book.
        if (!isFinal && (path !== 'browser' || state.lang === 'ml' || /[ഀ-ൿ]/.test(words))) {
          clearTimeout(wait);
          clearTimeout(stale);
          text = '';
          withdraw();
          showPartial(words, parsePartial(words));
          return;
        }
        const changed = words !== text;
        if (changed) { text = words; heardAt = now(); }
        if (isFinal) { settle(alternatives || [], true); return; }
        if (!changed) return;
        const frame = parsePartial(words);
        const local = useLocal();
        const complete = isCompleteEntry(frame, words, local);
        const shared = sharedName(frame);
        const confirmation = local && bareAnswer(frame, done ? done.before.pending : state.pending);
        const fast = local && !shared && (complete || confirmation);
        const closed = fast && !confirmation && endsClosed(frame);
        clearTimeout(wait);
        clearTimeout(stale);
        stale = setTimeout(() => settle([], true), GIVE_UP_AFTER_MS);
        if (closed) settle([], false); // the sentence is closed: write it now
        if (over) return;
        const balance = !done && showPartial(words, frame);
        if (closed || shared) return; // not a write yet: wait for the rest
        if (fast) wait = setTimeout(() => settle([], false, confirmation), SETTLE_MS);
        else if ((complete && !local) || (balance && asksBalance(frame, words))) {
          wait = setTimeout(() => settle([], true), COMMIT_AFTER_MS);
        }
      },
      end(failed) {
        clearTimeout(wait);
        clearTimeout(stale);
        clearTimeout(graceStop);
        if (failed && !receivedFinal) withdraw();
        // Ended with words but no final result (it happens on Android): they count.
        if (!over && !failed) settle([], true);
        over = true;
        if (done && !turn.closed) {
          turn.closed = true;
          turn.revised = revised;
          if (state.rev === done.rev) answer(done.result, 'voice', turn);
          else logTurn(turn, done.result);
        }
        return Boolean(done) || handedOver;
      },
    };
  }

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

  function earOptions() {
    return { lang: state.lang, names: ((state.ledger && state.ledger.customers) || []).map(c => c.name) };
  }

  function warmStream() {
    const ear = window.MunshiStreamEar;
    if (!ear) return;
    const wanted = state.speech === 'stream' && !document.hidden && navigator.onLine !== false;
    ear.warm(wanted ? earOptions() : null);
  }

  // The offline ear (ear-vosk.js) or the streaming ear (ear-sarvam.js) dressed
  // as a browser recogniser so both can use the live card and normal final handler.
  function earRecognition(ear) {
    const rec = { start: null, stop: () => ear.stop(), abort: null };
    let ended = false;
    const result = (text, isFinal) => {
      if (!ended && rec.onresult) rec.onresult({ results: [Object.assign([{ transcript: text, confidence: 1 }], { isFinal })] });
    };
    const end = () => {
      if (ended) return;
      ended = true;
      (ear.cancel || ear.stop)();
      if (rec.onend) rec.onend();
    };
    rec.abort = end;
    rec.start = () => {
      // The offline ear has no silence timer of its own: nothing heard in 7 s is no
      // speech (the wake word comes back), and a sentence is cut at 15 s.
      let heard = false;
      if (ear === window.MunshiOfflineEar) {
        setTimeout(() => { if (!heard && !ended) { if (rec.onerror) rec.onerror({ error: 'no-speech' }); end(); } }, 7000);
        setTimeout(() => { if (!ended) ear.stop(); }, 15000);
      }
      ear.start({
        ...earOptions(),
        onFlush: warmStream,
        onSession: (micStart, begin) => { if (rec.onsession) rec.onsession(micStart, begin); },
        // The stream failed. The whole recording is ready for the batch path.
        onFallback: (recording) => {
          if (rec.onfallback) rec.onfallback(recording);
          end();
        },
        // A far voice never reaches the live card or the commit.
        onPartial: (text, { level } = {}) => { heard = true; if (voiceBand(level) !== 'far') result(text, false); },
        onFinal: (text, { level, confidence } = {}) => {
          if (ended) return;
          const band = voiceBand(level);
          if (text && band === 'far') {
            // As a failure, so startListening keeps none of the partials either.
            if (rec.onerror) rec.onerror({ error: 'far-voice' });
            ignoreFarVoice();
          } else if (text) {
            owner.heard = level;
            owner.uncertain = band === 'uncertain' || isUnsure(confidence);
            result(text, true);
          }
          end();
        },
        onError: (err) => {
          if (rec.onerror) rec.onerror({ error: err && err.name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture' });
          end();
        },
      });
      if (rec.onstart) rec.onstart();
    };
    return rec;
  }

  // Chrome's phrase hints: the shop's customer names and money words, so it
  // hears "Suraj" and "उधार" rather than "Suraj pulls" and "उदार".
  let phrasesOff = false;
  const HINTS = {
    hi: ['उधार', 'जमा', 'बाकी', 'हिसाब', 'रुपये', 'दिए', 'दे दिए', 'पे किया', 'चुका दिया', 'लिखो', 'याद दिलाओ', 'वापस लो', 'नया खाता',
      'udhaar', 'jama', 'baaki', 'pay kiya', 'sau', 'hazaar'],
    ml: ['കടം', 'കടം കൊടുത്തു', 'കടം വാങ്ങി', 'പറ്റ്', 'തന്നു', 'അടച്ചു', 'തിരിച്ചു തന്നു', 'വരവ്', 'ബാക്കി',
      'രൂപ', 'കണക്ക്', 'കുറയ്ക്കൂ', 'മുഴുവൻ തീർത്തു', 'ഓർമ്മിപ്പിക്കൂ', 'തെറ്റ്', 'തന്നില്ല', 'വേണ്ട'],
    en: ['credit', 'paid', 'owes', 'balance', 'rupees', 'remind', 'undo', 'udhaar', 'jama', 'baaki', 'new account'],
  };
  function hintPhrases(recognition) {
    if (phrasesOff || !('phrases' in recognition) || typeof window.SpeechRecognitionPhrase !== 'function') return;
    try {
      const names = (state.ledger && state.ledger.customers ? state.ledger.customers : []).map((c) => c.name).filter(Boolean).slice(0, 80);
      recognition.phrases = [
        ...names.map((n) => new window.SpeechRecognitionPhrase(n, 5)),
        ...(HINTS[state.lang] || HINTS.hi).map((w) => new window.SpeechRecognitionPhrase(w, 3)),
      ];
    } catch (_) { phrasesOff = true; /* no hints: the recogniser still listens */ }
  }

  function startListening() {
    if (document.hidden) return;
    if (!SpeechRecognition && state.speech !== 'offline' && state.speech !== 'stream') {
      showNotice(t('micUnsupported'));
      el.typing.open = true;
      el.typeInput.focus();
      return;
    }
    if (state.listening) { stopListening(); return; }
    if (state.busy || state.recognition) return;
    handsFree?.pause();
    hush();
    showNotice('');

    const recognition = state.speech === 'offline' ? earRecognition(window.MunshiOfflineEar)
      : state.speech === 'stream' ? earRecognition(window.MunshiStreamEar) : new SpeechRecognition();
    recognition.lang = t('speech');
    recognition.interimResults = true;
    recognition.maxAlternatives = 4;
    recognition.continuous = false;
    if (state.speech === 'browser') hintPhrases(recognition);
    let heardAnything = false;
    let failed = false;
    let silent = false;
    const streaming = state.speech === 'stream';
    // Ending before the recogniser does: abort() drops what it still holds,
    // stop() lets it deliver a final result first.
    const sentence = hearSentence(state.speech, (dropRest) => {
      try { if (dropRest) recognition.abort(); else recognition.stop(); } catch (_) { /* already stopped */ }
    });
    const { turn } = sentence;

    recognition.onsession = (micStart, begin) => { turn.stages.micStart = micStart; turn.stages.sessionBegin = begin; };
    // The stream gave up: nothing half-heard is written; the whole recording goes to /api/voice.
    recognition.onfallback = ({ blob, spokeUntil }) => {
      heardAnything = true;
      turn.path = 'stream-batch';
      turn.stages.speechEnd = now();
      if (spokeUntil !== null) turn.stages.lastPartial = spokeUntil;
      submitVoice(blob, null, spokeUntil, turn);
    };
    recognition.onstart = () => { state.listening = true; renderMic(); showCard({ state: 'listening' }); };
    recognition.onspeechstart = () => { if (turn.stages.speechStart === null) turn.stages.speechStart = now(); };
    recognition.onresult = (event) => {
      const result = event.results[event.results.length - 1];
      // Android Chrome can mark a partial final with confidence 0; a real final has a confidence.
      const isFinal = result.isFinal && result[0].confidence !== 0;
      heardAnything = true;
      sentence.partial(result[0].transcript.trim(), isFinal,
        isFinal ? Array.from(result).slice(1).map((a) => a.transcript.trim()) : []);
    };
    recognition.onerror = (event) => {
      // This Chrome cannot take phrase hints with its current recogniser: listen again without them.
      if (event.error === 'phrases-not-supported' && !phrasesOff) {
        phrasesOff = true;
        failed = true;
        setTimeout(() => { if (micAvailable()) startListening(); }, 300);
        return;
      }
      // The browser has no working speech service here: hand over to the server's.
      if (state.serverSpeech && ['network', 'service-not-allowed', 'language-not-supported'].includes(event.error)) {
        failed = true;
        state.speech = 'server';
        renderStaticText();
        showNotice(t('browserSpeechFailed'));
        return;
      }
      let key = event.error === 'language-not-supported' ? 'micUnsupported' : MIC_ERRORS[event.error];
      if (key === 'micNetwork' && isBrave) key = 'micBrave';
      failed = true;
      if (key === 'micNoSpeech') { silent = true; return; } // asked again aloud when the ear closes
      if (key) showNotice(t(key));
      if (key && key !== 'micNoSpeech') el.typing.open = true;
    };
    recognition.onend = () => {
      micOffAt = now(); // before the answer is spoken below, so the reply waits for the mic to let go
      state.listening = false;
      state.recognition = null;
      if (!sentence.end(failed)) {
        clearCard();
        if (state.lang === 'ml' && heardAnything && !failed) showNotice(t('micNoSpeech'));
      }
      if (streaming) warmStream();
      // The recogniser can stop without a result or an error (silence, a tab
      // switch). Never leave the person looking at a mic that did nothing:
      // ask again aloud and listen once more.
      if (!heardAnything && (!failed || silent)) askAgainAloud();
      renderMic();
    };

    state.recognition = recognition;
    try {
      recognition.start();
    } catch (_) {
      state.recognition = null;
      showNotice(t('micBlocked'));
      syncHandsFree();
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
  // A shop counter is noisy: let the browser clean the voice wherever we open the
  // mic ourselves (here and in ear-vosk.js). Chrome's own recogniser (startListening)
  // opens the mic itself, so none of this, nor the far-voice check, reaches it.
  const CLEAN_AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };

  function micIsLive() {
    return Boolean(mic.stream) && mic.stream.getAudioTracks().some((track) => track.readyState === 'live');
  }

  function openMic() {
    clearTimeout(mic.timer);
    if (micIsLive()) return Promise.resolve(mic.stream);
    if (mic.opening) return mic.opening;
    releaseMic();
    mic.opening = navigator.mediaDevices.getUserMedia({ audio: CLEAN_AUDIO }).then((stream) => {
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
    if (isPhone || document.hidden) releaseMic();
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
      const level = VAD.loudness(mic.samples);
      // Not the first moment after the mic opens: that is the "listening" beep.
      if (now - rec.startedAt >= EARCON_MS) rec.levels.push(level);
      const events = detector.push(level, now);
      for (const event of events) {
        if (event === 'start') { rec.spoke = true; rec.turn.stages.speechStart = Math.round(now); }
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
    if (document.hidden) return;
    if (state.listening) { stopRecording(true); return; }
    if (state.busy || state.opening) return;
    if (again !== true) autoRetries = 0;
    handsFree?.pause();
    hush();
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
      if (!stream) syncHandsFree();
    }
    if (document.hidden) { releaseMic(); return; }

    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
      .find((m) => MediaRecorder.isTypeSupported(m)) || '';
    let media;
    try {
      media = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
    } catch (_) {
      releaseMic();
      showNotice(t('micBlocked'));
      el.typing.open = true;
      syncHandsFree();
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
      levels: [],            // loudness readings, for the far-voice check
      // A recording cut off part-way is only a valid file in these formats.
      canSendEarly: Boolean(VAD) && /webm|ogg/.test(media.mimeType || mime),
      turn: newTurn('server'),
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
        clearCard();
        renderMic();
        if (!rec.cancelled) showNotice(t('micNoSpeech'));
        return;
      }
      const level = rec.levels.length ? VAD.speechLevel(rec.levels) : null;
      const band = voiceBand(level);
      if (band === 'far') {
        if (early) early.controller.abort();
        ignoreFarVoice();
        renderMic();
        return;
      }
      owner.heard = level;
      rec.turn.stages.speechEnd = now();
      if (rec.spokeUntil !== null) rec.turn.stages.lastPartial = Math.round(rec.spokeUntil);
      submitVoice(new Blob(rec.chunks, { type: rec.mime }), early, rec.spokeUntil, rec.turn, band === 'uncertain');
    };

    media.start();
    state.listening = true;
    renderMic();
    showCard({ state: 'listening' });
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
   * @param {object} turn      this sentence's timing record
   */
  async function submitVoice(blob, early, spokeUntil, turn, uncertain = false) {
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
          // With the engine here, only the words are used (never the server's
          // ledger). Otherwise a server that keeps the ledger itself only
          // listened: now it writes.
          if (useLocal()) result = await understand(data.heard, [], uncertain);
          else {
            // The early request went out before the final level was known.
            result = data.dryRun || uncertain
              ? await api('/api/utterance', { text: data.heard, alternatives: [], lang: state.lang, pending: state.pending, uncertain })
              : adopt(data);
          }
          if (data.timing) result.timing = data.timing;
        }
      } else if (early) {
        early.controller.abort();
      }
      if (!result && useLocal()) {
        // The server only hears the sentence; understanding and writing happen here.
        const data = await post('/api/voice', {
          audio: await blobToBase64(blob), mime: blob.type, lang: state.lang, pending: state.pending, dryRun: true,
        });
        result = data.action === 'no_speech' || !data.heard ? { action: 'no_speech' } : await understand(data.heard, [], uncertain);
        if (data.timing) result.timing = data.timing;
      }
      if (!result) {
        result = await api('/api/voice', {
          audio: await blobToBase64(blob), mime: blob.type, lang: state.lang, pending: state.pending, uncertain,
        });
      }
      if (result.action === 'no_speech') {
        // A cough or a rustle was taken for the start of a sentence. Listen
        // again, once, instead of making them tap a second time.
        if (autoRetries < MAX_AUTO_RETRIES) { autoRetries += 1; reopen = true; } else showNotice(t('micNoSpeech'));
        clearCard();
        return;
      }
      turn.stages.understood = now();
      applyResult(result, 'voice', turn);
      if (spokeUntil !== null) {
        // For anyone tuning the speed: last word to answer on screen.
        console.debug('[munshi] voice', JSON.stringify({
          answerMs: Math.round(performance.now() - spokeUntil), early: usedEarly, ...(result.timing || {}),
        }));
      }
    } catch (err) {
      clearCard();
      // The speech service failed. Say why, and fall back to the browser's own
      // speech recognition where there is one, so the mic keeps working.
      const reason = err.data && err.data.reason;
      const canFallBack = turn.path !== 'stream-batch' && Boolean(SpeechRecognition) && !isBrave;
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
    if (navigator.onLine === false || state.speech === 'offline') state.speech = chooseSpeech();
    if (state.speech === 'server') startRecording();
    else startListening();
  }

  // ---------- events ----------

  function setLanguage(lang) {
    if (!LANGS.includes(lang)) return;
    if (lang !== state.lang && cardBox()?.dataset.state !== 'remind') {
      clearCard();
      el.exchange.hidden = true;
    }
    state.lang = lang;
    state.pending = null;
    stopListening();
    cancelRecording();
    hush();
    try { localStorage.setItem('munshi.lang', lang); } catch (_) { /* private mode */ }
    renderStaticText();
    renderLedger();
    showVoiceSupportNotice();
  }

  el.mic.addEventListener('click', () => { sayAgainLeft = 1; sorryLeft = 2; useMic(); });
  el.mic.addEventListener('pointerdown', getReady);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !state.recorder) releaseMic();
    warmStream();
  });
  window.addEventListener('offline', warmStream);
  window.addEventListener('online', warmStream);
  el.langSwitch.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-lang]');
    if (button) setLanguage(button.dataset.lang);
  });
  el.typeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    clearTimeout(dictation.timer);
    dictation.turn = null;
    const text = el.typeInput.value;
    el.typeInput.value = '';
    submitUtterance(text, [], 'typed');
  });

  // Wispr Flow (or any dictation app) puts text in the box with no key pressed,
  // or pastes it: that text was spoken, so it saves itself like speech, with the
  // same quiet wait. Typing, deleting or undoing by hand still needs Enter.
  const dictation = { lastKey: -1e9, timer: null, turn: null };
  el.typeInput.addEventListener('keydown', () => { dictation.lastKey = now(); });
  el.typeInput.addEventListener('input', (event) => {
    const at = now();
    const kind = event.inputType || '';
    const byHand = (at - dictation.lastKey < 80 && kind !== 'insertFromPaste')
      || event.isComposing || /^(delete|history)/.test(kind);
    if (byHand) {
      clearTimeout(dictation.timer); // a hand on the keys: wait for Enter
      dictation.turn = null;
      return;
    }
    if (!dictation.turn) { dictation.turn = newTurn('dictation'); dictation.turn.stages.speechStart = at; }
    dictation.turn.stages.lastPartial = at;
    const text = el.typeInput.value;
    const wait = isCompleteEntry(parsePartial(text), text) ? COMMIT_AFTER_MS : 700;
    clearTimeout(dictation.timer);
    const send = () => {
      if (state.busy) { dictation.timer = setTimeout(send, 100); return; }
      const turn = dictation.turn;
      dictation.turn = null;
      if (turn) turn.stages.speechEnd = now(); // as speech does: the quiet wait is not Munshi's time
      const said = el.typeInput.value;
      el.typeInput.value = '';
      submitUtterance(said, [], 'dictation', turn);
    };
    dictation.timer = setTimeout(send, wait);
  });
  el.speakToggle.addEventListener('change', () => {
    state.speakOn = el.speakToggle.checked;
    if (!state.speakOn) { hush(); syncHandsFree(); }
  });

  // "Your shop": a name set here wins over the server's.
  const SKIP_UPI = 'munshi.skipUpi';
  let skipped = false;
  try { skipped = sessionStorage.getItem(SKIP_UPI) === '1'; } catch (_) { /* private mode */ }
  const setup = $('reminderSetup');
  const inlineForm = setup.querySelector('form');
  const summary = setup.querySelector('.upi-summary');
  let activeReminder = null;
  let editingReminder = null;
  const resetInline = window.MunshiUpi.bind(inlineForm, {
    t, save: ({ name, upi }) => saveShop({ name: name || shop.name || '', upi }),
  });
  $('skipUpi').addEventListener('click', () => {
    skipped = true;
    try { sessionStorage.setItem(SKIP_UPI, '1'); } catch (_) { /* private mode */ }
    setup.hidden = true;
  });
  summary.querySelector('button').addEventListener('click', editShop);

  function showReminder(saved = false) {
    const ready = UPI_ID.test(shop.upi);
    setup.hidden = !ready && skipped;
    inlineForm.hidden = ready;
    summary.hidden = !ready;
    summary.querySelector('span').textContent = saved ? t('shopSaved', payeeLabel()) : payeeLabel();
    // clearCard can detach the controls while the owner switches languages.
    setup.querySelectorAll('[data-i18n]').forEach(n => { n.textContent = t(n.dataset.i18n); });
    const original = activeReminder.reminder;
    const reminder = core()?.buildReminder ? core().buildReminder(original, {
      lang: state.lang, shopName: serverShopName, ...shopInput(),
    }) : original;
    showCard({ ...activeReminder, question: reminder.text, reminder, setup });
  }

  const payeeLabel = () => [shop.name, shop.upi].filter(Boolean).join(' · ');
  const resetShop = window.MunshiUpi.bind(el.shopForm, { t, save: saveShop });

  function showShop(saved = false) {
    el.shopName.textContent = shop.name || serverShopName;
    resetShop(shop);
    const ready = UPI_ID.test(shop.upi);
    el.shopForm.hidden = ready;
    el.shopSummary.hidden = !ready;
    $('shopPayee').textContent = saved ? t('shopSaved', payeeLabel()) : payeeLabel();
    el.shopSaved.textContent = saved && !ready ? t('shopSaved') : '';
  }

  function saveShop(details) {
    shop = details;
    try { localStorage.setItem(SHOP_KEY, JSON.stringify(shop)); } catch (_) { /* private mode: kept in memory */ }
    showShop(true);
    if (cardBox()?.dataset.state === 'remind') {
      resetInline({});
      showReminder(Boolean(shop.upi));
      if (editingReminder === activeReminder) cardBox().scrollIntoView({ block: 'start' });
    }
    editingReminder = null;
  }

  function editShop(event) {
    editingReminder = summary.contains(event.currentTarget) ? activeReminder : null;
    $('shopSettings').open = true;
    el.shopSummary.hidden = true;
    el.shopSaved.textContent = '';
    el.shopForm.hidden = false;
    $('upiInput').focus();
    $('upiInput').select();
  }
  $('changeShop').addEventListener('click', editShop);
  el.langSwitch.addEventListener('click', () => {
    $('backupStatus').textContent = '';
    $('shopPayee').textContent = payeeLabel();
    el.shopSaved.textContent = '';
    if (cardBox()?.dataset.state === 'remind') showReminder();
  });

  // Exports use the full saved book. The screen only has the last 20 rows
  // per customer, and on a disk-backed shop the browser has no book at all.
  const backupStatus = $('backupStatus');
  async function download(csv) {
    backupStatus.textContent = '';
    try {
      let ledger = state.store;
      if (state.storage === 'server') {
        const response = await fetch('/api/backup');
        if (!response.ok) throw new Error('Could not load ledger');
        ledger = (await response.json()).ledger;
      }
      const backup = core().backup;
      const data = { ledger, shop };
      const saved = backup.read(data);
      if (!saved) throw new Error('Incomplete ledger');
      const blob = csv
        ? new Blob(['\uFEFF', backup.csv(saved.ledger)], { type: 'text/csv;charset=utf-8' })
        : new Blob([JSON.stringify(data)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `munshi-${csv ? 'ledger' : 'backup'}-${backup.date(Date.now())}.${csv ? 'csv' : 'json'}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (_) {
      backupStatus.textContent = t('backupError');
    }
  }
  $('downloadBackup').addEventListener('click', () => download(false));
  $('downloadCsv').addEventListener('click', () => download(true));
  $('restoreBackup').addEventListener('click', () => $('backupFile').click());

  async function replaceBook(data) {
    // A failed setItem leaves its key intact. Write the small key first
    // and roll it back if the book doesn't fit or the server rejects it.
    const previous = localStorage.getItem(SHOP_KEY);
    localStorage.setItem(SHOP_KEY, JSON.stringify(data.shop));
    try {
      if (state.storage === 'browser') {
        localStorage.setItem(STORE_KEY, JSON.stringify(data.ledger));
        state.store = data.ledger;
      } else {
        const result = await post('/api/backup', { confirm: true, backup: data });
        if (!result.ok) throw new Error('Restore failed');
      }
    } catch (error) {
      if (previous === null) localStorage.removeItem(SHOP_KEY);
      else localStorage.setItem(SHOP_KEY, previous);
      throw error;
    }
  }

  $('backupFile').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    backupStatus.textContent = '';
    let saved;
    try { saved = core().backup.read(JSON.parse(await file.text())); } catch (_) { /* invalid file */ }
    if (!saved) { backupStatus.textContent = t('badBackup'); return; }
    if (!state.ledger || state.busy || state.listening || state.opening) {
      backupStatus.textContent = t('backupBusy');
      return;
    }
    const snapshot = saved.ledger.snapshot();
    const { customerCount, totalOutstanding } = snapshot.summary;
    const payee = [saved.shop.name, saved.shop.upi].filter(Boolean).join(' · ');
    if (!window.confirm(t('confirmRestore', customerCount, rupees(totalOutstanding), payee))) return;
    state.busy = true;
    try {
      await replaceBook({ ledger: saved.ledger.toData(), shop: saved.shop });
      state.rev++;
      state.ledger = snapshot;
      state.pending = null;
      state.focus = null;
      activeReminder = editingReminder = null;
      state.lastWriteTimed = false;
      shop = saved.shop;
      el.exchange.hidden = true;
      clearCard();
      showShop();
      renderLedger();
      backupStatus.textContent = t('restored');
    } catch (_) {
      backupStatus.textContent = t('restoreError');
    } finally {
      state.busy = false;
    }
  });

  async function undoLast() {
    try {
      let result = null;
      // "undo" is an engine command, so the engine here can do it without a network.
      if (useLocal()) {
        try { result = runLocal({ text: 'undo', alternatives: [], pending: null }); } catch (_) { result = null; }
        if (result && !['undone', 'reversed', 'nothing_to_undo'].includes(result.action)) result = null;
      }
      if (!result) result = await api('/api/undo', { lang: state.lang });
      // Only a timed (spoken) entry has a timing record to mark; a typed one has none.
      if (result.action !== 'nothing_to_undo' && state.lastWriteTimed) markLastWrong();
      if (result.action !== 'nothing_to_undo') forgetVoice();
      state.lastWriteTimed = false;
      clearCard();
      state.ledger = { ...state.ledger, ...result.ledger };
      state.pending = null;
      state.focus = null;
      showExchange(t('undoLast'), result.reply, false);
      renderLedger();
      persist();
      speak(result.reply);
    } catch (_) {
      showNotice(t('serverError'));
    }
  }
  el.undo.addEventListener('click', undoLast);
  // The card's own undo button (card.js draws it).
  document.addEventListener('click', (event) => {
    if (event.target.closest && event.target.closest('#entryCard [data-action="undo"]')) undoLast();
  });
  el.reset.addEventListener('click', async () => {
    if (!window.confirm(t('confirmReset'))) return;
    try {
      const result = deviceOnly ? keepHere(engineHere({ text: '', pending: null }, null))
        : await api('/api/reset', { confirm: true });
      state.ledger = { ...state.ledger, ...result.ledger };
      state.pending = null;
      state.focus = null;
      state.lastWriteTimed = false;
      clearCard();
      el.exchange.hidden = true;
      renderLedger();
      if (deviceOnly) persist();
    } catch (_) {
      showNotice(t('serverError'));
    }
  });
  document.addEventListener('keydown', (event) => {
    if (settingUp) return;
    const typingNow = /^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY)$/.test(document.activeElement.tagName);
    if (event.code === 'Space' && !typingNow && !event.repeat) {
      event.preventDefault();
      useMic();
    }
  });
  // ---------- hands-free (handsfree.js): "Munshi …", heard on this device ----------
  const handsFree = window.MunshiHandsFree;
  const ear = window.MunshiOfflineEar;
  const WAKE_KEY = 'munshi.handsFree';

  function micAvailable() {
    return !document.hidden && !settingUp && !speak.current && !state.busy &&
      !state.opening && !state.recognition && !state.recorder && !state.listening;
  }

  function syncHandsFree() {
    if (!handsFree?.on) return;
    if (micAvailable()) handsFree.resume();
    else handsFree.pause();
  }

  // Desktop: a switch between Chrome's own recogniser and Sarvam's, beside the wake word.
  function initEarSwitch() {
    const row = $('earRow');
    const toggle = $('earToggle');
    const streamOk = () => Boolean(window.MunshiStreamEar && window.MunshiStreamEar.status() === 'ready' && state.serverSpeech);
    const show = () => {
      row.dataset.ear = state.speech;
      toggle.checked = state.speech === 'stream';
      toggle.disabled = !streamOk() || !SpeechRecognition; // only one ear here: nothing to switch
    };
    toggle.addEventListener('change', () => {
      const want = toggle.checked ? 'stream' : 'browser';
      if (state.speech !== want) {
        stopListening();
        try { localStorage.setItem(EAR_KEY, want); } catch (_) { /* private mode */ }
        state.speech = want;
        warmStream();
      }
      show();
    });
    row.hidden = false;
    show();
  }

  function initHandsFree() {
    if (isDesktop()) initEarSwitch(); // the wake word stays too
    if (!handsFree || !ear || !window.Worker || !window.WebAssembly) return;
    const toggle = $('handsFreeToggle');
    const status = $('handsFreeStatus');
    const labels = { off: 'handsFreeOff', failed: 'handsFreeFailed', loading: 'handsFreeLoading', starting: 'handsFreeStarting',
      listening: 'handsFreeOn', paused: 'handsFreePaused' };
    $('handsFreeRow').hidden = false;
    toggle.checked = false;
    const handlers = {
      canListen: micAvailable,
      onChange: (on, err, phase) => {
        if (phase === 'paused') micOffAt = now();
        toggle.checked = on;
        status.dataset.i18n = labels[phase];
        status.textContent = t(labels[phase]);
        if (err && phase !== 'failed') showNotice(t(err.name === 'NotAllowedError' ? 'micBlocked' : 'micMissing'));
      },
      // No loudness filter on the wake word: it only opens the mic, it writes nothing.
      onWake: () => { if (micAvailable()) useMic(); },
      onPartial: (text) => { if (!state.busy) showExchange(text, '', true); },
      // The shortest start of the words that already makes the whole entry they
      // make, so the neighbours' talk run on after it is left out. null: not yet.
      entryIn: (text) => {
        const full = parsePartial(text);
        if (!isCompleteEntry(full, text)) return null;
        const words = text.split(/\s+/);
        for (let k = 2; k < words.length; k++) {
          const f = parsePartial(words.slice(0, k).join(' '));
          if (f && f.intent === full.intent && f.name === full.name && f.amount === full.amount) return words.slice(0, k).join(' ');
        }
        return text;
      },
      onSentence: (text, { level } = {}) => {
        if (!micAvailable()) return;
        if (voiceBand(level) === 'far') { ignoreFarVoice(); return; }
        owner.heard = level;
        const turn = newTurn('handsfree');
        turn.stages.speechEnd = now();
        submitUtterance(text, [], 'handsfree', turn);
      },
    };
    let tapped = false;
    toggle.addEventListener('change', () => {
      tapped = true;
      try { localStorage.setItem(WAKE_KEY, String(toggle.checked)); } catch (_) { /* private mode */ }
      if (toggle.checked) { showNotice(''); handsFree.start(handlers); }
      else handsFree.stop();
    });

    function suspend() {
      if (speak.current) speak.current.onDone = null;
      if (!handsFree.on) return;
      handsFree.pause();
      state.recognition?.abort();
      cancelRecording();
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) suspend();
      else syncHandsFree();
    });
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', syncHandsFree);

    // A remembered preference alone must never start a download or prompt.
    try {
      if (localStorage.getItem(WAKE_KEY) !== 'true' || ear.status() !== 'ready') return;
      navigator.permissions.query({ name: 'microphone' }).then(({ state }) => {
        if (!tapped && state === 'granted') handsFree.start(handlers);
      }).catch(() => {}); // No microphone permission query: wait for a tap.
    } catch (_) { /* storage or permission query unavailable */ }
  }

  if (synth && typeof synth.addEventListener === 'function') {
    synth.addEventListener('voiceschanged', () => {}); // makes Chrome load its voice list early
  }

  // ---------- start ----------

  function openSetup() {
    const original = { storage: state.storage, speech: state.speech, serverSpeech: state.serverSpeech,
      ledger: state.ledger, store: state.store, SpeechRecognition };
    settingUp = true;
    // The same mic as the app: on-device-only speech is missing on most Chrome,
    // which would leave setup typing-only. Setup stays quiet.
    state.speakOn = false;
    onboarding.open({
      t, shop, saveShop, Recognizer: SpeechRecognition,
      startBalances() {
        // A forced tour must not hide a real disk ledger behind an empty local one.
        if (!core() || (state.storage === 'server' && state.ledger?.summary.entryCount && !state.ledger.demo)) return false;
        state.storage = 'browser';
        state.ledger = core().handle({ text: '' }, state.store).result.ledger;
        firstSetupId = (state.ledger.recent[0]?.id || 0) + 1;
        showVoiceSupportNotice();
        return true;
      },
      finish(done) {
        clearTimeout(dictation.timer);
        dictation.turn = null;
        el.typeInput.value = '';
        state.recognition?.abort();
        clearCard();
        el.exchange.hidden = true;
        state.pending = null;
        firstSetupId = null;
        settingUp = false;
        SpeechRecognition = original.SpeechRecognition;
        state.speech = original.speech;
        state.serverSpeech = original.serverSpeech;
        state.speakOn = el.speakToggle.checked;
        if (!deviceOnly) {
          state.storage = original.storage;
          state.ledger = original.ledger;
          state.store = original.store;
        }
        renderStaticText();
        renderLedger();
        showVoiceSupportNotice();
        if (done) showNotice(t('setupReady'));
      },
    });
  }

  (async function init() {
    let saved = null;
    try { saved = localStorage.getItem('munshi.lang'); } catch (_) { /* private mode */ }
    const data = await loadLedger();
    serverShopName = (data && data.shopName) || '';
    showShop();
    state.lang = LANGS.includes(saved) ? saved : (data && LANGS.includes(data.defaultLang) ? data.defaultLang : 'hi');
    const firstRun = onboarding?.needed(SHOP_KEY, state.ledger?.summary.entryCount || state.store?.entries?.length);
    renderStaticText();
    initHandsFree();
    if (firstRun) openSetup();
    renderLedger();
    if (firstRun) return;
    warmServer();
    showVoiceSupportNotice();
    // The home-screen "Speak" shortcut opens /?listen=1. iOS opens no mic without a tap.
    let listen = null;
    try { listen = new URLSearchParams(window.location.search).get('listen'); } catch (_) { /* old browser */ }
    if (listen === '1') {
      if (isIOS) showNotice(t('tapOnceToListen'));
      else useMic();
    }
  })();
})();
