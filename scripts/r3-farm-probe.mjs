// R3 farm diagnostic: read-only. Prints what the runner that runs this job is doing (its code version, the tail of its
// log, its supervisor and the processes in the job's tree). A trivial smoke for a farm runner too: it exits 0.
//   node scripts/gpu-run.mjs --machine=<runner> -- node scripts/r3-farm-probe.mjs [--log-lines=80]
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';

const lines = Number((process.argv.find(arg => arg.startsWith('--log-lines=')) ?? '').slice(12)) || 80;
const home = join(homedir(), '.opencity', 'gpu-farm');
const show = (title, body) => console.log(`--- ${title}\n${body}`);
const safe = fn => { try { return fn(); } catch (error) { return `(${error.message.split('\n')[0]})`; } };

show('host', `${hostname()} ${process.platform} node ${process.version} pid ${process.pid} ppid ${process.ppid}`);
show('job env', Object.entries(process.env).filter(([key]) => /^OPENCITY_FARM_/.test(key)).map(([k, v]) => `${k}=${v}`).join('\n'));
for (const name of ['runner.pid', 'supervisor.pid', 'supervisor.alive', 'STOP']) {
  const file = join(home, name);
  show(name, existsSync(file) ? `${readFileSync(file, 'utf8').trim()} (modified ${statSync(file).mtime.toISOString()})` : 'absent');
}
const runnerLog = join(home, 'runner.log');
show(`runner.log (last ${lines} lines)`, existsSync(runnerLog) ? readFileSync(runnerLog, 'utf8').split(/\r?\n/).slice(-lines).join('\n') : 'absent');

let processes = '';
if (process.platform === 'win32') {
  processes = safe(() => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_Process | Where-Object { $_.Name -match "node|chrome|taskkill|powershell" } | ForEach-Object { "$($_.ProcessId) <- $($_.ParentProcessId) $($_.Name) $($_.CreationDate.ToString(\'s\')) $(($_.CommandLine + \'\').Substring(0, [Math]::Min(160, ($_.CommandLine + \'\').Length)))" }'],
    { encoding: 'utf8', timeout: 30_000, windowsHide: true }).stdout);
} else processes = safe(() => execFileSync('ps', ['-eo', 'pid,ppid,etime,args', '--width', '200'], { windowsHide: true, encoding: 'utf8' }));
show('processes (node, chrome, helpers)', processes);

const code = join(process.cwd(), '..');
show('runner code head', safe(() => {
  const dirs = [...new Set(processes.split(/\r?\n/).map(line => /gpu-farm[\/]+(?:runner|supervise)\.mjs/.test(line)
    ? /([A-Za-z]:[\/][^"\s]*?)[\/]scripts[\/]gpu-farm/.exec(line)?.[1] ?? /(\/\S*?)\/scripts\/gpu-farm/.exec(line)?.[1] : null).filter(Boolean))];
  return dirs.map(dir => `${dir}: ${execFileSync('git', ['-C', dir, 'log', '-1', '--format=%h %cI %s'], { windowsHide: true, encoding: 'utf8' }).trim()}; `
    + `status: ${execFileSync('git', ['-C', dir, 'status', '--short', '--', 'scripts'], { windowsHide: true, encoding: 'utf8' }).trim() || 'clean'}`).join('\n') || `no runner process found (${code})`;
}));
console.log('probe done');
