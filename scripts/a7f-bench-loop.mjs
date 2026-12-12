// A7f: alternating control vs candidate uncapped drive benches, one lock-holding run at a time (the bench takes the shared build lock).
//   node scripts/a7f-bench-loop.mjs --control test-results/a7f/dist-ctl --candidate test-results/a7f/dist-cand --runs 5 --tiers high,medium
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
const o = parseArgs({ options: { control: { type: 'string' }, candidate: { type: 'string' }, runs: { type: 'string', default: '5' },
  tiers: { type: 'string', default: 'high,medium' }, port: { type: 'string', default: '5621' }, out: { type: 'string', default: 'test-results/a7f/bench2' },
  duration: { type: 'string', default: '30' }, scenarios: { type: 'string', default: 'drive' }, first: { type: 'string', default: '1' } } }).values;
for (let i = Number(o.first); i <= Number(o.runs); i++) {
  for (const mode of i % 2 ? ['control', 'candidate'] : ['candidate', 'control']) {
    for (let attempt = 1; attempt <= 6; attempt++) {
      const args = ['scripts/opencity-gpu-bench.mjs', '--uncapped', '--existing-dist', '--out-dir', o[mode], '--port', o.port, '--tiers', o.tiers,
        '--scenarios', o.scenarios, '--duration', o.duration, '--results-dir', `${o.out}/${mode}-${i}`];
      console.log(new Date().toISOString(), 'run', i, mode, 'attempt', attempt);
      const r = spawnSync('node', args, { windowsHide: true, stdio: 'inherit' });
      if (r.status === 0) break;
      console.log('exit', r.status);
    }
  }
}
