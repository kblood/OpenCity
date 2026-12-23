// How long Chrome takes to build shader programs that bevy-web-probe.mjs saved, without the game: first each alone, then all at once, and then
// once more in the same page, which shows what the browser remembers.
//   node scripts/gpu-run.mjs --local --timeout=5m -- node scripts/bevy-web-shaders.mjs --from=<folder with NN.vert and NN.frag>[,<another>] [--only=03,07] [--hlsl=<folder>] [--together]
// --together leaves out the first part: sooner done, for comparing many of them. --hlsl writes what Chrome makes of each fragment shader for the graphics driver (on Windows that is Direct3D's language).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromeArgs, requireGpu } from './lib/chrome-args.mjs';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const { values: o } = parseArgs({ options: { from: { type: 'string' }, only: { type: 'string' }, hlsl: { type: 'string' }, together: { type: 'boolean' } } });
requireGpu('The shader probe');
const main = dirname(resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim()));
const from = [root, main].find(dir => existsSync(join(dir, 'node_modules/puppeteer-core')));
if (!from) throw new Error('puppeteer-core is not installed');
const { default: puppeteer } = await import(new URL(`file:///${createRequire(join(from, 'package.json')).resolve('puppeteer-core').replaceAll('\\', '/')}`));
const only = o.only?.split(',');
const programs = o.from.split(',').flatMap(dir => readdirSync(dir).filter(f => f.endsWith('.frag') && (!only || only.includes(f.slice(0, -5))))
  .map(f => ({ name: `${dir.split(/[\\/]/).at(-1)}/${f.slice(0, -5)}`, frag: readFileSync(join(dir, f), 'utf8'), vert: readFileSync(join(dir, f.replace(/frag$/, 'vert')), 'utf8') })));

const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
/** In a browser of its own each time, so that nothing is remembered from before. */
async function build(together) {
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 280_000, args: chromeArgs({ extra: ['--mute-audio'] }) });
  try {
    const page = await browser.newPage();
    return await page.evaluate(async (programs, together) => {
      const gl = document.createElement('canvas').getContext('webgl2'), side = gl.getExtension('KHR_parallel_shader_compile'), words = gl.getExtension('WEBGL_debug_shaders');
      const begin = ({ vert, frag }) => {
        const program = gl.createProgram();
        const shaders = [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]].map(([kind, text]) => { const s = gl.createShader(kind); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s); return s; });
        gl.linkProgram(program);
        return { program, shaders, since: performance.now() };
      };
      const end = ({ program, shaders }) => (gl.getProgramParameter(program, gl.LINK_STATUS) ? null : [gl.getProgramInfoLog(program), ...shaders.map(s => gl.getShaderInfoLog(s))].join(' ').slice(0, 600));
      const all = performance.now(), out = [];
      if (!together) for (const p of programs) { const since = performance.now(), b = begin(p), error = end(b); out.push({ name: p.name, ms: performance.now() - since, error, hlsl: words?.getTranslatedShaderSource(b.shaders[1]) }); }
      else {
        const going = programs.map(p => ({ name: p.name, ...begin(p) }));
        while (going.some(g => !g.ms)) {
          for (const g of going) if (!g.ms && (!side || gl.getProgramParameter(g.program, side.COMPLETION_STATUS_KHR))) g.ms = performance.now() - g.since;
          await new Promise(done => setTimeout(done, 10));
        }
        for (const g of going) out.push({ name: g.name, ms: g.ms, error: end(g) });
      }
      const ms = performance.now() - all, again = performance.now();
      for (const p of programs) end(begin(p));
      return { side: !!side, ms, again: performance.now() - again, out };
    }, programs, together);
  } finally { await browser.close().catch(() => {}); }
}
let failed = false;
for (const together of o.together ? [true] : [false, true]) {
  const { side, ms, again, out } = await build(together);
  console.log(`${together ? `all at once${side ? '' : ' (this browser cannot)'}` : 'one by one'}: ${(ms / 1000).toFixed(2)} s; once more ${(again / 1000).toFixed(2)} s`);
  for (const { name, ms, error, hlsl } of out) {
    console.log(`  ${name}  ${Math.round(ms)} ms${error ? `  FAILED: ${error}` : ''}`);
    failed ||= !!error;
    if (o.hlsl && hlsl) { mkdirSync(o.hlsl, { recursive: true }); writeFileSync(join(o.hlsl, `${name.replace('/', '-')}.hlsl`), hlsl); }
  }
}
process.exitCode = failed ? 1 : 0;
