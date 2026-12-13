/* /demo: the laptop page for judges. Reads what the app left in this
   browser's storage and runs Munshi Core in the tab. It never writes storage. */
(function () {
  'use strict';

  const core = window.MunshiCore;
  const $ = (id) => document.getElementById(id);
  const read = (key) => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; } };
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const pct = (part, whole) => `${Math.round((100 * part) / whole)}%`;
  const fmtMs = (v) => (v < 1 ? v.toFixed(3) : v < 10 ? v.toFixed(2) : String(Math.round(v)));
  const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  // Builds an element; text always goes in as textContent.
  const h = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };

  if (!core) $('coreMissing').hidden = false;
  else $('coreVersion').textContent = `core ${core.version}`;

  // ---- a. Scoreboard, from the app's timing log ----------------------------

  function scoreboard() {
    const log = read('munshi.timings');
    const rows = Array.isArray(log) ? log.filter((r) => r && typeof r === 'object') : [];
    const timed = rows.filter((r) => num(r.heardToWrittenMs) !== null && r.heardToWrittenMs >= 0);
    $('boardEmpty').hidden = rows.length > 0;
    $('board').hidden = rows.length === 0;
    if (!rows.length) return;

    const times = timed.map((r) => r.heardToWrittenMs);
    if (times.length) {
      const mid = median(times);
      const over = times.filter((t) => t > 1000).length;
      $('median').textContent = `${Math.round(mid)} ms`;
      $('medianSub').textContent = mid <= 700 ? `under Flow's 700 ms line, over ${times.length} sentences` : `over the 700 ms line, over ${times.length} sentences`;
      $('tileMedian').dataset.good = mid <= 700;
      $('tail').textContent = pct(over, times.length);
      $('tailSub').textContent = `${over} of ${times.length} took longer than 1 s`;
    } else {
      $('median').textContent = '–';
      $('medianSub').textContent = 'no sentence was written yet';
      $('tail').textContent = '–';
      $('tailSub').textContent = '';
    }

    const judged = rows.filter((r) => typeof r.firstTimeRight === 'boolean');
    const right = judged.filter((r) => r.firstTimeRight).length;
    $('right').textContent = judged.length ? pct(right, judged.length) : '–';
    $('rightSub').textContent = judged.length ? `edit rate ${pct(judged.length - right, judged.length)}, goal 0` : 'not recorded yet';

    const fixed = rows.filter((r) => r.corrected === true || r.action === 'corrected' || r.action === 'reversed').length;
    $('tileBack').hidden = fixed === 0; // nothing to show until something was fixed
    $('backtrack').textContent = String(fixed);
    $('backSub').textContent = fixed === 1 ? 'entry fixed by just saying so' : 'entries fixed by just saying so';

    // Entries written, then undone, corrected or reversed. app.js marks them `wrong`;
    // older logs only flipped firstTimeRight on the credit or payment row.
    const writes = rows.filter((r) => ['credit', 'payment', 'corrected'].includes(r.action));
    const wrong = writes.filter((r) => r.wrong === true || (r.action !== 'corrected' && r.firstTimeRight === false)).length;
    $('tileWrong').hidden = wrong === 0;
    $('wrong').textContent = String(wrong);
    $('wrongSub').textContent = `of ${writes.length} written: later undone, corrected or reversed`;

    // One bar per recent sentence: the speech service's share, then Munshi's own.
    const recent = timed.slice(-12).reverse();
    const scale = Math.max(1200, ...recent.map((r) => r.heardToWrittenMs));
    const list = $('bars');
    list.replaceChildren();
    for (const r of recent) {
      const total = r.heardToWrittenMs;
      const munshi = Math.min(total, Math.max(0, num(r.understandMs) || 0));
      const li = h('li');
      li.append(h('span', 'heard', r.heard || '(no text)'));
      const track = h('span', 'track');
      const speech = h('span', 'seg speech');
      speech.style.width = `${(100 * (total - munshi)) / scale}%`;
      const own = h('span', 'seg munshi');
      own.style.width = `${(100 * munshi) / scale}%`;
      const line = h('span', 'line700');
      line.style.left = `${(100 * 700) / scale}%`;
      track.append(speech, own, line);
      const by = r.path ? `${r.path} · ` : ''; // browser, server, offline or dictation
      li.append(track, h('span', 'total', `${Math.round(total)} ms`),
        h('span', 'split', by + (num(r.understandMs) === null ? 'Munshi –' : `Munshi ${fmtMs(munshi)} ms`)));
      if (total > 1000) li.classList.add('slow');
      list.append(li);
    }
  }

  // ---- b. Test set ---------------------------------------------------------

  const RUNS = 100;
  let sentences = [];
  const describe = (f) => {
    if (!f || !f.intent) return f && (f.name || f.amount) ? `? · ${f.name || ''} ${f.amount ? '₹' + f.amount : ''}`.trim() : 'nothing';
    const parts = [(f.wrote ? 'wrote ' : '') + f.intent.toLowerCase()];
    if (f.name) parts.push(f.name);
    if (f.amount) parts.push(`₹${f.amount}`);
    else if (f.full) parts.push('all of it');
    return parts.join(' · ');
  };
  const same = (a, b) => (a == null ? null : String(a).toLowerCase()) === (b == null ? null : String(b).toLowerCase());
  const isRight = (frame, e) => frame.intent === e.intent && same(frame.name, e.name) &&
    (num(frame.amount) || null) === (e.amount || null) && (!e.full || frame.full === true);

  function drawSet(results) {
    const body = $('setRows');
    body.replaceChildren();
    sentences.forEach((s, i) => {
      const got = results && results[i];
      const tr = h('tr', got ? (got.ok ? 'ok' : 'bad') : '');
      tr.append(h('td', 'say', s.say), h('td', 'tag', s.tag || ''), h('td', '', describe(s.expect)),
        h('td', '', got ? describe(got.frame) : ''), h('td', 'num', got ? fmtMs(got.ms) : ''),
        h('td', 'mark', got ? (got.ok ? '✓' : '✗') : ''));
      body.append(tr);
    });
  }

  // The entry the engine writes for a sentence, on the sample shop. Some fixes
  // (a correction mid-sentence) may live in the engine rather than the parser.
  const written = (s) => {
    const { result } = core.handle({ text: s.say, lang: 'hi' }, sampleShop());
    const e = result.entry;
    return e ? { intent: e.type.toUpperCase(), name: e.name, amount: e.amount, wrote: true } : null;
  };

  function runSet() {
    if (!core || !sentences.length) return;
    for (const s of sentences) core.parse(s.say); // warm-up
    const results = sentences.map((s) => {
      let frame;
      const t0 = performance.now();
      for (let i = 0; i < RUNS; i++) frame = core.parse(s.say);
      const ms = (performance.now() - t0) / RUNS;
      if (isRight(frame, s.expect) || !s.expect.amount) return { frame, ms, ok: isRight(frame, s.expect) };
      const entry = written(s);
      return entry && isRight(entry, s.expect) ? { frame: entry, ms, ok: true } : { frame, ms, ok: false };
    });
    const right = results.filter((r) => r.ok).length;
    const total = results.reduce((sum, r) => sum + r.ms, 0);
    const score = $('setScore');
    score.replaceChildren(h('strong', '', `${right} of ${results.length} right`),
      h('span', '', `${fmtMs(total)} ms for all ${results.length}, ${fmtMs(total / results.length)} ms each`));
    drawSet(results);
  }

  fetch('/demo-sentences.json')
    .then((res) => res.json())
    .then((data) => { sentences = Array.isArray(data.sentences) ? data.sentences : []; drawSet(null); })
    .catch(() => { $('setScore').textContent = 'Could not load /demo-sentences.json'; });
  $('runSet').addEventListener('click', runSet);

  // The test suite's own count, written by hand into /bench.json after each run:
  // { offscript, heldout, wrong: { offscript, heldout }, date, note }
  fetch('/bench.json', { cache: 'no-store' })
    .then((res) => res.json())
    .then((b) => {
      // `wrong` is { offscript, heldout }, or one number for both sets.
      const w = b.wrong && typeof b.wrong === 'object' ? b.wrong : null;
      const bad = w ? (num(w.offscript) || 0) + (num(w.heldout) || 0) : num(b.wrong) || 0;
      const split = w ? `${w.offscript} of ${b.offscript} off-script, ${w.heldout} of ${b.heldout} held-out`
        : `${b.offscript} off-script and ${b.heldout} held-out sentences`;
      $('bench').textContent = `${bad} / ${(num(b.offscript) || 0) + (num(b.heldout) || 0)}`;
      $('benchSub').textContent = `wrong writes: ${split}${b.note ? `. ${b.note}` : ''} · ${b.date}`;
    })
    .catch(() => { $('benchSub').textContent = 'Could not load /bench.json'; });

  // ---- c. Playground -------------------------------------------------------

  // A small shop to try sentences on when this browser has no ledger of its own.
  // Returns a fresh copy every time.
  let shopJson = null;
  function sampleShop() {
    if (!shopJson) {
      let data = null;
      for (const say of ['Ramesh ko 650 udhaar', 'Suresh ko 400 udhaar', 'Imran ko 200 udhaar', 'Sunita ko 120 udhaar']) {
        data = core.handle({ text: say, lang: 'hi' }, data).ledgerData;
      }
      shopJson = JSON.stringify(data);
    }
    return JSON.parse(shopJson);
  }

  function play() {
    const text = $('playInput').value.trim();
    if (!core || !text) {
      $('playFrame').textContent = '';
      $('playWhy').replaceChildren();
      $('playReply').textContent = '';
      $('playMs').textContent = '';
      return;
    }
    const own = read('munshi.ledger');
    const shop = own && Array.isArray(own.customers) ? own : sampleShop();
    $('playShop').textContent = own ? '(on a copy of your ledger, not saved)' : '(on a sample shop, not saved)';

    let frame;
    let t0 = performance.now();
    for (let i = 0; i < 50; i++) frame = core.parse(text);
    const parseMs = (performance.now() - t0) / 50;
    // Each run gets its own copy of the ledger, made before the clock starts.
    const copies = Array.from({ length: 20 }, () => JSON.parse(JSON.stringify(shop)));
    let result;
    t0 = performance.now();
    for (const copy of copies) result = core.handle({ text, lang: 'hi' }, copy).result;
    const handleMs = (performance.now() - t0) / copies.length;

    const shown = { ...frame };
    delete shown.tokens;
    delete shown.why;
    $('playFrame').textContent = JSON.stringify(shown, null, 2);
    const why = Array.isArray(frame.why) && frame.why.length ? frame.why : (Array.isArray(result.why) ? result.why : []);
    $('playWhy').replaceChildren(...(why.length ? why.map((w) => h('li', '', String(w))) : [h('li', 'muted', 'No reasons in this build of the core yet.')]));
    $('playReply').textContent = `${result.action}: ${result.reply || ''}`;
    $('playMs').textContent = `parse ${fmtMs(parseMs)} ms · parse and write ${fmtMs(handleMs)} ms`;
  }

  $('playInput').addEventListener('input', play);

  // ---- d. What Munshi learned ----------------------------------------------

  const say = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v !== 'object') return String(v);
    if (v.from != null && v.to != null) return `${v.name ? v.name + ': ' : ''}${v.from} → ${v.to}`;
    return v.heard || v.text || Object.entries(v).map(([k, x]) => `${k}: ${typeof x === 'object' ? JSON.stringify(x) : x}`).join(' · ');
  };
  const MEMORY = [
    ['aliases', 'Names', 'a name heard one way, meant another'],
    ['words', 'Words', 'shop words it now understands'],
    ['corrections', 'Corrections', 'what the shopkeeper fixed by voice'],
    ['unparsed', 'Not understood yet', 'sentences it could not read'],
  ];

  function memory() {
    const ledger = read('munshi.ledger');
    const mem = ledger && ledger.memory && typeof ledger.memory === 'object' ? ledger.memory : null;
    const lists = $('memoryLists');
    lists.replaceChildren();
    if (!ledger) {
      $('memoryNote').textContent = 'No ledger in this browser yet. Use the app at / in this browser; what it learns shows up here.';
      return;
    }
    $('memoryNote').textContent = mem ? 'Kept with the ledger in this browser. Nothing is sent anywhere.' : 'This ledger has no shop memory yet.';
    if (!mem) return;
    for (const [key, title, hint] of MEMORY) {
      const value = mem[key];
      const items = Array.isArray(value) ? value.slice().reverse().map(say)
        : value && typeof value === 'object' ? Object.entries(value).map(([k, v]) => `${k} → ${say(v)}`) : [];
      const box = h('div', 'mem');
      box.append(h('h3', '', `${title} (${items.length})`), h('p', 'hint', hint));
      const ul = h('ul');
      ul.append(...(items.length ? items.slice(0, 10).map((t) => h('li', '', t)) : [h('li', 'muted', 'nothing yet')]));
      box.append(ul);
      lists.append(box);
    }
  }

  // ---- e. Live lane: Chrome's partials, each parsed as it arrives ----------

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR && core) {
    $('live').hidden = false;
    let rec = null;
    const slot = (label, value) => h('span', value ? 'filled' : '', value ? String(value) : label);
    $('liveButton').addEventListener('click', () => {
      if (rec) { rec.stop(); return; }
      rec = new SR();
      rec.lang = 'hi-IN';
      rec.interimResults = true;
      let completeAt = null;
      $('liveMs').textContent = '';
      $('liveFrame').replaceChildren(slot('what'), slot('who'), slot('how much'));
      rec.onresult = (e) => {
        const arrived = performance.now();
        const text = [...e.results].map((r) => r[0].transcript).join(' ');
        const frame = core.parse(text);
        const parseMs = performance.now() - arrived;
        const final = e.results[e.results.length - 1].isFinal;
        $('livePartial').textContent = text;
        $('liveFrame').replaceChildren(slot('what', frame.intent && frame.intent.toLowerCase()), slot('who', frame.name),
          slot('how much', frame.amount ? `₹${frame.amount}` : frame.full ? 'all of it' : null));
        if (completeAt === null && frame.intent && frame.name && (frame.amount || frame.full || frame.intent === 'BALANCE')) {
          completeAt = arrived;
          $('liveMs').textContent = `Complete frame ${fmtMs(parseMs)} ms after the partial arrived${final ? '' : ', while you were still speaking'}.`;
        }
        if (final && completeAt !== null && arrived > completeAt) {
          $('liveMs').textContent += ` Chrome's final text came ${Math.round(arrived - completeAt)} ms later.`;
        }
      };
      rec.onerror = (e) => { $('liveMs').textContent = `Speech: ${e.error}`; };
      rec.onend = () => { rec = null; $('liveButton').textContent = 'Start listening'; };
      rec.start();
      $('liveButton').textContent = 'Stop';
    });
  }

  // ---- refresh -------------------------------------------------------------

  scoreboard();
  memory();
  // Fires when the app, open in another tab, writes its log or its ledger.
  window.addEventListener('storage', () => { scoreboard(); memory(); });
})();
