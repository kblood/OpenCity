import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_STEPS, memoryGuardReason, splitSteps, validateSteps } from '../scripts/gpu-farm/core.mjs';
import { machineJobs, resolveSha } from '../scripts/lib/farm-bevy-plan.mjs';
import { cargoJobs, countTests, DISK_FLOOR_MB, diskNeedMb, diskProblem, freeMemoryMb, MEMORY, parseJob, rustCapable, STEPS, stepCommands } from '../scripts/lib/farm-rust.mjs';

const sha = 'a1'.repeat(20);

test('a branch or a full commit, nothing else', () => {
  assert.equal(resolveSha(sha, () => assert.fail('no lookup')), sha);
  assert.equal(resolveSha('port/base', name => (name === 'port/base' ? `${sha}\trefs/heads/port/base\n` : '')), sha);
  assert.throws(() => resolveSha('gone', () => ''), /no branch gone/);
  for (const bad of [undefined, '', '--upload-pack=x', 'a b', 'a..b', 'a;b', '$(x)']) assert.throws(() => resolveSha(bad, () => `${sha}\t`), /name a pushed branch/, String(bad));
});

test('one farm job per machine, in the shape the farm already allows', () => {
  const jobs = machineJobs(sha);
  assert.deepEqual(jobs.map(job => job.machine), ['Lenovo-HD620', 'Mint2026']);
  for (const { command } of jobs) {
    const steps = validateSteps(splitSteps(command), {});
    assert.ok(steps.length <= MAX_STEPS);
    for (const { argv: [script, ...args] } of steps) { assert.equal(script, 'scripts/farm-bevy-job.mjs'); assert.equal(parseJob(args).sha, sha); }
  }
  assert.deepEqual(machineJobs(sha, ['--mint=none', '--lenovo=fmt']).map(job => job.command.join(' ')),
    [`node scripts/farm-bevy-job.mjs --sha=${sha} --name=a1a1a1a1a1-lenovo --steps=fmt`]);
  assert.deepEqual(machineJobs(sha, ['--mint=none', '--lenovo=none', '--n09=build,smoke']).map(job => [job.machine, job.command.join(' ')]),
    [['N09-Linux', `node scripts/farm-bevy-job.mjs --sha=${sha} --name=a1a1a1a1a1-n09 --steps=build,smoke --release`]]);
  // All the tests are two farm steps, and the whole games run even when something before them failed.
  const halves = splitSteps(machineJobs(sha, ['--mint=none', '--lenovo=clippy,test'])[0].command).map(argv => argv.slice(-2).join(' ')).slice(-2);
  assert.deepEqual(halves, ['--steps=clippy,test-parts --more', '--name=a1a1a1a1a1-lenovo --steps=test-whole']);
  for (const bad of [['--mint=run'], ['--mint=prepare'], ['--desk=test'], ['--mint=none', '--lenovo=none']]) assert.throws(() => machineJobs(sha, bad), undefined, bad.join(' '));
});

test('a job takes a commit, a folder name and known steps only', () => {
  const good = [`--sha=${sha}`, '--name=x-mint', '--steps=build,smoke', '--release'];
  assert.deepEqual(parseJob(good), { release: true, more: false, sha, name: 'x-mint', steps: ['build', 'smoke'] });
  assert.equal(parseJob([...good, '--more']).more, true);
  for (const bad of [['--sha=port/base'], ['--name=../x'], ['--name=a/b'], ['--steps=test;id'], ['--steps=run'], ['--steps='], ['--config=x'], ['toString']]) {
    assert.throws(() => parseJob([...good, ...bad]), undefined, bad.join(' '));
  }
  for (const name of STEPS) for (const argv of stepCommands(name)) if (argv[0] === 'cargo' && argv[1] !== 'fmt') assert.ok(argv.includes('--locked'), name);
  assert.throws(() => stepCommands('run'));
  // The game starts once before the long test run, from the build the tests made.
  for (const release of [false, true]) {
    const [made, start, tests] = stepCommands('test', { release });
    assert.ok(made.includes('--no-run') && !tests.includes('--no-run'));
    assert.match(start.at(-1), new RegExp(`/${release ? 'release' : 'debug'}/OpenCityBevy" --headless`));
  }
});

test('the two halves of the tests leave nothing out', () => {
  const kinds = [...stepCommands('test-parts'), ...stepCommands('test-whole')].filter(argv => argv[0] === 'cargo' && !argv.includes('--no-run'));
  for (const argv of kinds) assert.ok(argv.includes('--workspace') && argv.includes('--no-fail-fast'));
  assert.deepEqual(kinds.flatMap(argv => argv.filter(a => /^--(lib|bins|examples|doc|test)$/.test(a))), ['--lib', '--bins', '--examples', '--doc', '--test']);
});

test('the disk check keeps 10 GB free', () => {
  assert.equal(DISK_FLOOR_MB, 10_240);
  const needMb = diskNeedMb({ toolchain: true, built: true });
  assert.equal(diskProblem({ freeMb: DISK_FLOOR_MB + needMb, needMb }), null);
  assert.match(diskProblem({ freeMb: DISK_FLOOR_MB + needMb - 1, needMb }), /less than 10240 MB would remain/);
  assert.match(diskProblem({ freeMb: 10_239 }), /only 10239 MB/);
  assert.match(diskProblem({ freeMb: NaN }), /unknown/);
  assert.ok(diskNeedMb({ toolchain: false, built: false }) > diskNeedMb({ toolchain: true, built: false }));
});

test('which machines can, and with how many compilers', () => {
  const lenovo = { platform: 'linux', arch: 'x64', threads: 4, totalMb: 31_842, linker: '/usr/bin/cc' };
  assert.equal(rustCapable(lenovo), true);
  for (const less of [{ platform: 'win32' }, { threads: 2 }, { totalMb: 8000 }, { linker: '' }, { arch: 'arm64' }]) assert.equal(rustCapable({ ...lenovo, ...less }), false);
  assert.deepEqual([4, 32].map(threads => cargoJobs(threads)), [4, 8]);
});

test('fewer compilers with little memory, and the job stops itself before the farm does', () => {
  assert.deepEqual([12_000, 9000, 8000, 6900, 5500, 5000, 3000].map(free => cargoJobs(16, free)), [8, 8, 6, 4, 4, 2, 2]);
  assert.deepEqual([0, 1, 2, 3, 4].map(stopped => cargoJobs(16, 12_000, stopped)), [8, 4, 2, 1, 1]);
  assert.equal(cargoJobs(4, 29_000), 4);
  assert.equal(freeMemoryMb('MemTotal: 15800000 kB\nMemAvailable:    7168000 kB\n'), 7000);
  assert.equal(freeMemoryMb('?'), Infinity);
  const guard = 3000;
  assert.equal(memoryGuardReason({ availableMb: MEMORY.stopMb }, { minAvailableMb: guard }), null);
  assert.ok(MEMORY.stopMb >= guard + 500 && MEMORY.startMb > MEMORY.stopMb);
});

test('test counts add up over the crates', () => {
  const text = 'test result: ok. 3 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out\nx\ntest result: FAILED. 2 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out\n';
  assert.deepEqual(countTests(text), { passed: 5, failed: 1, ignored: 1 });
  assert.equal(countTests('error: could not compile'), null);
});

test('the co-op test has a step of its own beside the other tests', () => {
  const steps = machineJobs('a'.repeat(40), ['--lenovo=fmt,clippy,test,coop', '--mint=none'])[0].command.filter(part => part.startsWith('--steps='));
  assert.deepEqual(steps.slice(-3), ['--steps=fmt,clippy,test-parts', '--steps=coop', '--steps=test-whole']);
});
