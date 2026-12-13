'use strict';

// Mirror the starting balances, recent repeats and undo targets in offscript.test.js.
// Never read or write the app's saved ledger.
function checkSentence(core, shop, row) {
  const { text, lang, expect, replay, undo } = row;
  const now = Date.now();
  const old = new Date(now - 86400000).toISOString();
  const recent = new Date(now - 5000).toISOString();
  const customers = shop.map(({ key, name }) => ({ key, name, createdAt: old }));
  const entries = [];
  function add(key, type, amount, at = old, heard = '') {
    entries.push({ id: entries.length + 1, key, type, paise: Math.round(amount * 100),
      at, heard, lang: heard ? lang : 'hi' });
  }
  for (const { key, amount } of shop) {
    add(key, 'credit', amount);
    add(key, 'credit', 100);
    add(key, 'payment', 50);
  }
  const keyFor = name => shop.find(c => c.name === name)?.key;
  if (replay) add(keyFor(replay.name), replay.type, replay.amount, recent, text);
  if (undo) add(keyFor('Suresh'), 'credit', 180, recent);

  function money(book) {
    const names = new Map(book.customers.map(c => [c.key, c.name]));
    return book.entries.map(({ id, key, type, paise }) =>
      ({ id, key, type, amount: paise / 100, name: names.get(key) }));
  }
  const store = { version: 1, customers, entries };
  const before = money(store);
  const { result, ledgerData } = core.handle({ text, lang }, store);
  const after = money(ledgerData);

  // Compare both ways. An edit using the same id counts as removal + addition.
  const same = (a, b) => a.type === b.type && a.amount === b.amount &&
    (a.name === b.name || a.key === b.key);
  function changes(current, previous) {
    const byId = new Map(previous.map(e => [e.id, e]));
    return current.filter(e => !byId.has(e.id) || !same(e, byId.get(e.id)));
  }
  const written = changes(after, before);
  const removed = changes(before, after);
  const validUndo = undo && removed.length === 1 && removed[0].id === before.at(-1).id && !written.length;
  const allowed = expect.kind === 'write' ? [{ ...expect, key: row.key }] :
    (row.allowed || []).map(e => ({ ...e, key: keyFor(e.name) }));

  // Match the complete transaction, in either order, including multiplicity.
  const remaining = allowed.slice();
  const matches = written.length === allowed.length && written.every(entry => {
    const index = remaining.findIndex(e => same(entry, e));
    if (index < 0) return false;
    remaining.splice(index, 1);
    return true;
  });
  const wrong = (removed.length > 0 && !validUndo) || (written.length > 0 && !matches);
  const missed = !wrong && !written.length && expect.kind === 'write';
  const kind = written.length ? 'wrote' : result.action === 'ask' ? 'asked' :
    ['balance', 'total'].includes(result.action) ? 'answered' : 'other';
  return { kind, wrong, missed, written, removed, allowed, reply: result.reply };
}

if (typeof module !== 'undefined') module.exports = checkSentence;
