import { Ledger } from '../../src/store.js';

export const readBook = page => page.evaluate("JSON.parse(localStorage.getItem('munshi.ledger'))");

const describe = e => `${e.type} ${e.name} ₹${e.amount}`;

function entries(book) {
  const names = new Map(book.customers.map(c => [c.key, c.name]));
  return book.entries.map(e => ({ id: e.id, key: e.key, type: e.type, amount: e.paise / 100, name: names.get(e.key) }));
}

// Check both sides of an amendment and consume each expectation only once.
// A split transaction is safe to defer, but writing just half is wrong.
export function score({ expected, optional }, before, after) {
  const old = entries(before), current = entries(after);
  const changed = (a, b) => a.filter(e => !b.some(f => f.id === e.id && f.key === e.key &&
    f.type === e.type && f.amount === e.amount && f.name === e.name));
  const removed = changed(old, current);
  const added = changed(current, old);
  const remaining = [...expected];
  const correct = added.every(e => {
    const i = remaining.findIndex(f => e.type === f.type && e.amount === f.amount &&
      e.key === Ledger.keyFor(f.name) && e.name && Ledger.keyFor(e.name) === e.key);
    if (i < 0) return false;
    remaining.splice(i, 1);
    return true;
  });
  const actual = [...removed.map(e => 'removed ' + describe(e)), ...added.map(describe)].join(' + ');
  const wanted = expected.map(describe).join(' + ') + (optional ? ' or defer' : '');
  const status = removed.length || !correct || (added.length && remaining.length) ? 'WRONG'
    : remaining.length && !optional ? 'MISSED' : 'OK';
  return { status, actual: actual || '—', wanted: wanted || '—' };
}

export function stats(label, rows, field) {
  const times = rows.map(row => row[field]).filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = p => times[Math.ceil(p * times.length) - 1];
  console.log(times.length
    ? `${label} (n=${times.length}): p50 ${percentile(.5)} ms, p90 ${percentile(.9)} ms, max ${times.at(-1)} ms`
    : `${label}: no timed writes`);
  return percentile(.9);
}

export function report(rows) {
  for (const status of ['WRONG', 'MISSED']) {
    const failures = rows.filter(row => row.status === status);
    console.log(`${status} (${failures.length})`);
    for (const row of failures) {
      console.log(`#${row.id} ${row.text} → heard "${row.heard}" (${row.action}), expected ${row.wanted}, got ${row.actual}`);
    }
    if (status === 'WRONG' && failures.length) process.exitCode = 1;
  }
}
