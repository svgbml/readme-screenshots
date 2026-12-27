// Takes the screenshots listed in screenshots.json and puts them in the README.
// By hand: node shoot.js [folder]. On GitHub it runs as an action (action.yml) and also commits the result.
const { execSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch, wait } = require('./chrome.js');

const FOLDER = 'docs/screenshots';
const START = '<!-- screenshots:start -->', END = '<!-- screenshots:end -->';
const TYPES = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', woff2: 'font/woff2', wasm: 'application/wasm', webmanifest: 'application/manifest+json' };
const DEFAULTS = { width: 1200, height: 750, locale: 'nl-NL', timezone: 'Europe/Amsterdam', now: '2026-01-15T12:00:00+01:00' };
const STEPS = { click: 'text', type: 'text', wait: 'text or number', run: 'text' };

function readConfig(text) {
  let config;
  try { config = JSON.parse(text); } catch (e) { throw new Error(`screenshots.json is not valid JSON: ${e.message}`); }
  const { build, shots, ...shared } = config;
  if (!Array.isArray(shots) || !shots.length) throw new Error('screenshots.json needs a list "shots" with at least one screenshot.');
  const names = new Set();
  return { build, locale: shared.locale || DEFAULTS.locale, shots: shots.map((s) => {
    const shot = { steps: [], ...DEFAULTS, ...shared, ...s };
    const where = `Screenshot "${shot.name}"`;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(shot.name || '')) throw new Error(`${where}: "name" may only contain a-z, 0-9 and hyphens.`);
    if (names.has(shot.name)) throw new Error(`${where}: this name is used twice.`);
    names.add(shot.name);
    if (!shot.page) throw new Error(`${where}: "page" is missing.`);
    if (!shot.alt) throw new Error(`${where}: "alt" is missing (a short description of the picture).`);
    if (Number.isNaN(Date.parse(shot.now))) throw new Error(`${where}: "now" is not a date.`);
    for (const step of shot.steps) {
      const kind = Object.keys(step).find((k) => STEPS[k]);
      if (!kind) throw new Error(`${where}: unknown step ${JSON.stringify(step)}. Use ${Object.keys(STEPS).join(', ')}.`);
      if (kind === 'type' && typeof step.text !== 'string') throw new Error(`${where}: a "type" step also needs "text".`);
    }
    return shot;
  }) };
}

// Runs in the page before its own scripts: the clock starts at a fixed time and "random" is the same every run.
// Without this, a page that shows a date would give a new picture every day.
function steady(start) {
  const Real = Date, began = performance.now();
  const now = () => Math.floor(start + performance.now() - began);
  window.Date = new Proxy(Real, {
    construct: (T, args, N) => Reflect.construct(T, args.length ? args : [now()], N),
    apply: () => new Real(now()).toString(),
    get: (T, key) => (key === 'now' ? now : Reflect.get(T, key)),
  });
  let seed = 1;
  Math.random = () => { // mulberry32
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Crypto.prototype.getRandomValues = (list) => {
    const bytes = new Uint8Array(list.buffer, list.byteOffset, list.byteLength);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.random() * 256;
    return list;
  };
}

function serve(root) {
  const server = http.createServer((req, res) => {
    let file;
    try { file = path.resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname)); } catch { /* 404 below */ }
    if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!file || !file.startsWith(path.resolve(root) + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end('Not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => { server.listen(0, '127.0.0.1', () => ok(server)); });
}

const find = (selector) => `document.querySelector(${JSON.stringify(selector)})`;

async function until(page, test, message) {
  for (let i = 0; i < 100; i++) { if (await page.run(test)) return; await wait(100); }
  throw new Error(message);
}

async function doStep(page, step) {
  if (step.run) return page.run(`(async () => { ${step.run} })()`);
  if (typeof step.wait === 'number') return wait(step.wait);
  const selector = step.click || step.type || step.wait;
  await until(page, `!!${find(selector)}?.checkVisibility({ visibilityProperty: true })`, `"${selector}" did not appear within 10 seconds.`);
  if (step.click) {
    await until(page, `!${find(selector)}.disabled`, `"${selector}" stayed disabled for 10 seconds.`);
    await page.run(`${find(selector)}.click()`);
  }
  if (step.type) {
    await page.run(`{ const e = ${find(selector)}; e.focus(); e.value = ${JSON.stringify(step.text)};
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }`);
  }
}

async function takeOne(browser, base, shot, dark) {
  const page = await browser.page();
  const errors = [];
  let loaded = false, status = 0, main;
  page.hear((method, p) => {
    if (method === 'Page.loadEventFired') loaded = true;
    if (method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
    if (method === 'Network.responseReceived' && p.type === 'Document' && p.frameId === main) status = p.response.status;
  });
  try {
    await page.call('Page.enable'); await page.call('Runtime.enable'); await page.call('Network.enable');
    main = (await page.call('Page.getFrameTree')).frameTree.frame.id;
    await page.call('Emulation.setDeviceMetricsOverride', { width: shot.width, height: shot.height, deviceScaleFactor: 2, mobile: shot.width < 600 });
    await page.call('Emulation.setTimezoneOverride', { timezoneId: shot.timezone });
    await page.call('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    // Pages from the folder get no internet, so a slow or changed service cannot alter the picture.
    if (!shot.internet && !/^https?:/.test(shot.page)) await page.call('Network.setBlockedURLs', { urls: ['https://*', 'wss://*'] });
    await page.call('Page.addScriptToEvaluateOnNewDocument', { source: `(${steady})(${Date.parse(shot.now)})` });
    const { errorText } = await page.call('Page.navigate', { url: new URL(shot.page, base).href });
    if (errorText) throw new Error(`"${shot.page}" does not open: ${errorText}`);
    for (let i = 0; i < 300 && !loaded; i++) await wait(100);
    if (!loaded) throw new Error(`"${shot.page}" did not finish loading within 30 seconds.`);
    if (status >= 400) throw new Error(`"${shot.page}" gives error ${status}.`);
    for (const step of shot.steps) await doStep(page, step);
    await page.run('document.fonts.ready.then(() => {})');
    // The picture counts once two in a row are the same, so half-finished drawings are not kept.
    let last, png;
    for (let i = 0; i < 40; i++) {
      png = (await page.call('Page.captureScreenshot', { format: 'png' })).data;
      if (png === last) break;
      last = png; png = null;
      await wait(250);
    }
    if (errors.length) throw new Error(`the page reports an error: ${errors[0]}`);
    if (!png) throw new Error('the page keeps moving, so no steady picture was possible within 10 seconds.');
    return Buffer.from(png, 'base64');
  } catch (e) { throw new Error(`Screenshot "${shot.name}"${dark ? ' (dark)' : ''}: ${e.message}`, { cause: e }); } finally { await page.close().catch(() => {}); }
}

// How many pixels are visibly different, and whether the new picture is one flat colour.
async function compare(browser, before, after) {
  const page = await browser.page();
  try {
    return await page.run(`(async () => {
      const read = async (b64) => {
        const image = new Image(); image.src = 'data:image/png;base64,' + b64; await image.decode();
        const c = new OffscreenCanvas(image.width, image.height).getContext('2d'); c.drawImage(image, 0, 0);
        return c.getImageData(0, 0, image.width, image.height);
      };
      const b = await read(${JSON.stringify(after.toString('base64'))}), px = new Uint32Array(b.data.buffer);
      const flat = px.every((v) => v === px[0]);
      ${before ? `const a = await read(${JSON.stringify(before.toString('base64'))});` : 'const a = null;'}
      if (!a || a.width !== b.width || a.height !== b.height) return { flat, changed: px.length };
      let changed = 0;
      for (let i = 0; i < b.data.length; i += 4) {
        if ([0, 1, 2].some((k) => Math.abs(a.data[i + k] - b.data[i + k]) > 16)) changed++;
      }
      return { flat, changed };
    })()`);
  } finally { await page.close(); }
}

const escape = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\s*\n\s*/g, ' ');

function block(shots) {
  const pictures = shots.map((s) => {
    const img = `<img src="${FOLDER}/${s.name}.png" alt="${escape(s.alt)}" width="${s.width}">`;
    return s.dark ? `<picture><source media="(prefers-color-scheme: dark)" srcset="${FOLDER}/${s.name}-dark.png">${img}</picture>` : img;
  });
  return [START, ...pictures.flatMap((p, i) => (i ? ['', p] : [p])), END].join('\n');
}

// Replaces what is between the markers. Without markers the pictures go above the first "## " heading, or at the end.
function putInReadme(readme, shots) {
  const eol = readme.includes('\r\n') ? '\r\n' : '\n';
  const text = block(shots).replace(/\n/g, eol);
  const from = readme.indexOf(START), to = readme.indexOf(END);
  if (from >= 0 && to > from) return readme.slice(0, from) + text + readme.slice(to + END.length);
  if (from >= 0 || to >= 0) throw new Error(`README.md must contain both ${START} and ${END}, in that order.`);
  let at = -1, pos = 0, code = false;
  for (const line of readme.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) code = !code;
    if (!code && line.startsWith('## ')) { at = pos; break; }
    pos += line.length + 1;
  }
  if (at < 0) return readme.trimEnd() + eol + eol + text + eol;
  return readme.slice(0, at) + text + eol + eol + readme.slice(at);
}

async function shoot(root, log = console.log) {
  const file = path.join(root, 'screenshots.json');
  if (!fs.existsSync(file)) throw new Error(`No screenshots.json in ${path.resolve(root)}.`);
  const { build, locale, shots } = readConfig(fs.readFileSync(file, 'utf8'));
  const readmePath = path.join(root, 'README.md');
  if (!fs.existsSync(readmePath)) throw new Error(`No README.md in ${path.resolve(root)}.`);
  const readme = fs.readFileSync(readmePath, 'utf8');
  const newReadme = putInReadme(readme, shots);
  if (build) execSync(build, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });

  const server = await serve(root);
  let browser;
  const write = []; // nothing is saved until every screenshot has worked
  try {
    browser = await launch(locale);
    for (const shot of shots) {
      for (const dark of shot.dark ? [false, true] : [false]) {
        const target = `${FOLDER}/${shot.name}${dark ? '-dark' : ''}.png`, full = path.join(root, target);
        const png = await takeOne(browser, `http://127.0.0.1:${server.address().port}/`, shot, dark);
        const { flat, changed } = await compare(browser, fs.existsSync(full) ? fs.readFileSync(full) : null, png);
        if (flat) throw new Error(`Screenshot "${shot.name}": the picture is one flat colour, so the page probably did not load.`);
        log(`${changed ? 'new      ' : 'unchanged'} ${target}`);
        if (changed) write.push([target, png]);
      }
    }
  } finally { await browser?.close(); server.closeAllConnections(); server.close(); }
  if (newReadme !== readme) write.push(['README.md', newReadme]);
  fs.mkdirSync(path.join(root, FOLDER), { recursive: true });
  for (const [target, data] of write) fs.writeFileSync(path.join(root, target), data);
  return write.map(([target]) => target);
}

function commit(root, files) {
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
  const branch = process.env.GITHUB_REF_NAME;
  git('add', '-f', '--', ...files);
  git('-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit', '-m', 'Update README screenshots', '--', ...files);
  git('-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'pull', '--rebase', '--autostash', 'origin', branch);
  git('push', 'origin', `HEAD:refs/heads/${branch}`);
}

async function main() {
  const action = process.env.GITHUB_ACTIONS === 'true';
  const root = (action ? process.env.INPUT_FOLDER : process.argv[2]) || '.';
  const files = await shoot(root);
  if (!files.length) return console.log('Nothing changed.');
  // On a pull request or a tag the screenshots are only tried out.
  if (action && process.env.GITHUB_REF_TYPE === 'branch' && !process.env.GITHUB_EVENT_NAME.startsWith('pull_request')) commit(root, files);
}

if (require.main === module) main().catch((e) => { console.error((process.env.GITHUB_ACTIONS ? '::error::' : '') + e.message); process.exitCode = 1; });
module.exports = { readConfig, putInReadme, block, shoot };
