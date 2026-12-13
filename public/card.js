/* The big entry card: the entry forms as you speak, then it is written.
 * window.MunshiCard = { render(container, model), tick(), chime(kind), clear(container) }
 * model = { state ('listening' | 'forming' | 'provisional' | 'final' | 'asking' | 'answer' | 'summary' | 'remind' | 'error'), name, amount, type, why, timingMs, learned, question, live, graceMs?, reminder?, summary? }
 * The undo button is <button data-action="undo">; app.js listens for it on the container. */
(function () {
  'use strict';

  const WORDS = {
    ml: {
      listening: 'കേൾക്കുന്നുണ്ട്…', forming: 'കേൾക്കുന്നുണ്ട്…', provisional: 'എഴുതുന്നു · മാറ്റാൻ വീണ്ടും പറയൂ',
      final: '✓ എഴുതി', asking: 'ഒരു ചോദ്യം', answer: 'ബാക്കി', error: 'മനസ്സിലായില്ല',
      timing: ms => `കേട്ടു → എഴുതി ${ms} ms`, learned: 'പഠിച്ചു', undo: 'മായ്ക്കൂ',
      errorText: 'മൈക്ക് അമർത്തി വീണ്ടും പറയൂ.', credit: 'കടം', payment: 'വരവ്',
      remind: 'ഓർമ്മിപ്പിക്കൂ', send: 'WhatsApp വഴി അയയ്ക്കൂ', upi: 'UPI ലിങ്ക് ചേർത്തു',
      titles: { today: 'ഇന്നത്തെ കണക്ക്', yesterday: 'ഇന്നലത്തെ കണക്ക്', week: 'ഈ ആഴ്ച', month: 'ഈ മാസം',
        outstanding: 'മൊത്തം ബാക്കി', top: 'ഏറ്റവും കൂടുതൽ ബാക്കി', overdue: '30 ദിവസം കഴിഞ്ഞ ബാക്കി',
        all: 'എല്ലാവരുടെയും ബാക്കി', allPaid: 'എല്ലാവരുടെയും വരവ്' },
      entries: 'എൻട്രികൾ', customers: 'ഇടപാടുകാർ', customer: 'പേര്', due: 'മൊത്തം ബാക്കി', oldDue: 'പഴയ ബാക്കി', paid: 'വരവ്',
    },
    hi: {
      listening: 'सुन रहा हूं…', forming: 'सुन रहा हूं…', provisional: 'लिख रहा हूं · बदलना हो तो बोलिए',
      final: '✓ खाते में लिखा', asking: 'एक सवाल', answer: 'बाकी', error: 'समझ नहीं आया',
      timing: (ms) => `सुना → लिखा ${ms} ms`, learned: 'सीखा', undo: 'वापस लें',
      errorText: 'माइक दबाकर दोबारा बोलिए।', credit: 'उधार', payment: 'जमा',
      remind: 'याद दिलाएं', send: 'WhatsApp पर भेजें', upi: 'UPI link जुड़ा है',
      titles: { today: 'आज का हिसाब', yesterday: 'कल का हिसाब', week: 'इस हफ्ते का हिसाब', month: 'इस महीने का हिसाब',
        outstanding: 'दुकान का हिसाब', top: 'सबसे ज़्यादा बाकी', overdue: '30 दिन या ज़्यादा से जमा नहीं' },
      entries: 'एंट्री', customers: 'ग्राहक', customer: 'ग्राहक', due: 'कुल बाकी', oldDue: 'पुराना बाकी', paid: 'जमा',
    },
    en: {
      listening: 'Listening…', forming: 'Listening…', provisional: 'Writing · say it again to change',
      final: '✓ Written', asking: 'Quick question', answer: 'Balance', error: "Didn't catch that",
      timing: (ms) => `heard → written ${ms} ms`, learned: 'learned', undo: 'Undo',
      errorText: 'Tap the mic and say it again.', credit: 'Credit', payment: 'Payment',
      remind: 'Reminder', send: 'Send on WhatsApp', upi: 'UPI link included',
      titles: { today: 'Today’s summary', yesterday: 'Yesterday’s summary', week: 'This week', month: 'This month',
        outstanding: 'Shop total', top: 'Largest balances', overdue: 'No payment in 30+ days' },
      entries: 'Entries', customers: 'Customers', customer: 'Customer', due: 'Outstanding', oldDue: 'Overdue', paid: 'Paid',
    },
  };
  const DEFAULT_GRACE_MS = 3000; // ponytail: guess until app.js passes model.graceMs

  function words() {
    const lang = WORDS[document.documentElement.lang] ? document.documentElement.lang : 'hi';
    const i18n = (window.MUNSHI_I18N && window.MUNSHI_I18N[lang]) || {};
    return { ...WORDS[lang], opening: i18n.opening, credit: i18n.credit || WORDS[lang].credit, payment: i18n.payment || WORDS[lang].payment };
  }

  const rupees = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

  function el(tag, cls) {
    const n = document.createElement(tag);
    n.className = cls;
    return n;
  }

  // Built once per container, then only patched, so the grace bar keeps
  // running and the undo button is not swapped out under a finger.
  function skeleton(container) {
    const parts = {
      status: el('span', 'mc-status'), time: el('span', 'mc-time'), learned: el('span', 'mc-learned'),
      live: el('p', 'mc-live'), name: el('span', 'mc-name'), type: el('span', 'mc-type'),
      amount: el('p', 'mc-amount'), question: el('p', 'mc-question'), why: el('p', 'mc-why'),
      grace: el('div', 'mc-grace'), undo: el('button', 'mc-undo'), send: el('a', 'mc-send'), upi: el('p', 'mc-upi'),
    };
    const top = el('div', 'mc-top');
    top.append(parts.status, parts.time, parts.learned);
    const who = el('div', 'mc-who');
    who.append(parts.name, parts.type);
    parts.grace.append(el('i', 'mc-grace-fill'));
    parts.undo.type = 'button';
    parts.undo.dataset.action = 'undo';
    // A real link the shopkeeper taps: browsers block pop-ups no tap started.
    parts.send.target = '_blank';
    parts.send.rel = 'noopener';
    container.classList.add('mc');
    container.replaceChildren(top, parts.live, who, parts.amount, parts.question, parts.send, parts.upi, parts.why, parts.grace, parts.undo);
    return parts;
  }

  function set(node, text) {
    node.textContent = text || '';
    node.hidden = !text;
  }

  // A report has no entry controls. Rebuild the normal skeleton on the
  // next turn so a previous entry's undo or reminder link cannot linger.
  function renderSummary(container, report, w) {
    clear(container);
    container.classList.add('mc');
    container.dataset.state = 'summary';
    const title = el('h3', 'mc-question');
    title.textContent = w.titles[report.kind];
    title.style.color = 'var(--brand)';
    container.append(title);

    function row(label, value, color) {
      const line = el('p', 'mc-who');
      line.style.justifyContent = 'space-between';
      const key = el('span', 'mc-question');
      key.textContent = label;
      const number = el('span', 'mc-name');
      number.textContent = value;
      number.style.fontVariantNumeric = 'tabular-nums';
      if (color) number.style.color = color;
      line.append(key, number);
      container.append(line);
    }
    if (report.customers?.length === 1) {
      const [customer] = report.customers;
      row(w.customer, customer.name);
      row(w.answer, rupees(customer.balance));
    } else if (report.customers?.length) {
      for (const customer of report.customers) {
        row(customer.name, rupees(customer.balance));
      }
    } else if (report.kind === 'outstanding' || report.customers) {
      row(report.kind === 'overdue' ? w.oldDue : w.due, rupees(report.total ?? 0));
      row(w.customers, report.count ?? 0);
    } else {
      row(w.credit, rupees(report.credit), 'var(--credit)');
      row(w.paid, rupees(report.payment), 'var(--paid)');
      row(w.entries, report.count);
    }
  }

  function render(container, model) {
    if (!container || !model) return;
    const w = words();
    const state = model.state || 'listening';
    if (state === 'summary') return renderSummary(container, model.summary, w);
    const parts = container._mc && container.contains(container._mc.undo) ? container._mc : (container._mc = skeleton(container));
    const before = container.dataset.state;
    container.dataset.state = state;
    if (model.type) container.dataset.type = model.type; else delete container.dataset.type;

    const written = state === 'provisional' || state === 'final';
    const hasEntry = model.name || model.amount != null;

    set(parts.status, w[state] || '');
    set(parts.time, typeof model.timingMs === 'number' ? w.timing(Math.round(model.timingMs)) : '');
    const l = model.learned;
    set(parts.learned, l ? `${w.learned}${l.from && l.to ? `: ${l.from} → ${l.to}` : ''}` : '');
    set(parts.live, (state === 'listening' || state === 'forming') ? model.live : '');

    parts.name.textContent = model.name || (state === 'forming' ? '…' : '');
    parts.name.classList.toggle('is-ghost', !model.name);
    set(parts.type, model.type ? w[model.type] : '');
    parts.name.parentNode.hidden = !(hasEntry || state === 'forming');
    parts.amount.textContent = model.amount != null ? rupees(model.amount) : '₹ —';
    parts.amount.classList.toggle('is-ghost', model.amount == null);
    parts.amount.hidden = !(hasEntry || state === 'forming');

    const question = state === 'asking' || state === 'answer' || state === 'remind' ? model.question : state === 'error' ? (model.question || w.errorText) : '';
    set(parts.question, question);
    const payUrl = state === 'remind' && model.reminder?.payUrl;
    if (payUrl && question?.endsWith(payUrl)) {
      const link = el('span', 'mc-pay-url');
      link.textContent = payUrl;
      parts.question.replaceChildren(question.slice(0, -payUrl.length), link);
    }
    set(parts.why, Array.isArray(model.why) ? model.why.slice(0, 3).join(' · ') : '');

    // The grace window starts again on entering provisional or when a
    // correction changes the entry ("500, nahi nahi 300").
    const entryKey = `${model.name}|${model.amount}|${model.type}`;
    const changed = container.dataset.entry !== entryKey;
    container.dataset.entry = entryKey;
    parts.grace.hidden = state !== 'provisional';
    if (state === 'provisional' && (before !== 'provisional' || changed)) {
      const fill = parts.grace.firstChild;
      container.style.setProperty('--mc-grace', `${model.graceMs || DEFAULT_GRACE_MS}ms`);
      fill.style.animation = 'none';
      void fill.offsetWidth; // restart the shrink
      fill.style.animation = '';
    }
    set(parts.undo, written ? w.undo : '');
    const url = state === 'remind' && model.reminder && String(model.reminder.url || '');
    if (url && url.startsWith('https://wa.me/')) parts.send.href = url; else parts.send.removeAttribute('href');
    set(parts.send, parts.send.hasAttribute('href') ? w.send : '');
    set(parts.upi, parts.send.hasAttribute('href') && model.reminder.payUrl ? w.upi : '');
    if (model.setup) parts.why.before(model.setup);
    else if (parts.setup) parts.setup.remove();
    parts.setup = model.setup;
    if (before !== state) {
      container.classList.remove('mc-enter');
      void container.offsetWidth;
      container.classList.add('mc-enter');
    }
  }

  function clear(container) {
    if (!container) return;
    container._mc = null;
    delete container.dataset.state;
    delete container.dataset.type;
    delete container.dataset.entry;
    container.replaceChildren();
  }

  // One shared AudioContext, unlocked by the first tap (Android needs a gesture).
  let ctx = null;
  function audio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!ctx && AC) ctx = new AC();
    if (ctx && ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  addEventListener('pointerdown', () => { try { audio(); } catch (_) { /* no sound, no harm */ } }, { once: true, capture: true });

  // A soft two-note "ti-ting", about 150 ms, plus a tiny buzz on phones.
  function tick() {
    try {
      if (navigator.vibrate) navigator.vibrate(12);
      const ac = audio();
      if (!ac) return;
      const t = ac.currentTime + 0.01;
      [[1319, 0], [1976, 0.05]].forEach(([freq, delay]) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t + delay);
        gain.gain.exponentialRampToValueAtTime(0.2, t + delay + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.11);
        osc.connect(gain).connect(ac.destination);
        osc.start(t + delay);
        osc.stop(t + delay + 0.12);
      });
    } catch (_) { /* the entry is written either way */ }
  }

  // Earcons. 'open': one soft low note, about 80 ms, as the mic opens. Kept
  // quiet so the mic it announces does not hear it as speech.
  function chime(kind, ms) {
    if (kind === 'wake') {
      // Near-silent, just before a reply: wakes a Bluetooth headset so its first word is not lost.
      try {
        const ac = audio();
        if (!ac) return;
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        gain.gain.value = 0.0001;
        osc.connect(gain).connect(ac.destination);
        osc.start();
        osc.stop(ac.currentTime + (ms || 800) / 1000);
      } catch (_) { /* silence is fine */ }
      return;
    }
    if (kind !== 'open') return;
    try {
      const ac = audio();
      if (!ac) return;
      const t = ac.currentTime + 0.01;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.07, t + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      osc.connect(gain).connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.09);
    } catch (_) { /* silence is fine */ }
  }

  window.MunshiCard = { render, tick, chime, clear };
})();
