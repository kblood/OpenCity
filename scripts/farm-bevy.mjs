#!/usr/bin/env node
// Builds and tests a pushed OpenCityBevy branch or commit on the Linux farm machines, nothing on this PC:
//
//   node scripts/farm-bevy.mjs <branch|commit> [--lenovo=fmt,clippy,test|none] [--mint=build,smoke|none] [--n09=build,smoke]
//
// Two machines against each other (docs/COOP.md), the other half started by hand: --mint=none --lenovo=lan-host lets the runner host, and
// --lenovo=lan-join --peer=<address>:47800 lets it join a game hosted elsewhere.
//
// By default Lenovo-HD620 (CPU only, plenty of disk) checks the format, runs clippy and every test, while Mint2026 makes the
// release build and plays the smoke on its RX 7900 XTX. Steps: fmt, clippy, test, coop, build, smoke, package. Mint tests with the
// release profile (little disk). Results: test-results/bevy/<commit>-<machine>/ (summary.json, a log per step, smoke/ with
// the pictures). --n09= asks N09-Linux (RTX 5090, shared with a local model) for the same as Mint; it gets nothing by itself. Exit 0 only when every step on every machine passed. docs/GPU_FARM.md "OpenCityBevy on the farm".
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { machineJobs, resolveSha } from './lib/farm-bevy-plan.mjs';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
let sha, jobs;
try {
  const [ref, ...rest] = process.argv.slice(2);
  sha = resolveSha(ref, name => execFileSync('git', ['ls-remote', 'https://github.com/kblood/OpenCityBevy.git', `refs/heads/${name}`], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }));
  jobs = machineJobs(sha, rest);
} catch (error) { console.error(`farm-bevy: ${error.message}\nusage: node scripts/farm-bevy.mjs <branch|commit> [--lenovo=steps|none] [--mint=steps|none] [--n09=steps]`); process.exit(2); }

console.log(`farm-bevy: commit ${sha}`);
const outcomes = await Promise.all(jobs.map(({ machine, label, folder, command }) => new Promise(done => {
  const dir = join(root, 'test-results', 'bevy', folder);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const log = createWriteStream(join(root, 'test-results', 'bevy', `${folder}.log`));
  const child = spawn(process.execPath, ['scripts/gpu-run.mjs', `--machine=${machine}`, '--remote', '--', ...command], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  // The whole output is in the log; here only what tells how far it is.
  let rest = '';
  const show = data => {
    log.write(data);
    const lines = (rest + data).split('\n');
    rest = lines.pop();
    for (const line of lines) if (/\[bevy\]|^\[farm\]|^play: |^\d+\.\d+\.\d+\.\d+ |^error|^test .*FAILED|^test result: FAILED|REFUSED|^smoke:|^FAIL /.test(line)) console.log(`${label}: ${line.trimEnd()}`);
  };
  child.stdout.on('data', show);
  child.stderr.on('data', show);
  child.on('close', code => { log.end(); done({ label, dir, code }); });
})));

let failed = false;
for (const { label, dir, code } of outcomes) {
  failed ||= code !== 0;
  const file = join(dir, 'summary.json');
  console.log(`\n${label}: ${code === 0 ? 'PASS' : `FAIL (exit ${code})`}  ${dir}`);
  if (!existsSync(file)) { console.log('  no summary came back; see the .log beside the folder'); failed = true; continue; }
  for (const { step, ok, seconds, tests, error } of JSON.parse(readFileSync(file, 'utf8')).steps) {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${step}${seconds === undefined ? '' : ` ${seconds} s`}${tests ? `, ${tests.passed} tests passed, ${tests.failed} failed, ${tests.ignored} ignored` : ''}${error ? `: ${error}` : ''}`);
  }
  const smoke = join(dir, 'smoke', 'smoke.json');
  if (existsSync(smoke)) {
    const { gpu, frameTimes: frame } = JSON.parse(readFileSync(smoke, 'utf8'));
    console.log(`  smoke on ${gpu?.name}: frame ms ${JSON.stringify(frame)}`);
  }
}
process.exitCode = failed ? 1 : 0;
