// Munshi's Sarvam streaming relay (Cloudflare Worker).
// The browser can't send Sarvam's key on a WebSocket without exposing it, and
// Vercel functions can't hold WebSockets, so this pipes the socket through and
// adds the key here. Secret: SARVAM_API_KEY. It only accepts Munshi's origins.
// ponytail: Origin check only (non-browser clients can fake it); add a signed
// short-lived token from the Vercel API if the relay is ever abused.

const UPSTREAM = 'https://api.sarvam.ai/speech-to-text-realtime/ws';
const MAX_SESSION_MS = 90_000;
const MAX_MESSAGE = 256 * 1024;

const allowed = (origin) =>
  origin === 'https://munshi-ecru.vercel.app' ||
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (!allowed(origin)) return new Response('forbidden', { status: 403 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected a websocket', { status: 426 });
    if (!env.SARVAM_API_KEY) return new Response('relay has no key', { status: 503 });

    // Sarvam's own query parameters (language_code, model, stream_type, keyterms...) pass through.
    const query = new URL(request.url).search.slice(0, 4000);
    const up = await fetch(UPSTREAM + query, {
      headers: { Upgrade: 'websocket', 'Api-Subscription-Key': env.SARVAM_API_KEY },
    });
    const sarvam = up.webSocket;
    if (!sarvam) return new Response(`sarvam refused: ${up.status} ${await up.text().catch(() => '')}`.slice(0, 300), { status: 502 });

    const [client, relay] = Object.values(new WebSocketPair());
    sarvam.accept();
    relay.accept();
    const close = (code = 1000, reason = '') => {
      try { relay.close(code, reason); } catch (_) { /* closed */ }
      try { sarvam.close(code, reason); } catch (_) { /* closed */ }
    };
    const timer = setTimeout(() => close(1000, 'session limit'), MAX_SESSION_MS);
    relay.addEventListener('message', (e) => {
      const size = typeof e.data === 'string' ? e.data.length : e.data.byteLength;
      if (size > MAX_MESSAGE) return close(1009, 'too big');
      try { sarvam.send(e.data); } catch (_) { close(1011, 'upstream gone'); }
    });
    sarvam.addEventListener('message', (e) => { try { relay.send(e.data); } catch (_) { close(); } });
    relay.addEventListener('close', (e) => { clearTimeout(timer); close(e.code === 1005 ? 1000 : e.code, e.reason); });
    sarvam.addEventListener('close', (e) => { clearTimeout(timer); close(e.code === 1005 ? 1000 : e.code, e.reason); });
    relay.addEventListener('error', () => close(1011, 'client error'));
    sarvam.addEventListener('error', () => close(1011, 'upstream error'));

    return new Response(null, { status: 101, webSocket: client });
  },
};
