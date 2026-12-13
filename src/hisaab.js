'use strict';

const DAY = 86_400_000;
// Asia/Kolkata is UTC+05:30 year-round. Shift once, then use UTC calendar
// methods so the browser and server agree even outside India.
const IST = 330 * 60_000;

function periodTotals(entries, kind, now) {
  const today = Math.floor((now + IST) / DAY) * DAY - IST;
  const date = new Date(today + IST);
  let start = today;
  if (kind === 'yesterday') start -= DAY;
  if (kind === 'week') start -= ((date.getUTCDay() + 6) % 7) * DAY; // Monday
  if (kind === 'month') start -= (date.getUTCDate() - 1) * DAY;
  const end = kind === 'yesterday' ? today : today + DAY;

  let credit = 0, payment = 0, count = 0;
  for (const entry of entries) {
    const at = Date.parse(entry.at);
    if (!(at >= start && at < end)) continue;
    if (entry.type === 'credit') credit += entry.paise;
    else if (entry.type === 'payment') payment += entry.paise;
    else continue;
    count++;
  }
  return { kind, credit: credit / 100, payment: payment / 100, count };
}

// Scan the full book once. The screen's snapshot only retains 20 entries
// per account and can miss the last payment or the first credit.
function shopSummary(ledger, kind, now = Date.now()) {
  if (['today', 'yesterday', 'week', 'month'].includes(kind)) {
    return periodTotals(ledger.entries, kind, now);
  }

  const accounts = new Map();
  for (const entry of ledger.entries) {
    let account = accounts.get(entry.key);
    if (!account) {
      account = { name: ledger.customers.get(entry.key).name, paise: 0, firstCredit: Infinity, lastPayment: null };
      accounts.set(entry.key, account);
    }
    const paid = entry.type === 'payment';
    account.paise += paid ? -entry.paise : entry.paise;
    if (kind !== 'overdue') continue;
    const at = Date.parse(entry.at);
    if (paid) account.lastPayment = Math.max(account.lastPayment ?? -Infinity, at);
    else account.firstCredit = Math.min(account.firstCredit, at);
  }

  // "how much has everyone paid": each person's payments, biggest first.
  if (kind === 'allPaid') {
    const paid = new Map([...ledger.customers.keys()].map((key) => [key, 0]));
    for (const e of ledger.entries) if (e.type === 'payment') paid.set(e.key, (paid.get(e.key) || 0) + e.paise);
    const customers = [...paid].sort((a, b) => b[1] - a[1]).slice(0, 30)
      .map(([key, paise]) => ({ name: ledger.customers.get(key).name, balance: paise / 100 }));
    return { kind, customers };
  }
  const owing = [...accounts.values()].filter(a => a.paise > 0);
  if (kind === 'outstanding') {
    const total = owing.reduce((sum, a) => sum + a.paise, 0);
    return { kind, total: total / 100, count: owing.length };
  }

  // Never paid? Wait 30 full days from the first credit. An undated
  // payment cannot establish a 30-day gap, so leave that customer out.
  const since = a => a.lastPayment ?? a.firstCredit;
  const ranked = kind === 'overdue'
    ? owing.filter(a => since(a) <= now - 30 * DAY).sort((a, b) => since(a) - since(b))
    : owing.sort((a, b) => b.paise - a.paise);
  const customers = ranked.slice(0, kind === 'all' || kind === 'overdue' ? 30 : 3).map(a => ({ name: a.name, balance: a.paise / 100 }));
  return { kind, customers };
}

module.exports = { shopSummary };
