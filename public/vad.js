/* Munshi end-of-speech detector.
 *
 * Fed a loudness reading every few milliseconds, it says when someone started
 * talking, when they paused, and when they are done.
 *
 * A fixed loudness threshold is slow in a real shop: a fan, traffic or a
 * breath keeps crossing it and the microphone stays open. So the bar here
 * follows the room and the speaker:
 *   - the room's noise is the quietest moment of the last second and a half,
 *     and speech has to be clearly louder than that;
 *   - once someone has spoken, anything far quieter than their own voice is
 *     treated as silence;
 *   - a sound has to last a moment to count, so clicks and taps are ignored.
 *
 * No browser APIs in here, so the same file runs under `node --test`.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MunshiVAD = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULTS = {
    minLevel: 0.008,     // nothing quieter than this starts a sentence
    minQuietLevel: 0.003,// ...but once a quiet speaker has started, follow them down to here
    floorRatio: 2.5,     // speech must be this many times louder than the room
    peakRatio: 0.12,     // ...and at least this fraction of the speaker's own loudness
    maxFloor: 0.04,      // never assume the room is louder than this
    roomCap: 0.4,        // room noise can raise the bar to this fraction of the speaker's voice, no further
    floorWindowMs: 1500, // how far back to look for the room's quietest moment
    settleMs: 100,       // first moments after the mic opens: only measure the room
    startMs: 90,         // a sound must last this long to count as speech
    earlyMs: 300,        // pause after which the sentence is probably over
    doneMs: 700,         // pause after which it is over
    murmurRatio: 0.04,   // quieter speech than this fraction of their voice is ignored entirely
    murmurMs: 60,
    noSpeechMs: 5000,    // give up when nobody speaks
    maxMs: 12000,        // longest sentence
    peakDecayMs: 1500,
  };

  /**
   * @param {Partial<typeof DEFAULTS>} [options]
   *
   * push(level, now) returns the events that reading caused, in order:
   *   'start'    first speech heard
   *   'early'    a short pause: a good moment to start working on what was said
   *   'murmur'   a faint sound during that pause: what was captured at 'early'
   *              may be missing a soft last word
   *   'resume'   they carried on talking after an 'early'
   *   'done'     a long pause: the sentence is finished
   *   'nospeech' nobody said anything
   *   'max'      the sentence ran too long
   * After 'done', 'nospeech' or 'max' the detector is finished and returns [].
   */
  function createEndpointer(options) {
    const o = { ...DEFAULTS, ...(options || {}) };
    const recent = [];       // readings inside the floor window: { t, level }
    let startedAt = null;
    let previous = null;
    let floor = 0;
    let peak = 0;
    let loudSince = null;    // when the current unbroken run of loud readings began
    let softSince = null;    // same, for faint sound during a pause
    let lastLoud = null;
    let spoke = false;
    let early = false;
    let murmured = false;
    let finished = false;
    let total = 0;
    let count = 0;

    // The bar a reading must clear to count as speech. Once we know how loud
    // the speaker is, room noise may raise the bar only part of the way to
    // their voice: a wrong guess about the room must never cut a sentence.
    const threshold = () => {
      const room = floor * o.floorRatio;
      if (!spoke) return Math.max(o.minLevel, room);
      return Math.max(o.minQuietLevel, peak * o.peakRatio, Math.min(room, peak * o.roomCap));
    };
    const murmurLevel = () => Math.max(o.minQuietLevel, floor * 2, peak * o.murmurRatio);

    function measureRoom(level, now) {
      // The room is as loud as the quietest recent moment: speech always has
      // gaps between sounds, steady noise does not get any quieter than itself.
      recent.push({ t: now, level });
      while (recent.length && recent[0].t < now - o.floorWindowMs) recent.shift();
      let lowest = Infinity;
      for (let i = 0; i < recent.length; i++) if (recent[i].level < lowest) lowest = recent[i].level;
      floor = Math.min(lowest, o.maxFloor);
    }

    function push(level, now) {
      if (finished || !(level >= 0)) return [];
      if (startedAt === null) startedAt = now;
      const dt = previous === null ? 0 : Math.max(0, Math.min(250, now - previous));
      previous = now;
      total += level; count += 1;
      measureRoom(level, now);

      const events = [];
      const age = now - startedAt;
      if (age < o.settleMs) return events;

      if (level > threshold()) {
        if (loudSince === null) loudSince = now;
        if (now - loudSince >= o.startMs) {
          if (!spoke) { spoke = true; events.push('start'); }
          else if (early) { early = false; murmured = false; events.push('resume'); }
          lastLoud = now;
          // Follow the speaker's loudness: straight up, slowly down.
          peak = level > peak ? level : peak + (level - peak) * (1 - Math.exp(-dt / o.peakDecayMs));
        }
      } else {
        loudSince = null;
      }

      if (spoke) {
        // Checks wait while a possible new word is being confirmed.
        if (loudSince === null) {
          const quietFor = now - lastLoud;
          if (!early && quietFor >= o.earlyMs) { early = true; softSince = null; events.push('early'); }
          else if (early && !murmured) {
            if (level > murmurLevel()) {
              if (softSince === null) softSince = now;
              if (now - softSince >= o.murmurMs) { murmured = true; events.push('murmur'); }
            } else {
              softSince = null;
            }
          }
          if (quietFor >= o.doneMs) { finished = true; events.push('done'); return events; }
        }
      } else if (age >= o.noSpeechMs) {
        finished = true; events.push('nospeech'); return events;
      }
      if (age >= o.maxMs) { finished = true; events.push('max'); }
      return events;
    }

    return {
      push,
      /** Readings so far, for deciding what to do when no clear speech was found. */
      state: () => ({ spoke, early, finished, floor, peak, threshold: threshold(), average: count ? total / count : 0 }),
    };
  }

  /** Root-mean-square loudness of a block of samples in the range -1..1. */
  function loudness(samples) {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    return samples.length ? Math.sqrt(sum / samples.length) : 0;
  }

  return { createEndpointer, loudness, DEFAULTS };
});
