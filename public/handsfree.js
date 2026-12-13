/* Hands-free: "Munshi, Ramesh ko do sau udhaar", with both hands full.
 * The offline ear (ear-vosk.js) waits on this device. No audio leaves it
 * while waiting. The wake word alone opens the normal mic. Words after it
 * in the same breath go to the engine for confirmation.
 *
 * window.MunshiHandsFree = { start(handlers), pause(), resume(), stop(), on }
 *   handlers: onWake(info), onSentence(text, { level, confidence }), onPartial(text),
 *             onChange(on, error, status), canListen(), entryIn(text) -> entry or null
 */
(() => {
  'use strict';

  // The wake word as the Vosk Hindi model writes it (मुंशी or मुँशी; मुन्शी/मुंसी just in
  // case), an optional "जी", and the romanised forms. The sentence starts there:
  // in a crowd Vosk can run a neighbour's last words into the front of it.
  // ponytail: a plain text match, no keyword spotter; misheard wake words are missed, not guessed.
  const W = '(?:मुंशी|मुँशी|मुन्शी|मुंसी|मुनशी|munshi)';
  const WAKE = new RegExp(`(?:^|\\s)${W}(?:\\s?(?:${W}|जी|ji))*(?=\\s|$|[,।.!?])[\\s,।.!?]*`, 'i');
  // Give Vosk alternatives for similar shop talk. Only WAKE can trigger the mic.
  // Repeats weight the grammar: मुन्शी recovers wakes in a crowd, and मोहन
  // keeps similar sounds from becoming a wake in the first partial.
  const WAKE_WORDS = [
    'मुंशी', 'मुन्शी', 'मुन्शी', 'मुन्शी', 'जी',
    'मोहन', 'मोहन', 'मोहन', 'मोहन', 'मौसी', 'मुंसिफ', 'मन', 'से', 'मुश्किल', 'उधार',
  ];

  let on = false;
  let handlers = {};
  const ear = () => window.MunshiOfflineEar;
  const tell = (name, ...args) => { try { if (handlers[name]) handlers[name](...args); } catch (err) { console.warn('[munshi] hands-free', err); } };

  /** What was said after the wake word, or null if it was never said. */
  function afterWake(text) {
    const m = WAKE.exec(text || '');
    return m ? text.slice(m.index + m[0].length).trim() : null;
  }

  // In a crowd Vosk hears no silence and runs the neighbours' talk on after the
  // owner's sentence. So the sentence also ends by meaning: once the words after
  // the wake word hold a whole entry (handlers.entryIn) that stays put this
  // long, that entry is taken and the rest of the utterance is cut off.
  const COMMIT_AFTER_MS = 250;
  // "Munshi" heard: open the accurate ear almost at once (just long enough to see if more words came with it).
  const WAKE_ALONE_MS = 150;
  // "on" is the owner's choice. A session only lives while Vosk owns the mic.
  // stop() on the offline ear flushes a final, possibly after the next start.
  let session = null;
  // A phone can refuse the mic for a moment right after another ear let it go:
  // try again a few times before turning hands-free off. A "no" from the owner is final.
  let retries = 0;
  const RETRY_MS = 700;

  function pause() {
    const s = session;
    if (!s) return;
    session = null;
    clearTimeout(s.timer);
    if (s.started) ear().stop();
    if (on) tell('onChange', true, null, 'paused');
  }

  function stop(err) {
    const preparing = session && !session.started;
    on = false;
    pause();
    tell('onChange', false, err, err && preparing ? 'failed' : 'off');
  }

  async function resume() {
    if (!on || session || document.hidden) return;
    const s = session = { started: false, timer: null, woke: false, alone: false };
    const fail = (err) => {
      if (session !== s) return;
      const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      if (denied || retries >= 3) { retries = 0; stop(err); return; }
      retries += 1;
      pause();
      setTimeout(() => { if (handlers.canListen ? handlers.canListen() : true) resume(); }, RETRY_MS);
    };

    // Partials and the final are revisions of one utterance. A final "Munshi"
    // keeps the original deadline. More words or a retraction cancel it.
    function hear(text, info, final) {
      if (session !== s || document.hidden) return;
      const rest = afterWake(text);
      if (rest === '' && s.alone) return;
      clearTimeout(s.timer);
      s.alone = rest === '';
      if (rest === null) { s.woke = false; return; }
      if (!s.woke) { s.woke = true; ear().markStart(); }
      if (s.alone) {
        s.timer = setTimeout(() => {
          s.alone = s.woke = false;
          if (session === s && !document.hidden) tell('onWake', info);
        }, WAKE_ALONE_MS);
      } else if (final) {
        s.woke = false;
        tell('onSentence', rest, info);
      } else {
        tell('onPartial', rest);
        const entry = handlers.entryIn?.(rest);
        if (entry) s.timer = setTimeout(() => {
          if (session !== s || document.hidden) return;
          s.woke = false;
          ear().cut();
          tell('onSentence', entry, info);
        }, COMMIT_AFTER_MS);
      }
    }

    tell('onChange', true, null, ear().status() === 'ready' ? 'starting' : 'loading');
    try {
      await ear().prepare();
      if (session !== s || document.hidden) return;
      s.started = true;
      await ear().start({
        continuous: true,
        raw: true, // no filters while waiting for "Munshi": they can swallow a quick wake word
        only: WAKE_WORDS,
        onPartial: (text, info) => hear(text, info, false),
        onFinal: (text, info) => hear(text, info, true),
        onError: fail,
      });
      if (session === s) { retries = 0; tell('onChange', true, null, 'listening'); }
    } catch (err) { fail(err); }
  }

  function start(h) {
    if (h) handlers = h;
    if (!ear()) return;
    on = true;
    if (document.hidden || (handlers.canListen && !handlers.canListen())) tell('onChange', true, null, 'paused');
    else resume();
  }

  window.MunshiHandsFree = { start, pause, resume, stop, afterWake, get on() { return on; } };
})();
