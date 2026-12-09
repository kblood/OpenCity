#!/usr/bin/env node
// S1 gunshot A/B renders: old and new shots rendered through the real Web Audio graph (an OfflineAudioContext in headless
// Chrome), so the files are what the game's mixer outputs, not a separate simulation. No GPU needed.
//
//   node scripts/s1-gunshot-ab.mjs [--gs <GameSystems dir>] [--out test-results/s1-ab/raw]
//
// OLD = the shot cue master played before S1 (src/game/sound/recipes.js at HEAD: 'shot' for pistols, 'rifle' for the
// carbine; W2's branch added 'shotgun', 'shot-suppressed' and 'rifle-suppressed' and pitched 'shot'/'rifle' for magnum,
// SMG and heavy rifles, used here for those classes), through the old pool chain: gain 0.55 x weapons 0.8 x master 0.7,
// distance gain 1/d (refDistance 1, rolloff 1, stereo pan), then the pool's default DynamicsCompressor (MEDIUM tier).
// Before S1, NPC and police gunfire played no sound at all; the OLD distance rows show what the old cue would have done.
// NEW = GameSystems gunshot-audio: the layered player on the weapons bus, the master limiter, the environment tails.
//
// Writes <out>/<class>.json (segments of float PCM as base64 little-endian) for tools/s1_ab_report.py, plus limiter and
// cost measurements in <out>/measure.json.
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const gs = arg('--gs', null);
const out = resolve(root, arg('--out', 'test-results/s1-ab/raw'));
const ext = gs ? join(gs, 'extensions/gunshot-audio') : join(root, 'src/vendor/extensions/gunshot-audio');
const catalogPath = gs ? join(gs, 'extensions/weapons/catalog.json') : join(root, 'src/vendor/extensions/weapons/catalog.json');
const sounds = gs ? join(gs, 'audio/gunshots') : join(root, 'public/gunshot-audio');
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = Number(process.env.OPENCITY_S1_PORT ?? 5581);

// The pre-S1 shot cues, from git (so the OLD side stays the old code even after this lane changes the files).
const oldFile = path => execFileSync('git', ['show', `38f8ac3:${path}`], { cwd: root, encoding: 'utf8' });
const oldSynthesis = oldFile('src/game/sound/synthesis.js');
const oldRecipes = oldFile('src/game/sound/recipes.js') + `
// W2 branch (w2/weapons bfbe0d3) recipes for the classes master did not have yet.
recipes['shot-suppressed'] = [[.02,1900,.32,true,0,'bandpass'],[.06,420,.28,true,.004,'lowpass'],[.012,3600,.14,true,.018,'highpass']];
recipes['rifle-suppressed'] = [[.024,1500,.38,true,0,'bandpass'],[.08,330,.33,true,.004,'lowpass'],[.014,3100,.16,true,.022,'highpass']];
recipes.shotgun = [[.034,3100,.95,true,0,'highpass'],[.21,380,.6,true,.01,'lowpass'],[.16,70,.82,false,0,'lowpass']];
`;
const MIME = { '.js': 'text/javascript', '.json': 'application/json', '.ogg': 'audio/ogg', '.html': 'text/html' };

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    let body;
    if (url.pathname === '/favicon.ico') { res.writeHead(204).end(); return; }
    if (url.pathname === '/') body = '<!doctype html><title>s1</title>';
    else if (url.pathname === '/old/synthesis.js') body = oldSynthesis;
    else if (url.pathname === '/old/recipes.js') body = oldRecipes;
    else if (url.pathname === '/catalog.json') body = await readFile(catalogPath);
    else if (url.pathname.startsWith('/gs/')) body = await readFile(join(ext, url.pathname.slice(4)));
    else if (url.pathname.startsWith('/audio/')) body = await readFile(join(sounds, url.pathname.slice(7)));
    else { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': MIME[extname(url.pathname)] ?? 'text/html' }).end(body);
  } catch { res.writeHead(404).end(); }
});

// Class -> [catalog sound kind, loudness, old cue, old rate, rounds, interval s]
const CLASSES = {
  pistol: ['pistol', 35, 'shot', 1, 1, 0], revolver: ['revolver', 45, 'shot', .82, 1, 0], smg: ['smg', 36, 'shot', 1.08, 5, .075],
  rifle: ['rifle', 45, 'rifle', 1, 4, .1], shotgun: ['shotgun', 50, 'shotgun', 1, 1, 0], sniper: ['sniper', 70, 'rifle', .8, 1, 0],
  'suppressed-pistol': ['suppressed-pistol', 10.5, 'shot-suppressed', 1, 1, 0],
  'suppressed-rifle': ['suppressed-rifle', 18, 'rifle-suppressed', 1, 4, .1],
};
// Segment distances: own shot, 30 m in a street, a far shot (6 L) in the open.
const segments = cls => [{ label: 'own', distance: 0, env: 'street' }, { label: '30 m street', distance: 30, env: 'street' },
  { label: `${Math.round(CLASSES[cls][1] * 6)} m open`, distance: CLASSES[cls][1] * 6, env: 'open' }];

async function main() {
  await mkdir(out, { recursive: true });
  await new Promise(done => server.listen(port, '127.0.0.1', done));
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); if (process.env.S1_DEBUG) console.log('[page]', message.text()); });
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.addScriptTag({ type: 'module', content: `
      import { renderCue } from '/old/synthesis.js';
      import { createGunshotPlayer, createMasterLimiter, environmentFromProbes } from '/gs/index.js';
      const catalog = await (await fetch('/catalog.json')).json();
      const profiles = catalog.soundProfiles;
      const SR = 48000;
      const ENV = { street: environmentFromProbes({ walls: [11, null, 11, null] }), open: environmentFromProbes({ walls: [null, null, null, null] }) };
      let seed = 1;
      const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
      const where = d => d ? [d * Math.sin(0.5), 1.4, -d * Math.cos(0.5)] : null;
      const b64 = f32 => { const u8 = new Uint8Array(f32.buffer); let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768)); return btoa(s); };
      function chain(ctx, mode) {
        const master = ctx.createGain(); master.gain.value = 0.7;
        const bus = ctx.createGain(); bus.gain.value = 0.8; bus.connect(master);
        if (mode === 'old') { const comp = ctx.createDynamicsCompressor(); master.connect(comp); comp.connect(ctx.destination); return { bus }; }
        if (mode === 'raw') { master.connect(ctx.destination); return { bus }; }
        const limiter = createMasterLimiter(ctx); master.connect(limiter.input); limiter.output.connect(ctx.destination);
        return { bus, limiter };
      }
      window.render = async ({ mode, kind, loudness, cue, rate, rounds, interval, distance, env, seconds, tier = 'mid' }) => {
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * seconds), SR);
        const { bus } = chain(ctx, mode);
        if (mode === 'old') {
          const buffer = await ctx.decodeAudioData(renderCue(cue));
          for (let i = 0; i < rounds; i++) {
            const src = ctx.createBufferSource(); src.buffer = buffer; src.playbackRate.value = rate;
            const gain = ctx.createGain(); gain.gain.value = 0.55 * (distance > 1 ? 1 / distance : 1);
            const pan = ctx.createStereoPanner(); pan.pan.value = distance ? Math.sin(0.5) : 0;
            src.connect(gain); gain.connect(pan); pan.connect(bus); src.start(0.05 + i * interval);
          }
        } else {
          seed = 7 + rounds;
          const player = createGunshotPlayer({ profiles, random, load: f => fetch('/audio/' + f).then(r => r.arrayBuffer()) });
          player.attach(ctx, bus); player.setQuality(tier); player.setEnvironment(ENV[env]);
          player.setListener([0, 1.6, 0], [0, 0, -1]);
          await player.preload([kind]);
          for (let i = 0; i < rounds; i++) player.fire({ sound: { kind, loudness }, position: where(distance), own: !distance, at: 0.05 + i * interval });
        }
        const buf = await ctx.startRendering();
        return [b64(buf.getChannelData(0)), b64(buf.getChannelData(1))];
      };
      // A firefight: the player's rifle on auto plus 30 NPC/police shots from 3 to 150 m, all within 3 s.
      window.firefight = async (mode, tier = 'mid') => {
        const ctx = new OfflineAudioContext(2, SR * 5, SR);
        const { bus, limiter } = chain(ctx, mode);
        seed = 99;
        const player = createGunshotPlayer({ profiles, random, load: f => fetch('/audio/' + f).then(r => r.arrayBuffer()) });
        player.attach(ctx, bus); player.setQuality(tier); player.setEnvironment(ENV.street); player.setListener([0, 1.6, 0], [0, 0, -1]);
        await player.preload(['rifle', 'pistol', 'shotgun', 'smg']);
        for (let i = 0; i < 30; i++) player.fire({ sound: { kind: 'rifle', loudness: 45 }, own: true, at: 0.1 + i * 0.1 });
        const kinds = ['pistol', 'shotgun', 'smg', 'pistol'];
        for (let i = 0; i < 30; i++) {
          const d = 3 + random() * 147, a = random() * 6.28;
          player.fire({ sound: { kind: kinds[i % 4], loudness: 40 }, position: [d * Math.cos(a), 1.4, d * Math.sin(a)], at: 0.1 + random() * 2.9 });
        }
        const t0 = performance.now();
        const buf = await ctx.startRendering();
        const renderMs = performance.now() - t0;
        let peak = 0;
        for (const ch of [buf.getChannelData(0), buf.getChannelData(1)]) for (const v of ch) peak = Math.max(peak, Math.abs(v));
        return { peak, peakDb: 20 * Math.log10(peak), renderMs, stats: player.stats(), audioSeconds: 5 };
      };
      // Audio-thread cost as a steady state: K shots held live for 10 s (each layer's buffer looped) in the node layout the
      // player builds on each tier (S1 player.js), against the same context with none. Gives the audio-thread load of
      // one live shot; a real shot is live for ~0.2-0.6 s dry and ~1.5-2.5 s of tail. 'old' is the pre-S1 cue
      // (one source, gain and stereo panner). JS cost of fire() comes from the player's own stats in the firefight.
      window.cost = async (tier, K, mode = 'new') => {
        const SECONDS = 10;
        const decode = async (ctx, file) => ctx.decodeAudioData(await (await fetch('/audio/' + file)).arrayBuffer());
        const time = async n => {
          const ctx = new OfflineAudioContext(2, SR * SECONDS, SR);
          const { bus } = chain(ctx, 'new');
          const loop = (buffer, into, gain = 0.05) => {
            const src = ctx.createBufferSource(); src.buffer = buffer; src.loop = true;
            const g = ctx.createGain(); g.gain.value = gain; src.connect(g); g.connect(into); src.start(0);
          };
          if (mode === 'old') {
            const cue = await ctx.decodeAudioData(renderCue('shot'));
            for (let i = 0; i < n; i++) { const pan = ctx.createStereoPanner(); pan.pan.value = 0.3; pan.connect(bus); loop(cue, pan); }
          } else {
            const [crack, body, mech, tail] = await Promise.all(['crack_rifle_01.ogg', 'body_rifle_01.ogg', 'mech_carrier_01.ogg', 'tail_street_02.ogg'].map(f => decode(ctx, f)));
            const limits = { minimal: [false, false, false], low: [false, false, false], mid: [true, true, false], high: [true, true, true] }[tier];
            const [mechOn, filterOn, hrtf] = limits;
            for (let i = 0; i < n; i++) {
              const dry = ctx.createGain();
              let head = dry;
              if (filterOn) { const f = ctx.createBiquadFilter(); f.frequency.value = 9000; dry.connect(f); head = f; }
              const pan = hrtf ? Object.assign(ctx.createPanner(), { panningModel: 'HRTF' }) : ctx.createStereoPanner();
              if (hrtf) pan.positionX.value = 3 + i; else pan.pan.value = 0.3;
              head.connect(pan); pan.connect(bus);
              loop(crack, dry); loop(body, dry); if (mechOn) loop(mech, dry);
              const lp = ctx.createBiquadFilter(); lp.frequency.value = 5000; lp.connect(bus); loop(tail, lp);
            }
          }
          const t0 = performance.now(); await ctx.startRendering();
          return performance.now() - t0;
        };
        const base = await time(0), loaded = await time(K);
        const perShot = (loaded - base) / K / (SECONDS * 1000);
        return { tier, mode, live: K, baseMs: base, loadedMs: loaded, loadPerLiveShot: perShot, renderSeconds: SECONDS };
      };
      window.ready = true;
    ` });
    await page.waitForFunction('window.ready === true', { timeout: 30000 });
    for (const [cls, [kind, loudness, cue, rate, rounds, interval]] of Object.entries(process.argv.includes('--cost-only') ? {} : CLASSES)) {
      const rows = [];
      for (const seg of segments(cls)) {
        const seconds = seg.env === 'open' ? 4.2 : 2.6;
        for (const mode of ['old', 'new']) {
          const pcm = await page.evaluate(o => window.render(o), { mode, kind, loudness, cue, rate, rounds, interval, distance: seg.distance, env: seg.env, seconds });
          rows.push({ mode, ...seg, seconds, pcm });
        }
      }
      await writeFile(join(out, `${cls}.json`), JSON.stringify({ class: cls, kind, loudness, cue, rate, rounds, sampleRate: 48000, rows }));
      console.log('rendered', cls);
    }
    const measure = { firefight: {}, cost: [] };
    const costShots = Number(process.env.S1_COST_SHOTS ?? 24);
    for (const mode of ['raw', 'new']) for (const tier of ['mid', 'minimal']) measure.firefight[`${mode}-${tier}`] = await page.evaluate((m, t) => window.firefight(m, t), mode, tier);
    for (const tier of ['high', 'mid', 'low', 'minimal']) measure.cost.push(await page.evaluate((t, n) => window.cost(t, n), tier, costShots));
    measure.cost.push(await page.evaluate(n => window.cost('mid', n, 'old'), costShots));
    measure.errors = errors;
    await writeFile(join(out, 'measure.json'), JSON.stringify(measure, null, 2));
    console.log(JSON.stringify(measure, null, 2));
  } finally {
    await browser.close();
    server.close();
  }
  if (errors.length) { console.error(errors); process.exitCode = 1; }
}
if (!existsSync(ext)) throw new Error('gunshot-audio not found at ' + ext + ' (sync first, or pass --gs)');
await main();
