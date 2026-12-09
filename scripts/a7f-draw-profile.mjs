// A7f: what is in the HIGH driving draw list? Drives the perf-drive fixture with ArrowUp held, then wraps
// renderBufferDirect for a short window and groups every submission (scene and shadow pass) by scene path,
// geometry, material and transparency.
//   node scripts/a7f-draw-profile.mjs --dist dist --tier high --port 5611 [--query a7f=off] [--seconds 3]
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquirePatiently as acquireBuildLock } from './a7f-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const o = parseArgs({ options: { dist: { type: 'string', default: 'dist' }, tier: { type: 'string', default: 'high' },
  port: { type: 'string', default: '5611' }, query: { type: 'string', default: '' }, seconds: { type: 'string', default: '3' },
  out: { type: 'string' }, scenario: { type: 'string', default: 'drive' }, seed: { type: 'string', default: '1704' } } }).values;
const executablePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe']
  .find(existsSync);
const unlock = await acquireBuildLock(root);
const server = await preview({ root, build: { outDir: resolve(root, o.dist) }, preview: { host: '127.0.0.1', port: Number(o.port), strictPort: true } });
const browser = await puppeteer.launch({ executablePath, headless: true, defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  protocolTimeout: 75_000, args: chromeArgs({ uncapped: true, extra: ['--use-angle=d3d11'] }) });
try {
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('PAGEERROR', e.message));
  const url = new URL(server.resolvedUrls.local[0]);
  url.search = new URLSearchParams({ test: '1', perf: '1', debug: '1', trace: '1', quality: o.tier, seed: o.seed, ambient: 'on',
    ...Object.fromEntries(new URLSearchParams(o.query)) });
  await page.goto(url.href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, { timeout: 45_000, polling: 100 });
  await page.evaluate(() => window.__opencity.waitForActivation());
  await page.evaluate(name => { window.__opencityTest.run(name === 'walk' ? 'perf-walk' : 'perf-drive'); }, o.scenario);
  await page.click('#capture');
  await page.waitForFunction(() => document.pointerLockElement?.tagName === 'CANVAS', { timeout: 10_000, polling: 100 });
  await page.keyboard.down(o.scenario === 'walk' ? 'w' : 'ArrowUp');
  await page.evaluate(() => {
    window.__leg = setInterval(() => window.__opencityTest.benchmarkAction(), 2500);
  });
  await delay(7000);
  const result = await page.evaluate(async seconds => {
    const { renderer } = window.__opencityTrace;
    const original = renderer.renderBufferDirect;
    const groups = new Map();
    const materials = new Set();
    const geoms = new Set();
    const frames = new Set();
    let total = 0, shadowTotal = 0;
    const perFrame = new Map();
    const nameOf = object => object.name || (object.isInstancedMesh ? 'InstancedMesh' : object.isSkinnedMesh ? 'SkinnedMesh' : object.type);
    renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
      original.call(this, camera, scene, geometry, material, object, group);
      const shadow = scene === null;
      const frameNo = window.__opencity.getFrameCount();
      frames.add(frameNo);
      const f = perFrame.get(frameNo) ?? { scene: 0, shadow: 0 };
      f[shadow ? 'shadow' : 'scene']++;
      perFrame.set(frameNo, f);
      const chain = [];
      let node = object;
      while (node && !node.isScene) { chain.unshift(nameOf(node)); node = node.parent; }
      // Collapse numbered instances ("pedestrian-12", "traffic-1000003") so groups aggregate.
      const norm = text => text.replace(/\d+/g, '#');
      const path = chain.slice(0, 3).map(norm).join('/');
      const materialName = Array.isArray(material) ? 'multi' : (material.name || material.type);
      const key = [shadow ? 'SHADOW' : 'scene', path, object.isInstancedMesh ? `inst(${object.count})` : object.isSkinnedMesh ? 'skinned' : 'mesh',
        norm(object.geometry.name || object.geometry.type), norm(materialName) + (material.transparent ? ' [transparent' + (material.side === 2 ? ' double' : '') + (material.depthWrite ? ' dw' : '') + (object.receiveShadow ? ' rs' : '') + ']' : (object.receiveShadow ? ' [rs]' : ''))].join(' | ');
      const entry = groups.get(key) ?? { calls: 0, objects: new Set(), tris: 0 };
      entry.calls++;
      entry.objects.add(object.id);
      entry.tris += geometry.index ? geometry.index.count / 3 : geometry.attributes.position.count / 3;
      groups.set(key, entry);
      materials.add(material.uuid); geoms.add(geometry.uuid);
      total++; if (shadow) shadowTotal++;
    };
    try { await new Promise(resolve => setTimeout(resolve, seconds * 1000)); } finally { renderer.renderBufferDirect = original; }
    const n = frames.size || 1;
    const shadowFrames = [...perFrame.values()].filter(f => f.shadow > 0);
    const plain = [...perFrame.values()].filter(f => f.shadow === 0);
    const avg = (list, k) => list.length ? +(list.reduce((a, f) => a + f[k], 0) / list.length).toFixed(1) : null;
    const rows = [...groups].map(([key, v]) => ({ key, perFrame: +(v.calls / (key.startsWith('SHADOW') ? Math.max(1, shadowFrames.length) : n)).toFixed(2), objects: v.objects.size, trisPerFrame: Math.round(v.tris / n) }))
      .sort((a, b) => b.perFrame - a.perFrame);
    const roll = {};
    for (const r of rows) {
      const [pass, path] = r.key.split(' | ');
      const k = `${pass} ${path.split('/')[0]}`;
      roll[k] = +((roll[k] ?? 0) + r.perFrame).toFixed(2);
    }
    return { frames: n, shadowFrames: shadowFrames.length, sceneDrawsPlainFrames: avg(plain, 'scene'),
      sceneDrawsShadowFrames: avg(shadowFrames, 'scene'), shadowDrawsOnRefresh: avg(shadowFrames, 'shadow'), drawsPerFrame: +(total / n).toFixed(1), shadowDrawsPerFrame: +(shadowTotal / n).toFixed(1),
      distinctMaterials: materials.size, distinctGeometries: geoms.size, rollup: roll, rows,
      info: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures, programs: renderer.info.programs.length } };
  }, Number(o.seconds));
  const outDir = resolve(root, 'test-results/a7f');
  mkdirSync(outDir, { recursive: true });
  const path = o.out ?? resolve(outDir, `profile-${o.tier}-${o.scenario}${o.query ? '-' + o.query.replace(/[^\w=]/g, '_') : ''}.json`);
  writeFileSync(path, JSON.stringify(result, null, 1));
  console.log(`frames ${result.frames}, shadow-refresh frames ${result.shadowFrames}: scene draws plain ${result.sceneDrawsPlainFrames} / refresh ${result.sceneDrawsShadowFrames}, shadow draws on refresh ${result.shadowDrawsOnRefresh}`);
  console.log(`frames ${result.frames}, draws/frame ${result.drawsPerFrame} (shadow ${result.shadowDrawsPerFrame}), materials ${result.distinctMaterials}, geometries ${result.distinctGeometries}`);
  console.log(JSON.stringify(result.rollup, null, 1));
  for (const r of result.rows.slice(0, 45)) console.log(String(r.perFrame).padStart(7), String(r.objects).padStart(4), r.key);
  console.log('wrote', path);
} finally {
  await browser.close();
  server.httpServer.closeAllConnections();
  await new Promise(r => server.httpServer.close(r));
  unlock();
}
