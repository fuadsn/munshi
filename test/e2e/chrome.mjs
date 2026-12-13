import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

// server.js's CLI always uses a disk ledger. Start its exported app via
// Vercel's actual entry point (createApp({ stateless: true })) instead.
async function startServer() {
  const child = spawn(process.execPath, ['-e', `
    const server = require('node:http').createServer(require('./src/serverless'));
    server.listen(0, '127.0.0.1', () => process.send(server.address().port));
    process.on('disconnect', () => process.exit());
  `], { cwd: new URL('../../', import.meta.url), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(child, 'exit');
  const stop = async () => {
    if (child.connected) child.disconnect();
    await exited;
  };
  try {
    const [port] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(5000) }),
      exited.then(() => { throw new Error('Munshi server exited before listening'); }),
    ]);
    return { url: 'http://127.0.0.1:' + port, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function connectChrome() {
  const url = new URL('/json/version', process.env.MUNSHI_CDP || 'http://127.0.0.1:9333');
  const version = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json();
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  let id = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const response = JSON.parse(data);
    if (process.env.MUNSHI_DEBUG && response.method && /detached|crashed|frameNavigated/i.test(response.method))
      console.error(new Date(), response.method, response.params?.reason || response.params?.frame?.url);
    pending.get(response.id)?.(response);
  };
  socket.onclose = () => {
    for (const finish of pending.values()) finish({ error: { message: 'Chrome disconnected' } });
  };
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const key = ++id;
      const timer = setTimeout(() => finish({ error: { message: 'timeout' } }), 30000);
      function finish({ result, error }) {
        clearTimeout(timer);
        pending.delete(key);
        if (error) reject(new Error(`${method}: ${error.message}`));
        else resolve(result);
      }
      pending.set(key, finish);
      socket.send(JSON.stringify({ id: key, method, params, sessionId }));
    });
  }
  try {
    const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await send('Target.createTarget', { browserContextId, url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const page = (method, params) => send(method, params, sessionId);
    await page('Page.enable');
    await page('Inspector.enable');
    async function evaluate(expression) {
      const { result, exceptionDetails } = await page('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true,
      }).catch(error => { throw new Error(error.message + ' evaluating ' + expression.trim().slice(0, 50)); });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    }
    async function waitFor(condition, timeout = 45000) {
      const deadline = Date.now() + timeout;
      do {
        try {
          if (await evaluate('Boolean(' + condition + ')')) return;
        } catch (error) {
          // During a reload Chrome may destroy the old JS world mid-poll.
          if (!/execution context|Cannot find context|Inspected target navigated/i.test(error.message)) throw error;
        }
        await sleep(50);
      } while (Date.now() < deadline);
      throw new Error(`Timed out awaiting ${condition} at ${await evaluate('location.href')}`);
    }
    return {
      version: version.Browser, evaluate, waitFor,
      inject: source => page('Page.addScriptToEvaluateOnNewDocument', { source }),
      async load(url) {
        await evaluate('window.leaving = true');
        const { errorText } = url ? await page('Page.navigate', { url }) : await page('Page.reload');
        if (errorText) throw new Error(errorText);
        await waitFor(`!window.leaving && document.readyState === 'complete' &&
          document.querySelector('#storageNote:not([hidden])') && document.querySelector('#customers li')`);
        await evaluate("if (document.querySelector('#speakToggle').checked) document.querySelector('#speakToggle').click()");
      },
      offline: () => page('Network.emulateNetworkConditions', {
        offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
      }),
      async close() {
        try { await send('Target.closeTarget', { targetId }); }
        finally { socket.close(); } // dispose only our isolated context
      },
    };
  } catch (error) {
    socket.close();
    throw error;
  }
}

export async function run(test) {
  const server = await startServer();
  try {
    const chrome = await connectChrome();
    try { await test(chrome, server); }
    finally { await chrome.close(); }
  } finally {
    await server.stop();
  }
}
