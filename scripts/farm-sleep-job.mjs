// R3 farm test job: a cpu-class job (no browser, no GPU) that sleeps in steps and records when it ran, in which slot and
// with which pid. Used to check runner slots, exclusive drains and reservation releases without a GPU smoke.
//   node scripts/gpu-run.mjs --remote --machine=<runner> -- node scripts/farm-sleep-job.mjs --seconds=20 --out=test-results/farm-sleep/a
//   --seconds=N   how long to run (default 10)    --out=DIR   where result.json goes (under test-results/, default test-results/farm-sleep)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const seconds = Math.max(0, Math.min(600, Number(option('seconds', 10)) || 0));
const out = resolve(option('out', 'test-results/farm-sleep'));
const start = new Date();
const facts = { pid: process.pid, slot: process.env.OPENCITY_SLOT ?? null, job: process.env.OPENCITY_FARM_JOB ?? null,
  machine: process.env.OPENCITY_FARM_MACHINE ?? null, smokePort: process.env.OPENCITY_SMOKE_PORT ?? null, cwd: process.cwd() };
console.log(`farm-sleep-job: start ${start.toISOString()} ${JSON.stringify(facts)}; sleeping ${seconds} s`);
for (let left = seconds; left > 0; left -= 1) {
  await new Promise(done => setTimeout(done, 1000));
  if (left % 5 === 1 || left === 1) console.log(`farm-sleep-job: ${left - 1} s left`);
}
const end = new Date();
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'result.json'), JSON.stringify({ ...facts, seconds, start: start.toISOString(), end: end.toISOString() }, null, 2));
console.log(`farm-sleep-job: end ${end.toISOString()}`);
