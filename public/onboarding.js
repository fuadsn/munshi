/* First run borrows the app's controls, including their existing listeners.
 * A native modal keeps the page underneath out of the tab and touch order. */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const flag = 'munshi.onboarded';
  const sheet = $('onboarding');

  function needed(shopKey, hasEntries) {
    if (!sheet.showModal) return false;
    if (new URLSearchParams(location.search).get('setup') === '1') return true;
    if (hasEntries) return false;
    try {
      return !localStorage.getItem(flag) && localStorage.getItem(shopKey) === null;
    } catch (_) { return false; } // No way to remember dismissal.
  }

  // Browser speech can otherwise send audio off the device. Never fall back
  // to a network recogniser if the local language pack is absent.
  const Native = window.SpeechRecognition || window.webkitSpeechRecognition;
  const LocalSpeech = Native && 'processLocally' in Native.prototype ? class extends Native {
    constructor() {
      super();
      this.processLocally = true;
      this.addEventListener?.('error', event => {
        if (sheet.open && sheet.dataset.step === '3' && event.error === 'language-not-supported') {
          $('notice').textContent = window.MUNSHI_I18N[document.documentElement.lang].setupMicError;
          $('notice').hidden = false;
          $('typing').open = true;
        }
      });
    }
  } : null;

  function open({ t, shop, saveShop, startBalances, finish, Recognizer }) {
    const field = $('setupName');
    const nameMic = $('setupNameMic');
    const status = $('setupNameStatus');
    const next = $('setupNext');
    const upiForm = $('setupUpiForm');
    const title = $('setupTitle');
    let step = 1;
    let recognition;
    const homes = [];

    function move(node, parent) {
      const marker = document.createComment(node.id);
      node.before(marker);
      homes.push(() => marker.replaceWith(node));
      parent.append(node);
    }

    function stopName(message = '') {
      const old = recognition;
      recognition = null;
      old?.abort();
      status.textContent = message;
      nameMic.setAttribute('aria-pressed', 'false');
      nameMic.setAttribute('aria-label', t('setupNameMic'));
    }

    field.value = shop.name || '';
    nameMic.hidden = !Recognizer;
    field.addEventListener('input', () => stopName());
    nameMic.addEventListener('click', () => {
      if (recognition) return stopName();
      try {
        const mic = recognition = new Recognizer();
        mic.lang = t('speech');
        mic.onresult = event => {
          if (mic !== recognition) return;
          field.value = event.results[0][0].transcript.trim().slice(0, field.maxLength);
          stopName();
        };
        mic.onerror = mic.onend = () => {
          if (mic === recognition) stopName(t('setupMicError'));
        };
        status.textContent = t('listening');
        nameMic.setAttribute('aria-pressed', 'true');
        nameMic.setAttribute('aria-label', t('tapToStop'));
        mic.start();
      } catch (_) { stopName(t('setupMicError')); }
    });

    const resetUpi = window.MunshiUpi.bind(upiForm, {
      t, allowEmpty: true,
      save({ name, upi }) {
        if (!sheet.open || step !== 2) return;
        if (upi) saveShop({ name: field.value.trim() || name, upi });
        step = 3;
        for (const id of ['micButton', 'micStatus', 'exchange', 'notice', 'typing']) {
          move($(id), $('setupVoice'));
        }
        if (!startBalances()) {
          $('setupVoice').hidden = true;
          $('setupBalances').querySelector('p').dataset.i18n = 'setupExisting';
          $('setupBalances').querySelector('p').textContent = t('setupExisting');
        }
        render();
      },
    });
    resetUpi(shop);
    upiForm.querySelector('[data-i18n="typeUpi"]').dataset.i18n = 'setupUpiFallback';
    upiForm.querySelectorAll('[data-i18n]').forEach(n => { n.textContent = t(n.dataset.i18n); });

    $('setupNameForm').addEventListener('submit', event => {
      event.preventDefault();
      stopName();
      const name = field.value.trim();
      if (name && name !== shop.name) saveShop({ name, upi: shop.upi || '' });
      step = 2;
      render();
    });

    function translate() {
      stopName();
      field.placeholder = t('setupNameExample');
      title.textContent = t(['shopNameLabel', 'setupQr', 'setupBalances'][step - 1]);
    }

    function render() {
      sheet.dataset.step = step;
      $('setupCount').textContent = step + '/3';
      $('setupNameForm').hidden = step !== 1;
      upiForm.hidden = step !== 2;
      $('setupBalances').hidden = step !== 3;
      next.setAttribute('form', step === 1 ? 'setupNameForm' : 'setupUpiForm');
      if (step === 3) {
        next.type = 'button';
        next.querySelector('span').dataset.i18n = 'setupDone';
        next.querySelector('span').textContent = t('setupDone');
        next.addEventListener('click', () => close(true));
      }
      translate();
      title.focus({ preventScroll: true });
      sheet.scrollTop = 0;
    }

    function close(done) {
      stopName();
      upiForm.reset(); // Also cancels any photo still being decoded.
      try { localStorage.setItem(flag, '1'); } catch (_) { /* still dismiss */ }
      const url = new URL(location.href);
      if (url.searchParams.get('setup') === '1') {
        url.searchParams.delete('setup');
        history.replaceState(history.state, '', url);
      }
      $('langSwitch').removeEventListener('click', translate);
      sheet.close();
      homes.forEach(restore => restore());
      finish(done);
    }

    // The ledger moves the selector out of the old (hidden) top bar.
    // Keep it reachable inside the modal on the first visit too.
    move($('langSwitch'), $('setupHeader'));
    $('langSwitch').addEventListener('click', translate);
    $('setupLater').addEventListener('click', () => close(false));
    sheet.addEventListener('cancel', event => { event.preventDefault(); close(false); });
    sheet.showModal();
    render();
  }

  window.MunshiOnboarding = { needed, open, LocalSpeech };
})();
