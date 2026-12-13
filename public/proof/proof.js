'use strict';

(() => {
  const $ = selector => document.querySelector(selector);
  const languages = document.querySelectorAll('.lang-switch button');
  const filters = document.querySelectorAll('[data-filter]');
  const labels = {
    en: {
      title: 'Live test bench', again: 'Run again', loading: 'Loading sentences…', running: 'Running…',
      done: time => `Finished in ${time} s`, error: 'Run incomplete. Reload to try again.',
      allCount: 'Sentences', right: 'Written right', questions: 'Asked instead of guessing', wrong: 'Wrong entries',
      scope: 'Typed sentences through the same engine the app uses. Speech recognition is measured separately on',
      end: '.', source: n => `Written by hand. ${n} sentences were held out until the engine was frozen.`,
      all: 'All', wrote: 'Wrote', asked: 'Asked', answered: 'Answered', other: 'No entry',
      empty: 'No matching sentences.', review: 'Review', showAll: 'Show all',
      missed: n => n === 1 ? '1 asked where a write was expected' : n + ' asked where a write was expected',
      incorrect: n => n === 1 ? '1 wrong entry' : n + ' wrong entries',
      pass: 'Matched', fail: 'Mismatch', expected: 'Expected', noChange: 'No ledger change',
      undo: 'Undo the last entry', removed: 'Removed', or: 'or', repeat: 'Repeat',
      sentences: 'Off-script', heldout: 'Held out', fresh: 'Fresh',
      money: e => `${MUNSHI_I18N.en[e.type]} ₹${e.amount} ${e.type === 'credit' ? 'to' : 'from'} ${e.name}`,
    },
    hi: {
      title: 'लाइव जाँच', again: 'फिर चलाएँ', loading: 'वाक्य लोड हो रहे हैं…', running: 'जाँच जारी है…',
      done: time => `${time} सेकंड में जाँच पूरी`, error: 'जाँच अधूरी है। पेज फिर से खोलें।',
      allCount: 'वाक्य', right: 'सही लिखे', questions: 'अनुमान लगाने के बजाय पूछा', wrong: 'गलत एंट्री',
      scope: 'टाइप किए हुए वाक्यों को ऐप के ही इंजन से जाँचा गया है। आवाज़ की पहचान की अलग जाँच देखें',
      end: ' पर।', source: n => `सभी वाक्य हाथ से लिखे गए हैं। इंजन तैयार होने तक ${n} वाक्य अलग रखे गए थे।`,
      all: 'सभी', wrote: 'लिखा', asked: 'पूछा', answered: 'जवाब दिया', other: 'कुछ नहीं लिखा',
      empty: 'ऐसा कोई वाक्य नहीं है।', review: 'देखें', showAll: 'सभी देखें',
      missed: n => n + ' जगह लिखने की बजाय पूछा', incorrect: n => n + ' गलत एंट्री',
      pass: 'सही', fail: 'अंतर', expected: 'उम्मीद थी', noChange: 'खाते में कोई बदलाव नहीं',
      undo: 'पिछली एंट्री हटाएँ', removed: 'हटाया', or: 'या', repeat: 'दोहराया गया',
      sentences: 'मूल जाँच', heldout: 'अलग रखे गए', fresh: 'नए',
      money: e => `${e.name} ${e.type === 'credit' ? 'को' : 'से'} ₹${e.amount} ${MUNSHI_I18N.hi[e.type]}`,
    },
  };
  let t = labels.en;
  let data, elapsed, failed, counts;
  let filter = 'all';
  const results = [];

  function describe(row, score, node) {
    const { written, removed, allowed, reply, kind, missed, wrong } = score;
    const changes = [...removed.map(e => t.removed + ' ' + t.money(e)), ...written.map(t.money)];
    const action = changes.length ? changes.join(' + ') : t[kind] + ' · ' + reply;
    const wanted = row.undo ? t.undo : allowed.map(t.money).join(' + ');
    const expected = row.expect.kind === 'write' ? wanted :
      [t.noChange, wanted].filter(Boolean).join(' ' + t.or + ' ');
    node.querySelector('.outcome').textContent = action;
    node.querySelector('.expected').textContent = t.expected + ' · ' + expected;
    node.querySelector('.engine-reply').textContent = changes.length ? reply : '';
    node.querySelector('.meta').textContent = [t[row.set], row.replay && t.repeat, '#' + node.dataset.index]
      .filter(Boolean).join(' · ');
    const mark = node.querySelector('.mark');
    mark.textContent = wrong ? '✕' : missed ? '?' : '✓';
    mark.setAttribute('aria-label', wrong || missed ? t.fail : t.pass);
  }

  function visible(score) {
    if (filter === 'issues') return score.wrong || score.missed;
    return filter === 'all' || filter === score.kind;
  }

  function append(row, score) {
    const node = $('#row').content.firstElementChild.cloneNode(true);
    node.dataset.index = results.length + 1;
    node.dataset.kind = score.kind;
    node.querySelector('.sentence').textContent = row.text;
    node.querySelector('.sentence').lang = row.lang;
    // Red only for wrong money; asking instead of writing is safe, so amber.
    node.classList.toggle('fail', Boolean(score.wrong));
    node.classList.toggle('miss', Boolean(!score.wrong && score.missed));
    node.hidden = !visible(score);
    node.open = filter === 'issues' && !node.hidden;
    describe(row, score, node);
    results.push({ row, score, node });
    $('#rows').append(node);
    counts[score.kind]++;
    if (score.kind === 'wrote' && !score.wrong) counts.right++;
    if (score.wrong) counts.wrong++;
    if (score.missed) counts.missed++;
  }

  function update() {
    const { wrong, missed, asked, right } = counts;
    const issues = wrong + missed;
    $('#headline').classList.toggle('failed', failed || wrong > 0);
    $('#review').classList.toggle('soft', wrong === 0);
    $('#headline').classList.toggle('wrong', wrong > 0);
    $('#review').hidden = !issues;
    $('#issues').textContent = [wrong && t.incorrect(wrong), missed && t.missed(missed)]
      .filter(Boolean).join(' · ');
    $('#reviewLabel').textContent = filter === 'issues' ? t.showAll : t.review;
    $('#error').hidden = !failed;
    $('#error').textContent = t.error;
    const done = elapsed !== null;
    const status = !data ? t.loading : done ? t.done(elapsed) : t.running;
    $('#status').textContent = failed ? '—' : status;
    $('#track div').style.width = data ? (results.length / data.sentences.length * 100) + '%' : '0';
    $('#total').textContent = results.length || '–';
    $('#right').textContent = results.length ? right : '–';
    $('#questions').textContent = results.length ? asked : '–';
    $('#wrong').textContent = results.length ? wrong : '–';
    for (const button of filters) {
      const key = button.dataset.filter;
      button.querySelector('small').textContent = key === 'all' ? results.length : counts[key];
    }
    $('#empty').hidden = !done || filter === 'all' || filter === 'issues' || counts[filter] > 0;
  }

  function select(key) {
    filter = key;
    for (const button of filters) button.setAttribute('aria-pressed', button.dataset.filter === key);
    $('#review').setAttribute('aria-pressed', key === 'issues');
    for (const { score, node } of results) {
      node.hidden = !visible(score);
      if (key === 'issues' && !node.hidden) node.open = true;
    }
    update();
  }

  // Give the browser a frame to show each batch. A background tab can stop
  // getting frames, so also resume if the tab is hidden while we're waiting.
  function nextFrame() {
    return new Promise(resolve => {
      function resume() {
        document.removeEventListener('visibilitychange', resume);
        resolve();
      }
      document.addEventListener('visibilitychange', resume);
      requestAnimationFrame(resume);
    });
  }

  async function run() {
    $('#again').disabled = true;
    results.length = 0;
    $('#rows').replaceChildren();
    counts = { wrote: 0, asked: 0, answered: 0, other: 0, wrong: 0, right: 0, missed: 0 };
    elapsed = null;
    failed = false;
    select('all');
    try {
      if (!data) {
        const response = await fetch('/proof/sentences.json');
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const batch = await response.json();
        if (!batch.sentences?.length || !batch.shop?.length) throw new Error('Empty test set');
        data = batch;
        $('#source').textContent = t.source(data.sentences.filter(s => s.set === 'heldout').length);
      }
      // Time the whole run including UI updates, excluding the initial fetch.
      const start = performance.now();
      for (let i = 0; i < data.sentences.length; i += 5) {
        for (const row of data.sentences.slice(i, i + 5)) {
          append(row, checkSentence(window.MunshiCore, data.shop, row));
        }
        update();
        if (!document.hidden && results.length < data.sentences.length) await nextFrame();
      }
      elapsed = ((performance.now() - start) / 1000).toFixed(2);
    } catch (error) {
      failed = true;
      console.error(error);
    } finally {
      update();
      $('#again').disabled = false;
    }
  }

  for (const button of languages) button.onclick = () => {
    document.documentElement.lang = button.lang;
    t = labels[button.lang];
    document.title = t.title + ' · Munshi';
    for (const option of languages) option.setAttribute('aria-pressed', option === button);
    for (const element of document.querySelectorAll('[data-label]')) element.textContent = t[element.dataset.label];
    if (data) $('#source').textContent = t.source(data.sentences.filter(s => s.set === 'heldout').length);
    for (const { row, score, node } of results) describe(row, score, node);
    update();
  };
  for (const button of filters) button.onclick = () => select(button.dataset.filter);
  $('#review').onclick = () => select(filter === 'issues' ? 'all' : 'issues');
  $('#again').onclick = run;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.warn);
  run();
})();
