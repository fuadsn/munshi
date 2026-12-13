/* Hands-free: "Munshi, Ramesh ko do sau udhaar", with both hands full.
 * The offline ear (ear-vosk.js) listens all the time, on this device: no audio
 * is sent anywhere. Only a sentence that begins with the wake word is passed on,
 * without the wake word; everything else said nearby is ignored. That is the
 * crowd filter: talk at the counter without "Munshi" is never written.
 *
 * window.MunshiHandsFree = { start(handlers), stop(), on }
 *   handlers: onSentence(text, { level, confidence }), onPartial(text),
 *             onChange(on, error), entryIn(text) -> the whole entry in text, or null
 */
(() => {
  'use strict';

  // The wake word as the Vosk Hindi model writes it (मुंशी; मुन्शी/मुंसी just in
  // case), an optional "जी", and the romanised forms. The sentence starts there:
  // in a crowd Vosk can run a neighbour's last words into the front of it.
  // ponytail: a plain text match, no keyword spotter; misheard wake words are missed, not guessed.
  // Smoke check (macOS Lekha voice, crowd behind): 3 of 4 came out मुंशी / मुंशी जी, one मंशा.
  const WAKE = /(?:^|\s)(?:मुंशी|मुन्शी|मुंसी|मुनशी|मंशा|munshi)(?:\s?(?:जी|ji))?(?=\s|$|[,।])[\s,।]*/i;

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
  let timer = null;
  let woke = false;
  let taken = null;

  function start(h) {
    if (h) handlers = h;
    if (on || !ear()) return;
    on = true;
    woke = false;
    tell('onChange', true);
    ear().start({
      continuous: true,
      onPartial: (text, { level } = {}) => {
        const rest = afterWake(text);
        if (rest === null || !on) return;
        if (!woke) { woke = true; ear().markStart(); }
        if (rest) tell('onPartial', rest);
        const entry = handlers.entryIn ? handlers.entryIn(rest) : null;
        clearTimeout(timer);
        if (entry && entry !== taken) {
          timer = setTimeout(() => {
            if (!on) return;
            woke = false;
            taken = entry; // one utterance, one write, even if a stale partial repeats it
            setTimeout(() => { if (taken === entry) taken = null; }, 1500);
            ear().cut();
            tell('onSentence', entry, { level, confidence: null });
          }, COMMIT_AFTER_MS);
        }
      },
      onFinal: (text, info) => {
        clearTimeout(timer);
        woke = false;
        // After stop() (page hidden, mic tapped) a half sentence is never written.
        if (!on) return;
        const rest = afterWake(text);
        if (rest) tell('onSentence', rest, info || {});
        else console.debug('[munshi] hands-free: no wake word, ignored:', text);
      },
      onError: (err) => { on = false; tell('onChange', false, err); },
    });
  }

  function stop() {
    if (!on) return;
    on = false;
    clearTimeout(timer);
    ear().stop();
    tell('onChange', false);
  }

  // Never listen from a phone in a pocket or a tab in the background.
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  addEventListener('pagehide', stop);

  window.MunshiHandsFree = { start, stop, afterWake, get on() { return on; } };
})();
