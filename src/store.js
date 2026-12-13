'use strict';

/**
 * The ledger itself: customers, entries and balances, kept in one JSON file.
 *
 * Amounts are stored in paise (integers) so repeated additions never drift.
 * Every write goes to a temp file first and is then renamed over the real
 * one, so a crash mid-write cannot corrupt the book.
 */

const fs = require('node:fs');
const path = require('node:path');
const { nameKey, latinName, bookName, levenshtein } = require('./translit');
const { normalizeText } = require('./normalize');

const MAX_AMOUNT_RUPEES = 1000000;
const ENTRY_TYPES = new Set(['credit', 'payment', 'opening']);
const toPaise = (rupees) => Math.round(rupees * 100);
const toRupees = (paise) => paise / 100;

const DEMO_ENTRIES = [
  ['Ramesh', 'credit', 300, 'Ramesh ko 300 rupaye udhaar', 52],
  ['Sunita', 'credit', 120, 'Sunita ko 120 rupaye udhaar', 47],
  ['Ramesh', 'credit', 250, 'Ramesh ko 250 rupaye udhaar', 26],
  ['Imran', 'credit', 200, 'Imran took 200 rupees on credit', 20],
  ['Ramesh', 'payment', 100, 'Ramesh ne 100 rupaye diye', 5],
  ['Imran', 'payment', 200, 'Imran paid 200 rupees', 2],
];

// What the shop has taught Munshi. Maps have no prototype, so a spoken word
// like "constructor" or "__proto__" is just a key.
const MEMORY_LOG = 50;
const LEARNED_WORDS = new Set(['CREDIT', 'PAYMENT']);
function cleanMemory(m) {
  const out = { aliases: Object.create(null), words: Object.create(null), corrections: [], unparsed: [] };
  if (!m || typeof m !== 'object') return out;
  const str = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  for (const [k, v] of Object.entries(m.aliases || {}).slice(0, 200)) {
    if (str(k, 120) && str(v, 120)) out.aliases[k.slice(0, 120)] = v.slice(0, 120);
  }
  for (const [k, v] of Object.entries(m.words || {}).slice(0, 200)) {
    if (str(k, 40) && LEARNED_WORDS.has(v)) out.words[k.slice(0, 40)] = v;
  }
  const log = (list) => (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object').slice(-MEMORY_LOG);
  out.corrections = log(m.corrections).map((x) => ({
    at: str(x.at, 40) || '', heard: str(x.heard, 200) || '', name: str(x.name, 60) || '', from: num(x.from), to: num(x.to),
  }));
  out.unparsed = log(m.unparsed).map((x) => ({ at: str(x.at, 40) || '', heard: str(x.heard, 200) || '' }));
  return out;
}

class Ledger {
  constructor({ file = null, seedDemo = false } = {}) {
    this.file = file;
    this.customers = new Map();
    this.entries = [];
    this.skippedEntries = false;
    this.nextId = 1;
    this.demo = false;
    this.memory = cleanMemory(null);

    const loaded = this.load();
    if (!loaded && seedDemo) this.seedDemoData();
  }

  /**
   * Build a ledger from plain data, for hosts with no disk (the Vercel demo),
   * where each visitor's browser holds their own ledger and sends it along.
   * Anything that is not a valid saved ledger gives a fresh one.
   */
  static fromData(data, { seedDemo = false } = {}) {
    const ledger = new Ledger();
    if (ledger.restore(data)) return ledger;
    if (seedDemo) ledger.seedDemoData();
    return ledger;
  }

  toData() {
    return {
      version: 1, demo: this.demo, customers: [...this.customers.values()], entries: this.entries,
      memory: { ...this.memory, aliases: { ...this.memory.aliases }, words: { ...this.memory.words } },
    };
  }

  /** Load saved data, keeping only well-formed customers and entries. */
  restore(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.customers) || !Array.isArray(data.entries)) return false;
    const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    this.customers.clear();
    for (const c of data.customers) {
      if (!c || typeof c.key !== 'string' || !c.key || typeof c.name !== 'string' || !c.name) continue;
      this.customers.set(c.key, { key: c.key.slice(0, 120), name: bookName(c.name).slice(0, 60), createdAt: text(c.createdAt, 40) });
    }
    this.entries = [];
    for (const e of data.entries) {
      const ok = e && Number.isInteger(e.id) && e.id > 0 && this.customers.has(e.key) &&
        ENTRY_TYPES.has(e.type) &&
        Number.isInteger(e.paise) && e.paise > 0 && e.paise <= toPaise(MAX_AMOUNT_RUPEES);
      if (!ok) continue;
      this.entries.push({ id: e.id, key: e.key, type: e.type, paise: e.paise, heard: text(e.heard, 200), lang: text(e.lang, 5), at: text(e.at, 40) });
    }
    this.skippedEntries = this.entries.length !== data.entries.length;
    this.nextId = this.entries.reduce((max, e) => Math.max(max, e.id), 0) + 1;
    this.demo = Boolean(data.demo);
    this.memory = cleanMemory(data.memory);
    // An account whose shown name no longer finds it (one version wrote चाँद as "Chad")
    // moves to its name's key, entries and learned names with it, so every path finds the
    // same person. If that key is someone else's, the name gets a letter: "Chad B".
    const taken = (k) => this.customers.has(k) || Boolean(this.memory.aliases[k]);
    for (const c of [...this.customers.values()]) {
      if (!c.name || Ledger.keyFor(c.name) === c.key) continue;
      let name = c.name;
      for (const letter of ' BCDEFGHJKLMNPQRSTUVWXYZ') {
        name = letter === ' ' ? c.name : `${c.name} ${letter}`;
        if (!taken(Ledger.keyFor(name))) break;
      }
      const k = Ledger.keyFor(name);
      if (!k || taken(k)) continue;
      this.customers.delete(c.key);
      this.customers.set(k, { ...c, key: k, name });
      for (const e of this.entries) if (e.key === c.key) e.key = k;
      for (const a of Object.keys(this.memory.aliases)) if (this.memory.aliases[a] === c.key) this.memory.aliases[a] = k;
    }
    return true;
  }

  // ---- learning: names, words, corrections, sentences not understood ----

  /** "Remesh" was confirmed to mean Ramesh: next time, no question. */
  learnAlias(spoken, name) {
    const customer = this.findCustomer(name);
    const from = Ledger.keyFor(spoken);
    if (!customer || !from || from === customer.key || this.customers.has(from)) return false;
    this.memory.aliases[from] = customer.key;
    this.save();
    return true;
  }

  aliasFor(spoken) {
    const key = this.memory.aliases[Ledger.keyFor(spoken)];
    return typeof key === 'string' ? this.customers.get(key) || null : null;
  }

  /** A word this shop uses for credit or payment ("karza" -> CREDIT). */
  learnWord(word, intent) {
    if (!LEARNED_WORDS.has(intent) || typeof word !== 'string' || word.length < 3 || this.findCustomer(word)) return false;
    this.memory.words[word.slice(0, 40)] = intent;
    this.save();
    return true;
  }

  wordIntent(word) {
    const intent = typeof word === 'string' ? this.memory.words[word] : null;
    return LEARNED_WORDS.has(intent) && !this.findCustomer(word) ? intent : null;
  }

  /** Keep the last few corrections and sentences that were not understood. */
  remember(list, item) {
    if (list !== 'corrections' && list !== 'unparsed') return;
    this.memory[list].push({ at: new Date().toISOString(), ...item });
    if (this.memory[list].length > MEMORY_LOG) this.memory[list].splice(0, this.memory[list].length - MEMORY_LOG);
    this.save();
  }

  load() {
    if (!this.file || !fs.existsSync(this.file)) return false;
    try {
      if (!this.restore(JSON.parse(fs.readFileSync(this.file, 'utf8')))) throw new Error('not a ledger file');
      return true;
    } catch (err) {
      // Keep the unreadable file for inspection and start a clean book.
      const backup = `${this.file}.corrupt-${Date.now()}`;
      try { fs.renameSync(this.file, backup); } catch (_) { /* ignore */ }
      console.error(`[store] could not read ${this.file}; moved it to ${backup}: ${err.message}`);
      return false;
    }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.toData(), null, 2));
    fs.renameSync(tmp, this.file);
  }

  seedDemoData() {
    const now = Date.now();
    for (const [name, type, amount, heard, hoursAgo] of DEMO_ENTRIES) {
      this.addEntry({ name, type, amount, heard, lang: 'en', at: new Date(now - hoursAgo * 3600 * 1000).toISOString() }, false);
    }
    this.demo = true;
    this.save();
  }

  reset() {
    this.customers.clear();
    this.entries = [];
    this.skippedEntries = false;
    this.nextId = 1;
    this.demo = false;
    this.memory = cleanMemory(null);
    this.save();
  }

  static keyFor(name) {
    return nameKey(name) || normalizeText(name);
  }

  findCustomer(name) {
    if (!name) return null;
    return this.customers.get(Ledger.keyFor(name)) || null;
  }

  /**
   * Find the account a spoken name refers to, allowing for the stray words that
   * speech recognition glues onto names ("Ramesh Made" is Ramesh) and for a
   * short form of a longer name ("Ramesh" when the only match is "Ramesh Das").
   * Never guesses between two candidates.
   */
  resolve(name) {
    const exact = this.findCustomer(name);
    if (exact) return exact;
    // "Ramesh's", "rameshes udhaar": the owner's form of a known name.
    const bare = String(name || '').replace(/(?:['’]s|es|s)$/i, '');
    if (bare && bare !== name && this.findCustomer(bare)) return this.findCustomer(bare);
    const words = normalizeText(name || '').split(' ').filter(Boolean);
    if (!words.length) return null;

    // A known account named by a run of words inside what was heard.
    for (let size = words.length - 1; size >= 1; size--) {
      const hits = new Set();
      for (let start = 0; start + size <= words.length; start++) {
        const c = this.customers.get(Ledger.keyFor(words.slice(start, start + size).join(' ')));
        if (c) hits.add(c);
      }
      if (hits.size === 1) return [...hits][0];
      if (hits.size > 1) return null;
    }

    // What was heard is part of exactly one longer account name.
    const spokenKey = ` ${Ledger.keyFor(name)} `;
    const containing = [...this.customers.values()].filter((c) => ` ${c.key} `.includes(spokenKey));
    return containing.length === 1 ? containing[0] : null;
  }

  /** Closest existing customer name, for "did you mean ...?" */
  suggest(name) {
    const target = latinName(name);
    if (!target) return null;
    // One letter off for ordinary names, two for long ones. Looser than that
    // and different people ("Kiran", "Imran") start being confused.
    const allowed = target.length >= 8 ? 2 : 1;
    let best = null;
    // Or the same name spelt another way ("Gowri" for Gauri, ഫൈസാൻ "fesan" for Faizan):
    // an exact match, or one letter off in a name of five letters or more that starts the
    // same. Shorter or another first letter is another person (Saira / Meera, Aamir / Amit).
    const loose = (s) => latinName(s).replace(/ee|ii/g, 'i').replace(/oo|uu/g, 'u').replace(/ai/g, 'e')
      .replace(/au|ou|ow/g, 'o').replace(/z/g, 'j').replace(/w/g, 'v').replace(/ph/g, 'f').replace(/(.)\1+/g, '$1');
    const near = loose(name);
    const sameName = (other) => near === other ||
      (near.length >= 5 && other.length >= 5 && near[0] === other[0] && levenshtein(near, other) <= 1);
    for (const c of this.customers.values()) {
      const d = near && sameName(loose(c.name)) ? 0 : levenshtein(target, latinName(c.name));
      if (d <= allowed && (!best || d < best.d)) best = { d, name: c.name };
    }
    return best ? best.name : null;
  }

  balancePaise(key) {
    let sum = 0;
    for (const e of this.entries) {
      if (e.key !== key) continue;
      sum += e.type === 'payment' ? -e.paise : e.paise;
    }
    return sum;
  }

  balanceOf(name) {
    const c = this.findCustomer(name);
    return c ? toRupees(this.balancePaise(c.key)) : null;
  }

  // Keep the customer-facing statement in posting order. Never pass
  // dictated notes or another customer's details to a reminder.
  statement(key) {
    const rows = [];
    for (let i = this.entries.length - 1; i >= 0 && rows.length < 3; i--) {
      const e = this.entries[i];
      if (e.key === key) rows.push({ at: e.at, amount: toRupees(e.paise), type: e.type });
    }
    return rows.reverse();
  }

  static validAmount(amount) {
    return typeof amount === 'number' && Number.isFinite(amount) && amount > 0 && amount <= MAX_AMOUNT_RUPEES;
  }

  addEntry({ name, key: account = null, type, amount, heard = '', lang = 'hi', at = null }, persist = true) {
    if (!ENTRY_TYPES.has(type)) throw new Error(`unknown entry type: ${type}`);
    if (!Ledger.validAmount(amount)) throw new Error(`invalid amount: ${amount}`);
    // The account already found (by key) gets the entry: never a second lookup by its shown name.
    const key = account && this.customers.has(account) ? account : Ledger.keyFor(name);
    if (!key) throw new Error('a customer name is required');

    let customer = this.customers.get(key);
    const isNew = !customer;
    const timestamp = at || new Date().toISOString();
    if (isNew) {
      customer = { key, name: bookName(name), createdAt: timestamp };
      this.customers.set(key, customer);
    }
    const entry = { id: this.nextId++, key, type, paise: toPaise(amount), heard: String(heard).slice(0, 200), lang, at: timestamp };
    this.entries.push(entry);
    if (persist) this.save();
    return { entry: this.publicEntry(entry), customer, isNew, balance: toRupees(this.balancePaise(key)) };
  }

  /** The newest entry, if it was written within the last `withinMs`. */
  recentEntry(withinMs) {
    const e = this.entries[this.entries.length - 1];
    const age = e ? Date.now() - Date.parse(e.at) : NaN;
    return Number.isFinite(age) && age <= withinMs ? e : null;
  }

  /**
   * Was this exact entry, in the same words, just written? (Said again after
   * no reply.) Other wording for the same amount is treated as a new entry.
   */
  repeats(key, type, amount, heard, withinMs) {
    const e = this.recentEntry(withinMs);
    return Boolean(e && e.key === key && e.type === type && e.paise === toPaise(amount) &&
      normalizeText(e.heard) === normalizeText(String(heard).slice(0, 200)));
  }

  /** Accounts a short name could mean: "Anil" -> Anil Kumar, Anil Sharma. */
  sharing(name) {
    const spokenKey = ` ${Ledger.keyFor(name)} `;
    return [...this.customers.values()].filter((c) => ` ${c.key} `.includes(spokenKey));
  }

  /** "nahi nahi 300" just after an entry: change that entry in place. */
  amendEntry(id, { type, amount }) {
    const e = this.entries.find((x) => x.id === id);
    if (!e || !ENTRY_TYPES.has(type) || !Ledger.validAmount(amount)) return null;
    const before = this.publicEntry(e);
    e.type = type;
    e.paise = toPaise(amount);
    this.save();
    return { before, entry: this.publicEntry(e), balance: toRupees(this.balancePaise(e.key)) };
  }

  /**
   * Is this amount far above what the customer usually takes or pays?
   * (All entries so far at most 300, and now 3000.)
   * ponytail: 10x the largest entry so far; a median would suit long, varied accounts better.
   */
  unusualAmount(key, amount) {
    let most = 0;
    for (const e of this.entries) if (e.key === key && e.paise > most) most = e.paise;
    return most > 0 && amount >= 1000 && toPaise(amount) >= 10 * most;
  }

  undoLast() {
    const entry = this.entries.pop();
    if (!entry) return null;
    const customer = this.customers.get(entry.key);
    const stillHasEntries = this.entries.some((e) => e.key === entry.key);
    if (!stillHasEntries) this.customers.delete(entry.key);
    this.save();
    return {
      entry: { ...this.publicEntry(entry), name: customer ? customer.name : '' },
      customer,
      balance: stillHasEntries ? toRupees(this.balancePaise(entry.key)) : 0,
    };
  }

  publicEntry(e) {
    const c = this.customers.get(e.key);
    return { id: e.id, name: c ? c.name : '', type: e.type, amount: toRupees(e.paise), heard: e.heard, lang: e.lang, at: e.at };
  }

  summary() {
    let totalPaise = 0;
    let withDues = 0;
    let top = null;
    for (const c of this.customers.values()) {
      const b = this.balancePaise(c.key);
      if (b > 0) {
        totalPaise += b;
        withDues += 1;
        if (!top || b > top.paise) top = { name: c.name, paise: b };
      }
    }
    return {
      totalOutstanding: toRupees(totalPaise),
      customersWithDues: withDues,
      customerCount: this.customers.size,
      entryCount: this.entries.length,
      top: top ? { name: top.name, balance: toRupees(top.paise) } : null,
    };
  }

  snapshot() {
    const customers = [...this.customers.values()].map((c) => {
      const entries = this.entries.filter((e) => e.key === c.key);
      return {
        name: c.name,
        balance: toRupees(this.balancePaise(c.key)),
        lastAt: entries.length ? entries[entries.length - 1].at : c.createdAt,
        entries: entries.slice(-20).reverse().map((e) => this.publicEntry(e)),
      };
    });
    customers.sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
    return {
      demo: this.demo,
      summary: this.summary(),
      customers,
      recent: this.entries.slice(-12).reverse().map((e) => this.publicEntry(e)),
    };
  }
}

module.exports = { Ledger, MAX_AMOUNT_RUPEES };
