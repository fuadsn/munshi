'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: flush } = require('node:timers/promises');
const { Ledger } = require('../src/store');

// Run the real app, wake timer and browser ledger. Drive the two ears and the
// end of each spoken reply independently, including callbacks from stopped ears.
async function setup(t, { saved = false, cached = true, permission = 'granted', prepare, stream = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = ms => t.mock.timers.tick(ms);
  const nodes = new Map();
  const element = () => Object.assign(new EventTarget(), {
    dataset: {}, classList: { add() {}, toggle() {} }, append() {}, replaceChildren() {},
    setAttribute() {}, querySelector: element, querySelectorAll: () => [],
  });
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const document = Object.assign(element(), {
    createElement: element, getElementById: get, documentElement: {}, hidden: false,
  });
  const store = new Map([['munshi.handsFree', String(saved)]]);
  const ledger = new Ledger({ seedDemo: true });
  const sessions = [], mics = [], replies = [], chimes = [];
  let listening = false;
  const window = Object.assign(new EventTarget(), {
    location: { search: stream ? '?speech=stream' : '' }, Worker: class {}, WebAssembly,
    MunshiUpi: { UPI_ID: /@/, bind: () => () => {} },
    MunshiCard: { chime: kind => chimes.push(kind), render() {}, clear() {}, tick() {} },
    MunshiOfflineEar: {
      status: () => cached ? 'ready' : 'none', prepare: prepare || (async () => {}),
      start(h) { sessions.push(h); listening = true; },
      stop() { listening = false; }, cut() {}, markStart() {},
    },
    MunshiStreamEar: { status: () => 'ready', start: h => mics.push(h), warm() {}, cancel() {} },
    SpeechRecognition: class {
      start() { mics.push(this); this.onstart(); }
      abort() { this.onend(); }
      say(transcript) {
        this.onresult({ results: [Object.assign([{ transcript, confidence: 1 }], { isFinal: true })] });
        this.onend();
      }
    },
    speechSynthesis: { getVoices: () => [], cancel() {}, speak: u => replies.push(u) },
  });
  const context = vm.createContext({
    window, document, console, setTimeout, clearTimeout, performance, URLSearchParams, CustomEvent,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    navigator: { permissions: { query: async () => ({ state: permission }) } },
    localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) },
    fetch: async () => ({ ok: true, json: async () => ({
      storage: 'browser', state: ledger.toData(), ...ledger.snapshot(),
    }) }),
  });
  for (const file of ['i18n', 'core', 'handsfree', 'app']) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/' + file), 'utf8'), context, { filename: file });
  }
  await flush();
  const toggle = get('handsFreeToggle');
  return {
    sessions, mics, replies, chimes, tick, toggle, store, listening: () => listening,
    entries: () => JSON.parse(store.get('munshi.ledger')).entries.length,
    change(checked) { toggle.checked = checked; toggle.dispatchEvent(new Event('change')); },
    hide(hidden) { document.hidden = hidden; document.dispatchEvent(new Event('visibilitychange')); },
  };
}

test('wake alone uses one 1200 ms deadline across partial and final, then returns to waiting', async t => {
  const h = await setup(t);
  h.change(true);
  await flush();
  const ear = h.sessions[0];
  ear.onPartial('मुँशी');
  h.tick(900);
  ear.onFinal('मुंशी जी।');
  h.tick(299);
  assert.equal(h.mics.length, 0);
  h.tick(1);
  assert.deepEqual(h.chimes, ['open']);
  assert.equal(h.listening(), false);
  assert.equal(h.toggle.checked, true);
  h.mics[0].say('Ramesh ka kitna baaki hai');
  h.tick(300);
  assert.equal(h.listening(), false);
  h.replies[0].onend();
  h.tick(350);
  await flush();
  assert.equal(h.sessions.length, 2);
  assert.equal(h.listening(), true);
});

test('stream opens after the question and hands the mic back on silence', async t => {
  const h = await setup(t, { saved: true, stream: true });
  const before = h.entries();
  h.sessions[0].onFinal('मुंशी रमेश को दो सौ उधार');
  await flush();
  h.tick(500);
  assert.equal(h.mics.length, 0);
  h.replies[0].onend();
  h.tick(350);
  assert.equal(h.listening(), false);
  h.mics[0].onFinal('');
  await flush();
  assert.equal(h.listening(), true);
  assert.equal(h.entries(), before);
});

test('hiding during the read-back cancels the follow-up, then resumes wake listening', async t => {
  const h = await setup(t, { saved: true });
  h.sessions[0].onFinal('Munshi, Ramesh ko 200 udhaar');
  await flush();
  h.tick(500);
  h.hide(true);
  h.hide(false);
  assert.equal(h.listening(), false);
  h.replies[0].onend();
  h.tick(350);
  await flush();
  assert.equal(h.mics.length, 0);
  assert.equal(h.listening(), true);
});

for (const answer of ['haan', 'nahi']) {
  test('one breath waits for the spoken question, then ' + answer, async t => {
    const h = await setup(t, { saved: true });
    const before = h.entries();
    const ear = h.sessions[0];
    ear.onPartial('Munshi');
    h.tick(500);
    const sentence = answer === 'haan' ? 'Munshi, Ramesh ko 200 udhaar' : 'मुँशी रमेश दो सौ रुपये उधार';
    ear.onPartial(sentence);
    if (answer === 'haan') ear.onFinal(sentence, { level: 1, confidence: 1 });
    else h.tick(250); // a crowd cut with no final
    await flush();
    h.tick(2000);
    assert.equal(h.listening(), false);
    assert.equal(h.entries(), before);
    assert.match(h.replies[0].text, /₹200.*सही है/);
    ear.onFinal(sentence); // flushed result cannot trigger the reply
    assert.equal(h.mics.length, 0);
    h.replies[0].onend();
    h.tick(349);
    assert.equal(h.mics.length, 0);
    h.tick(1);
    assert.equal(h.mics.length, 1);
    h.mics[0].say(answer);
    assert.equal(h.entries(), before + Number(answer === 'haan'));
    h.tick(300);
    h.replies[1].onend();
    h.tick(350);
    await flush();
    assert.equal(h.listening(), true);
  });
}

test('hidden, retracted and disabled wakes are discarded, even after a restart', async t => {
  const h = await setup(t, { saved: true });
  h.sessions[0].onFinal('Munshi');
  h.hide(true);
  assert.equal(h.listening(), false);
  h.hide(false);
  await flush();
  h.sessions[0].onFinal('Munshi Ramesh ko 200 udhaar');
  h.sessions[1].onPartial('Munshi');
  h.sessions[1].onFinal('Ramesh ko 200 udhaar');
  h.tick(1500);
  h.sessions[1].onPartial('मुंशी');
  h.change(false);
  h.hide(true);
  h.hide(false);
  h.tick(1500);
  await flush();
  assert.equal(h.listening(), false);
  assert.equal(h.store.get('munshi.handsFree'), 'false');
  assert.equal(h.mics.length + h.replies.length, 0);
});

for (const opts of [{ cached: false }, { permission: 'prompt' }, { permission: 'denied' }]) {
  test('auto-start waits for a tap with ' + JSON.stringify(opts), async t => {
    let loaded;
    const h = await setup(t, { ...opts, saved: true, prepare: () => new Promise(resolve => { loaded = resolve; }) });
    assert.equal(loaded, undefined);
    h.change(true);
    assert.equal(h.store.get('munshi.handsFree'), 'true');
    h.hide(true);
    loaded();
    await flush();
    assert.equal(h.sessions.length, 0);
  });
}
