/* Shared by the shop form, reminder and scanner. QR codes must be payment
 * links. Only a field the owner can review accepts free-form pasted text. */
(function () {
  'use strict';

  const UPI_ID = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
  const HANDLES = ['ybl', 'okaxis', 'oksbi', 'okhdfcbank', 'paytm', 'ibl', 'axl'];

  function payee(id, name = '') {
    if (!UPI_ID.test(id)) return null;
    const [local, handle] = id.split('@');
    // Keep the payee on one line. A split surrogate at the shop-name
    // limit would prevent encodeURIComponent from building the pay link.
    const shop = name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60).replace(/[\ud800-\udbff]$/, '');
    return { upi: local + '@' + handle.toLowerCase(), name: shop };
  }

  function parseLink(text) {
    const link = text.trim();
    if (!/^upi:\/\/pay\?/i.test(link)) return null;
    const params = new URL(link).searchParams;
    const ids = params.getAll('pa');
    return ids.length === 1 ? payee(ids[0].trim(), params.get('pn') || '') : null;
  }

  function parseText(text) {
    const value = text.trim();
    if (/^upi:\/\//i.test(value)) return parseLink(value);
    if (UPI_ID.test(value)) return payee(value);
    // Match whole tokens only. Never turn an email or a malformed ID into
    // a different payment address by taking just its valid prefix or suffix.
    const ids = value
      .split(/[\s,;:()<>[\]'"।!?]+/)
      .map(s => s.replace(/\.$/, ''))
      .filter(s => UPI_ID.test(s));
    return ids.length === 1 ? payee(ids[0]) : null;
  }

  function suggestions(text) {
    const match = /^([a-zA-Z0-9.\-_]{2,256})@?$/.exec(text.trim());
    return match ? HANDLES.map(handle => match[1] + '@' + handle) : [];
  }

  const api = { UPI_ID, parseLink, parseText, suggestions };
  if (typeof module !== 'undefined') module.exports = api;
  else window.MunshiUpi = api;
})();
