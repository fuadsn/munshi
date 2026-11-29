'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEndpointer, loudness } = require('../public/vad');

const STEP = 30; // milliseconds between loudness readings, as in the browser

/**
 * Plays a script of [duration ms, level or (t) => level] segments through a
 * detector and returns every event with the time it happened.
 */
function run(script, options) {
  const detector = createEndpointer(options);
  const events = [];
  let now = 0;
  for (const [duration, level] of script) {
    const end = now + duration;
    for (; now < end; now += STEP) {
      const value = typeof level === 'function' ? level(now) : level;
      for (const name of detector.push(value, now)) events.push({ name, at: now });
    }
  }
  return { events, names: events.map((e) => e.name), at: (name) => (events.find((e) => e.name === name) || {}).at, detector };
}

// Speech is loud with short dips between syllables, like the real thing.
const speech = (loud) => (t) => (Math.floor(t / STEP) % 7 === 0 ? loud * 0.08 : loud * (0.6 + 0.4 * Math.abs(Math.sin(t / 53))));
const hum = (level) => (t) => level * (0.9 + 0.2 * Math.abs(Math.sin(t / 17)));

test('a sentence in a quiet room ends about 0.8 s after the last word', () => {
  const r = run([[400, 0.002], [1800, speech(0.15)], [2000, 0.002]]);
  assert.deepEqual(r.names, ['start', 'early', 'done']);
  assert.ok(r.at('start') >= 400 && r.at('start') <= 700, `start at ${r.at('start')}`);
  // The last sound has to last 90 ms to count, so the clock can start up to
  // that much before the true end of the sentence.
  const spokenUntil = 2200;
  assert.ok(r.at('early') - spokenUntil >= 200 && r.at('early') - spokenUntil <= 400, `early at ${r.at('early')}`);
  assert.ok(r.at('done') - spokenUntil >= 650 && r.at('done') - spokenUntil <= 850, `done at ${r.at('done')}`);
});

test('a steady hum louder than any fixed threshold does not keep the mic open', () => {
  // 0.02 is well above the old fixed bar of 0.012, which would have recorded to the limit.
  const r = run([[500, hum(0.02)], [1500, (t) => hum(0.02)(t) + speech(0.15)(t)], [3000, hum(0.02)]]);
  assert.deepEqual(r.names, ['start', 'early', 'done']);
  assert.ok(r.at('done') <= 2000 + 1000, `done at ${r.at('done')}`);
});

test('noise alone is not mistaken for speech', () => {
  const r = run([[6000, hum(0.03)]]);
  assert.deepEqual(r.names, ['nospeech']);
  assert.equal(r.at('nospeech'), 5010);
});

test('noise that starts after the sentence only delays the end a little', () => {
  const r = run([[300, 0.002], [1500, speech(0.15)], [5000, hum(0.03)]]);
  assert.equal(r.names[r.names.length - 1], 'done');
  // The detector needs its 1.5 s window to learn the new noise level.
  assert.ok(r.at('done') <= 1800 + 1500 + 1000, `done at ${r.at('done')}`);
});

test('a pause in the middle of a sentence is a pause, not the end', () => {
  const r = run([[300, 0.002], [900, speech(0.12)], [550, 0.002], [900, speech(0.12)], [1500, 0.002]]);
  assert.deepEqual(r.names, ['start', 'early', 'resume', 'early', 'done']);
  assert.ok(r.at('done') >= 2650 + 650, `done at ${r.at('done')}`);
});

test('a click or a tap is not speech', () => {
  const quietThenClick = run([[500, 0.002], [60, 0.3], [5000, 0.002]]);
  assert.deepEqual(quietThenClick.names, ['nospeech']);

  // ...and a click while waiting for the end does not restart the wait.
  const clickInPause = run([[300, 0.002], [1200, speech(0.15)], [400, 0.002], [60, 0.3], [1500, 0.002]]);
  assert.deepEqual(clickInPause.names.filter((n) => n !== 'murmur'), ['start', 'early', 'done']);
  assert.ok(clickInPause.at('done') <= 1500 + 900, `done at ${clickInPause.at('done')}`);
});

test('a long sentence without real gaps is not cut short', () => {
  // Levels never fall below a third of the loudest point: an echoey room.
  const echoey = (t) => 0.06 + 0.12 * Math.abs(Math.sin(t / 61));
  const r = run([[300, 0.003], [7000, echoey], [1500, 0.003]]);
  assert.deepEqual(r.names, ['start', 'early', 'done']);
  assert.ok(r.at('done') >= 7300 + 650, `done at ${r.at('done')}`);
});

test('a quiet voice is still heard', () => {
  const r = run([[300, 0.001], [1200, speech(0.02)], [1500, 0.001]]);
  assert.deepEqual(r.names, ['start', 'early', 'done']);
});

test('breathing and rustling after a loud sentence do not hold the mic open', () => {
  // 0.015 is above the old fixed bar but tiny next to a voice at 0.2.
  const r = run([[300, 0.002], [1200, speech(0.2)], [3000, (t) => (Math.floor(t / 300) % 2 ? 0.015 : 0.003)]]);
  assert.equal(r.names[0], 'start');
  assert.equal(r.names[r.names.length - 1], 'done');
  assert.ok(r.at('done') <= 1500 + 900, `done at ${r.at('done')}`);
  // ...but nothing sent off early is trusted while there is still sound.
  assert.ok(!r.names.includes('early') || r.names.includes('murmur'), r.names.join(' '));
});

test('a faint last word during the pause is flagged', () => {
  const r = run([[300, 0.002], [1200, speech(0.2)], [420, 0.002], [200, 0.014], [1000, 0.002]]);
  assert.deepEqual(r.names, ['start', 'early', 'murmur', 'done']);
});

test('speaking the moment the mic opens still registers', () => {
  const r = run([[1500, speech(0.1)], [1500, 0.002]]);
  assert.deepEqual(r.names, ['start', 'early', 'done']);
  assert.ok(r.at('start') <= 800, `start at ${r.at('start')}`);
});

// ---------- closing too early is the worse mistake ----------

test('the tap on the mic button does not start, or end, anything', () => {
  // A thump as the button is pressed, then the speaker takes a second to begin.
  const tap = (t) => 0.3 * Math.exp(-(t - 60) / 40);
  const r = run([[60, 0.002], [150, tap], [1000, 0.002], [1500, speech(0.1)], [1500, 0.002]]);
  assert.deepEqual(r.names, ['start', 'early', 'done']);
  assert.ok(r.at('start') >= 1210, `start at ${r.at('start')}`);
  assert.ok(r.at('done') >= 2710 + 650, `done at ${r.at('done')}`);
});

test('a knock or a click later on is forgotten, however loud', () => {
  const r = run([[600, 0.002], [120, 0.4], [1200, 0.002], [1500, speech(0.05)], [1500, 0.002]]);
  assert.deepEqual(r.names, ['start', 'early', 'done']);
  // The sentence that follows is far quieter than the knock and is still heard to its end.
  assert.ok(r.at('start') >= 1920, `start at ${r.at('start')}`);
  assert.ok(r.at('done') >= 3420 + 650, `done at ${r.at('done')}`);
});

test('a loud first word does not make the rest of the sentence count as silence', () => {
  const r = run([[300, 0.002], [300, speech(0.5)], [2500, speech(0.04)], [1500, 0.002]]);
  assert.deepEqual(r.names, ['start', 'early', 'done']);
  assert.ok(r.at('done') >= 3100 + 650, `done at ${r.at('done')}`);
});

test('a short "yes" or "no" is enough to be a sentence', () => {
  const r = run([[500, 0.002], [200, 0.08], [2000, 0.002]]);
  assert.deepEqual(r.names, ['start', 'early', 'done']);
  // ...but after so little sound the wait is longer, in case it was not the sentence yet.
  assert.ok(r.at('done') >= 700 + 1200 && r.at('done') <= 700 + 1400, `done at ${r.at('done')}`);
});

test('a breath or an "um" before the sentence does not close the mic', () => {
  const breath = (t) => 0.02 + 0.005 * Math.sin(t / 11);
  const r = run([[350, 0.002], [300, breath], [950, 0.002], [1500, speech(0.1)], [1500, 0.002]]);
  assert.equal(r.names.filter((n) => n === 'done').length, 1);
  assert.ok(r.at('done') >= 3100 + 650, `done at ${r.at('done')}`);
});

test('a pause to think does not end the sentence', () => {
  const r = run([[300, 0.002], [800, speech(0.1)], [600, 0.002], [900, speech(0.1)], [1500, 0.002]]);
  assert.equal(r.names.filter((n) => n === 'done').length, 1);
  assert.ok(r.at('done') >= 2600 + 650, `done at ${r.at('done')}`);
});

test('what was heard is reported for the app to judge', () => {
  const silent = run([[2000, 0.001]]).detector.state();
  assert.equal(silent.spoke, false);
  assert.ok(silent.loudest < 0.006);
  const spoken = run([[300, 0.002], [1000, speech(0.1)], [200, 0.002]]).detector.state();
  assert.equal(spoken.spoke, true);
  assert.ok(spoken.voicedMs > 500 && spoken.lastLoud > 1000);
});

test('a sentence that never ends is stopped at the limit', () => {
  const r = run([[13000, speech(0.15)]]);
  assert.deepEqual(r.names, ['start', 'max']);
  assert.equal(r.at('max'), 12000);
});

test('loudness is the root mean square of the samples', () => {
  assert.equal(loudness(new Float32Array(0)), 0);
  assert.ok(Math.abs(loudness(Float32Array.from([0.5, -0.5, 0.5, -0.5])) - 0.5) < 1e-6);
});
