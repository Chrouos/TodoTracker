// 以獨立的 Chrome 載入真實擴充，用 DevTools pipe 操作。e2e、截圖與影片共用。
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// now：把頁面的時鐘定在這個時間往後走，截圖才不會隨拍攝日期改變
const clock = (now) => `(() => {
  const Real = Date, shift = ${+new Date(now)} - Real.now();
  globalThis.Date = class extends Real {
    constructor(...args) { if (args.length) super(...args); else super(Real.now() + shift); }
    static now() { return Real.now() + shift; }
  };
})()`;

export async function launch({ serve = (_, response) => response.end(), locale = 'zh-TW', extension = true, path = join(root, 'extension'), now = null } = {}) {
  const chromePath = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean).find(existsSync);
  if (!chromePath) throw new Error('Chrome not found. Set CHROME_BIN to its executable path.');
  const server = createServer(serve).listen(0, '127.0.0.1');
  await new Promise((ready) => server.on('listening', ready));
  const profile = mkdtempSync(join(tmpdir(), 'todotracker-demo-'));
  const chrome = spawn(chromePath, [
    '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars', `--lang=${locale}`, `--host-resolver-rules=MAP stage.example 127.0.0.1:${server.address().port}`,
    `--user-data-dir=${profile}`, '--window-size=1280,900', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

  const waiting = new Map(), errors = [];
  let chunks = [], sequence = 0;
  chrome.stdio[4].on('data', (data) => {
    for (let end; (end = data.indexOf(0)) >= 0; data = data.subarray(end + 1)) {
      const message = JSON.parse(Buffer.concat([...chunks, data.subarray(0, end)]).toString());
      chunks = [];
      if (message.id) { waiting.get(message.id)?.(message); waiting.delete(message.id); }
      else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    }
    if (data.length) chunks.push(data);
  });
  const send = (method, params = {}, sessionId) => new Promise((done, fail) => {
    const id = ++sequence;
    const late = setTimeout(() => { waiting.delete(id); fail(new Error(`${method}: no answer in 60 seconds`)); }, 60000);
    waiting.set(id, (message) => { clearTimeout(late); message.error ? fail(new Error(`${method}: ${message.error.message}`)) : done(message.result); });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
  const attach = async (targetId) => (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  const evaluate = async (session, expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  // 等到頁面與模組都執行完，機器忙的時候不會太早開始操作
  const loaded = async (session) => {
    for (let tries = 0; tries < 300; tries++, await wait(100)) {
      if (await evaluate(session, `location.href !== 'about:blank' && document.readyState === 'complete'`).catch(() => false)) return;
    }
    throw new Error('頁面 30 秒內沒有載入完');
  };
  const openTab = async (url, { width = 1280, height = 800, scale = 1, settle = 400 } = {}) => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const session = await attach(targetId);
    await send('Runtime.enable', {}, session);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }, session);
    await send('Emulation.setFocusEmulationEnabled', { enabled: true }, session);
    await send('Page.enable', {}, session);
    if (now) await send('Page.addScriptToEvaluateOnNewDocument', { source: clock(now) }, session);
    await send('Page.navigate', { url }, session);
    await loaded(session);
    await wait(settle);
    return { targetId, session };
  };
  const closeTab = ({ targetId }) => send('Target.closeTarget', { targetId });
  const capture = async (session, options = { format: 'png' }) => Buffer.from((await send('Page.captureScreenshot', options, session)).data, 'base64');
  const close = () => new Promise((done) => {
    // Chrome's helper processes keep writing to the profile for a moment after it exits.
    chrome.once('exit', () => setTimeout(() => {
      try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
      catch { console.error(`暫存的 Chrome 設定檔沒刪掉：${profile}`); }
      done();
    }, 1000));
    chrome.kill();
    server.close();
  });
  const browser = { send, evaluate, loaded, openTab, closeTab, capture, close, errors };
  if (!extension) return browser;

  try {
    const { id } = await send('Extensions.loadUnpacked', { path });
    await wait(1200);
    const { targetInfos } = await send('Target.getTargets');
    const worker = await attach(targetInfos.find((target) => target.type === 'service_worker' && target.url.includes(id)).targetId);
    // The worker target can appear a moment before its extension APIs do.
    for (let tries = 0; !await evaluate(worker, `Boolean(globalThis.chrome?.storage?.local)`).catch(() => false); tries++) {
      if (tries > 40) throw new Error('The extension did not start.');
      await wait(250);
    }
    return Object.assign(browser, {
      id, worker,
      store: (data) => evaluate(worker, `chrome.storage.local.set(${JSON.stringify(data)})`),
      read: (key) => evaluate(worker, `chrome.storage.local.get(${JSON.stringify(key)}).then((r) => r[${JSON.stringify(key)}])`),
      extensionPage: (file) => `chrome-extension://${id}/${file}`,
    });
  } catch (error) { await close(); throw error; }
}
