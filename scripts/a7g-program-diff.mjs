// A7g: which program parameters does a first impact need that the activation warm-up did not compile?
//   OPENCITY_SMOKE_GPU=1 node scripts/a7g-program-diff.mjs --build=test-results/a7g/dist-cand2 [--tier=HIGH] [--hour=22]
// Waits for activation, damages a staged Aster through the money fixture, renders, and prints each new program
// next to the warmed program of the same name, with the differing cacheKey fields.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const { values: opt } = parseArgs({ options: { build: { type: 'string' }, tier: { type: 'string', default: 'HIGH' },
  hour: { type: 'string', default: '15' }, weather: { type: 'string' }, port: { type: 'string', default: '5612' } } });
const root = fileURLToPath(new URL('../', import.meta.url));
const lockRoot = process.env.OPENCITY_LOCK_ROOT ?? resolve(root, '../../OpenCity');
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
if (!existsSync(resolve(root, opt.build, 'index.html')) || process.env.OPENCITY_SMOKE_GPU !== '1') throw new Error('build + GPU');
const release = await acquireBuildLock(lockRoot, { timeoutMs: 60 * 60_000 });
let server, browser;
try {
  server = await preview({ root, logLevel: 'warn', build: { outDir: opt.build }, preview: { host: '127.0.0.1', port: Number(opt.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11'], defaultViewport: { width: 1280, height: 800 } });
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('pageerror', e.message));
  page.on("console", m => { if (m.text().startsWith("A7G") || m.type() === "error") console.log("console", m.type(), m.text().slice(0, 1500)); });
  const query = new URLSearchParams({ test: '1', debug: '1', physics: 'jolt', quality: opt.tier, seed: '1704', hour: '15',
    daySeconds: '1e10', ambient: 'on', trace: '1' });
  await page.goto(new URL('?' + query, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, { timeout: 90000 });
  await page.click('#capture');
  await page.evaluate(() => window.__opencity.waitForActivation());
  if (opt.hour !== '15' || opt.weather) await page.evaluate(env => window.__opencityTest.setEnvironment(env), { hour: Number(opt.hour), weather: opt.weather ?? 'clear' });
  await delay(1500);
  const keys = () => page.evaluate(() => window.__opencityTrace.renderer.info.programs.map(p => ({ id: p.id, name: p.name, key: p.cacheKey })));
  const before = await keys();
  const car = await page.evaluate(() => {
    const t = window.__opencityTest;
    t.run('vehicle', { modelId: 'aster_sedan' });
    return t.spawnCar([-2.8, .025, -107], { yaw: 0, paint: '#2d4664', modelId: 'aster_sedan' });
  });
  await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), car);
  await page.waitForFunction(() => !document.getElementById('vehicle-prompt').hidden, { timeout: 12000 });
  await page.keyboard.press('f');
  await page.waitForFunction(id => window.__opencityTest.player().car === id, { timeout: 14000 }, car);
  await delay(2500);
  const mid = await keys();
  const other = await page.evaluate(() => window.__opencityTest.spawnCar([-2.8, .025, -37], { yaw: 0, modelId: 'vireo_coupe' }))
    .catch(() => page.evaluate(() => window.__opencityTest.spawnCar([-2.8, .025, -37], { yaw: 0, modelId: 'vireo_coupe' })));
  console.log('target car', other);
  await delay(1500);
  const staged = await keys();
  report(mid, staged, 'target');
  console.log('pristine', JSON.stringify(await page.evaluate(() => { const out = []; window.__opencityTrace.scene.traverse(o => { if (!o.isMesh) return; for (const m of [o.material].flat()) if (m && /Lamp_Lens/.test(m.name)) out.push([o.name, m.name, m.opacity, m.transparent, m.transmission, Boolean(o.geometry.attributes.uv), m.uuid.slice(0,6)]); }); return out.slice(0, 20); })));
  await page.keyboard.down('w');
  await delay(9000);
  await page.keyboard.up('w');
  await delay(2000);
  console.log('impacts', JSON.stringify(await page.evaluate(() => window.__opencity.getDriveState().impacts)).slice(0, 300));
  console.log('lens', JSON.stringify(await page.evaluate(() => { const out = []; window.__opencityTrace.scene.traverse(o => { if (!o.isMesh) return; for (const m of [o.material].flat()) if (m && /Lamp_Lens|Glass_Laminated|Carpet|Paint_Deep/.test(m.name) && m.map) { const chain = []; for (let p = o; p && chain.length < 6; p = p.parent) chain.push(p.name); out.push({ mat: m.name, map: m.map.name || m.map.uuid.slice(0, 8), img: m.map.image?.width, chain: chain.join('<'), transparent: m.transparent }); } }); return out.slice(0, 12); })));
  console.log('tree', JSON.stringify(await page.evaluate(() => { let car; window.__opencityTrace.scene.traverse(o => { if (o.name === 'Body_Mesh_7') car ??= o; }); if (!car) return null; let root = car; while (root.parent && root.name !== 'Vireo_Coupe') root = root.parent; const names = ['Glass_Windshield','Glass_Quarter_L','Glass_Rear','Glass_Door_FL','Lamp_Head_L','Body']; return names.map(n => { const node = root.getObjectByName(n); if (!node) return n + ':missing'; const kids = []; node.traverse(m => { if (m.isMesh) kids.push(m.name + '/' + [m.material].flat().map(x => x.name).join('+')); }); return n + ':' + node.type + ' -> ' + kids.slice(0, 8).join(' '); }); })));
  mid.splice(0, mid.length, ...staged);
  const after = await keys();
  function report(from, to, label) {
    const seen = new Set(from.map(p => p.id));
    for (const p of to.filter(p => !seen.has(p.id))) {
      const sibling = from.filter(q => q.name === p.name);
      const a = p.key.split(',');
      const diffs = sibling.map(q => { const b = q.key.split(','); return a.map((v, i) => v !== b[i] ? `${i}:${b[i]}→${v}` : null).filter(Boolean); })
        .sort((x, y) => x.length - y.length)[0];
      console.log(`${label} ${p.name} [${p.key.split(',').slice(0, 3).join(' ').slice(0, 60)}]: ${sibling.length ? 'closest warmed differs at ' + JSON.stringify(diffs?.slice(0, 12)) : 'no warmed program of that name'}`);
      if (!sibling.length) console.log('   key', p.key.slice(0, 400));
      for (const q of sibling.filter(q => q.key.split(',')[9] === a[9])) { const b = q.key.split(','); console.log('   same-map sibling differs', JSON.stringify(a.map((v, i) => v !== b[i] ? i + ':' + b[i] + '→' + v : null).filter(Boolean))); }
      if (label === 'damage') console.log('   newkey', p.key);
    }
  };
  console.log('programs', before.length, mid.length, after.length);
  report(before, mid, 'spawn');
  report(mid, after, 'damage');
} finally {
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  release();
}
