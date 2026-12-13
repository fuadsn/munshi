/* The same UPI entry works in Your shop and on a reminder. */
(() => {
  'use strict';

  const { parseText, suggestions } = window.MunshiUpi;

  function bind(form, { t, save, allowEmpty = false }) {
    const input = form.querySelector('.upi-field input');
    const name = form.querySelector('#shopNameInput');
    const hint = form.querySelector('.shop-hint');
    const tick = form.querySelector('.upi-tick');
    const options = form.querySelector('.upi-options');
    let pastedName = '';

    window.MunshiUpi.bindScanner(form, payee => {
      save({ name: payee.name || name?.value.trim() || '', upi: payee.upi });
    }, key => { hint.textContent = t(key); });

    function update(event) {
      const parsed = parseText(input.value);
      pastedName = '';
      hint.textContent = '';
      input.removeAttribute('aria-invalid');
      tick.hidden = !parsed;
      // Leave the cursor alone during ordinary typing. Show the
      // normalized address immediately for a paste or autofill.
      if (parsed && (event?.inputType !== 'insertText' || event.data?.length > 1)) {
        input.value = parsed.upi;
        if (parsed.name) {
          if (name) name.value = parsed.name;
          else hint.textContent = pastedName = parsed.name;
        }
      }
      options.replaceChildren(...suggestions(input.value).map(id => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = id.slice(id.indexOf('@'));
        button.addEventListener('click', () => {
          input.value = id;
          update();
          input.focus();
        });
        return button;
      }));
    }

    input.addEventListener('input', update);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const parsed = parseText(input.value);
      if (!parsed && (input.value.trim() || (!name && !allowEmpty))) {
        hint.textContent = t('upiInvalid');
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }
      save({
        name: parsed?.name || (name ? name.value.trim().slice(0, 60) : pastedName),
        upi: parsed?.upi || '',
      });
    });

    return function reset(shop) {
      if (name) name.value = shop.name || '';
      input.value = shop.upi || '';
      update();
    };
  }

  window.MunshiUpi.bind = bind;
})();
