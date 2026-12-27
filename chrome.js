// Drives an installed Chrome, Chromium or Edge over the DevTools protocol, so nothing has to be downloaded.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PLACES = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
    .flatMap((d) => [path.join(d, 'Google/Chrome/Application/chrome.exe'), path.join(d, 'Microsoft/Edge/Application/msedge.exe')]),
];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(locale) {
  const exe = PLACES.find((p) => p && fs.existsSync(p));
  if (!exe) throw new Error('No Chrome, Chromium or Edge found. Set CHROME_PATH to the program.');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-screenshots-'));
  const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--lang=${locale}`, `--accept-lang=${locale}`,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-color-profile=srgb', '--font-render-hinting=none', '--disable-lcd-text'];
  if (process.getuid?.() === 0) args.push('--no-sandbox'); // Chrome refuses to start as root otherwise
  const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, LANGUAGE: locale.replace('-', '_') } });
  let log = '', gone = null;
  child.stderr.on('data', (d) => { log = (log + d).slice(-4000); });
  child.on('error', (e) => { gone = e.message; });
  child.on('exit', (code) => { gone ??= `exit code ${code}`; });

  const close = async () => {
    child.kill();
    for (let i = 0; i < 50 && gone === null; i++) await wait(100);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the system clears its own temp folder */ }
  };
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    let address;
    for (let i = 0; i < 300 && !address; i++) {
      if (gone !== null) throw new Error(`Chrome did not start (${gone}).\n${log}`);
      const [port, target] = fs.existsSync(portFile) ? fs.readFileSync(portFile, 'utf8').split('\n') : [];
      if (target) address = `ws://127.0.0.1:${port}${target}`; else await wait(100);
    }
    if (!address) throw new Error(`Chrome did not start within 30 seconds.\n${log}`);
    return { ...(await connect(address)), close };
  } catch (e) { await close(); throw e; }
}

async function connect(address) {
  const ws = new WebSocket(address);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('Could not connect to Chrome.')); });
  const open = new Map(), listeners = new Set();
  let id = 0;
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (!m.id) return listeners.forEach((f) => f(m));
    const call = open.get(m.id);
    open.delete(m.id);
    if (m.error) call.no(new Error(`${call.method}: ${m.error.message}`)); else call.ok(m.result);
  };
  ws.onclose = () => { open.forEach((c) => c.no(new Error('Chrome closed unexpectedly.'))); open.clear(); };
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
    if (ws.readyState !== 1) return no(new Error('Chrome closed unexpectedly.'));
    open.set(++id, { ok, no, method });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

  // A new page with its own empty storage.
  async function page() {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const own = new Set();
    const hear = (f) => { const g = (m) => { if (m.sessionId === sessionId) f(m.method, m.params); }; listeners.add(g); own.add(g); };
    const call = (method, params) => send(method, params, sessionId);
    const run = async (expression) => {
      const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const close = async () => { own.forEach((g) => listeners.delete(g)); await send('Target.disposeBrowserContext', { browserContextId }); };
    return { call, run, hear, close };
  }
  return { page };
}

module.exports = { launch, wait };
