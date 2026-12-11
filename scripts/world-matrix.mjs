// R7-8b: run smokes in both worlds, one after the other, and print a pass/fail matrix.
//   node scripts/gpu-run.mjs --lane=r7-8b -- npx vite build '&&' node scripts/world-matrix.mjs --scripts=b9-buildings-smoke,combat-smoke --worlds=legacy,real
//   --scripts=a,b,c       script names under scripts/ (no .mjs)
//   --worlds=legacy,real  default both
//   --timeout=420         seconds a single run may take before its own process is killed
//   --out=test-results/world-matrix
//   --soft                report only: exit 0 even when a run failed (chain several of these in one farm job)
//   --args="--life-only"  extra arguments for every run (one segment of a long smoke); the log name gets a suffix from them
// Each run is `node scripts/<name>.mjs --world=<world>` (the world also goes in OPENCITY_WORLD and OPENCITY_B10_WORLD), its output kept in <out>/<name>.<world>.log.
// Only the child this script started is ever killed, by its recorded pid. Exit 1 if any run failed.
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values } = parseArgs({ options: { scripts: { type: 'string' }, worlds: { type: 'string', default: 'legacy,real' }, timeout: { type: 'string', default: '420' }, out: { type: 'string', default: 'test-results/world-matrix' }, soft: { type: 'boolean' }, args: { type: 'string', default: '' } } });
if (!values.scripts) { console.error('--scripts=a,b,c is required'); process.exit(2); }
const scripts = values.scripts.split(','), worlds = values.worlds.split(',');
const extra = values.args.split(/\s+/).filter(Boolean);
const suffix = extra.length ? '.' + extra.join('').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') : '';
const out = resolve(root, values.out);
await mkdir(out, { recursive: true });

const rows = [];
for (const name of scripts) {
  const row = { script: name + (extra.length ? ' ' + extra.join(' ') : '') };
  for (const world of worlds) {
    const log = createWriteStream(resolve(out, `${name}${suffix}.${world}.log`));
    const started = Date.now();
    const child = spawn(process.execPath, [`scripts/${name}.mjs`, `--world=${world}`, ...extra], { windowsHide: true, cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, OPENCITY_WORLD: world, OPENCITY_B10_WORLD: world } });
    child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, Number(values.timeout) * 1000);
    const code = await new Promise(done => { child.on('exit', c => done(c ?? -1)); child.on('error', () => done(-2)); });
    clearTimeout(timer);
    log.end();
    row[world] = { code, ok: code === 0, timedOut, seconds: Math.round((Date.now() - started) / 1000) };
    console.log(`${name} ${world}: ${code === 0 ? 'PASS' : timedOut ? 'TIMEOUT' : 'FAIL ' + code} (${row[world].seconds} s)`);
  }
  rows.push(row);
  await writeFile(resolve(out, 'matrix.json'), JSON.stringify({ worlds, rows }, null, 1));
}
await writeFile(resolve(out, 'matrix.json'), JSON.stringify({ worlds, rows }, null, 1));
console.log('\nsmoke'.padEnd(34) + worlds.map(w => w.padEnd(10)).join(''));
for (const row of rows) console.log(row.script.padEnd(33) + worlds.map(w => (row[w].ok ? 'pass' : row[w].timedOut ? 'timeout' : 'FAIL').padEnd(10)).join(''));
process.exit(values.soft || rows.every(row => worlds.every(w => row[w].ok)) ? 0 : 1);
