// Run separately from the live benchmark. Simulate a stalled stream and a
// late, dangerous final. Only the upstream speech services are stand-ins.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { audio, cases } from './audio.mjs';
import { run } from './chrome.mjs';
import { readBook, score } from './report.mjs';
import { installMic } from './stream.mjs';

function stallRelay() {
  // Exercise the route selection only. Chrome cannot verify iPhone audio.
  Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Safari/604.1' });
  window.opened = 0;
  window.WebSocket = class extends EventTarget {
    constructor() {
      super();
      window.opened++;
      this.readyState = 1;
      setTimeout(() => this.emit('session.begin'), 1);
    }
    emit(event) {
      const data = JSON.stringify({ event, text: 'रमेश को चार सौ रुपये उधार' });
      const message = new MessageEvent('message', { data });
      this.dispatchEvent(message);
      this.onmessage?.(message);
    }
    send(data) {
      const { event } = JSON.parse(data);
      if (event === 'speech_start') setTimeout(() => this.emit('transcript.partial'), 400);
      if (event === 'flush') setTimeout(() => this.emit('transcript.final'), 2200);
    }
    close() { this.readyState = 3; }
  };
  const fetch = window.fetch;
  window.fetch = (url, options) => {
    if (url === '/api/voice' && JSON.parse(options.body).warm) window.warmedBatch = true;
    return fetch(url, options);
  };
}

async function checkFallback() {
  const item = cases.find(c => c.text.includes('उधार नहीं दिया'));
  const recordings = [];
  const upstream = http.createServer(async (req, res) => {
    const form = await new Response(req, { headers: req.headers }).formData();
    recordings.push(Buffer.from(await form.get('file').arrayBuffer()));
    res.end(JSON.stringify({ transcript: item.text }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  try {
    process.env.SARVAM_API_URL = 'http://127.0.0.1:' + upstream.address().port;
    process.env.SARVAM_API_KEY = 'local-test';
    await run(async (page, server) => {
      await page.inject(`(${stallRelay})(); (${installMic})();`);
      await page.load(server.url);
      assert.equal(await page.evaluate('window.opened'), 0);
      assert.equal(await page.evaluate('window.warmedBatch'), true);
      await page.load(server.url + '/?speech=stream');
      const before = await readBook(page);
      const timing = await page.evaluate(`playRecording(${JSON.stringify(audio(item))})`);
      await page.evaluate('new Promise(resolve => setTimeout(resolve, 700))'); // include late final
      assert.equal(timing.path, 'stream-batch');
      assert.equal(timing.action, 'negated');
      assert.equal(score(item, before, await readBook(page)).status, 'OK');
      assert.equal(recordings.length, 1);
      const [wav] = recordings;
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
      assert.equal(wav.readUInt32LE(40), wav.length - 44);
      assert.ok(wav.length > Buffer.from(audio(item), 'base64').length, 'Expected the full sentence plus silence');
      console.log(`PASS | batch default for iPhone UA | one ${wav.length}-byte WAV | negation preserved | no write`);
    });
  } finally {
    upstream.close();
  }
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await checkFallback();
