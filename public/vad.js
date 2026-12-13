/* Munshi end-of-speech detector.
 *
 * Fed a loudness reading every few milliseconds, it says when someone started
 * talking, when they paused, and when they are done.
 *
 * Two mistakes are possible and they are not equally bad. Keeping the
 * microphone open a little too long only costs time. Closing it too early
 * sends half a sentence, or no sentence at all, and the answer is then wrong.
 * So every rule here leans towards listening longer:
 *   - a sound only becomes "a sentence" once there has been enough of it, so
 *     the tap on the mic button, a click or a knock never starts or ends one;
 *   - the bar for "this is speech" follows the room (the quietest recent
 *     moment) and the speaker's usual loudness, but a normally loud voice
 *     always clears it, whatever came before;
 *   - the sentence ends only after a real pause, and after a longer one if
 *     hardly anything has been said yet (it may have been a breath).
 *
 * No browser APIs in here, so the same file runs under `node --test`.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MunshiVAD = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULTS = {
    minLevel: 0.008,      // nothing quieter than this starts a sentence
    minQuietLevel: 0.003, // ...but once a quiet speaker has started, follow them down to here
    floorRatio: 2.5,      // speech must be this many times louder than the room
    voiceRatio: 0.15,     // ...and at least this fraction of the speaker's usual loudness
    voiceCap: 0.015,      // ...but anything this loud is always speech, whatever came before
    roomCap: 0.5,         // room noise can raise the bar to this fraction of the speaker's voice, no further
    maxFloor: 0.04,       // never assume the room is louder than this
    floorWindowMs: 1500,  // how far back to look for the room's quietest moment
    settleMs: 250,        // just after the mic opens: the tap on the button is not speech
    startMs: 90,          // a sound must last this long to count at all
    minSpeechMs: 150,     // ...and there must be this much of it before it is a sentence
    falseStartMs: 500,    // a shorter sound followed by this much quiet is forgotten
    earlyMs: 350,         // pause after which the sentence is probably over
    earlyQuietMs: 250,    // ...as long as there has been no sound at all for this long
    doneMs: 800,          // pause after which it is over
    shortSpeechMs: 400,   // after less sound than this (a "yes", but also a cough or a breath)...
    shortDoneMs: 1300,    // ...wait this long instead, in case the real sentence is still to come
    murmurMs: 60,         // how long a faint sound must last to matter
    noSpeechMs: 5000,     // give up when nobody speaks
    maxMs: 12000,         // longest sentence
    voiceMs: 400,         // how quickly the idea of the speaker's loudness follows them
  };

  /**
   * @param {Partial<typeof DEFAULTS>} [options]
   *
   * push(level, now) returns the events that reading caused, in order:
   *   'start'    someone is speaking
   *   'early'    a short pause with no sound in it: a good moment to start
   *              working on what was said so far
   *   'murmur'   a faint sound after that: what was captured at 'early' may
   *              be missing a soft last word
   *   'resume'   they carried on talking after an 'early'
   *   'done'     a long pause: the sentence is finished
   *   'nospeech' nobody said anything
   *   'max'      the sentence ran too long
   * After 'done', 'nospeech' or 'max' the detector is finished and returns [].
   */
  function createEndpointer(options) {
    const o = { ...DEFAULTS, ...(options || {}) };
    const recent = [];        // readings inside the floor window: { t, level }
    let startedAt = null;
    let previous = null;
    let floor = 0;            // the room: quietest recent reading
    let voice = 0;            // the speaker: their usual loudness while talking
    let loudSince = null;     // when the current unbroken run of loud readings began
    let runCounted = false;   // whether that run has lasted long enough to count
    let voicedMs = 0;         // how much speech there has been in this sentence
    let lastLoud = null;      // last moment of speech
    let softSince = null;     // when the current run of faint sound began
    let lastSound = null;     // last moment of any sound, speech or faint
    let earlyAt = null;
    let spoke = false;
    let early = false;
    let murmured = false;
    let finished = false;
    let total = 0;
    let count = 0;
    let loudest = 0;

    // The bar a reading must clear to count as speech.
    const threshold = () => {
      const room = floor * o.floorRatio;
      if (!voice) return Math.max(o.minLevel, room);
      // Once someone is talking the bar follows them: well below their usual
      // loudness, and never so high that an ordinary voice would miss it.
      const own = Math.min(voice * o.voiceRatio, o.voiceCap);
      return Math.max(o.minQuietLevel, own, Math.min(room, voice * o.roomCap));
    };
    // The bar for "there is some sound": lower, and it ignores the speaker.
    const soundLevel = () => Math.max(o.minQuietLevel * 1.3, floor * 2);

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
      measureRoom(level, now);

      const events = [];
      const age = now - startedAt;
      if (age < o.settleMs) return events;
      total += level; count += 1;
      if (level > loudest) loudest = level;

      if (level > threshold()) {
        if (loudSince === null) loudSince = now;
        if (now - loudSince >= o.startMs) {
          // Long enough to be a voice and not a click.
          voicedMs += runCounted ? dt : now - loudSince;
          runCounted = true;
          voice = voice ? voice + (level - voice) * (1 - Math.exp(-dt / o.voiceMs)) : level;
          lastLoud = now;
          lastSound = now;
          if (!spoke && voicedMs >= o.minSpeechMs) { spoke = true; events.push('start'); }
          else if (spoke && early) { early = false; murmured = false; events.push('resume'); }
        }
      } else {
        loudSince = null;
        runCounted = false;
      }

      // Any sound at all, however faint, as long as it lasts a moment.
      if (level > soundLevel()) {
        if (softSince === null) softSince = now;
        if (now - softSince >= o.murmurMs) lastSound = now;
      } else {
        softSince = null;
      }

      if (!spoke) {
        // A short noise that was not followed by more is forgotten, so it
        // neither starts a sentence nor colours what "loud" means.
        if (voicedMs > 0 && loudSince === null && now - lastLoud >= o.falseStartMs) { voicedMs = 0; voice = 0; lastLoud = null; }
        if (age >= o.noSpeechMs && loudSince === null) { finished = true; events.push('nospeech'); return events; }
      } else if (loudSince === null) {
        // (These checks wait while a possible new word is being confirmed.)
        const quietFor = now - lastLoud;
        if (!early && quietFor >= o.earlyMs && now - lastSound >= o.earlyQuietMs) {
          early = true; earlyAt = now; events.push('early');
        } else if (early && !murmured && lastSound > earlyAt) {
          murmured = true; events.push('murmur');
        }
        if (quietFor >= (voicedMs < o.shortSpeechMs ? o.shortDoneMs : o.doneMs)) { finished = true; events.push('done'); return events; }
      }
      if (age >= o.maxMs) { finished = true; events.push('max'); }
      return events;
    }

    return {
      push,
      /** What has been heard so far. */
      state: () => ({
        spoke, early, finished, floor, voice, voicedMs, lastLoud, loudest,
        threshold: threshold(), average: count ? total / count : 0,
      }),
    };
  }

  /** Root-mean-square loudness of a block of samples in the range -1..1. */
  function loudness(samples) {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    return samples.length ? Math.sqrt(sum / samples.length) : 0;
  }

  /**
   * How loud a sentence was spoken: the median of its loud readings (those
   * above 30% of its peak), so pauses and silence before a short "haan" do not
   * drag it down. 0 when empty.
   */
  function speechLevel(levels) {
    if (!levels || !levels.length) return 0;
    let peak = 0;
    for (let i = 0; i < levels.length; i++) if (levels[i] > peak) peak = levels[i];
    const loud = Array.from(levels).filter((l) => l >= peak * 0.3).sort((a, b) => a - b);
    return loud[Math.floor(loud.length / 2)] || 0;
  }

  return { createEndpointer, loudness, speechLevel, DEFAULTS };
});
