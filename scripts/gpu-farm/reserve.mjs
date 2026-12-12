#!/usr/bin/env node
// R3 GPU farm: reserve this machine's GPU for a while (a benchmark, a game test, the owner playing).
//   node scripts/gpu-farm/reserve.mjs --from=21:00 --minutes=60 [--by=owner] [--machine=<name>]
//   node scripts/gpu-farm/reserve.mjs --from=now --minutes=30       (starts now)
//   node scripts/gpu-farm/reserve.mjs                                (shows the current window)
//   node scripts/gpu-farm/reserve.mjs --clear [--by=owner]           (ends it)
// A window someone else wrote (another `by`, or a plain PAUSE written by hand, which has none) that is still active or
// upcoming is neither replaced nor cleared: the command says whose it is and exits 2. --force does it anyway.
// Writes the runner's PAUSE file (<home>/PAUSE, default ~/.opencity/gpu-farm/PAUSE) as { by, from, until }. Until
// `from`, the broker offers this runner only jobs expected to end before it (p90 of the script's learned run times);
// from `from`, the runner claims nothing and hands running jobs back to the queue at their next step boundary (no
// attempt counted); at `until` the window is over. --from takes `now`, `+30m`, `+2h`, `HH:MM` (today, else tomorrow) or
// an ISO time. --machine refuses to write when this is not that runner (exit 2), for scripts run on several machines.
// Then `node scripts/gpu-farm/wait-idle.mjs` waits until the runner has handed back or finished what it was running.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pauseWindow, parseWhen } from './core.mjs';
import { loadConfig, runnerHome } from './config.mjs';

const argv = process.argv.slice(2);
const option = name => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = name => argv.includes(`--${name}`);
const config = loadConfig();
const home = runnerHome(config);
const file = join(home, 'PAUSE');
const say = message => console.log(`reserve: ${message}`);

if (flag('help') || flag('h')) {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter(line => line.startsWith('//')).map(line => line.slice(3)).join('\n'));
  process.exit(0);
}
const machine = option('machine');
if (machine && machine.toLowerCase() !== String(config.machine).toLowerCase()) {
  say(`this is ${config.machine}, not ${machine}; nothing written`);
  process.exit(2);
}

const force = flag('force');
const by = (option('by') ?? 'owner').replace(/[^\w .@:-]+/g, '').slice(0, 80) || 'owner';

/** The window in PAUSE while it is active or upcoming, else null. */
function current() {
  if (!existsSync(file)) return null;
  let info = {};
  try { info = JSON.parse(readFileSync(file, 'utf8') || '{}'); } catch { info = {}; }
  const window = pauseWindow(info && typeof info === 'object' ? info : {}, statSync(file).mtimeMs);
  return window.state === 'none' ? null : window;
}
/** Exits 2 when PAUSE holds someone else's live window and --force was not given. */
function refuseOthers(what) {
  const window = current();
  if (!window || force || window.by === by) return;
  say(`${file} holds ${window.state === 'active' ? 'an active' : 'an upcoming'} window ${window.by ? `by ${window.by}` : '(a plain PAUSE, no `by`)'}: `
    + `${window.reason}. Not ${what} it; pass --by=<its owner>, or --force to ${what === 'clearing' ? 'clear' : 'replace'} it anyway.`);
  process.exit(2);
}

function show() {
  if (!existsSync(file)) { say(`no window on ${config.machine} (${file} absent)`); return; }
  let info = {};
  try { info = JSON.parse(readFileSync(file, 'utf8') || '{}'); } catch { info = {}; }
  const window = pauseWindow(info && typeof info === 'object' ? info : {}, statSync(file).mtimeMs);
  say(window.state === 'none' ? `the window in ${file} is over` : `${window.state}: ${window.reason}`);
}

if (flag('clear')) {
  refuseOthers('clearing');
  rmSync(file, { force: true });
  say(`cleared ${file}`);
  process.exit(0);
}
if (option('from') === undefined && option('minutes') === undefined && option('until') === undefined) { show(); process.exit(0); }

const now = Date.now();
const from = parseWhen(option('from') ?? 'now', now);
if (from === null) { say(`--from=${option('from')}: expected now, +30m, +2h, HH:MM or an ISO time`); process.exit(2); }
let until;
if (option('until') !== undefined) {
  until = parseWhen(option('until'), from);
  if (until === null || until <= from) { say(`--until=${option('until')}: expected a time after --from`); process.exit(2); }
} else {
  const minutes = Number(option('minutes') ?? 60);
  if (!(minutes > 0 && minutes <= 24 * 60)) { say(`--minutes=${option('minutes')}: expected 1..1440`); process.exit(2); }
  until = from + minutes * 60_000;
}
refuseOthers('replacing');
mkdirSync(home, { recursive: true });
const body = { by, from: new Date(from).toISOString(), until: new Date(until).toISOString(), machine: config.machine, written: new Date(now).toISOString() };
writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
say(`${config.machine} reserved by ${by} from ${body.from} until ${body.until} (${file})`);
show();
