// R3 farm smoke: a job that writes its report and then leaves things behind, the way the Chrome of a finished smoke did
// when jobs hung on the 5090 (2026-12-06). The farm must still return the report and end the job.
//   node scripts/gpu-run.mjs -- node scripts/r3-farm-linger-smoke.mjs --mode=child     (a child that outlives the script)
//   node scripts/gpu-run.mjs -- node scripts/r3-farm-linger-smoke.mjs --mode=escape    (a process the runner cannot trace
//                                         to the step, started from PowerShell, that sits in the job's temp dir for 60 s,
//                                         so the runner cannot delete that dir right away)
// Both leftovers end on their own (the child after 10 min at most, the escaped one after 60 s). Exits 0.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const mode = (process.argv.find(arg => arg.startsWith('--mode=')) ?? '--mode=child').slice(7);
const out = join('test-results', 'r3');
mkdirSync(out, { recursive: true });
// The leftover is a node process whose working directory is the job's temp dir. It notes its start and end in a file under
// test-results/, so the report shows whether it ran and how long.
const mark = resolve(out, 'holder.log');
const holderFile = join(tmpdir(), 'r3-linger-holder.mjs');
writeFileSync(holderFile, `import { appendFileSync } from 'node:fs';
const note = text => appendFileSync(process.argv[2], new Date().toISOString() + ' holder ' + process.pid + ' ' + text + ' cwd=' + process.cwd() + '\\n');
process.chdir(${JSON.stringify(tmpdir())});
note('started');
setTimeout(() => { note('ended'); process.exit(0); }, ${mode === 'escape' ? 60_000 : 600_000});
`);

if (mode === 'escape' && process.platform === 'win32') {
  // Started by PowerShell, which exits at once: the holder's parent pid names a process that is gone, so nothing links it to this step.
  const quote = text => `'${String(text).replace(/'/g, "''")}'`;
  const command = `Start-Process -WindowStyle Hidden -FilePath ${quote(process.execPath)} -WorkingDirectory ${quote(tmpdir())} -ArgumentList ${quote(`"${holderFile}" "${mark}"`)}`;
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: 'ignore', windowsHide: true, timeout: 60_000 });
} else {
  spawn(process.execPath, [holderFile, mark], { cwd: tmpdir(), stdio: 'inherit', detached: mode === 'escape' }).unref();
}
// Let the leftover start before this script ends.
for (let i = 0; i < 100 && !existsSync(mark); i += 1) await new Promise(done => setTimeout(done, 100));
writeFileSync(join(out, 'linger.json'), JSON.stringify({ mode, tmp: tmpdir(), pid: process.pid, at: new Date().toISOString() }, null, 2));
console.log(`r3-linger: wrote ${join(out, 'linger.json')} (${mode}); exiting while the leftover runs on`);
