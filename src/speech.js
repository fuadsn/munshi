'use strict';

/**
 * Optional server-side speech recognition through Sarvam.
 *
 * The browser's own speech engine only exists in Chrome and Edge. When a
 * SARVAM_API_KEY is set, the page records the sentence and this module sends
 * it to Sarvam, so the mic works in any browser (Brave, Firefox, Safari).
 *
 * Without a key nothing here runs and the app uses browser speech as before:
 * the app must start and work with no keys at all.
 *
 * API: POST https://api.sarvam.ai/speech-to-text  (multipart form, max 30 s of audio)
 */

const DEFAULT_URL = 'https://api.sarvam.ai/speech-to-text';
const LANGUAGE_CODES = { hi: 'hi-IN', en: 'en-IN' };
const MAX_AUDIO_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 20000;
const MAX_KEYTERMS = 40;
const MAX_KEYTERM_LENGTH = 64;

// Sarvam output styles. "transcribe" writes everything in the language's own
// script with numbers as digits; "codemix" keeps English words in English.
const MODES = new Set(['transcribe', 'codemix', 'verbatim', 'translit']);
const DEFAULT_MODE = { hi: 'transcribe', en: 'transcribe' };

const settings = () => ({
  key: (process.env.SARVAM_API_KEY || '').trim(),
  url: process.env.SARVAM_API_URL || DEFAULT_URL,
  model: process.env.SARVAM_STT_MODEL || 'saaras:v4',
  mode: MODES.has(process.env.SARVAM_STT_MODE) ? process.env.SARVAM_STT_MODE : null,
});

const isConfigured = () => Boolean(settings().key);

class SpeechError extends Error {
  constructor(reason, message, status) {
    super(message);
    this.reason = reason;   // 'key_not_set' | 'invalid_key' | 'no_credit' | 'rate_limited' | 'bad_audio' | 'unavailable'
    this.upstreamStatus = status || null;
  }
}

const REASON_BY_STATUS = { 400: 'bad_audio', 402: 'no_credit', 403: 'invalid_key', 429: 'rate_limited' };

function extensionFor(mime) {
  if (/mp4|m4a|aac/.test(mime)) return 'm4a';
  if (/ogg/.test(mime)) return 'ogg';
  if (/wav/.test(mime)) return 'wav';
  return 'webm';
}

/**
 * @param {{audio: Buffer, mime?: string, lang?: string, keyterms?: string[], mode?: string}} input
 *   keyterms: customer names already in the ledger, so they are heard correctly.
 *   mode: optional output style for this one request (see MODES).
 * @returns {Promise<{transcript: string, language: string|null}>}
 */
async function transcribe({ audio, mime = 'audio/webm', lang = 'hi', keyterms = [], mode: requested }) {
  const { key, url, model, mode: configured } = settings();
  const mode = MODES.has(requested) ? requested : (configured || DEFAULT_MODE[lang] || 'transcribe');
  if (!key) throw new SpeechError('key_not_set', 'SARVAM_API_KEY is not set');
  if (!Buffer.isBuffer(audio) || audio.length === 0) throw new SpeechError('bad_audio', 'No audio was received');
  if (audio.length > MAX_AUDIO_BYTES) throw new SpeechError('bad_audio', 'The recording is too long');

  const type = String(mime).split(';')[0] || 'audio/webm';
  const form = new FormData();
  form.append('file', new Blob([audio], { type }), `speech.${extensionFor(type)}`);
  form.append('model', model);
  form.append('mode', mode);
  form.append('language_code', LANGUAGE_CODES[lang] || 'unknown');
  const terms = [...new Set(keyterms.filter((t) => typeof t === 'string' && t.trim()))]
    .map((t) => t.trim().slice(0, MAX_KEYTERM_LENGTH))
    .slice(0, MAX_KEYTERMS);
  if (terms.length && model === 'saaras:v4') form.append('keyterms', JSON.stringify(terms));

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'api-subscription-key': key },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new SpeechError('unavailable', `Could not reach the speech service: ${err.message}`);
  }

  let body = null;
  try { body = await response.json(); } catch (_) { /* not JSON */ }

  if (!response.ok) {
    const detail = (body && ((body.error && body.error.message) || body.detail)) || `HTTP ${response.status}`;
    throw new SpeechError(REASON_BY_STATUS[response.status] || 'unavailable', String(detail).slice(0, 200), response.status);
  }
  return {
    transcript: body && typeof body.transcript === 'string' ? body.transcript.trim() : '',
    language: (body && body.language_code) || null,
  };
}

module.exports = { transcribe, isConfigured, SpeechError, MAX_AUDIO_BYTES };
