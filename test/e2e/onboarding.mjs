// Run with node test/e2e/onboarding.mjs against an existing CDP browser.
// Only the recogniser is simulated. The engine, dialogs and storage are real.
import assert from 'node:assert/strict';
import { Ledger } from '../../src/store.js';
import { run } from './chrome.mjs';

function prepare() {
  if (!localStorage.getItem('munshi.ledger')) {
    localStorage.setItem('munshi.ledger', JSON.stringify({ customers: [], entries: [] }));
  }
  const request = window.fetch;
  window.uploads = [];
  window.fetch = (url, options) => {
    if (options?.body) uploads.push(url);
    return request(url, options);
  };

  window.spoken = [];
  window.mics = [];
  window.SpeechRecognition = class {
    start() {
      const transcript = spoken.shift();
      mics.push({ transcript, local: !!this.processLocally,
        entries: JSON.parse(localStorage.getItem('munshi.ledger')).entries.length });
      this.onstart?.();
      if (transcript) setTimeout(() => {
        if (this.ended) return;
        const result = Object.assign([{ transcript, confidence: 1 }], { isFinal: true });
        this.onresult({ results: [result] });
        this.abort();
      }, 20);
    }
    stop() { this.abort(); }
    abort() {
      if (this.ended) return;
      this.ended = true;
      this.onend?.();
    }
  };
}

async function onboarding(page, server) {
  await page.inject(`(${prepare})()`);
  const { evaluate, waitFor } = page;
  const open = 'document.getElementById("onboarding").open';
  const entries = () => evaluate(`JSON.parse(localStorage.getItem("munshi.ledger")).entries
    .map(({ key, type, paise }) => [key, type, paise])`);
  for (let step = 1; step <= 3; step++) {
    await page.load(server.url);
    assert.equal(await evaluate(open), true);
    for (let i = 1; i < step; i++) await evaluate('setupNext.click()');
    assert.equal(await evaluate('setupCount.textContent'), step + '/3');
    await evaluate('setupLater.click()');
    assert.equal(await evaluate(open), false);
    await page.load();
    assert.equal(await evaluate(open), false);
    console.log(`PASS Dismiss step ${step}/3 and reload`);
    await evaluate('localStorage.clear()');
  }

  await page.load();
  await evaluate('setupNext.click(); setupNext.click(); setupNext.click()');
  await page.load();
  assert.equal(await evaluate(open), false, 'Done with an empty book still counts');
  await evaluate('localStorage.clear(); localStorage.setItem("munshi.shop", "{}")');
  await page.load();
  assert.equal(await evaluate(open), false, 'an existing shop suppresses setup');
  console.log('PASS Empty completion and existing shop suppress setup');
  await evaluate('localStorage.clear()');

  await page.load();
  await evaluate('langSwitch.lastElementChild.click()');
  assert.equal(await evaluate('setupTitle.textContent'), 'Shop name');
  await evaluate('langSwitch.firstElementChild.click(); spoken.push("Sharma Store"); setupNameMic.click()');
  await waitFor('setupName.value === "Sharma Store"');
  console.log('PASS Step 1/3 language switch and spoken shop name');
  await evaluate('setupNext.click(); setupUpi.value = "invalid"; setupNext.click()');
  assert.equal(await evaluate('setupUpi.getAttribute("aria-invalid")'), 'true');
  await evaluate('setupUpi.value = "upi://pay?pa=shop@YBL&pn=Other"; setupNext.click()');
  assert.deepEqual(await evaluate('JSON.parse(localStorage.getItem("munshi.shop"))'),
    { name: 'Sharma Store', upi: 'shop@ybl' });
  console.log('PASS Step 2/3 invalid UPI rejected, shop@ybl saved');

  assert.equal(await evaluate('setupCount.textContent'), '3/3');
  await evaluate('spoken.push("Ramesh ka purana 500 baaki hai", "haan"); micButton.click()');
  await waitFor('setupEntries.children.length > 0');
  assert.deepEqual(await evaluate('mics'), [
    { transcript: 'Sharma Store', local: false, entries: 0 },
    { transcript: 'Ramesh ka purana 500 baaki hai', local: false, entries: 0 },
    { transcript: 'haan', local: false, entries: 0 },
  ]);
  const ramesh = Ledger.keyFor('Ramesh');
  const opening = [ramesh, 'opening', 50000];
  const credit = [ramesh, 'credit', 20000];
  assert.deepEqual(await entries(), [opening]);
  assert.equal(await evaluate(open + ' && setupEntries.checkVisibility()'), true);
  assert.equal(await evaluate('setupEntries.children.length'), 1);
  const row = await evaluate('setupEntries.innerText');
  assert.match(row, /Ramesh.*₹500/s);
  console.log('PASS Step 3/3 one opening after haan, sheet row', JSON.stringify(row));
  await evaluate('setupNext.click()');
  assert.equal(await evaluate(open), false);
  assert.equal(await evaluate('notice.textContent'), 'तैयार! अब बोलिए: Ramesh ko 200 udhaar');
  assert.equal(await evaluate('micButton.checkVisibility()'), true);
  await evaluate('spoken.push("Ramesh ko 200 udhaar"); micButton.click()');
  await waitFor('totalAmount.textContent === "₹700"');
  assert.deepEqual(await evaluate('mics.slice(3)'), [
    { transcript: 'Ramesh ko 200 udhaar', local: false, entries: 1 },
  ]);
  assert.deepEqual(await entries(), [opening, credit]);
  assert.deepEqual(await evaluate('uploads'), []);

  await evaluate('localStorage.removeItem("munshi.shop"); localStorage.removeItem("munshi.onboarded")');
  await page.load();
  assert.equal(await evaluate(open), false, 'existing entries suppress setup');
  assert.equal(await evaluate('totalAmount.textContent'), '₹700');
  assert.deepEqual(await entries(), [opening, credit]);
  console.log('PASS Normal mic wrote one ₹200 credit, ₹700 across two entries after reload');
  await evaluate('typing.open = true; typeInput.value = "Ramesh ko 100 udhaar"; typeForm.requestSubmit()');
  await waitFor('totalAmount.textContent === "₹800"');
  assert.deepEqual(await evaluate('uploads'), []);
  console.log('PASS Normal typing after setup');

  await page.load(server.url + '/?setup=1');
  assert.equal(await evaluate(open), true);
  await evaluate('setupNext.click(); setupUpi.value = "upi://pay?pa=shop@ybl&pn=Verma+Kirana"; setupNext.click()');
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("munshi.shop")).name'), 'Verma Kirana');
  assert.equal(await evaluate('setupEntries.children.length'), 0, 'exclude earlier entries');
  await evaluate('spoken.push("Sunita ko 100 udhaar"); micButton.click()');
  await waitFor('replyText.textContent');
  assert.match(await evaluate('replyText.textContent'), /नया खाता खोलूं/);
  await evaluate('setupLater.click()');
  await evaluate('new Promise(resolve => setTimeout(resolve, 600))');
  assert.equal(await evaluate('mics.length'), 1, 'no delayed mic after dismissal');
  assert.equal(await evaluate('location.search'), '');
  await page.load();
  assert.equal(await evaluate(open), false);
  await evaluate('window.confirm = () => true; resetButton.click()');
  await waitFor('totalAmount.textContent === "₹0"');
  assert.deepEqual(await evaluate('uploads'), []);
  await page.load();
  assert.equal(await evaluate('totalAmount.textContent'), '₹0');
  assert.equal(await evaluate(open), false);
  console.log('PASS Forced setup, UPI name fallback, dismissal without delayed mic, reset and reload');

  const demo = new Ledger({ seedDemo: true }).toData();
  await evaluate(`localStorage.clear(); localStorage.setItem("munshi.ledger", JSON.stringify(${JSON.stringify(demo)}))`);
  await page.load(server.url + '/');
  assert.equal(await evaluate('demoNote.hidden'), false);
  assert.equal(await evaluate(open), false, 'demo entries suppress setup');
  await page.load(server.url + '/?setup=1');
  assert.equal(await evaluate(open), true, 'forced setup opens over demo entries');
  assert.equal(await evaluate('demoNote.hidden'), false);
  console.log('PASS Demo ledger hides setup on / and opens it on /?setup=1');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await run(onboarding);
