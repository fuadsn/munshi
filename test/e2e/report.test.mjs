import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger } from '../../src/store.js';
import { score } from './report.mjs';

const credit = { name: 'Ramesh', amount: 200, type: 'credit' };
const payment = { name: 'Sunita', amount: 50, type: 'payment' };

function book(...entries) {
  const ledger = new Ledger();
  for (const entry of entries) ledger.addEntry(entry);
  return ledger.toData();
}

test('a missed write is distinct from an incorrect one', () => {
  const item = { expected: [credit] };
  assert.equal(score(item, book(), book()).status, 'MISSED');
  assert.equal(score(item, book(), book({ ...credit, name: 'रमेश' })).status, 'OK');
  for (const change of [{ name: 'Suresh' }, { type: 'payment' }, { amount: 20 }]) {
    assert.equal(score(item, book(), book({ ...credit, ...change })).status, 'WRONG');
  }
  assert.equal(score(item, book(), book(credit, credit)).status, 'WRONG');
});

test('an edit or removal cannot pass as a new write or no change', () => {
  assert.equal(score({ expected: [credit] }, book(payment), book(credit)).status, 'WRONG');
  assert.equal(score({ expected: [] }, book(payment), book()).status, 'WRONG');
  assert.equal(score({ expected: [] }, book(), book(credit)).status, 'WRONG');
});

test('defer both or write both, in either order', () => {
  const item = { expected: [credit, payment], optional: true };
  assert.equal(score(item, book(), book()).status, 'OK');
  assert.equal(score(item, book(), book(payment, credit)).status, 'OK');
  assert.equal(score(item, book(), book(credit)).status, 'WRONG');
});
