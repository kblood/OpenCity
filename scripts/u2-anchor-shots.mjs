// OpenCityUnity lane U2 (URP look): the browser's chase-camera view at the slice's six look anchors on every tier, the
// reference the Unity look is compared against (OpenCityUnity docs/SLICE_PLAN.md 6, U2). The Unity side shoots the same
// anchors from the same camera rig (Assets/OpenCity/Look/Runtime/LookRoute.cs: boom 4.65, pitch 0.17, fov 59, noon).
//
//   node scripts/gpu-run.mjs --lane=u2 -- npx vite build '&&' node scripts/u2-anchor-shots.mjs --out=test-results/u2-browser
//
// The player stands on each anchor facing its yaw with the view pitched 0.17 rad, as LookRoute.Chase does, on the real
// world (seed 1704, the city the Unity look stub is exported from), at a frozen noon in clear weather (--hour, --weather change that). The HUD is hidden.
// Pictures land in <out>/<tier>-<anchor>.png with shots.json (camera eye and forward, draw calls, triangles, streaming).
// --views 'name=ex,ey,ez:tx,ty,tz;...' adds fixed-camera shots after the anchors (<tier>-<name>.png; the test camera
// __opencityTest.lookAt, the player standing at --view-anchor so the city streams round it), e.g. the Unity look route's
// --wide shot of the core next to the context ring: --views 'wide=-190,70,-190:140,0,140'. --anchors none skips the anchors.
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import { chromeArgs, requireGpu } from './lib/chrome-args.mjs';
import './lib/polling-floor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values: options } = parseArgs({ options: {
  tiers: { type: 'string', default: 'HIGH,MEDIUM,LOW,MINIMAL' },
  anchors: { type: 'string', default: 'downtown-street,plaza-centre,fixture-yard,garage-ledger,bus-stop-2,police-station' },
  hour: { type: 'string', default: '12' }, pitch: { type: 'string', default: '0.17' },
  // Weather kind (clear, rain, ...): set at once with the surfaces already wet, as ?weather= does. Night + rain: --hour 0 --weather rain.
  weather: { type: 'string', default: 'clear' },
  width: { type: 'string', default: '1920' }, height: { type: 'string', default: '1080' },
  out: { type: 'string', default: 'test-results/u2-browser' }, port: { type: 'string', default: '5794' },
  // Real world + MINIMAL has been seen not to reach 30 frames with the frozen clock; this lets the clock run (the hour
  // is set again before every shot either way).
  'free-clock': { type: 'boolean', default: false },
  views: { type: 'string', default: '' },
  'view-anchor': { type: 'string', default: 'plaza-centre' },
  // --ambient off: the ambient-free fixture (?debug=1&ambient=off): no traffic, buses, trains or walkers, so a parked bus
  // does not hide the street (the Unity look has no traffic to compare against).
  ambient: { type: 'string', default: 'on' },
} });
const out = resolve(root, options.out);
const hour = Number(options.hour), pitch = Number(options.pitch);
const width = Number(options.width), height = Number(options.height);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
requireGpu('The U2 anchor shots');
const report = { hour, pitch, width, height, weather: options.weather, ambient: options.ambient, world: 'real', seed: 1704, renderer: null, shots: [], errors: [] };
const started = Date.now();
let server, browser;

async function shoot(tier) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const wait = (fn, timeout = 60_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
  const frames = async n => {
    const f = await page.evaluate(() => window.__opencity.getFrameCount());
    // The game draws on demand: with nothing moving round an anchor it draws no frame at all, so each poll asks for one the
    // way the window does (a resize marks the view dirty and wakes the loop).
    await wait((f, n) => {
      if (window.__opencity.getFrameCount() >= f + n) return true;
      window.dispatchEvent(new Event('resize'));
      return false;
    }, 60_000, f, n);
  };
  const url = new URL(server.resolvedUrls.local[0]);
  url.search = new URLSearchParams({ test: '1', debug: '1', world: 'real', seed: '1704', quality: tier, weather: options.weather, tips: 'off',
    ...(options.ambient === 'off' ? { ambient: 'off' } : {}),
    ...(options['free-clock'] ? {} : { hour: String(hour), daySeconds: '1e15' }) });
  await page.goto(url.href, { waitUntil: 'load' });
  // A still scene (MINIMAL by day: no clouds, no rain) draws no frames on its own: wake the loop as the frame waits do.
  await wait(() => {
    if (window.__opencityTest && window.__opencity?.getFrameCount() > 30 && !document.getElementById('capture').disabled) return true;
    window.dispatchEvent(new Event('resize'));
    return false;
  }, 240_000);
  await page.evaluate(() => window.__opencity.waitForActivation());
  await page.mouse.move(width / 2, height / 2);
  // Click in, as the player does: before that the loop only renders on demand.
  await page.click('#capture');
  await wait(() => document.pointerLockElement, 10_000);
  report.renderer ??= await page.evaluate(() => {
    const gl = document.querySelector('#game canvas')?.getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  if (/SwiftShader|llvmpipe|Software|Basic Render/i.test(report.renderer)) throw new Error(`software renderer: ${report.renderer}`);
  const quality = await page.evaluate(() => window.__opencity.getState().quality);
  if (quality !== tier) throw new Error(`asked for ${tier}, the game runs ${quality}`);
  // Everything but the game's WebGL canvas out of the picture (HUD, minimap, tips, crosshair): the HUD lives inside #game, so
  // hide every element and show the one canvas again (a visible child of a hidden parent still draws).
  await page.evaluate(() => document.querySelector('#game canvas')?.setAttribute('data-u2-view', ''));
  await page.addStyleTag({ content: 'body * { visibility: hidden !important; } [data-u2-view] { visibility: visible !important; }' });
  const settle = async () => {
    // Let the tiles round the new place stream in and the camera settle.
    const until = Date.now() + 30_000;
    let quiet = 0;
    while (Date.now() < until && quiet < 3) {
      await frames(10);
      const pending = await page.evaluate(() => window.__opencity.getStreaming?.().view?.pending ?? 0);
      quiet = pending === 0 ? quiet + 1 : 0;
    }
  };
  const view = () => page.evaluate(() => {
    const { camera, THREE } = window.__opencity;
    const eye = camera.getWorldPosition(new THREE.Vector3()), forward = camera.getWorldDirection(new THREE.Vector3());
    const { calls, triangles, streaming } = window.__opencity.getState();
    const r = v => Math.round(v * 1000) / 1000;
    return { eye: eye.toArray().map(r), forward: forward.toArray().map(r), fov: camera.fov, calls, triangles,
      pending: streaming?.view?.pending ?? null, pose: window.__opencity.player.getPose().position.map(r) };
  });
  for (const name of options.anchors === 'none' ? [] : options.anchors.split(',')) {
    const anchor = await page.evaluate(name => window.__opencityTest.goto(name), name);
    await page.evaluate((yaw, pitch, hour, weather) => {
      window.__opencity.player.setView(yaw, pitch);
      window.__opencityTest.setEnvironment({ hour, weather });
    }, anchor.yaw, pitch, hour, options.weather);
    // Let the tiles round the new place stream in and the chase camera settle.
    const until = Date.now() + 30_000;
    let quiet = 0;
    while (Date.now() < until && quiet < 3) {
      await frames(10);
      const pending = await page.evaluate(() => window.__opencity.getStreaming?.().view?.pending ?? 0);
      quiet = pending === 0 ? quiet + 1 : 0;
    }
    await page.evaluate((yaw, pitch) => window.__opencity.player.setView(yaw, pitch), anchor.yaw, pitch);
    await frames(60);
    await delay(800);
    const state = await page.evaluate(() => {
      const { camera, THREE } = window.__opencity;
      const eye = camera.getWorldPosition(new THREE.Vector3()), forward = camera.getWorldDirection(new THREE.Vector3());
      const { calls, triangles, streaming } = window.__opencity.getState();
      const r = v => Math.round(v * 1000) / 1000;
      return { eye: eye.toArray().map(r), forward: forward.toArray().map(r), fov: camera.fov, calls, triangles,
        pending: streaming?.view?.pending ?? null, pose: window.__opencity.player.getPose().position.map(r) };
    });
    const file = `${tier.toLowerCase()}-${name}.png`;
    await page.screenshot({ path: resolve(out, file), clip: { x: 0, y: 0, width, height } });
    report.shots.push({ tier, anchor: name, position: anchor.position, yaw: anchor.yaw, file, ...state });
    console.log(tier, name, JSON.stringify(state));
  }
  for (const spec of options.views ? options.views.split(';').filter(Boolean) : []) {
    const [name, camera] = spec.split('=');
    const [eye, target] = camera.split(':').map(p => p.split(',').map(Number));
    if (!name || eye?.length !== 3 || target?.length !== 3 || [...eye, ...target].some(v => !Number.isFinite(v))) throw new Error(`--views: bad view ${spec}`);
    await page.evaluate(name => window.__opencityTest.goto(name), options['view-anchor']);
    await page.evaluate((eye, target, hour, weather) => {
      window.__opencityTest.setEnvironment({ hour, weather });
      window.__opencityTest.lookAt(eye, target);
    }, eye, target, hour, options.weather);
    await settle();
    await frames(60);
    await delay(800);
    const state = await view();
    const file = `${tier.toLowerCase()}-${name}.png`;
    await page.screenshot({ path: resolve(out, file), clip: { x: 0, y: 0, width, height } });
    report.shots.push({ tier, view: name, eye, target, file, ...state });
    console.log(tier, name, JSON.stringify(state));
    await page.evaluate(() => window.__opencityTest.clearLookAt());
  }
  if (errors.length) report.errors.push({ tier, errors: errors.slice(0, 12) });
  await page.close();
}

try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 600_000,
    defaultViewport: { width, height }, args: chromeArgs() });
  for (const tier of options.tiers.toUpperCase().split(',')) await shoot(tier);
} finally {
  await browser?.close();
  await server?.close();
  report.seconds = Math.round((Date.now() - started) / 1000);
  await writeFile(resolve(out, 'shots.json'), JSON.stringify(report, null, 2) + '\n').catch(() => {});
}
console.log('wrote', out, 'in', report.seconds, 's', report.errors.length ? `with page errors on ${report.errors.length} tiers` : '');
