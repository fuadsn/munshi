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
  // On iPhones and iPads every browser is Safari underneath, and its recogniser
  // gives no useful partial results; desktop Safari's is no better.
  const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const isSafari = /^((?!chrome|chromium|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent);

  /**
   * Which ear to use. Chrome and Edge (desktop and Android): the browser's own
   * recogniser, which hears the sentence as it is spoken. iOS, Safari, Firefox,
   * Brave: record and send it to the server. `?speech=server|browser` overrides.
   */
  function chooseSpeech() {
    let want = null;
    try { want = new URLSearchParams(window.location.search).get('speech'); } catch (_) { /* old browser */ }
    if (want === 'server' && state.serverSpeech) return 'server';
    if (want === 'browser' && SpeechRecognition) return 'browser';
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

  // "Your shop": name and UPI ID, under their own key so "Start fresh" keeps them.
  const SHOP_KEY = 'munshi.shop';
  const UPI_ID = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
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
    shopForm: $('shopForm'), shopNameInput: $('shopNameInput'), upiInput: $('upiInput'), shopHint: $('shopHint'),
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
      // The shop's settings ride along, so a server-side engine can add the pay link too.
      body: JSON.stringify({ ...body, ...shopInput(), state: state.store }),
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

  // Run the engine here and keep its ledger. Throws if core.js fails, before anything is kept.
  function runLocal(input) {
    // The shop's name signs a payment reminder; its UPI ID adds a pay link.
    const out = core().handle({
      lang: state.lang, pending: state.pending, shopName: el.shopName.textContent, ...shopInput(), ...input,
    }, state.store);
    const result = out.result; // carries `ledger` (the snapshot), like /api/utterance
    if (!result || !result.ledger || !out.ledgerData) throw new Error('core.js returned no ledger');
    state.rev += 1;
    state.store = out.ledgerData;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(out.ledgerData)); } catch (_) { /* private mode: kept in memory */ }
    return result;
  }

  /** One sentence to a result: here when possible, else on the server. */
  async function understand(text, alternatives) {
    if (useLocal()) {
      try {
        return runLocal({ text, alternatives });
      } catch (err) {
        console.warn('[munshi] local engine failed, asking the server', err);
      }
    }
    return api('/api/utterance', { text, alternatives, lang: state.lang, pending: state.pending });
  }

  async function loadLedger() {
    try {
      const data = await api('/api/ledger', {});
      state.ledger = data;
      state.serverSpeech = Boolean(data.speech && data.speech.server && canRecord());
      state.speech = chooseSpeech();
      el.shopName.textContent = data.shopName;
      warmServer();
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
  const ENTRY_TYPES = { CREDIT: 'credit', PAYMENT: 'payment' };
  let graceTimer = null;

  const cardBox = () => (window.MunshiCard ? document.getElementById('entryCard') : null);

  /** Shows a card model; false when there is no card to show it on. */
  function showCard(model) {
    clearTimeout(graceTimer);
    const box = cardBox();
    if (!box) return false;
    try {
      window.MunshiCard.render(box, { why: [], learned: null, question: null, live: '', timingMs: null, ...model });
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
  }

  function tick() {
    try { if (window.MunshiCard) window.MunshiCard.tick(); } catch (_) { /* no sound is fine */ }
  }

  function parsePartial(text) {
    try { return core() ? core().parse(text, {}) : null; } catch (_) { return null; }
  }

  // Everything an entry needs, and nothing that makes it doubtful. The amount
  // must not be the last thing said: "Ramesh took 2" may still become 200,
  // "paid one hundred" may still go on to "and fifty".
  function isCompleteEntry(f, text) {
    if (!(f && ENTRY_TYPES[f.intent] && f.name && f.amount && !f.negated && !f.isQuestion
      && !(Array.isArray(f.conflicts) && f.conflicts.length))) return false;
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

  const WRITES = ['credit', 'payment', 'corrected'];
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
    if (r) { showCard({ ...base, state: 'remind', question: r.text, name: r.name, amount: r.balance, type: null, reminder: r }); return; }
    const customer = result.action === 'balance' && state.ledger
      && state.ledger.customers.find((c) => c.name === result.focus);
    // An answer, not an entry: never 'final', whose card carries an undo button.
    if (customer) { showCard({ ...base, state: 'answer', question: result.reply, name: customer.name, amount: customer.balance, type: null }); return; }
    const p = result.pending;
    if (p) {
      showCard({ ...base, state: 'asking', question: result.reply, name: p.name || null, amount: p.amount || null, type: ENTRY_TYPES[p.intent] || null });
      return;
    }
    if (['unknown', 'not_found', 'negated'].includes(result.action)) { showCard({ ...base, state: 'error', question: result.reply }); return; }
    clearCard();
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
      if (['credit', 'payment', 'corrected'].includes(list[i].action)) {
        list[i].firstTimeRight = false;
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
      firstTimeRight: !NOT_RIGHT.includes(result.action),
    });
    writeTimings(list);
  }

  /** @param {object} [turn] the timing record of a spoken sentence */
  async function submitUtterance(text, alternatives, source, turn) {
    const clean = (text || '').trim();
    if (!clean || state.busy) return;
    state.busy = true;
    state.lastSource = source;
    showNotice('');
    showExchange(clean, '', false);
    renderMic();
    try {
      const result = await understand(clean, alternatives);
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
    // The ledger is already saved by now (here or on the server): tick at once.
    // Only a real write gets a "written" time; answers and questions would skew the scoreboard.
    const wrote = wroteEntry(result);
    if (turn && wrote) turn.stages.written = now();
    if (wrote) { tick(); state.lastWriteTimed = Boolean(turn); }
    state.pending = result.pending;
    state.focus = result.focus;
    state.ledger = { ...state.ledger, ...result.ledger };
    showExchange(result.heard, result.reply, false);
    renderLedger();
    showResultCard(result, turn);
    // When the app asked a question, open the mic again for the answer,
    // but only if the person was already talking to it.
    const followUp = result.pending && source === 'voice' ? () => useMic() : null;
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

  const COMMIT_AFTER_MS = 250;    // a complete entry unchanged this long is the end of the sentence
  const GIVE_UP_AFTER_MS = 2500;  // no new words this long: take what was heard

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
    let lastText = '';
    let stableTimer = null;
    let staleTimer = null;
    const turn = newTurn('browser');

    // The final result, the meaning-based end and the fallback all end here,
    // and only the first of them counts: one sentence, one write.
    const commit = (text, alternatives) => {
      clearTimeout(stableTimer);
      clearTimeout(staleTimer);
      if (sent || !text) return;
      sent = true;
      turn.stages.speechEnd = now();
      submitUtterance(text, alternatives, 'voice', turn);
    };
    // Ending before the recogniser does: abort(), since stop() would still deliver a final result.
    const commitNow = () => {
      commit(lastText, []);
      try { recognition.abort(); } catch (_) { /* already stopped */ }
    };

    recognition.onstart = () => { state.listening = true; renderMic(); showCard({ state: 'listening' }); };
    recognition.onspeechstart = () => { if (turn.stages.speechStart === null) turn.stages.speechStart = now(); };
    recognition.onresult = (event) => {
      if (sent) return;
      const result = event.results[event.results.length - 1];
      const best = result[0].transcript.trim();
      // Android Chrome can mark a partial final with confidence 0; a real final has a confidence.
      const isFinal = result.isFinal && result[0].confidence !== 0;
      heardAnything = true;
      if (turn.stages.speechStart === null) turn.stages.speechStart = now();
      const changed = best !== lastText;
      if (changed) { lastText = best; turn.stages.lastPartial = now(); }
      showExchange(best, '', !isFinal);
      if (isFinal) {
        commit(best, Array.from(result).slice(1).map((a) => a.transcript.trim()));
        return;
      }
      if (!changed) return;
      // The entry forms on the card while the sentence is still being spoken.
      const frame = parsePartial(best);
      const balance = peekBalance(best, frame);
      showCard(balance
        ? { state: 'forming', name: balance.name, amount: balance.balance, type: null, live: best, why: (frame && frame.why) || [] }
        : {
          state: 'forming', live: best, why: (frame && frame.why) || [],
          name: (frame && frame.name) || null, amount: (frame && frame.amount) || null, type: (frame && ENTRY_TYPES[frame.intent]) || null,
        });
      // Turn-end by meaning: a complete entry (or a question about a known
      // customer) that stays the same for a moment is the end of the sentence.
      // Anything else waits for the recogniser, or for a long silence.
      clearTimeout(stableTimer);
      clearTimeout(staleTimer);
      if (balance || isCompleteEntry(frame, best)) stableTimer = setTimeout(commitNow, COMMIT_AFTER_MS);
      staleTimer = setTimeout(commitNow, GIVE_UP_AFTER_MS);
    };
    recognition.onerror = (event) => {
      // The browser has no working speech service here: hand over to the server's.
      if (state.serverSpeech && ['network', 'service-not-allowed', 'language-not-supported'].includes(event.error)) {
        failed = true;
        state.speech = 'server';
        renderStaticText();
        showNotice(t('browserSpeechFailed'));
        return;
      }
      let key = MIC_ERRORS[event.error];
      if (key === 'micNetwork' && isBrave) key = 'micBrave';
      failed = true;
      if (key) showNotice(t(key));
      if (key && key !== 'micNoSpeech') el.typing.open = true;
    };
    recognition.onend = () => {
      state.listening = false;
      state.recognition = null;
      // Ended with words but no final result (it happens on Android): they count.
      if (!sent && lastText && !failed) commit(lastText, []);
      clearTimeout(stableTimer);
      clearTimeout(staleTimer);
      if (!sent) clearCard();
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
      rec.turn.stages.speechEnd = now();
      if (rec.spokeUntil !== null) rec.turn.stages.lastPartial = Math.round(rec.spokeUntil);
      submitVoice(new Blob(rec.chunks, { type: rec.mime }), early, rec.spokeUntil, rec.turn);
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
  async function submitVoice(blob, early, spokeUntil, turn) {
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
          if (useLocal()) result = await understand(data.heard, []);
          else {
            result = data.dryRun
              ? await api('/api/utterance', { text: data.heard, alternatives: [], lang: state.lang, pending: state.pending })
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
        result = data.action === 'no_speech' || !data.heard ? { action: 'no_speech' } : await understand(data.heard, []);
        if (data.timing) result.timing = data.timing;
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

  // "Your shop": a name set here wins over the server's.
  function showShop() {
    el.shopName.textContent = shop.name || serverShopName;
    el.shopNameInput.value = shop.name || '';
    el.upiInput.value = shop.upi || '';
  }
  el.shopForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = el.shopNameInput.value.trim().slice(0, 60);
    const upi = el.upiInput.value.trim();
    if (upi && !UPI_ID.test(upi)) {
      el.shopHint.textContent = t('upiInvalid');
      el.upiInput.focus();
      return;
    }
    shop = { name, upi };
    try { localStorage.setItem(SHOP_KEY, JSON.stringify(shop)); } catch (_) { /* private mode: kept in memory */ }
    showShop();
    el.shopHint.textContent = t('shopSaved');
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
      state.lastWriteTimed = false;
      clearCard();
      state.ledger = { ...state.ledger, ...result.ledger };
      state.pending = null;
      state.focus = null;
      showExchange(t('undoLast'), result.reply, false);
      renderLedger();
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
      const result = await api('/api/reset', { confirm: true });
      state.ledger = { ...state.ledger, ...result.ledger };
      state.pending = null;
      state.focus = null;
      state.lastWriteTimed = false;
      clearCard();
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
    serverShopName = (data && data.shopName) || '';
    showShop();
    state.lang = LANGS.includes(saved) ? saved : (data && LANGS.includes(data.defaultLang) ? data.defaultLang : 'hi');
    renderStaticText();
    renderLedger();
    showVoiceSupportNotice();
  })();
})();
