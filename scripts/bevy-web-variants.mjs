// How long the browser takes to build variants of one of OpenCityBevy's shader programs, without the game. All of them are built at the
// same moment, each by a thread of its own, so that they have the same load beside them. Fragment shaders with the same vertex shader.
//   node scripts/gpu-run.mjs --local --timeout=3m -- node scripts/bevy-web-variants.mjs --vert=<file> <name>=<file.frag>.. [--out=<file.json>] [--one] [--hlsl=<folder>]
// --one: one after the other instead, with the processor time of each  --hlsl: also what the browser hands to Windows for each of them
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { cpus } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromeArgs, requireGpu } from './lib/chrome-args.mjs';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { vert: { type: 'string' }, out: { type: 'string' }, one: { type: 'boolean' }, hlsl: { type: 'string' } } });
requireGpu('The shader timing');
const main = dirname(resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim()));
const from = [root, main].find(dir => existsSync(join(dir, 'node_modules/puppeteer-core')));
const { default: puppeteer } = await import(new URL(`file:///${createRequire(join(from, 'package.json')).resolve('puppeteer-core').replaceAll('\\', '/')}`));
const vert = readFileSync(o.vert, 'utf8');
const programs = positionals.map(p => { const at = p.indexOf('='); return { name: p.slice(0, at), frag: readFileSync(p.slice(at + 1), 'utf8') }; });

const server = createServer((_, answer) => answer.writeHead(200, { 'content-type': 'text/html' }).end('<title>shaders</title>'));
await new Promise(done => server.listen(0, '127.0.0.1', done));
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 170_000, args: chromeArgs({ extra: ['--mute-audio'] }) });
try {
  const page = await browser.newPage();
  // The processor time of the browser's graphics process: other work on the machine stretches the clock's time, this hardly.
  const system = await browser.target().createCDPSession();
  await page.exposeFunction('spent', async () => (await system.send('SystemInfo.getProcessInfo')).processInfo.filter(p => /gpu/i.test(p.type)).reduce((sum, p) => sum + p.cpuTime, 0));
  // How many cores everything on the machine keeps busy, since the last time this was asked.
  const clock = () => cpus().reduce((sum, { times }) => ({ busy: sum.busy + times.user + times.sys + times.irq, all: sum.all + times.user + times.sys + times.irq + times.idle }), { busy: 0, all: 0 });
  let last = clock();
  await page.exposeFunction('busy', () => { const now = clock(), cores = (now.busy - last.busy) / (now.all - last.all) * cpus().length; last = now; return cores; });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const told = await page.evaluate(async ({ vert, programs, one, hlsl }) => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const side = gl.getExtension('KHR_parallel_shader_compile'), text = gl.getExtension('WEBGL_debug_shaders');
    const start = ({ name, frag }) => {
      const program = gl.createProgram(), since = performance.now(), shaders = [];
      for (const [kind, source] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]]) {
        const shader = gl.createShader(kind);
        gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
        shaders.push(shader);
      }
      gl.linkProgram(program);
      gl.flush();
      return { name, program, since, shaders };
    };
    const finish = async going => {
      while (going.some(g => !g.ms)) {
        for (const g of going) if (!g.ms && gl.getProgramParameter(g.program, side.COMPLETION_STATUS_KHR)) g.ms = performance.now() - g.since;
        await new Promise(on => setTimeout(on, 50));
      }
    };
    const going = [];
    if (one) for (const p of programs) { const before = await spent(); await busy(); going.push(start(p)); await finish(going); const g = going.at(-1); g.cpu = await spent() - before; g.others = await busy() - g.cpu / (g.ms / 1000); }
    else { going.push(...programs.map(start)); await finish(going); }
    return going.map(({ name, program, ms, cpu, others, shaders }) => ({ name, ms: Math.round(ms), cpu, others, ok: gl.getProgramParameter(program, gl.LINK_STATUS),
      log: gl.getProgramInfoLog(program) || shaders.map(s => gl.getShaderInfoLog(s)).join(''), hlsl: hlsl && text ? text.getTranslatedShaderSource(shaders[1]) : undefined }));
  }, { vert, programs, one: o.one, hlsl: Boolean(o.hlsl) });
  for (const t of told) {
    console.log(`${t.name.padEnd(14)} ${(t.ms / 1000).toFixed(1).padStart(6)} s${t.cpu === undefined ? '' : `, processor ${t.cpu.toFixed(1)} s, others ${t.others.toFixed(1)} cores`} ${t.ok ? '' : `FAILED ${t.log.slice(0, 600)}`}`);
    if (o.hlsl && t.hlsl) { mkdirSync(o.hlsl, { recursive: true }); writeFileSync(join(o.hlsl, `${t.name}.hlsl`), t.hlsl); }
    delete t.hlsl;
  }
  if (o.out) { mkdirSync(dirname(resolve(o.out)), { recursive: true }); writeFileSync(o.out, JSON.stringify(told, null, 1)); }
  if (told.some(t => !t.ok)) process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
