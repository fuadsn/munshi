/* Munshi · bahi khata view. Draws the design's cover, ledger pages and dock
   from what app.js reports: munshi:ledger, munshi:card, munshi:mic, munshi:shop. */
(function () {
  const $ = (id) => document.getElementById(id);
  const root = $('bahi');
  if (!root) return;
  document.body.classList.add('bahi-on');

  // Real controls move into the new shell, so app.js keeps driving them.
  $('bTools').prepend($('langSwitch'));
  $('bPill').append($('micButton'));
  $('bTypeSlot').append($('typing'));
  $('bTypeSlot').before($('notice'));
  $('bExtra').append($('speakToggle').closest('label'));
  $('typing').open = true;
  $('bDrawerBody').append($('shopSettings'));
  $('shopSettings').open = true;
  const bars = document.createElement('span');
  bars.className = 'b-bars';
  bars.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 21; i++) bars.append(document.createElement('i'));
  $('micButton').append(bars);

  const T = {
    ml: {
      total: 'മൊത്തം ബാക്കി', people: 'ആളുകൾ', today: 'ഇന്ന്', old: '30+ ദിവസം', shop: 'കടയും UPI യും', back: 'ഇന്ന്',
      todayPage: 'ഇന്നത്തെ കണക്ക്', everyone: 'എല്ലാവരും', backPeople: '‹ എല്ലാവരും',
      leftCols: ['സമയം', 'പേര്', 'കടം', 'വരവ്'], peopleCols: ['തീയതി', 'പേര്', '', 'ബാക്കി'], khataCols: ['തീയതി', 'ബാക്കി', 'കടം', 'വരവ്'],
      khata: n => `${n} · കണക്ക്`, entries: n => `${n} എൻട്രി`, log: n => `${n} പേർ`, baaki: v => `₹${v} ബാക്കി`, clear: 'ബാക്കിയില്ല',
      oldTag: '  30+ ദിവസം', advance: '  അഡ്വാൻസ്', footBaaki: v => `ബാക്കി ₹${v}`,
      listen: 'കേൾക്കുന്നുണ്ട്', thinking: 'എഴുതുന്നു', typing: 'എഴുതാം · Wispr Flow വഴിയും പറയാം', typeHint: 'എഴുതാൻ Enter · മായ്ക്കാൻ Esc',
      typePh: 'ഇവിടെ എഴുതൂ, അല്ലെങ്കിൽ Wispr Flow വഴി പറയൂ',
      written: 'എഴുതി', undo: 'തെറ്റിയോ? മായ്ക്കൂ', credit: 'കടം', payment: 'വരവ്', opening: 'പഴയ ബാക്കി',
      nowOwes: (n, v) => `${n}, ഇനി ₹${v} ബാക്കി`, balOf: n => `${n} · ബാക്കി`, lit: 'രണ്ട് പേജിലും അടയാളപ്പെടുത്തി', remind: 'ഓർമ്മിപ്പിക്കൂ',
      notYet: n => n ? `${n} · ഇതുവരെ എഴുതിയില്ല` : 'ഇതുവരെ എഴുതിയില്ല', miss: 'മനസ്സിലായില്ല · എഴുതിയില്ല', summary: 'ഇന്നത്തെ കണക്ക്',
      remindOf: n => `ഓർമ്മിപ്പിക്കൂ · ${n}`, ready: 'സന്ദേശം തയ്യാർ', send: 'WhatsApp വഴി അയയ്ക്കൂ', later: 'പിന്നീട്',
      shubh: 'ശുഭലാഭം', jod: 'ആകെ',
      udhaar: 'കടം', jama: 'വരവ്', yes: 'അതെ', no: 'വേണ്ട', drawer: 'കടയും UPI യും', close: 'അടയ്ക്കൂ',
      remindCommand: n => `${n} ഓർമ്മിപ്പിക്കൂ`,
      summaries: { today: 'ഇന്നത്തെ കണക്ക്', yesterday: 'ഇന്നലത്തെ കണക്ക്', week: 'ഈ ആഴ്ച', month: 'ഈ മാസം', outstanding: 'മൊത്തം ബാക്കി',
        overdue: '30 ദിവസം കഴിഞ്ഞ ബാക്കി', all: 'എല്ലാവരുടെയും ബാക്കി', allPaid: 'എല്ലാവരുടെയും വരവ്', top: 'ഏറ്റവും കൂടുതൽ ബാക്കി' },
    },
    hi: {
      remindCommand: n => `${n} ko yaad dilao`,
      summaries: { today: 'Aaj ka hisaab', yesterday: 'Kal ka hisaab', week: 'Is hafte', month: 'Is mahine', outstanding: 'Kul baaki',
        overdue: '30+ din purana', all: 'Sab ka baaki', allPaid: 'Sab ne diya', top: 'Sabse zyada baaki' },
      total: 'Kul baaki', people: 'Log', today: 'Aaj', old: '30+ din', shop: 'Dukaan aur UPI', back: 'Aaj',
      todayPage: 'AAJ KA PANNA', everyone: 'SAB LOG', backPeople: '‹ SAB LOG',
      leftCols: ['समय', 'नाम', 'उधार', 'जमा'], peopleCols: ['आखिरी', 'नाम', '', 'बाकी'], khataCols: ['तारीख', 'बाकी', 'उधार', 'जमा'],
      khata: (n) => `${n} का खाता`, entries: (n) => `${n} entries`, log: (n) => `${n} log`, baaki: (v) => `₹${v} baaki`, clear: 'hisaab saaf',
      oldTag: '  30+ din', advance: '  advance', footBaaki: (v) => `baaki ₹${v}`,
      listen: 'Sun raha hoon', thinking: 'Likh raha hoon', typing: 'Likh rahe hain · Wispr Flow se bhi', typeHint: 'Enter dabaiye to likh doon · Esc chhod de',
      typePh: 'Ya yahan likhiye, ya Wispr Flow se boliye',
      written: 'Likh diya', undo: 'Galat? hatao', credit: 'udhaar', payment: 'jama', opening: 'purana baaki',
      nowOwes: (n, v) => `${n} ka baaki ab ₹${v}`, balOf: (n) => `${n} ka baaki`, lit: 'Dono panno par chamak raha hai', remind: 'Yaad dilao',
      notYet: (n) => (n ? `${n} · abhi likha nahi` : 'Abhi likha nahi'), miss: 'Samjha nahi · likha nahi', summary: 'Aaj ka hisaab',
      remindOf: (n) => `Yaad dilao · ${n}`, ready: 'Sandesh taiyaar hai', send: 'WhatsApp par bhejo', later: 'Rehne do',
      shubh: '॥ शुभ लाभ ॥', jod: 'जोड़',
      udhaar: 'Udhaar', jama: 'Jama', yes: 'Haan', no: 'Nahi', drawer: 'Dukaan aur UPI', close: 'Band karo',
    },
    en: {
      remindCommand: n => `remind ${n}`,
      summaries: { today: "Today's account", yesterday: "Yesterday's account", week: 'This week', month: 'This month', outstanding: 'Total owed',
        overdue: 'Owing 30+ days', all: 'Everyone owes', allPaid: 'Everyone paid', top: 'Who owes most' },
      total: 'Total owed', people: 'People', today: 'Today', old: '30+ days', shop: 'Shop and UPI', back: 'Today',
      todayPage: "TODAY'S PAGE", everyone: 'EVERYONE', backPeople: '‹ EVERYONE',
      leftCols: ['Time', 'Name', 'Credit', 'Paid'], peopleCols: ['Last', 'Name', '', 'Owes'], khataCols: ['Date', 'Owes', 'Credit', 'Paid'],
      khata: (n) => `${n}'s khata`, entries: (n) => `${n} entries`, log: (n) => `${n} people`, baaki: (v) => `owes ₹${v}`, clear: 'all clear',
      oldTag: '  30+ days', advance: '  advance', footBaaki: (v) => `owes ₹${v}`,
      listen: 'Listening', thinking: 'Writing', typing: 'Typing · or dictate with Wispr Flow', typeHint: 'Enter to write it · Esc to clear',
      typePh: 'Or type here, or dictate with Wispr Flow',
      written: 'Written', undo: 'Wrong? Undo', credit: 'credit', payment: 'paid', opening: 'old balance',
      nowOwes: (n, v) => `${n} now owes ₹${v}`, balOf: (n) => `${n}'s balance`, lit: 'Lit up on both pages', remind: 'Remind',
      notYet: (n) => (n ? `${n} · not written yet` : 'Not written yet'), miss: 'Not understood · nothing written', summary: "Today's account",
      remindOf: (n) => `Reminder · ${n}`, ready: 'Message ready', send: 'Send on WhatsApp', later: 'Not now',
      shubh: '॥ Shubh Labh ॥', jod: 'Total',
      udhaar: 'Credit', jama: 'Paid', yes: 'Yes', no: 'No', drawer: 'Shop and UPI', close: 'Close',
    },
  };
  const lang = () => T[document.documentElement.lang] ? document.documentElement.lang : 'hi';
  const t = (k, ...a) => { const v = T[lang()][k]; return typeof v === 'function' ? v(...a) : v; };
  const m = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const day = (iso) => new Date(iso).toDateString();
  const hhmm = (iso) => { const d = new Date(iso); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const dmon = (iso) => new Date(iso).toLocaleDateString(lang() === 'ml' ? 'ml-IN' : 'en-GB', { day: '2-digit', month: 'short' });
  const isPay = (e) => e.type === 'payment';

  let ledger = null, who = '', hl = '', seen = null, fresh = new Set(), card = null, mic = { listening: false, busy: false };
  let idleTimer = 0;

  function submit(text) {
    $('typeInput').value = text;
    $('typeForm').requestSubmit();
  }

  // ---------- pages ----------
  function row(cells, opts = {}) {
    const r = el('div', 'b-row' + (opts.tap ? ' tap' : '') + (opts.hl ? ' hl' : '') + (opts.fresh ? ' fresh' : ''));
    r.append(el('span', 'b-wash'), el('span', 'b-c0', cells[0]));
    const ink = el('span', 'b-ink');
    const c1 = el('span', 'b-c1' + (opts.c1cls ? ' ' + opts.c1cls : ''), cells[1]);
    if (opts.small) c1.append(el('small', '', opts.small));
    ink.append(c1, el('span', 'b-c2 red', cells[2]), el('span', 'b-c3 ' + (opts.c3 || 'blue'), cells[3]));
    r.append(ink);
    if (opts.tap) r.addEventListener('click', opts.tap);
    return r;
  }
  function cols(node, names) { node.replaceChildren(...names.map((n, i) => el('span', 'b-c' + i, n))); }
  function foot(node, note, v2, v3, v3cls) {
    const c1 = el('span', 'b-c1'); c1.append(el('span', 'b-jod' + (lang() === 'en' ? ' en' : ''), t('jod')), el('span', 'b-note', note));
    const c2 = el('span', 'b-c2 red'); c2.append(el('span', 'b-dbl', v2));
    const c3 = el('span', 'b-c3 ' + v3cls); c3.append(el('span', 'b-dbl', v3));
    node.replaceChildren(el('span', 'b-c0'), c1, c2, c3);
  }
  const openPerson = (name) => { who = name; root.classList.add('show-right'); render(); };

  function render() {
    if (!ledger) return;
    const L = lang();
    const customers = ledger.customers || [];
    const all = customers.flatMap((c) => (c.entries || []).map((e) => ({ ...e, name: e.name || c.name })));
    const today = all.filter((e) => day(e.at) === new Date().toDateString()).sort((a, b) => new Date(a.at) - new Date(b.at) || a.id - b.id);
    const oldCut = Date.now() - 30 * 864e5;
    const old = customers.filter((c) => c.balance > 0 && new Date(c.lastAt).getTime() < oldCut);

    // cover
    $('bShop').textContent = [$('shopName').textContent, new Date().toLocaleDateString(L + '-IN', { weekday: 'long' }) + ', ' + dmon(Date.now())].filter(Boolean).join(' · ');
    $('bTotal').textContent = m(ledger.summary.totalOutstanding);
    $('bPeopleN').textContent = customers.length;
    $('bToday').textContent = today.length;
    $('bOld').textContent = old.length;
    ['total', 'people', 'today', 'old'].forEach((k) => { $('bL_' + k).textContent = t(k); });
    $('bShopBtn').textContent = t('shop');
    $('bDrawerClose').setAttribute('aria-label', t('close'));
    $('bBackTxt').textContent = t('back');
    $('typeInput').placeholder = t('typePh');

    // left: today's page
    $('bLeftKick').textContent = t('todayPage');
    $('bLeftTitle').textContent = t('shubh');
    cols($('bLeftCols'), T[L].leftCols);
    $('bLeftRows').replaceChildren(...today.map((e) => row(
      [hhmm(e.at), e.name, isPay(e) ? '' : m(e.amount), isPay(e) ? m(e.amount) : ''],
      { hl: hl && e.name === hl, fresh: fresh.has(e.id), tap: () => openPerson(e.name) },
    )));
    foot($('bLeftFoot'), t('entries', today.length),
      m(today.filter((e) => !isPay(e)).reduce((a, e) => a + e.amount, 0)),
      m(today.filter(isPay).reduce((a, e) => a + e.amount, 0)), 'blue');

    // right: everyone, or one khata
    const right = $('bRight');
    const person = who && customers.find((c) => c.name === who);
    right.classList.toggle('people', !person);
    const kick = $('bRightKick');
    kick.textContent = person ? t('backPeople') : t('everyone');
    kick.disabled = !person;
    if (person) {
      $('bRightTitle').textContent = t('khata', person.name);
      cols($('bRightCols'), T[L].khataCols);
      const list = (person.entries || []).slice().reverse();
      let run = person.balance - list.reduce((a, e) => a + (isPay(e) ? -e.amount : e.amount), 0);
      $('bRightRows').replaceChildren(...list.map((e) => {
        run += isPay(e) ? -e.amount : e.amount;
        return row([day(e.at) === new Date().toDateString() ? t('today') : dmon(e.at), run ? t('baaki', m(run)) : t('clear'),
          isPay(e) ? '' : m(e.amount), isPay(e) ? m(e.amount) : ''],
        { c1cls: 'run' + (run ? '' : ' clear'), hl: hl === person.name && day(e.at) === new Date().toDateString(), fresh: fresh.has(e.id) });
      }));
      foot($('bRightFoot'), t('footBaaki', m(person.balance)),
        m(list.filter((e) => !isPay(e)).reduce((a, e) => a + e.amount, 0)), m(list.filter(isPay).reduce((a, e) => a + e.amount, 0)), 'blue');
    } else {
      $('bRightTitle').textContent = t('shubh');
      cols($('bRightCols'), T[L].peopleCols);
      $('bRightRows').replaceChildren(...customers.map((c) => row(
        [dmon(c.lastAt), c.name, '', c.balance ? m(Math.abs(c.balance)) : '—'],
        { small: c.balance > 0 && new Date(c.lastAt).getTime() < oldCut ? t('oldTag') : c.balance < 0 ? t('advance') : '',
          c3: c.balance < 0 ? 'blue' : 'red', hl: hl === c.name, tap: () => openPerson(c.name) },
      )));
      foot($('bRightFoot'), t('log', customers.length), '', '₹' + m(ledger.summary.totalOutstanding), 'red');
    }
  }

  // ---------- dock ----------
  function words(text, model, live) {
    const box = el('div', 'b-words');
    const list = String(text || '').split(/\s+/).filter(Boolean);
    const name = String(model?.name || '').toLowerCase();
    const types = /^(udhaar|udhar|उधार|jama|जमा|diye|दिए|diya|दिया|credit|paid|gave|baaki|बाकी|കടം|പറ്റ്|വരവ്|തന്നു|അടച്ചു|ബാക്കി)$/i;
    list.forEach((w, i) => {
      let cls = 'w';
      if (live && i === list.length - 1) cls += ' dim';
      else if (name && (w.toLowerCase() === name || name.split(' ').includes(w.toLowerCase()))) cls += ' name';
      else if (/[൦-൯]/.test(w) || window.MunshiCore?.isNumberWord(w) || /\d/.test(w) || /^(sau|सौ|hazaar|हज़ार|हजार|do|दो|teen|तीन|paanch|पांच|पाँच)$/i.test(w)) cls += ' amt';
      else if (types.test(w)) cls += ' type';
      box.append(el('span', cls, w));
    });
    if (live) box.append(el('span', 'b-caret'));
    return box;
  }

  function slip({ label, gold, undo, grace, title, sub, msg, link, chips, extra }) {
    const out = [];
    const head = el('div', 'b-sliphead');
    head.append(el('span', 'b-label' + (gold ? ' gold' : ''), label));
    if (undo) { const u = el('button', 'b-undo', t('undo')); u.type = 'button'; u.addEventListener('click', () => $('undoButton').click()); head.append(u); }
    out.push(head);
    if (grace) { const g = el('div', 'b-grace'); g.style.setProperty('--grace', grace + 'ms'); g.append(el('i')); out.push(g); }
    if (title) out.push(el('div', 'b-slip-title', title));
    if (sub) out.push(el('div', 'b-slip-sub', sub));
    if (msg) {
      const b = el('div', 'b-msg', msg);
      if (link) { const a = el('a', '', link.text); a.href = link.href; a.target = '_blank'; a.rel = 'noopener'; b.append(a); }
      out.push(b);
    }
    if (extra) out.push(extra);
    if (chips && chips.length) {
      const row = el('div', 'b-chips');
      chips.forEach((c) => {
        const b = el(c.href ? 'a' : 'button', 'b-chip' + (c.money ? ' money' : '') + (c.primary ? ' primary' : ''), c.t);
        if (c.href) { b.href = c.href; b.target = '_blank'; b.rel = 'noopener'; } else b.type = 'button';
        if (c.go) b.addEventListener('click', c.go);
        row.append(b);
      });
      out.push(row);
    }
    return out;
  }

  function dock() {
    const say = $('bSay');
    const typing = document.activeElement === $('typeInput') && $('typeInput').value.trim();
    root.classList.toggle('typing', Boolean(typing));
    clearTimeout(idleTimer);
    let parts = [];
    const c = card;
    const kind = c && c.state;
    const nm = c && c.name;
    const display = name => name && (window.MunshiCore?.nameForReply(name, lang()) || name);
    if (typing) {
      parts = [el('div', 'b-label', t('typing')), el('div', 'b-hint', t('typeHint'))];
    } else if (mic.listening || kind === 'forming' || kind === 'listening') {
      const ear = { stream: 'Sarvam', browser: 'Chrome', offline: 'offline', server: 'Sarvam' }[mic.ear] || '';
      // No live words while speaking: the recogniser's half-heard guesses only distract. The answer follows.
      parts = [el('div', 'b-label', (mic.busy ? t('thinking') : t('listen')) + (ear ? ` · ${ear}` : ''))];
    } else if (mic.busy) {
      parts = [el('div', 'b-label', t('thinking'))];
    } else if (kind === 'provisional' || kind === 'final') {
      const ms = c.timingMs;
      const bal = ledger && (ledger.customers || []).find((x) => x.name === nm);
      parts = slip({
        label: t('written') + (Number.isFinite(ms) ? ` · ${(Math.max(ms, 0) / 1000).toFixed(2)} s` : ''), gold: true,
        undo: true, grace: kind === 'provisional' ? c.graceMs || 3200 : 0,
        title: `${display(nm)}, ${m(c.amount)} ${t(c.type === 'payment' ? 'payment' : c.type === 'opening' ? 'opening' : 'credit')}.`,
        sub: bal ? t('nowOwes', display(nm), m(bal.balance)) : '',
      });
      if (kind === 'final') idleTimer = setTimeout(() => { if (card === c) { card = null; dock(); } }, 4000);
    } else if (kind === 'answer') {
      parts = slip({ label: t('balOf', display(nm)), title: '₹' + m(c.amount), sub: c.question || t('lit'),
        chips: [{ t: t('remind'), go: () => submit(t('remindCommand', nm)) }] });
    } else if (kind === 'asking') {
      const chips = c.ask === 'amount' ? [100, 200, 500].map((a) => ({ t: '₹' + a, money: true, go: () => submit(String(a)) }))
        : c.ask === 'type' ? [{ t: t('udhaar'), go: () => submit(t('udhaar')) }, { t: t('jama'), go: () => submit(t('jama')) }]
          : ['entry', 'confirm'].includes(c.ask) ? [{ t: t('yes'), primary: true, go: () => submit(t('yes')) }, { t: t('no'), go: () => submit(t('no')) }]
            : [];
      parts = slip({ label: t('notYet', display(nm)), title: c.question, chips });
    } else if (kind === 'remind') {
      const r = c.reminder || {};
      const lines = String(c.question || r.text || '').split('\n');
      const pay = r.payUrl ? { text: r.payUrl, href: r.payUrl } : null;
      parts = slip({ label: t('remindOf', display(nm)), title: t('ready'), msg: lines.filter((l) => !r.payUrl || !l.includes(r.payUrl)).join('\n').trim(), link: pay,
        extra: c.setup && !c.setup.hidden ? c.setup : null,
        chips: [{ t: t('send'), href: r.url || undefined, primary: true }, { t: t('later'), go: () => { card = null; dock(); } }] });
    } else if (kind === 'summary') {
      const k = c.summary && c.summary.kind;
      const label = t('summaries')[k] || t('summaries').top;
      const people = (c.summary && c.summary.customers) || [];
      parts = slip({ label, title: people.length ? '' : (c.question || $('replyText').textContent || '') });
      for (const p of people) {
        const r = el('div', 'b-slip-title b-sumrow');
        r.append(el('span', '', display(p.name)), el('span', 'amt', '₹' + m(p.balance)));
        parts.push(r);
      }
    } else if (kind === 'note') {
      parts = slip({ label: '', title: c.question || '' });
    } else if (kind === 'error') {
      parts = slip({ label: t('miss'), title: c.question || $('replyText').textContent || '' });
    }
    say.replaceChildren(...parts);
  }


  // ---------- the pill's bars follow the voice ----------
  // Level, best first: the ear's own samples (offline Vosk, iPhone stream), then
  // a meter of our own on a laptop, then, on a phone using the browser's speech
  // (a second mic there can stop it hearing), a pulse each time a word arrives.
  const E = [.25, .35, .5, .62, .75, .85, .93, 1, 1, 1, 1, 1, 1, 1, .93, .85, .75, .62, .5, .35, .25];
  const phone = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
  let amp = E.map(() => 0.1), loud = 0, floor = 0.004, sweep = 0, wordKick = 0, meter = null, meterWant = false, meterTimer = 0;

  async function openMeter() {
    meterWant = true;
    if (meter || phone || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (!meterWant) { stream.getTracks().forEach((tr) => tr.stop()); return; }
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(an);
      meter = { stream, ctx, an, buf: new Float32Array(an.fftSize) };
    } catch (_) { meter = null; /* no meter: the word pulse still moves the bars */ }
  }
  function closeMeter() {
    meterWant = false;
    if (!meter) return;
    meter.stream.getTracks().forEach((tr) => tr.stop());
    meter.ctx.close().catch(() => {});
    meter = null;
  }
  function level() {
    const shared = window.MunshiLevel;
    if (shared && performance.now() - shared.t < 400) return shared.v;
    if (meter) {
      meter.an.getFloatTimeDomainData(meter.buf);
      let sq = 0;
      for (let i = 0; i < meter.buf.length; i++) sq += meter.buf[i] * meter.buf[i];
      return Math.sqrt(sq / meter.buf.length);
    }
    return null;
  }
  function pulse() {
    const list = bars.children;
    if (mic.busy && !mic.listening) {
      sweep = (sweep + 1) % 26;
      for (let i = 0; i < list.length; i++) {
        const a = 0.1 + 0.6 * Math.exp(-((i - sweep + 2) ** 2) / 3);
        list[i].style.height = Math.round(3 + a * 30) + 'px';
        list[i].style.background = Math.abs(i - sweep + 2) < 2 ? '#b5291b' : 'rgba(126,26,18,.3)';
      }
      return;
    }
    const v = level();
    let now;
    if (v === null) { now = wordKick; wordKick *= 0.82; }
    else {
      floor = v < floor ? Math.max(v, 0.002) : Math.min(floor * 1.002, 0.05); // room noise: drops at once, creeps back up
      now = Math.min(1, Math.max(0, (v - floor * 1.5) * 18));
    }
    loud = loud * 0.5 + now * 0.5;
    const silent = loud < 0.06;
    amp = amp.map((a, i) => {
      const target = silent ? 0.06 : Math.max(0.08, E[i] * loud * (0.3 + 0.7 * Math.random()));
      return a * 0.35 + target * 0.65;
    });
    for (let i = 0; i < list.length; i++) {
      list[i].style.height = Math.round(3 + Math.min(1, amp[i]) * 30) + 'px';
      list[i].style.background = silent ? 'rgba(126,26,18,.45)' : '#7e1a12';
    }
  }
  function micChanged() {
    const on = mic.listening || mic.busy;
    if (mic.listening) openMeter(); else closeMeter();
    if (on && !meterTimer) meterTimer = setInterval(pulse, 90);
    if (!on && meterTimer) { clearInterval(meterTimer); meterTimer = 0; amp = E.map(() => 0.1); loud = 0; }
  }
  let lastLive = '';
  document.addEventListener('munshi:card', (ev) => {
    const live = ev.detail && ev.detail.live;
    if (live && live !== lastLive) wordKick = 1;
    lastLive = live || '';
  });

  // ---------- events from app.js ----------
  document.addEventListener('munshi:ledger', (ev) => {
    const next = ev.detail.ledger;
    const ids = new Set((next.customers || []).flatMap((c) => (c.entries || []).map((e) => e.id)));
    fresh = seen ? new Set([...ids].filter((id) => !seen.has(id))) : new Set();
    seen = ids;
    ledger = next;
    if (who && !(ledger.customers || []).some((c) => c.name === who)) who = '';
    render();
    dock();
  });
  document.addEventListener('munshi:card', (ev) => {
    card = ev.detail;
    const k = card && card.state;
    // A question only lights that person's row on everyone's page: nothing opens, nothing is written.
    if (k === 'answer') { hl = card.name; who = ''; root.classList.remove('show-right'); }
    else if (k === 'remind') { hl = ''; who = card.name; }
    else if (k && k !== 'forming') hl = '';
    render();
    dock();
  });
  document.addEventListener('munshi:mic', (ev) => { mic = ev.detail; micChanged(); dock(); });
  document.addEventListener('munshi:lang', () => { render(); dock(); });

  $('bPeopleN').addEventListener('click', () => { who = ''; root.classList.add('show-right'); render(); });
  $('bBack').addEventListener('click', () => { root.classList.remove('show-right'); who = ''; hl = ''; render(); });
  $('bRightKick').addEventListener('click', () => { who = ''; hl = ''; render(); });
  $('bShopBtn').addEventListener('click', () => { $('bDrawerTitle').textContent = t('drawer'); $('bDrawer').showModal(); });
  $('bDrawerClose').addEventListener('click', () => $('bDrawer').close());
  $('typeInput').addEventListener('input', dock);
  $('typeInput').addEventListener('blur', dock);
  $('typeInput').addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('typeInput').value = ''; dock(); } });
  // On a laptop, typing anywhere starts a sentence in the dock.
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable || document.querySelector('dialog[open]'))) return;
    $('typeInput').focus();
  });
})();
