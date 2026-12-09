// R7-2: drive the real-profile lane network as the player. Starts Vite on this checkout, opens scripts/r7-2-lab on the hardware GPU
// and, per tier, teleports the player's car onto the approach of a junction and drives it through with real key presses
// (W/S/A/D) under pure-pursuit steering, while the game's traffic system runs the AI cars around it. Chase-cam screenshots
// and a JSON report (lane per AI car at each junction, signal obedience) go to --out.
//
//   node scripts/gpu-run.mjs --lane=r7-2 -- node scripts/r7-2-drive.mjs --tiers MINIMAL,LOW,MEDIUM,HIGH
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';
import './lib/polling-floor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: { tiers: { type: 'string', default: 'MINIMAL,LOW,MEDIUM,HIGH' }, out: { type: 'string', default: 'test-results/r7-2/drive' },
  port: { type: 'string', default: '5762' }, width: { type: 'string', default: '1280' }, height: { type: 'string', default: '720' },
  probe: { type: 'boolean', default: false }, only: { type: 'string', default: '' }, trace: { type: 'boolean', default: false } } }).values;
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const outDir = resolve(root, options.out);
await mkdir(outDir, { recursive: true });
const server = await createServer({ root, configFile: false, logLevel: 'warn', server: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
await server.listen();
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, defaultViewport: { width: Number(options.width), height: Number(options.height) },
  protocolTimeout: 180_000, args: chromeArgs() });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { tiers: {}, errors: [] };
try {
  const page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', m => { if (['error', 'warning'].includes(m.type()) && !/404/.test(m.text())) report.errors.push(`${m.type()}: ${m.text()}`); });
  await page.goto(`http://127.0.0.1:${options.port}/scripts/r7-2-lab/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__lab, { timeout: 90_000 });
  await page.evaluate((w, h) => window.__lab.init(w, h), Number(options.width), Number(options.height));
  const adapter = await page.evaluate(() => { const gl = document.querySelector('canvas').getContext('webgl2'); const e = gl.getExtension('WEBGL_debug_renderer_info'); return gl.getParameter(e.UNMASKED_RENDERER_WEBGL); });
  assert.match(adapter, /NVIDIA|AMD|Intel/, `hardware renderer required, got ${adapter}`);
  console.log('renderer', adapter);
  const junctions = await page.evaluate(() => window.__lab.junctions());
  const kinds = {};
  for (const j of junctions) kinds[j.mode] = (kinds[j.mode] ?? 0) + 1;
  console.log('junctions', JSON.stringify(kinds));
  if (options.probe) { console.log(JSON.stringify(await page.evaluate(() => window.__lab.stats()))); }
  report.junctionKinds = kinds;

  // The drive: pure pursuit over the planned route, steering and throttle through real key presses.
  const keys = { KeyW: false, KeyS: false, KeyA: false, KeyD: false };
  const press = async (code, down) => { if (keys[code] === down) return; keys[code] = down; await (down ? page.keyboard.down(code) : page.keyboard.up(code)); };
  async function driveRoute(plan, { target = 11, until = 200, onTick }) {
    let index = 0;
    const stopped = new Set(); let lastTrace = 0;
    const lastConnector = plan.points.findLastIndex(q => q.kind === 'connector');
    { const p0 = await page.evaluate(() => window.__lab.player()); let best = Infinity;
      plan.points.forEach((q, k) => { const g = Math.hypot(q.x - p0.x, q.z - p0.z); if (g < best) { best = g; index = k; } }); }
    const t0 = Date.now();
    while (Date.now() - t0 < until * 1000) {
      const p = await page.evaluate(() => window.__lab.player());
      while (index < plan.points.length - 1 && Math.hypot(plan.points[index].x - p.x, plan.points[index].z - p.z) < 5) index++;
      const lookAhead = Math.max(2, Math.round((4 + Math.abs(p.speed) * 0.7) / 2));
      const look = plan.points[Math.min(plan.points.length - 1, index + lookAhead)];
      const bearing = Math.atan2(look.x - p.x, look.z - p.z);
      let err = bearing - p.yaw; err = Math.atan2(Math.sin(err), Math.cos(err));
      await press('KeyA', err > 0.06); await press('KeyD', err < -0.06);
      let slow = Math.abs(err) > 0.5 ? 6 : target;
      // Obey the signal as a driver would: the next connector ahead, stop before it unless its group is green.
      const ahead = plan.points.findIndex((q, k) => k >= index && q.kind === 'connector');
      if (ahead >= 0 && plan.points[index].kind !== 'connector') {
        const q = plan.points[ahead], gap = Math.hypot(q.x - p.x, q.z - p.z);
        const gate = await page.evaluate(id => window.__lab.signalFor(id), q.edge);
        if (!gate.green && gate.mode === 'signal') slow = gap < 3 ? 0 : Math.min(slow, Math.max(0, (gap - 3) * 0.55));
        else if (gate.mode === 'stop' && gap < 14 && !stopped.has(q.edge)) { slow = gap < 4 ? 0 : Math.min(slow, 3); if (gap < 4.5 && Math.abs(p.speed) < 0.4) stopped.add(q.edge); }
      }
      await press('KeyW', p.speed < slow); await press('KeyS', p.speed > slow + 3);
      if (options.trace && Date.now() - lastTrace > 4000) { lastTrace = Date.now(); console.log('trace', index, '/', plan.points.length, plan.points[index].kind, JSON.stringify({ x: +p.x.toFixed(1), z: +p.z.toFixed(1), v: +p.speed.toFixed(1), slow, err: +err.toFixed(2), ahead })); }
      if (onTick) await onTick(p, index);
      if (index >= plan.points.length - 2 || (lastConnector >= 0 && index > lastConnector + 12)) break;
      await sleep(40);
    }
    for (const k of Object.keys(keys)) await press(k, false);
  }
  const shot = async name => page.screenshot({ path: resolve(outDir, name), type: 'png' });
  report.drive = [];
  for (const tier of options.tiers.split(',')) {
    await page.evaluate(t => window.__lab.setTier(t), tier);
    report.tiers[tier] = { shots: [] };
    // Scenarios: an arterial approach through the arterial/arterial signal (straight), a right turn off it, and a collector stop-sign approach.
    const scenarios = await page.evaluate(() => window.__lab.scenarios());
    for (const sc of scenarios) {
      if (options.only && !options.only.split(',').includes(sc.name)) continue;
      await page.evaluate(s => window.__lab.start(s), sc);
      await sleep(1500);
      let n = 0, nextShot = 0;
      const plan = await page.evaluate(s => window.__lab.plan(s.from, s.to), sc);
      if (!plan) { console.log('no route', sc.name); continue; }
      await driveRoute(plan, { until: 100, async onTick(p, i) {
        if (Date.now() > nextShot) { nextShot = Date.now() + 4000; await shot(`${tier}-${sc.name}-${String(n++).padStart(2, '0')}.png`); }
      } });
      const cars = await page.evaluate(() => window.__lab.cars());
      const final = await page.evaluate(() => ({ player: window.__lab.player(), stats: window.__lab.stats(), render: window.__lab.renderInfo(), hud: window.__lab.hudState(), violations: window.__lab.violations() }));
      report.tiers[tier][sc.name] = { ...final, cars: cars.length, shots: n };
      console.log(tier, sc.name, JSON.stringify({ shots: n, speed: final.player.speed, violations: final.violations.length, active: final.stats.active }));
    }
  }
  const entries = await page.evaluate(() => window.__lab.entries());
  const lanes = {};
  for (const e of entries) { const k = `${e.cls} ${e.turn} lane ${e.fromLane} of ${e.lanes} (${e.mode})`; lanes[k] = (lanes[k] ?? 0) + 1; }
  report.aiConnectorEntries = entries.length; report.aiLaneChoice = lanes; report.aiViolations = await page.evaluate(() => window.__lab.violations());
  console.log('AI connector entries', entries.length, 'signal violations', report.aiViolations.length);
  console.log(JSON.stringify(lanes, null, 1));
  await writeFile(resolve(outDir, 'report.json'), JSON.stringify(report, null, 1));
  console.log('errors', report.errors.length ? report.errors.slice(0, 10) : 'none');
} finally {
  await browser.close();
  await server.close();
}
