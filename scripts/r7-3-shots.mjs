// R7-3: photographs of the kit's archetypes (real-size profile and the legacy shells) on every tier, by day and by night.
//
//   node scripts/gpu-run.mjs --lane=r7-3 -- node scripts/r7-3-shots.mjs --archetypes gas-station-real --tiers HIGH,MINIMAL
//
// Starts a Vite server on this checkout, opens scripts/r7-3-lab/index.html in Chrome on the hardware GPU (see
// scripts/lib/chrome-args.mjs: no SwiftShader), builds each archetype in the lab (the game's own building view,
// lighting and tier table), places a 1.76 m figure and a car for scale, and writes
// <out>/<archetype>-<shot>-<tier>-<day|night>.png plus shots.json. Sync GameSystems first (`node tools/sync.mjs --worktree`).
// `--query facades=off` adds a query to the lab URL (R7-4: the plain shells, the before shots).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';
import './lib/polling-floor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  archetypes: { type: 'string', default: '' }, tiers: { type: 'string', default: 'HIGH,MINIMAL' }, hours: { type: 'string', default: '14,22' },
  shots: { type: 'string', default: '' }, out: { type: 'string', default: 'docs/evidence/r7-3' }, port: { type: 'string', default: '5753' },
  width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' }, query: { type: 'string', default: '' },
} }).values;

/** Camera presets per archetype id; every number is metres in lot space (+z is the street). `w`/`d` are the lot. */
const base = ({ w, d, h, entrance = [0, 0] }) => {
  const edge = d / 2, [ex, ez] = Array.isArray(entrance) ? entrance : [entrance, edge - 4];
  return {
    // Across the road at pedestrian height, the figure on the near sidewalk by the entrance, a car passing on the road.
    street: { eye: [-w * 0.32, 2.3, edge + 21], target: [w * 0.04, Math.min(h, 14) * 0.38, 0], figure: [ex, edge + 1.6], car: [w * 0.22, edge + 3 + 10.5, Math.PI / 2] },
    // From a corner, up on a first-floor balcony: the whole lot and the massing.
    // At the door, 1.7 m eye height, the figure beside it: the openings at the size a player sees them.
    detail: { eye: [ex + 5.5, 1.7, ez + 13], target: [ex, 2.2, ez], figure: [ex + 1.9, ez + 2.4] },
    overview: { eye: [w * 0.62, Math.max(9, h * 0.55), edge + 32], target: [0, Math.min(h, 24) * 0.3, 0], figure: [ex, edge + 1.6], car: [-w * 0.2, edge + 3 + 4, -Math.PI / 2] },
  };
};
const LOTS = JSON.parse(process.env.R7_LOTS || '{}');
// Hand-tuned cameras for the large lots (scripts/r7-3-cameras.json: { archetype: { street|overview|detail: { eye, target, figure, car } } }).
const CAMERAS = { ...JSON.parse(readFileSync(new URL('./r7-3-cameras.json', import.meta.url), 'utf8')), ...JSON.parse(process.env.R7_CAMERAS || '{}') };

const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const outDir = resolve(root, options.out);
const tiers = options.tiers.toUpperCase().split(',');
const hours = options.hours.split(',').map(Number);
await mkdir(outDir, { recursive: true });
const server = await createServer({ root, configFile: false, logLevel: 'warn', server: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
await server.listen();
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, defaultViewport: { width: Number(options.width), height: Number(options.height) },
  protocolTimeout: 120_000, args: chromeArgs() });
const rows = [];
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) errors.push(`${message.type()}: ${message.text()}`); });
  await page.goto(`http://127.0.0.1:${options.port}/scripts/r7-3-lab/index.html${options.query ? `?${options.query}` : ''}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__lab, { timeout: 60_000 });
  await page.evaluate((w, h) => window.__lab.init(w, h), Number(options.width), Number(options.height));
  const adapter = await page.evaluate(() => { const gl = document.querySelector('canvas').getContext('webgl2'); const e = gl.getExtension('WEBGL_debug_renderer_info'); return gl.getParameter(e.UNMASKED_RENDERER_WEBGL); });
  assert.match(adapter, /NVIDIA|AMD|Intel/, `hardware renderer required, got ${adapter}`);
  console.log('renderer', adapter);
  const all = await page.evaluate(() => window.__lab.archetypes);
  const wanted = options.archetypes ? options.archetypes.split(',') : all;
  for (const archetype of wanted) {
    assert.ok(all.includes(archetype), `unknown archetype ${archetype}`);
    const info = await page.evaluate((id, opts) => window.__lab.show(id, opts), archetype, { options: JSON.parse(process.env.R7_OPTIONS || '{}')[archetype] ?? {} });
    const lot = info.plan?.lot ?? LOTS[archetype] ?? [30, 30];
    const presets = base({ w: lot[0], d: lot[1], h: info.height, entrance: info.plan?.entrance ?? 0 });
    const override = CAMERAS[archetype] ?? {};
    for (const [shot, preset] of Object.entries(presets)) {
      if (options.shots && !options.shots.split(',').includes(shot)) continue;
      const baseView = { ...preset, ...(override[shot] ?? {}) };
      for (const tier of tiers) for (const hour of hours) {
        // MINIMAL draws 56 m (quality.js): pull the eye in towards the entrance so the shot shows what that tier shows at its range.
        let view = baseView;
        const [ex, ez] = Array.isArray(info.plan?.entrance) ? info.plan.entrance : [0, lot[1] / 2 - 4];
        const dx = baseView.eye[0] - ex, dz = baseView.eye[2] - ez, dist = Math.hypot(dx, dz);
        if (tier === 'MINIMAL' && dist > 38) { const k = 38 / dist; const eye = [ex + dx * k, Math.max(2.3, baseView.eye[1] * Math.max(k, 0.45)), ez + dz * k]; view = { ...baseView, eye, target: [baseView.target[0] + eye[0] - baseView.eye[0], Math.min(baseView.target[1], 16), baseView.target[2] + eye[2] - baseView.eye[2]] }; }
        if (shot === 'overview' && tier === 'HIGH') view = { ...view, clearFog: true };   // evidence only: the HIGH overview of a 100 m building would sit in the tier's fog (94-205 m)
        await page.evaluate((view, tier, hour) => { window.__lab.props(view); return window.__lab.setup(tier, hour); }, view, tier, hour);
        const stats = await page.evaluate(view => window.__lab.shoot(view), view);
        stats.facades = await page.evaluate(() => window.__lab.facades?.() ?? null);
        const file = `${archetype}-${shot}-${tier.toLowerCase()}-${hour < 18 ? 'day' : 'night'}.png`;
        await page.screenshot({ path: resolve(outDir, file) });
        rows.push({ archetype, shot, tier, hour, file, ...stats, info });
        console.log(file, JSON.stringify({ calls: stats.calls, tri: stats.triangles }));
      }
    }
  }
  if (errors.length) console.warn('page messages', [...new Set(errors)].slice(0, 12));
  rows.push({ errors });
} finally {
  await browser.close();
  await server.close();
}
await writeFile(resolve(outDir, 'shots.json'), JSON.stringify({ rows }, null, 2) + '\n');
console.log('wrote', outDir);
