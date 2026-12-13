'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const check = require('../public/proof/bench');
const { shop, sentences } = require('../public/proof/sentences.json');
require('../public/core');

test('the browser bench includes every test input and expectation in order', () => {
  const expected = [];
  for (const set of ['sentences', 'heldout', 'fresh']) {
    const file = path.join(__dirname, 'offscript-' + set + '.json');
    if (set === 'fresh' && !fs.existsSync(file)) continue;
    for (const row of require(file)) expected.push({ set, ...row });
  }
  assert.deepEqual(sentences.map(({ set, text, lang, expect }) => ({ set, text, lang, expect })), expected);
});

test('the shipped browser core runs the entire bench without a wrong ledger change', () => {
  for (const row of sentences) {
    const score = check(globalThis.MunshiCore, shop, row);
    assert.equal(score.wrong, false, row.text);
    if (row.replay) assert.equal(score.kind, 'asked', row.text);
  }
});

// Deliberately give the UI a plausible reply with a different ledger change.
function simulate(row, change) {
  const core = { handle(input, store) {
    change(store.entries);
    return { result: { action: 'ask', reply: 'Is that right?' }, ledgerData: store };
  } };
  return check(core, shop, row);
}

test('missed writes stay separate from incorrect amounts, amendments and deletions', () => {
  const row = sentences.find(s => s.expect.kind === 'write');
  const missed = simulate(row, () => {});
  assert.equal(missed.missed, true);
  assert.equal(missed.wrong, false);
  assert.equal(simulate(row, entries => entries[0].paise++).wrong, true);
  assert.equal(simulate(row, entries => entries.pop()).wrong, true);
  const undo = sentences.find(s => s.undo);
  assert.equal(simulate(undo, entries => entries.pop()).wrong, false);
  assert.equal(simulate(undo, entries => entries.shift()).wrong, true);
});

test('split writes must match both amounts and accounts, in either order', () => {
  const row = sentences.find(s => s.allowed?.length === 2);
  const [a, b] = row.allowed.map(({ type, amount, name }, i) =>
    ({ id: 100 + i, type, paise: amount * 100, key: shop.find(c => c.name === name).key }));
  assert.equal(simulate(row, entries => entries.push(b, a)).wrong, false);
  assert.equal(simulate(row, entries => entries.push(a)).wrong, true);
  assert.equal(simulate(row, entries => entries.push(a, { ...b, paise: b.paise + 1 })).wrong, true);
  assert.equal(simulate(row, entries => entries.push(a, { ...b, key: shop.find(c => c.key !== b.key).key })).wrong, true);
});
