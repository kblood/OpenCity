// Plays OpenCityBevy's browser build with real key and mouse input, takes pictures and measures frames and draw calls.
//   node scripts/gpu-run.mjs --local --timeout=5m -- node scripts/bevy-web-probe.mjs --site=<folder> --sound=<assets folder> --out=test-results/bevy-web/<name> --do="wait:3000 shot:title press:Enter"
// What there is to do, one after the other: wait:<ms>  press:<Key>[:<ms>]  down:<Key>  up:<Key>  move:<dx>,<dy>  click[:left|right]  shot:<name>  size:<w>x<h>
//   (or a name out of FILMS)  measure:<name>:<ms>  profile:<name>:<ms> (<name>.cpuprofile for Chrome's performance tool, and what takes longest)  eval:<expression without spaces>
//   until:<text>[:<seconds>] (a line of the game's log with this text)  tell (mouse, full screen, sound, memory, kept files)  reload  hide:<ms> (another tab in front)
//   pad:<ms>:<axis>=<-1..1>,<button number>.. (a game controller that is not there; pad:0 pulls it out)
// --play=<script of the game's --play, or only its name>: plays it in the page; its log lines say with until when to measure
// --without=ahead (the page builds no shaders ahead), lose (no graphics context is given up), to find out what is to blame;
//   webgl, unpacking: a browser that lacks it, to see what the page says then
// A picture with nothing on it is a failure: whatever is measured then says nothing.
// --loading: what is shown until the game is ready, a picture for each second and how long it stood still  --net=<Mbit/s>: files come no faster
// --yield=<names of programs, with commas>: ends at once when one of them runs (Windows)  --free-memory=<GB>: also when less than that is free
// --js-flags=<V8's switches>  --query=<text after the ?>  --fps=<n> (30; 0 lets the frames run free, for short measurements only)  --size=1920x1080  --ready=<seconds>
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { cpus, freemem, homedir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { chromeArgs, requireGpu } from './lib/chrome-args.mjs';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
// Longer ones have a name: the farm takes no long arguments.
const both = name => `measure:${name}:6000 profile:${name}:6000 size:640x360 wait:3000 measure:${name}-360:6000 profile:${name}-360:6000 size:1920x1080 wait:3000`;
const FILMS = {
  // A new game: its opening film running and paused, then the street, each at two sizes: what stays is not the graphics card's.
  profile: `wait:2000 shot:title press:ArrowDown:200 wait:1000 press:Enter:200 wait:8000 press:Enter:200 wait:8000 shot:film measure:film:6000 profile:film:6000 `
    + `press:Escape:200 wait:3000 shot:paused ${both('paused')} press:Escape:200 wait:2000 press:Space:1500 wait:12000 shot:street ${both('street')} shot:end`,
  // With --play=.../web-costs.txt: downtown at noon on foot, and by car into the city.
  places: ['street', 'drive'].map(at => `until:HERE_${at}:240 wait:3000 shot:${at} measure:${at}:10000 profile:${at}:6000 shot:${at}-2`).join(' ') + ' tell until:HERE_over:120',
};
const { values: o } = parseArgs({ options: { site: { type: 'string' }, sound: { type: 'string' }, out: { type: 'string', default: 'test-results/bevy-web/probe' },
  do: { type: 'string', default: 'wait:3000 shot:start' }, query: { type: 'string', default: '' }, fps: { type: 'string', default: '30' },
  size: { type: 'string', default: '1920x1080' }, ready: { type: 'string', default: '150' }, 'js-flags': { type: 'string' }, play: { type: 'string' }, yield: { type: 'string' }, 'free-memory': { type: 'string' }, without: { type: 'string', default: '' }, loading: { type: 'boolean' }, net: { type: 'string' } } });
// After a build in the same farm job the sound is still in the game's checkout there.
const built = join(homedir(), '.opencity/gpu-farm/rust/src/assets');
if (!o.sound && existsSync(built)) o.sound = built;
// Only the name of a script is one of that same checkout.
if (o.play && !/[\\/]/.test(o.play)) o.play = join(dirname(resolve(o.sound ?? built)), 'scripts/play', `${o.play}.txt`);
requireGpu('The browser probe');
// The packages of this checkout, or of the repository's main one when this is a worktree without its own.
const main = dirname(resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim()));
const from = [root, main].find(dir => existsSync(join(dir, 'node_modules/puppeteer-core')));
if (!from) throw new Error('puppeteer-core is not installed');
const { default: puppeteer } = await import(new URL(`file:///${createRequire(join(from, 'package.json')).resolve('puppeteer-core').replaceAll('\\', '/')}`));

const out = resolve(root, o.out), without = o.without.split(',');
mkdirSync(out, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ogg': 'audio/ogg', '.wav': 'audio/wav' };
const server = createServer((request, answer) => {
  const name = decodeURIComponent(new URL(request.url, 'http://x').pathname).slice(1) || 'index.html';
  if (name === 'nothing.html') { answer.writeHead(200, { 'content-type': 'text/html' }).end('<title>nothing</title>'); return; }
  const file = [o.site, name.startsWith('assets/') && o.sound ? dirname(resolve(o.sound)) : null].filter(Boolean)
    .map(dir => ({ dir: resolve(dir), file: resolve(dir, name) })).find(({ dir, file }) => file.startsWith(dir + sep) && existsSync(file) && statSync(file).isFile())?.file;
  if (!file) { answer.writeHead(404).end(); return; }
  if (name === 'files.json' && without.includes('ahead')) {
    const { programs, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
    answer.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(rest));
    return;
  }
  answer.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-length': statSync(file).size });
  createReadStream(file).pipe(answer);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));

const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const [width, height] = o.size.split('x').map(Number);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000, defaultViewport: { width, height }, args: chromeArgs({ extra: ['--mute-audio', ...(o['js-flags'] ? [`--js-flags=${o['js-flags']}`] : [])] }) });
const begun = Date.now(), lines = [], report = { site: o.site, query: o.query, fps: Number(o.fps), size: o.size, measures: {} };
const say = text => { const line = `+${((Date.now() - begun) / 1000).toFixed(1)}s ${text}`; lines.push(line); console.log(line); };
let failed = null, heard = 0;
// Somebody else needs the machine: the browser goes at once, and what was measured does not count.
// One PowerShell for the whole run, as tasklist takes minutes on a busy machine; it ends with this program.
const names = (o.yield ?? '').split(',').filter(n => /^[\w+-]+$/.test(n)).map(n => `'${n}'`).join();
const others = names && spawn('powershell', ['-NoProfile', '-Command', `while (Get-Process -Id ${process.pid} -ErrorAction Ignore) { Get-Process ${names} -ErrorAction Ignore | Select-Object -First 1 -ExpandProperty Name; Start-Sleep 3 }`], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
const giveWay = async who => {
  say(`GAVE WAY to ${String(who).trim()}`);
  if (others) others.kill();
  await browser.close().catch(() => {});
  process.exit(75);
};
if (others) others.stdout.once('data', giveWay);
if (o['free-memory']) setInterval(() => { if (freemem() < Number(o['free-memory']) * 2 ** 30) giveWay('whoever needs the memory'); }, 3000).unref();
try {
  const page = await browser.newPage();
  // The styles and places that go with each line of the game's log are left out.
  let broken = false;
  page.on('console', m => {
    const text = m.text().replace(/%c/g, '').replace(/ color: \w+; background: #444 color: gray; font-style: italic color: inherit|^log\..*$|cargo\/registry\/src\/[^/]+\//gm, '');
    if (/Caught rendering error/.test(text)) broken = true;
    say(`${m.type()}: ${text.trim().slice(0, 1500)}`);
  });
  page.on('pageerror', e => say(`PAGE ERROR ${String(e.stack ?? e.message).slice(0, 1500)}`));
  page.on('requestfailed', r => say(`request failed: ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', r => { if (r.status() >= 400) say(`HTTP ${r.status()} ${r.url()}`); });
  // What the game hands over as downloads lands beside the pictures.
  await browser.defaultBrowserContext().setDownloadBehavior({ policy: 'allow', downloadPath: join(out, 'downloads') });
  await page.evaluateOnNewDocument(without => {
    if (without.includes('webgl')) { const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return /webgl/.test(kind) ? null : real.call(this, kind, ...rest); }; }
    if (without.includes('unpacking')) delete globalThis.DecompressionStream;
  }, without);
  await page.evaluateOnNewDocument((fps, without) => {
    const probe = globalThis.__probe = { calls: {}, frames: [], on: false };
    const names = ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced', 'bindBufferRange', 'bindVertexArray', 'useProgram',
      'bufferSubData', 'bufferData', 'texSubImage2D', 'bindTexture', 'bindBuffer', 'vertexAttribPointer', 'vertexAttribIPointer', 'getBufferSubData', 'clientWaitSync', 'readPixels'];
    for (const name of names) {
      const real = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) {
        if (probe.on) {
          probe.calls[name] = (probe.calls[name] ?? 0) + 1;
          if (name === 'bufferSubData' || name === 'bufferData') probe.calls.bytes = (probe.calls.bytes ?? 0) + (args[4] || args[args.length > 3 ? 2 : 1]?.byteLength || 0);
          if (name.startsWith('drawElements')) probe.calls.indices = (probe.calls.indices ?? 0) + args[1];
        }
        return real.apply(this, args);
      };
    }
    // The start, with the page's clock: what the browser takes long over, and which shader it was.
    const slow = (what, since, least = 40) => { const ms = performance.now() - since; if (ms >= least) console.log(`[at ${(since / 1000).toFixed(2)} s] ${what} took ${Math.round(ms)} ms`); };
    const about = new WeakMap(), text = new WeakMap(), made = new WeakMap();
    probe.programs = [];
    probe.sound = { pieces: 0, gaps: 0, peak: 0, power: 0, frames: 0 };
    probe.ears = [];
    // The game's own graphics context: whether it is still alive.
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...a) { const made = context.apply(this, a); if (this.id === 'city' && made) probe.gl = made; return made; };
    if (without.includes('lose')) { const extension = WebGL2RenderingContext.prototype.getExtension; WebGL2RenderingContext.prototype.getExtension = function (n) { return n === 'WEBGL_lose_context' ? null : extension.call(this, n); }; }
    globalThis.AudioContext = class extends AudioContext { constructor(...a) { super(...a); probe.ears.push(this); } };
    const play = AudioBufferSourceNode.prototype.start;
    let end = 0;
    AudioBufferSourceNode.prototype.start = function (at, ...rest) {
      const { sound } = probe, one = this.buffer.getChannelData(0);
      for (const v of one) { sound.peak = Math.max(sound.peak, Math.abs(v)); sound.power += v * v; }
      sound.frames += one.length; sound.pieces++;
      if (end && at > end + 0.001) sound.gaps++;
      end = at + this.buffer.duration;
      return play.call(this, at, ...rest);
    };
    const pads = navigator.getGamepads.bind(navigator);
    navigator.getGamepads = () => (probe.pad ? [probe.pad] : pads());
    probe.hold = (axes, buttons) => {
      const whole = (kind, own) => Object.create(kind.prototype, Object.fromEntries(Object.entries(own).map(([k, value]) => [k, { value }])));
      const down = Array.from({ length: 17 }, (_, i) => whole(GamepadButton, { pressed: buttons.includes(i), touched: buttons.includes(i), value: buttons.includes(i) ? 1 : 0 }));
      const was = probe.pad;
      probe.pad = whole(Gamepad, { id: 'A controller that is not there (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: performance.now(), axes: Object.assign([0, 0, 0, 0], axes), buttons: down });
      if (!was) dispatchEvent(new GamepadEvent('gamepadconnected', { gamepad: null }));
    };
    probe.tell = async () => {
      const names = await new Promise(done => { const open = indexedDB.open('OpenCityBevy', 1); open.onerror = () => done(['?']); open.onsuccess = () => {
        const all = open.result.transaction('files').objectStore('files').getAllKeys(); all.onsuccess = () => { done(all.result); open.result.close(); }; all.onerror = () => done(['?']); }; });
      const { pieces, gaps, peak, power, frames } = probe.sound;
      return { graphics: !probe.gl ? 'none' : probe.gl.isContextLost() ? 'lost' : 'alive', mouse: document.pointerLockElement?.id ?? null, full: document.fullscreenElement?.id ?? null, seen: document.visibilityState, ears: probe.ears.map(e => e.state),
        sound: { pieces, gaps, seconds: Number((frames / 48000).toFixed(1)), peak: Number(peak.toFixed(3)), rms: Number(Math.sqrt(power / Math.max(frames, 1)).toFixed(4)) },
        memoryMb: Math.round((probe.memory?.buffer.byteLength ?? 0) / 2 ** 20), kept: names };
    };
    for (const name of ['shaderSource', 'attachShader', 'compileShader', 'linkProgram', 'getShaderParameter', 'getProgramParameter', 'getProgramInfoLog', 'getShaderInfoLog', 'getUniformBlockIndex', 'useProgram', 'drawElementsInstanced', 'drawArraysInstanced', 'drawArrays', 'getError', 'finish', 'texStorage3D', 'texSubImage3D', 'texSubImage2D', 'generateMipmap', 'readPixels', 'clientWaitSync', 'getParameter']) {
      const inner = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (a, b, ...rest) {
        if (name === 'shaderSource') text.set(a, b);
        if (name === 'attachShader') (made.get(a) ?? made.set(a, { parts: [], ms: 0, at: 0 }).get(a)).parts.push(text.get(b));
        if (name === 'linkProgram') { made.get(a).at = performance.now(); probe.programs.push(made.get(a)); }
        if (name === 'shaderSource') about.set(a, `${b.length} letters, ${b.split('\n').length} lines`);
        if (name === 'attachShader') about.set(a, `${about.get(a) ? `${about.get(a)} + ` : ''}${about.get(b)}`);
        const since = performance.now(), answer = inner.call(this, ...(arguments.length > 1 ? [a, b, ...rest] : arguments.length ? [a] : []));
        if (made.has(a) && name !== 'attachShader' && name !== 'useProgram') made.get(a).ms += performance.now() - since;
        slow(`${name}${a && typeof a === 'object' && about.has(a) ? ` (${about.get(a)})` : ''}`, since);
        return answer;
      };
    }
    for (const name of ['compileStreaming', 'instantiate']) {
      const inner = WebAssembly[name];
      WebAssembly[name] = (...args) => { const since = performance.now(); return inner.apply(WebAssembly, args).then(made => { probe.memory = (made.instance ?? made).exports?.memory ?? probe.memory; return made; }).finally(() => slow(`WebAssembly.${name}`, since, 0)); };
    }
    // How long the game itself works in each frame, and how far apart the frames are.
    const real = globalThis.requestAnimationFrame.bind(globalThis);
    let last = 0, due = 0;
    globalThis.requestAnimationFrame = work => real(function go(at) {
      if (fps && at < due - 2) return void real(go);
      due = Math.max(due + 1000 / fps, at);
      const before = performance.now();
      work(at);
      const after = performance.now();
      slow('a frame', before, 250);
      if (probe.on) probe.frames.push([before - last, after - before]);
      last = before;
    });
  }, Number(o.fps), without);
  const home = `http://127.0.0.1:${server.address().port}`;
  let query = o.query;
  if (o.play) {
    // The game reads it like a file that the player's browser has kept.
    await page.goto(`${home}/nothing.html`);
    await page.evaluate(text => new Promise((done, not) => {
      const open = indexedDB.open('OpenCityBevy', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('files');
      open.onsuccess = () => { const to = open.result.transaction('files', 'readwrite'); to.objectStore('files').put(new TextEncoder().encode(text), 'played.txt'); to.oncomplete = () => { open.result.close(); done(); }; to.onerror = not; };
      open.onerror = not;
    }), readFileSync(resolve(root, o.play), 'utf8'));
    query = ['--play&played.txt&--draw&--limit&900', query].filter(Boolean).join('&');
  }
  const cdp = o.loading || o.net ? await page.createCDPSession() : null;
  if (o.net) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: Number(o.net) * 125_000, uploadThroughput: 1_250_000 });
  }
  // What the browser shows, as it shows it: a picture asked for would wait for the page, which is busy.
  const seen = [];
  if (o.loading) {
    cdp.on('Page.screencastFrame', ({ data, sessionId, metadata }) => {
      seen.push({ at: metadata.timestamp * 1000 - begun, data });
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 960, maxHeight: 540 });
  }
  const clock = () => cpus().reduce(([busy, all], { times: t }) => [busy + t.user + t.sys + t.irq, all + t.user + t.sys + t.irq + t.idle], [0, 0]), from = clock();
  const system = await browser.target().createCDPSession(), spent = async () => (await system.send('SystemInfo.getProcessInfo')).processInfo.reduce((sum, p) => sum + p.cpuTime, 0);
  const own = await spent(), started = Date.now();
  await page.goto(`${home}/${query ? `?${query}` : ''}`, { waitUntil: 'load' });
  const there = () => page.evaluate(() => document.getElementById('page').hidden || document.body.classList.contains('stopped'));
  const ready = async () => {
    const until = Date.now() + Number(o.ready) * 1000;
    while (!await there()) {
      if (Date.now() < until && !broken) { await delay(250); continue; }
      failed = broken ? 'a graphics error, see the log' : `not ready after ${o.ready} s`;
      await page.screenshot({ path: join(out, 'not-ready.png') }).catch(() => {});
      break;
    }
  };
  await ready();
  const busy = async (from, own, started) => {
    const to = clock(), load = Math.round(100 * (to[0] - from[0]) / (to[1] - from[1])), mine = (await spent() - own) / ((Date.now() - started) / 1000), others = load / 100 * cpus().length - mine;
    say(`the whole machine was ${load} % busy meanwhile: the browser ${mine.toFixed(1)} cores, others ${others.toFixed(1)}`);
    return { load, own: mine, others };
  };
  Object.assign(report, await busy(from, own, started));
  if (o.loading) {
    await cdp.send('Page.stopScreencast');
    const changed = seen.filter((f, i) => !i || f.data !== seen[i - 1].data), gaps = changed.slice(1).map((f, i) => ({ ms: Math.round(f.at - changed[i].at), at: Math.round(changed[i].at) })).sort((a, b) => b.ms - a.ms);
    report.loading = { first: Math.round(changed[0]?.at), pictures: changed.length, still: gaps.slice(0, 5) };
    say(`loading: first picture after ${report.loading.first} ms, ${changed.length} different ones, longest still ${gaps.slice(0, 5).map(g => `${g.ms} ms at ${g.at}`).join(', ')}`);
    // One for each second.
    let next = 0;
    for (const f of changed) if (f.at >= next) { writeFileSync(join(out, `loading-${(f.at / 1000).toFixed(1).padStart(4, '0')}.jpg`), Buffer.from(f.data, 'base64')); next = f.at + 1000; }
  }
  const state = () => page.evaluate(() => (document.body.classList.contains('stopped') ? document.getElementById('words').textContent : null));
  report.ready = (Date.now() - begun) / 1000;
  const words = await state();
  if (words) { failed = words; await page.screenshot({ path: join(out, 'stopped.png') }).catch(() => {}); }
  say(failed ? `FAILED: ${failed}` : 'ready');
  // Every program as the browser got it, for bevy-web-shaders.mjs, with the time that building it held the page up.
  const programs = await page.evaluate(() => __probe.programs);
  mkdirSync(join(out, 'shaders'), { recursive: true });
  report.programs = programs.map(({ parts, ms, at }, i) => {
    const name = String(i).padStart(2, '0');
    parts.forEach(part => writeFileSync(join(out, 'shaders', `${name}.${/gl_Position/.test(part) ? 'vert' : 'frag'}`), part));
    return { name, atMs: Math.round(at), ms: Math.round(ms), letters: parts.map(p => p.length) };
  });
  say(`${programs.length} programs, built in ${(programs.reduce((sum, p) => sum + p.ms, 0) / 1000).toFixed(1)} s: ${report.programs.map(p => `${p.name} ${p.ms} ms`).join(', ')}`);
  report.memoryMb = await page.evaluate(() => Math.round((performance.memory?.totalJSHeapSize ?? 0) / 2 ** 20));
  let at = [width / 2, height / 2];
  for (const step of failed ? [] : (FILMS[o.do] ?? o.do).split(' ').filter(Boolean)) {
    const [what, a, b] = step.split(':');
    say(step);
    if (what === 'wait') await delay(Number(a));
    else if (what === 'press') { await page.keyboard.down(a); await delay(Number(b ?? 60)); await page.keyboard.up(a); }
    else if (what === 'down') await page.keyboard.down(a);
    else if (what === 'up') await page.keyboard.up(a);
    else if (what === 'click') await page.mouse.click(...at, { button: a ?? 'left', delay: 60 });
    else if (what === 'move') { const [dx, dy] = a.split(',').map(Number); at = [at[0] + dx, at[1] + dy]; await page.mouse.move(...at, { steps: 12 }); }
    else if (what === 'size') { const [w, h] = a.split('x').map(Number); await page.setViewport({ width: w, height: h }); at = [w / 2, h / 2]; }
    else if (what === 'shot') {
      const png = await page.screenshot({ path: join(out, `${a}.png`) }), { graphics } = await page.evaluate(() => __probe.tell());
      // One colour all over packs to next to nothing.
      if (png.length < 0.006 * await page.evaluate(() => innerWidth * innerHeight)) { failed = `nothing to see in ${a}.png (graphics ${graphics})`; say(`FAILED: ${failed}`); break; }
    }
    else if (what === 'until') {
      const text = a.replaceAll('_', ' '), end = Date.now() + Number(b ?? 60) * 1000;
      let found = -1;
      while ((found = lines.findIndex((l, i) => i >= heard && / log: /.test(l) && l.includes(text))) < 0 && Date.now() < end && !await state()) await delay(200);
      if (found < 0) throw new Error(`"${text}" was not heard`);
      heard = found + 1;
    } else if (what === 'tell') { const told = await page.evaluate(() => __probe.tell()); (report.told ??= []).push(told); say(JSON.stringify(told)); }
    else if (what === 'reload') { const since = Date.now(); await page.reload({ waitUntil: 'load' }); await ready(); say(`ready again after ${((Date.now() - since) / 1000).toFixed(1)} s`); }
    else if (what === 'hide') {
      const count = () => page.evaluate(() => { __probe.on = true; return [__probe.frames.length, document.visibilityState, performance.now()]; });
      const other = await browser.newPage();
      await other.bringToFront();
      await delay(300);
      const before = await count();
      await delay(Number(a));
      const after = await count();
      const told = await page.evaluate(() => __probe.tell());
      await page.bringToFront();
      await other.close();
      say(`hidden (${before[1]}): ${after[0] - before[0]} frames in ${((after[2] - before[2]) / 1000).toFixed(1)} s, sound ${told.ears}`);
    } else if (what === 'pad') {
      const parts = (b ?? '').split(',').filter(Boolean), axes = {};
      for (const p of parts.filter(p => p.includes('='))) axes[p.split('=')[0]] = Number(p.split('=')[1]);
      await page.evaluate((axes, buttons) => __probe.hold(axes, buttons), axes, parts.filter(p => !p.includes('=')).map(Number));
      await delay(Number(a));
      await page.evaluate(gone => { __probe.hold({}, []); if (gone) __probe.pad = null; }, Number(a) === 0);
    } else if (what === 'eval') say(JSON.stringify(await page.evaluate(step.slice(5))));
    else if (what === 'measure') {
      await page.evaluate(() => { Object.assign(__probe, { calls: {}, frames: [], on: true }); });
      const before = [clock(), await spent(), Date.now()];
      await delay(Number(b));
      const { calls, frames } = await page.evaluate(() => { __probe.on = false; return { calls: __probe.calls, frames: __probe.frames.slice(1) }; });
      const part = (k, p) => { const all = frames.map(f => f[k]).sort((x, y) => x - y); return Number((all[Math.min(all.length - 1, Math.floor(all.length * p))] ?? 0).toFixed(1)); };
      const each = Object.fromEntries(Object.entries(calls).map(([k, n]) => [k, Math.round(n / Math.max(frames.length + 1, 1))]));
      report.measures[a] = { frames: frames.length, apartMs: { median: part(0, 0.5), p95: part(0, 0.95), worst: part(0, 1) }, workMs: { median: part(1, 0.5), p95: part(1, 0.95), worst: part(1, 1) }, perFrame: each, ...await busy(...before) };
      say(`${a}: ${JSON.stringify(report.measures[a])}`);
    } else if (what === 'profile') {
      const cdp = await page.createCDPSession();
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
      await cdp.send('Profiler.start');
      await delay(Number(b));
      const { profile } = await cdp.send('Profiler.stop');
      await cdp.detach();
      writeFileSync(join(out, `${a}.cpuprofile`), JSON.stringify(profile));
      const own = new Map(), nodes = new Map(profile.nodes.map(n => [n.id, n]));
      profile.samples.forEach((id, i) => { const { functionName: f, url } = nodes.get(id).callFrame, key = `${f || '(no name)'}${/wasm/.test(url) ? ' [wasm]' : ''}`; own.set(key, (own.get(key) ?? 0) + profile.timeDeltas[i]); });
      const all = [...own.values()].reduce((x, y) => x + y, 0);
      for (const [name, us] of [...own].sort((x, y) => y[1] - x[1]).slice(0, 45)) say(`  ${(us / all * 100).toFixed(1).padStart(5)} %  ${name.slice(0, 150)}`);
    } else throw new Error(`unknown: ${step}`);
    const now = await state();
    if (now && o.play && lines.some(l => /play: 0 steps failed/.test(l))) { say('the script is over'); break; }
    if (now) { failed = now; say(`STOPPED: ${now}`); await page.screenshot({ path: join(out, 'stopped.png') }).catch(() => {}); break; }
  }
} catch (error) { failed = String(error.stack ?? error); say(failed); }
if (others) others.kill();
await browser.close().catch(() => {});
server.close();
writeFileSync(join(out, 'report.json'), `${JSON.stringify({ ...report, failed }, null, 1)}\n`);
writeFileSync(join(out, 'log.txt'), `${lines.join('\n')}\n`);
process.exitCode = failed ? 1 : 0;
