const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readConfig, putInReadme, shoot } = require('./shoot.js');

const one = { name: 'start', page: 'index.html', alt: 'The start page' };
const project = (t, html, config, readme = '# App\n\nText.\n\n## Use\n') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'index.html'), `<!DOCTYPE html><meta charset="utf-8"><h1>App</h1>${html}`);
  fs.writeFileSync(path.join(dir, 'README.md'), readme);
  fs.writeFileSync(path.join(dir, 'screenshots.json'), JSON.stringify(config));
  return dir;
};
const quiet = () => {};

test('mistakes in screenshots.json are named', () => {
  const read = (c) => () => readConfig(JSON.stringify(c));
  assert.throws(() => readConfig('{'), /not valid JSON/);
  assert.throws(read({}), /at least one/);
  assert.throws(read({ shots: [{ ...one, name: '../x' }] }), /may only contain/);
  assert.throws(read({ shots: [one, one] }), /used twice/);
  assert.throws(read({ shots: [{ ...one, alt: '' }] }), /"alt" is missing/);
  assert.throws(read({ shots: [{ ...one, steps: [{ hover: '#a' }] }] }), /unknown step/);
  assert.equal(readConfig(JSON.stringify({ page: 'a.html', shots: [{ name: 'a', alt: 'A' }] })).shots[0].page, 'a.html');
});

test('README: first time above the first heading, later between the markers', () => {
  const { shots } = readConfig(JSON.stringify({ shots: [{ ...one, alt: 'A "b" <c>', dark: true }] }));
  const first = putInReadme('# App\n\n```\n## no heading\n```\n\n## Use\nText\n', shots);
  assert.match(first, /```\n\n<!-- screenshots:start -->\n<picture>.*start-dark\.png.*alt="A &quot;b&quot; &lt;c&gt;".*<\/picture>\n<!-- screenshots:end -->\n\n## Use\nText\n$/s);
  assert.equal(putInReadme(first, shots), first);
  assert.match(putInReadme('# App\n', shots), /^# App\n\n<!-- screenshots:start -->/);
  assert.ok(!/[^\r]\n/.test(putInReadme('# App\r\n\r\n## Use\r\n', shots)));
  assert.throws(() => putInReadme('<!-- screenshots:start -->', shots), /must contain both/);
});

test('a second run changes nothing, also with a clock, random numbers and animation', async (t) => {
  const dir = project(t, `<p id="a"></p><p style="animation:x .3s">b</p><style>@keyframes x{from{opacity:0}}</style>
    <script>a.textContent = [new Date().toLocaleDateString(), Math.random(), crypto.getRandomValues(new Uint32Array(1)), navigator.language].join(' ')</script>`, { shots: [one] });
  assert.deepEqual(await shoot(dir, quiet), ['docs/screenshots/start.png', 'README.md']);
  assert.deepEqual(await shoot(dir, quiet), []);
  const html = path.join(dir, 'index.html');
  fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('>b<', '>c<')); // a single letter
  assert.deepEqual(await shoot(dir, quiet), ['docs/screenshots/start.png']);
});

test('steps, language, fixed date and blocked internet', async (t) => {
  const check = `if (document.querySelector('#out').textContent !== 'Jan nl-NL 2026 offline') throw new Error('got ' + document.querySelector('#out').textContent)`;
  const dir = project(t, `<input id="in"><button id="go" disabled>Go</button><p id="out" hidden></p>
    <script>setTimeout(() => { go.disabled = false; }, 300);
    go.onclick = async () => { const net = await fetch('https://example.com', { mode: 'no-cors' }).then(() => 'online', () => 'offline');
      out.textContent = [document.querySelector('#in').value, navigator.language, new Date().getFullYear(), net].join(' '); out.hidden = false; };</script>`,
  { shots: [{ ...one, steps: [{ type: '#in', text: 'Jan' }, { click: '#go' }, { wait: '#out' }, { run: check }] }] });
  assert.equal((await shoot(dir, quiet)).length, 2);
});

test('nothing is written when a screenshot fails', async (t) => {
  for (const [html, extra, message] of [
    ['', { steps: [{ run: 'throw new Error("step broke")' }] }, /step broke/],
    ['<script>nope()</script>', {}, /nope is not defined/],
    ['', { page: 'missing.html' }, /error 404/],
    ['<style>h1{display:none}</style>', {}, /one flat colour/],
  ]) {
    const dir = project(t, html, { shots: [one, { ...one, name: 'second', ...extra }] });
    await assert.rejects(shoot(dir, quiet), message);
    assert.ok(!fs.existsSync(path.join(dir, 'docs')));
    assert.ok(!fs.readFileSync(path.join(dir, 'README.md'), 'utf8').includes('screenshots'));
  }
});

test('as an action it commits and pushes, except on a pull request', (t) => {
  const dir = project(t, '', { shots: [one] });
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-remote-'));
  t.after(() => fs.rmSync(remote, { recursive: true, force: true }));
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git(remote, 'init', '--bare', '-b', 'main');
  git(dir, 'init', '-b', 'main'); git(dir, 'add', '.'); git(dir, 'commit', '-m', 'first'); git(dir, 'remote', 'add', 'origin', remote); git(dir, 'push', 'origin', 'main');
  const act = (event) => execFileSync(process.execPath, [path.join(__dirname, 'shoot.js')], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GITHUB_ACTIONS: 'true', INPUT_FOLDER: '.', GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main', GITHUB_EVENT_NAME: event } });
  act('pull_request');
  assert.equal(git(remote, 'rev-list', '--count', 'main'), '1');
  git(dir, 'checkout', '.'); git(dir, 'clean', '-fd');
  // Someone else pushes in the meantime.
  const other = path.join(remote, 'other'); git(remote, 'clone', '.', other); fs.writeFileSync(path.join(other, 'new.txt'), 'x');
  git(other, 'add', 'new.txt'); git(other, 'commit', '-m', 'second'); git(other, 'push', 'origin', 'main');
  act('push');
  assert.deepEqual(git(remote, 'log', '--format=%s', 'main').split('\n'), ['Update README screenshots', 'second', 'first']);
  assert.match(git(remote, 'show', '--stat', '--format=%an', 'main'), /^github-actions\[bot\][^]*README\.md[^]*start\.png/);
  act('push');
  assert.equal(git(remote, 'rev-list', '--count', 'main'), '3');
});
