/* Decode on this device only. One scanner serves both UPI entry points. */
(() => {
  'use strict';

  const dialog = document.getElementById('upiScanner');
  const video = dialog.querySelector('video');
  let active = null;

  function stop() {
    if (!active) return;
    active = null;
    video.onerror = null;
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    if (dialog.open) dialog.close();
  }

  dialog.querySelector('button').addEventListener('click', stop);
  dialog.addEventListener('cancel', stop);
  window.addEventListener('pagehide', stop);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });

  async function read(file, save, error) {
    stop();
    // Cancel may run while permission, playback or decoding is pending.
    function fail() {
      if (active !== job) return;
      stop();
      error(file ? 'qrInvalid' : 'cameraError');
    }
    const job = {};
    active = job;
    let image;
    try {
      const detector = new BarcodeDetector({ formats: ['qr_code'] });
      if (file) {
        image = await createImageBitmap(file);
      } else {
        dialog.showModal();
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (active !== job) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        video.srcObject = stream;
        video.onerror = fail;
        stream.getVideoTracks()[0].onended = fail;
        await video.play();
      }

      while (active === job) {
        const codes = await detector.detect(image || video);
        if (active !== job) return;
        if (codes.length || file) {
          // Don't guess between stickers, even if only one is a UPI link.
          const payee = codes.length === 1 && window.MunshiUpi.parseLink(codes[0].rawValue);
          stop();
          if (payee) save(payee);
          else error('qrInvalid');
          return;
        }
        // One frame at a time, at most five per second on a budget phone.
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    } catch (_) {
      fail();
    } finally {
      image?.close();
    }
  }

  async function available() {
    if (typeof window.BarcodeDetector !== 'function') return false;
    try {
      return !BarcodeDetector.getSupportedFormats || (await BarcodeDetector.getSupportedFormats()).includes('qr_code');
    } catch (_) { return false; }
  }

  const supported = available();
  window.MunshiUpi.bindScanner = (form, save, error) => {
    const tools = document.getElementById('upiTools').content.cloneNode(true);
    const actions = tools.querySelector('.upi-actions');
    const fallback = tools.querySelector('p');
    const photo = tools.querySelector('input');
    actions.querySelector('.upi-scan').addEventListener('click', () => read(null, save, error));
    actions.querySelector('.upi-photo').addEventListener('click', () => photo.click());
    // A manual edit or dismissal supersedes a photo still being decoded.
    form.addEventListener('input', event => { if (event.target !== photo) stop(); });
    form.addEventListener('submit', stop);
    form.addEventListener('reset', stop);
    form.querySelector('#skipUpi')?.addEventListener('click', stop);
    photo.addEventListener('change', () => {
      const file = photo.files[0];
      photo.value = '';
      if (file) read(file, save, error);
    });
    form.querySelector('.upi-row, .upi-field').before(tools);
    supported.then(ok => {
      actions.hidden = !ok;
      fallback.hidden = ok;
    });
  };
})();
