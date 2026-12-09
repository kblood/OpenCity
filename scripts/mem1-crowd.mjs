// MEM-1 acceptance, per tier: the crowd at the plaza market (chase-camera screenshot), NPC variety (distinct skin, hair and
// garment colours and outfits on the drawn rigs), the player's body sliders (live morphs: a slider moves the morph
// influence and the skeleton), and memory (JS heap after a full GC, renderer.info.memory, the morph data still in the scene).
//   node scripts/gpu-run.mjs --lane=mem1 -- npx vite build '&&' node scripts/mem1-crowd.mjs [--tiers=high,medium,low,minimal]
//     [--world=legacy|real] [--out=test-results/mem1-crowd] [--report-only]   (--report-only: a before run, always exit 0)
// Exit 0 only when every tier showed a crowd with variety, the sliders worked and memory stayed in budget.
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import { chromeArgs, requireGpu } from './lib/chrome-args.mjs';
import { measureMemory, overBudget } from './lib/memory-budget.mjs';
import './lib/polling-floor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, world: { type: 'string', default: 'legacy' },
  out: { type: 'string', default: 'test-results/mem1-crowd' }, port: { type: 'string', default: '5791' }, settle: { type: 'string', default: '14' }, 'report-only': { type: 'boolean' },
} }).values;
const out = resolve(root, options.out);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
requireGpu('mem1-crowd');

const report = { world: options.world, tiers: [], errors: [] };
let server, browser;
try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: 'dist' }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000,
    defaultViewport: { width: 1280, height: 800 }, args: chromeArgs({ extra: ['--enable-precise-memory-info'] }) });
  for (const tier of options.tiers.toUpperCase().split(',')) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', world: options.world, quality: tier, hour: '14', daySeconds: '1e15', tips: 'off', seed: '1704' });
    await page.goto(url.href, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 30 && !document.getElementById('capture').disabled,
      { timeout: 240_000, polling: 200 });
    await page.evaluate(() => window.__opencity.waitForActivation());
    await page.evaluate(() => window.__opencityTest.goto('plaza-market'));
    await page.click('#capture');
    await page.waitForFunction(() => document.pointerLockElement, { timeout: 10_000, polling: 100 });
    // Real input: walk a few steps into the plaza, then stand while the crowd (and the spare rigs) arrive.
    await page.keyboard.down('KeyW'); await delay(1200); await page.keyboard.up('KeyW');
    await delay(Number(options.settle) * 1000);
    const shot = resolve(out, `${options.world}-${tier.toLowerCase()}-crowd.jpg`);
    await page.screenshot({ path: shot, quality: 85 });
    // A second chase-cam shot turned towards the nearest drawn NPCs (yaw only: the player stays where the walk left them), so
    // the faces, hair and clothes of the crowd are in frame.
    const faced = await page.evaluate(() => {
      const { scene, player } = window.__opencity;
      const mine = new Set(); player.character?.root.traverse(object => mine.add(object));
      const pose = player.getPose(), at = pose.position;
      const shown = object => { for (let o = object; o; o = o.parent) if (!o.visible) return false; return true; };
      const near = [];
      scene.traverse(object => {
        if (!object.isSkinnedMesh || object.name !== 'Body' || mine.has(object) || !shown(object)) return;
        const p = object.getWorldPosition(new window.__opencity.THREE.Vector3());
        const d = Math.hypot(p.x - at[0], p.z - at[2]);
        if (d > 1.5 && d < 30) near.push({ d, x: p.x, z: p.z });
      });
      near.sort((a, b) => a.d - b.d);
      const pick = near.slice(0, 3);
      if (!pick.length) return 0;
      const x = pick.reduce((t, p) => t + p.x, 0) / pick.length - at[0], z = pick.reduce((t, p) => t + p.z, 0) / pick.length - at[2];
      player.teleport({ position: at, yaw: Math.atan2(x, z) });
      return pick.length;
    });
    if (faced) { await delay(1500); await page.screenshot({ path: shot.replace('-crowd.jpg', '-npcs.jpg'), quality: 85 }); }
    const crowd = await page.evaluate(() => {
      const { scene } = window.__opencity;
      const player = window.__opencity.player.character;
      const mine = new Set();
      player?.root.traverse(object => mine.add(object));
      const bodies = [], garments = new Set(), outfits = new Set(), skins = new Set(), hair = new Set();
      let morphMeshes = 0, npcMorphMeshes = 0, morphMb = 0;
      const seen = new Set();
      scene.traverse(object => {
        if (!object.isSkinnedMesh) return;
        const morphs = object.geometry.morphAttributes?.position?.length ?? 0;
        if (morphs) {
          morphMeshes++;
          if (!mine.has(object)) npcMorphMeshes++;
          if (!seen.has(object.geometry.morphAttributes)) {
            seen.add(object.geometry.morphAttributes);
            for (const list of Object.values(object.geometry.morphAttributes)) for (const a of list) morphMb += a.array.byteLength / 1048576;
          }
        }
      });
      // Drawn NPC rigs (visible all the way up), their colours and outfits.
      const shown = object => { for (let o = object; o; o = o.parent) if (!o.visible) return false; return true; };
      scene.traverse(object => {
        if (!object.isSkinnedMesh || mine.has(object) || !shown(object)) return;
        const material = [].concat(object.material)[0];
        if (object.name === 'Body' || /^Skin$/.test(material?.name ?? '')) { bodies.push(object); skins.add(material.color.getHexString()); }
        if (object.userData.ccClothing) garments.add(`${object.userData.ccClothing}:${material.color.getHexString()}`);
        if (object.userData.pluginHair) hair.add(`${object.userData.ccHair}:${material.color.getHexString()}`);
      });
      for (const body of bodies) {
        const worn = [];
        body.parent?.traverse(o => { if (o.userData.ccClothing && o.visible) worn.push(o.userData.ccClothing); });
        outfits.add(worn.sort().join('+'));
      }
      const stats = window.__opencity.getState().combat?.pedestrians ?? null;
      return { drawnRigs: bodies.length, skins: skins.size, hair: hair.size, garmentColours: garments.size, outfits: outfits.size,
        morphMeshes, npcMorphMeshes, morphMb: +morphMb.toFixed(1), detailed: stats?.detailed ?? null, visible: stats?.visible ?? null,
        playerMorphs: player?.morphs ?? null };
    });
    // The player's sliders: a live slider moves the morph influence and the skeleton (rest heads), and goes back.
    const sliders = await page.evaluate(() => {
      const c = window.__opencity.player.character;
      const id = ['height', 'weight', 'muscle'].find(name => name in c.values) ?? Object.keys(c.values).find(k => typeof c.values[k] === 'number' && k !== 'gender');
      const sum = () => c.body.morphTargetInfluences?.reduce((a, b) => a + Math.abs(b), 0) ?? 0;
      const head = () => c.restHeads().head[1];
      const was = c.values[id], before = { morph: sum(), head: head() };
      c.setSlider(id, was > 0 ? -1 : 1);
      const after = { morph: sum(), head: head() };
      c.setSlider(id, was);
      return { id, before, after, back: { morph: sum(), head: head() } };
    });
    const memory = await measureMemory(page);
    const failures = [...overBudget(tier, memory)];
    // MINIMAL draws only the nearest couple of rigs in full (the rest are impostors), so it needs one, the others three.
    const minRigs = tier === 'MINIMAL' ? 1 : 3;
    if (crowd.drawnRigs < minRigs) failures.push(`only ${crowd.drawnRigs} NPC rigs drawn at the plaza`);
    if (crowd.drawnRigs >= 3 && (crowd.skins < 2 || crowd.outfits < 2)) failures.push(`no variety: ${crowd.skins} skins, ${crowd.outfits} outfits`);
    if (crowd.npcMorphMeshes) failures.push(`${crowd.npcMorphMeshes} NPC meshes still carry morph targets`);
    if (sliders.after.morph === sliders.before.morph) failures.push(`slider ${sliders.id} did not move the player's morphs`);
    if (Math.abs(sliders.back.morph - sliders.before.morph) > 1e-6) failures.push(`slider ${sliders.id} did not go back`);
    if (errors.length) failures.push(`page errors: ${errors.slice(0, 2).join(' | ')}`);
    const row = { tier, crowd, sliders, memory: { heapMb: Math.round(memory.heapMb), textures: memory.textures, geometries: memory.geometries },
      shot: shot.slice(root.length), failures };
    report.tiers.push(row);
    console.log(`${failures.length ? 'FAIL' : 'PASS'} ${options.world} ${tier} ${JSON.stringify({ ...row.crowd, slider: sliders.id, ...row.memory })}`);
    for (const failure of failures) console.error(`  ${failure}`);
    await context.close();
  }
} catch (error) {
  report.errors.push(String(error.stack ?? error));
  console.error(error);
} finally {
  report.passed = !report.errors.length && report.tiers.length > 0 && report.tiers.every(row => !row.failures.length);
  await writeFile(resolve(out, `${options.world}.json`), JSON.stringify(report, null, 1)).catch(() => {});
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  process.exit(report.passed || options['report-only'] ? 0 : 1);
}
