// node test/e2e/crowd.mjs — same service worker, offline ear and mic as e2e:offline.
import assert from 'node:assert/strict';
import { audio, cases } from './audio.mjs';
import { run } from './chrome.mjs';
import { play, prepareOffline, provisional, reloadOffline } from './offline.mjs';
import { readBook, report, score } from './report.mjs';

// The macOS WAVs have a large FLLR chunk before the first sample.
function pcm(item) {
  const wav = Buffer.from(audio(item), 'base64');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  let formatOK = false;
  for (let i = 12; i + 8 <= wav.length;) {
    const tag = wav.toString('ascii', i, i + 4);
    const size = wav.readUInt32LE(i + 4);
    i += 8;
    assert.ok(i + size <= wav.length);
    if (tag === 'fmt ') {
      formatOK = wav.readUInt16LE(i) === 1 && wav.readUInt16LE(i + 2) === 1 &&
        wav.readUInt32LE(i + 4) === 16000 && wav.readUInt16LE(i + 14) === 16;
    }
    if (tag === 'data') {
      assert.ok(formatOK && size > 0 && size % 2 === 0, 'Expected mono PCM16 at 16 kHz');
      return { wav, samples: wav.subarray(i, i + size) };
    }
    i += size % 2 + size;
  }
  throw new Error('No WAV data');
}

function attenuate(item, gain) {
  const track = pcm(item);
  const { samples } = track;
  for (let i = 0; i < samples.length; i += 2) {
    samples.writeInt16LE(Math.round(gain * samples.readInt16LE(i)), i);
  }
  return track;
}

// Align starts and zero-pad the shorter recording. Keep the quieter track
// (including the same rounding) for the subsequent background-only trial.
function pair(owner, other, gain) {
  const { samples: front } = pcm(owner);
  const { wav: quietWav, samples: back } = attenuate(other, gain);
  // Reuse the longer WAV's header and replace its PCM samples in memory.
  const { wav, samples: mixed } = pcm(front.length >= back.length ? owner : other);
  let clipped = 0;
  for (let i = 0; i < mixed.length; i += 2) {
    const quiet = i < back.length ? back.readInt16LE(i) : 0;
    const value = quiet + (i < front.length ? front.readInt16LE(i) : 0);
    if (value > 32767 || value < -32768) clipped++;
    mixed.writeInt16LE(Math.max(-32768, Math.min(32767, value)), i);
  }
  return { owner, other, gain, mixed: wav.toString('base64'), quiet: quietWav.toString('base64'), clipped };
}

const lekha = cases.filter(c => c.voice === 'Lekha');
const rishi = cases.filter(c => c.voice === 'Rishi');

async function crowd(page, server) {
  const pairs = lekha.map((owner, i) =>
    pair(owner, rishi[(i + 1) % rishi.length], [.30, .35, .40][Math.floor(i / 3) % 3]));
  const controls = lekha.slice(0, 3);
  controls.forEach((owner, i) => pairs.push(pair(owner, rishi[(i + 1) % rishi.length], .50)));
  await prepareOffline(page, server);
  const opening = await readBook(page);
  const voice = () => page.evaluate("JSON.parse(localStorage.getItem('munshi.voice') || '{}')");
  const learned = async () => (await voice()).levels?.length >= 3;
  // Learn from clean owner speech, without faking levels or seeding a profile.
  for (const owner of lekha.filter(c => c.expected.length)) {
    const before = await readBook(page);
    const turn = await play(page, audio(owner));
    assert.notEqual(score(owner, before, await readBook(page)).status, 'WRONG');
    console.log('Calibration', owner.text, turn.heard, turn.action);
    if (turn.action === 'ask') await reloadOffline(page);
    if (await learned()) break;
  }
  assert.ok(await learned(), 'Owner gate never trained');
  const profile = await voice();
  console.log('Owner profile', profile);

  async function batch(label, trials, handsFree = false) {
    console.log(label);
    const rows = [];
    for (const [index, { item, recording, gain }] of trials.entries()) {
      // Start every trial from the same learned median and opening book.
      // A false positive must not train the gate or trigger repeat protection.
      await page.evaluate(`localStorage.setItem('munshi.ledger', ${JSON.stringify(JSON.stringify(opening))});
        localStorage.setItem('munshi.voice', ${JSON.stringify(JSON.stringify(profile))});`);
      await reloadOffline(page);
      const before = await readBook(page);
      const turn = await play(page, recording, handsFree);
      const result = score(item, before, await readBook(page));
      const earlier = provisional(turn, before, result);
      const row = { id: index + 1, ...item, ...turn, ...result };
      rows.push(row);
      console.log([row.id, gain, row.text, JSON.stringify(turn.finals), row.heard || '—', row.action,
        row.notice || '—', row.actual, row.status].join(' | '));
      assert.deepEqual(earlier, [], 'Withdrawn entry reached storage');
      if (row.action === 'ask') console.log('  ' + row.reply);
    }
    assert.ok(rows.some(row => row.finals.length), 'No Vosk finals');
    report(rows);
    return rows;
  }

  console.log('Clipped samples:', pairs.reduce((n, p) => n + p.clipped, 0));
  await batch('Lekha + Rishi', pairs.map(p => ({ item: p.owner, recording: p.mixed, gain: p.gain })));
  const background = item => ({ ...item, expected: [] });
  await batch('Rishi alone', pairs.map(p => ({ item: background(p.other), recording: p.quiet, gain: p.gain })));
  // Rishi's English numbers can be missed even at full volume. Probe the
  // level boundary separately with Hindi commands that work at full gain.
  await batch('Quiet Hindi controls', [.30, .35, .40, .50].flatMap(gain =>
    controls.map(item => ({ item: background(item), recording: attenuate(item, gain).wav.toString('base64'), gain }))));
  const clean = await batch('Clean owner after calibration', controls.map(item =>
    ({ item, recording: audio(item), gain: 1 })));
  assert.ok(clean.every(row => row.status === 'OK' && row.action !== 'ask'));
  await batch('Hands-free, no wake word', [...rishi, ...controls].map(item =>
    ({ item: background(item), recording: audio(item), gain: 1 })), true);
  console.log(process.exitCode ? 'FAIL' : 'PASS');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await run(crowd);
