// Farm scheduling, stage 1: which TCP ports a job's scripts listen on, read from their source. Two jobs may share a
// machine only when their ports do not overlap; a script whose ports cannot be read only starts on an empty machine.
// A port written as `slotPort(N)` (scripts/lib/slot-port.mjs) moves with the slot, so the job is "port-aware"; a literal
// one stays where it is in every slot, and the overlap rule protects it.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { portInSlot } from './slot-port.mjs';

const PORT = '(\\d{4,5})';
// Literal defaults, in the shapes the smokes use.
const LITERAL = [
  new RegExp(`\\bport\\s*[:=]\\s*['"]?${PORT}\\b`, 'gi'), //       port: 5525   const port = 5531   port: '5411'
  new RegExp(`\\?\\?\\s*${PORT}\\s*\\)`, 'g'), //                  Number(process.env.X ?? 5564)
  new RegExp(`\\bport\\b[^\\n;]{0,80}?\\|\\|\\s*\\(?[^\\n;]{0,60}?${PORT}`, 'gi'), // port: Number(env.X) || 5401, || (b ? 5402 : 5403)
  new RegExp(`\\bport\\b['"]?\\s*:\\s*\\{[^}]*?default:\\s*['"]${PORT}['"]`, 'g'), // parseArgs: port: { type: 'string', default: '5787' }
  new RegExp(`['"]port['"]\\s*,\\s*['"]?${PORT}\\b`, 'g'), //      ['port', '5393']   option('port', 5421)
  new RegExp(`\\b[A-Z_]*PORT\\s*=\\s*${PORT}\\b`, 'g'), //         const PORT = 5601
];
// Anything numeric between `port` and `strictPort` on one line (port: dist ? 5403 : 5347, strictPort: ...).
const INLINE = /\bport\b([^\n]*?)strictPort/g;
// `port + 1`: the script also binds the next port up (w0's before/after builds).
const NEXT = /\bport\s*\+\s*(?:\(|\d)/;
const AWARE = new RegExp(`\\bslotPort\\(\\s*${PORT}`, 'g');
// A script that starts a server but whose port this scanner cannot read.
const SERVER = /strictPort|\bpreview\(|createServer\(|\.listen\(/;
const REFERENCE = /(?:['"`]|^|[\s(])(?:\.\/|scripts\/)((?:lib\/)?[\w.-]+\.mjs)/gm;
const SKIP = new Set(['gpu-run.mjs', 'with-build-lock.mjs', 'build-lock.mjs', 'a7f-lock.mjs', 'lock-guard.mjs', 'gpu-guard.mjs', 'slot-batch.mjs',
  'lib/slot-port.mjs', 'lib/job-ports.mjs', 'lib/slot-pool.mjs']);

/** The ports in one source text: { aware: [N], literal: [N], server: bool }. */
export function scanText(text) {
  const src = String(text ?? '');
  const aware = new Set();
  for (const match of src.matchAll(AWARE)) aware.add(Number(match[1]));
  // Blank out slotPort(N) so the literal patterns do not count it twice.
  const rest = src.replace(AWARE, 'slotPort(');
  const literal = new Set();
  const add = port => { if (port >= 1024 && port < 65_536) literal.add(port); };
  for (const pattern of LITERAL) for (const match of rest.matchAll(pattern)) add(Number(match[1]));
  for (const match of rest.matchAll(INLINE)) for (const number of match[1].matchAll(/\b(\d{4,5})\b/g)) add(Number(number[1]));
  if (NEXT.test(rest)) for (const port of [...literal]) add(port + 1);
  for (const port of aware) literal.delete(port);
  return { aware: [...aware].sort((a, b) => a - b), literal: [...literal].sort((a, b) => a - b), server: SERVER.test(src) };
}

/**
 * The ports a script (and the scripts it references, to `depth` levels) listens on.
 * Returns { aware, ports, literal, unknown, files }:
 *   ports    every slot-0 port found (aware and literal)
 *   literal  the ones that do not move with the slot
 *   aware    true when at least one port was found and none is literal
 *   unknown  true when some file starts a server and no port could be read in it
 */
export function scanPorts(scriptPath, { depth = 2, root = null } = {}) {
  const base = root ?? resolve(dirname(scriptPath), '..');
  const seen = new Set();
  const aware = new Set();
  const literal = new Set();
  let unknown = false;
  const visit = (file, level) => {
    const full = resolve(file);
    if (seen.has(full)) return;
    seen.add(full);
    if (!existsSync(full)) { if (level === 0) unknown = true; return; }
    let text = '';
    try { text = readFileSync(full, 'utf8'); } catch { unknown = true; return; }
    const found = scanText(text);
    for (const port of found.aware) aware.add(port);
    for (const port of found.literal) literal.add(port);
    if (found.server && !found.aware.length && !found.literal.length) unknown = true;
    if (level >= depth) return;
    for (const match of text.matchAll(REFERENCE)) {
      if (SKIP.has(match[1])) continue;
      const fromScripts = join(base, 'scripts', match[1]);
      const fromHere = join(dirname(full), match[1]);
      visit(existsSync(fromHere) ? fromHere : fromScripts, level + 1);
    }
  };
  visit(scriptPath, 0);
  const ports = [...new Set([...aware, ...literal])].sort((a, b) => a - b);
  return { aware: ports.length > 0 && literal.size === 0 && !unknown, ports, literal: [...literal].sort((a, b) => a - b), unknown,
    files: [...seen].map(file => relative(base, file).replace(/\\/g, '/')) };
}

/** A job's ports over all its scripts: { ports, literal, aware (every script port-aware), unknown (any script unreadable) }. */
export function jobPorts(scripts, { root }) {
  const all = scripts.map(script => scanPorts(join(root, ...String(script).split('/')), { root }));
  const ports = [...new Set(all.flatMap(scan => scan.ports))].sort((a, b) => a - b);
  const literal = [...new Set(all.flatMap(scan => scan.literal))].sort((a, b) => a - b);
  const unknown = all.some(scan => scan.unknown);
  return { ports, literal, unknown, aware: !unknown && literal.length === 0 };
}

/** The ports a scanned job actually binds in `slot`: aware ones shifted, literal ones where they are. */
export function portsForSlot(scan, slot) {
  if (!scan || scan.unknown) return null;
  const literal = new Set(scan.literal ?? []);
  return (scan.ports ?? []).map(port => (literal.has(port) ? port : portInSlot(port, slot)));
}

/** Whether two port lists share a port. Unknown (null) overlaps everything. */
export const portsOverlap = (a, b) => a === null || b === null || a.some(port => b.includes(port));

/** Windows excluded port ranges from `netsh int ipv4 show excludedportrange protocol=tcp` output: [{ start, end }]. */
export function parseExcludedRanges(text) {
  const ranges = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = /^\s*(\d{1,5})\s+(\d{1,5})(\s+\*)?\s*$/.exec(line);
    if (match) ranges.push({ start: Number(match[1]), end: Number(match[2]) });
  }
  return ranges;
}

/** This machine's excluded TCP port ranges (Hyper-V, WSL, Docker reserve them on Windows); [] elsewhere or on failure. */
export function excludedRanges({ platform = process.platform, run = spawnSync } = {}) {
  if (platform !== 'win32') return [];
  try {
    const result = run('netsh', ['int', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'], { encoding: 'utf8', timeout: 10_000, windowsHide: true });
    return result.status === 0 ? parseExcludedRanges(result.stdout) : [];
  } catch { return []; }
}

/** Whether a port falls in one of the ranges. */
export const portExcluded = (port, ranges) => ranges.some(range => port >= range.start && port <= range.end);

/** The slots (0..slots-1) none of whose shifted `ports` fall in an excluded range. Slot 0 is always kept. */
export function usableSlots(ports, ranges, slots = 4) {
  const out = [];
  for (let slot = 0; slot < slots; slot += 1) {
    if (slot === 0 || !ports.some(port => portExcluded(portInSlot(port, slot), ranges))) out.push(slot);
  }
  return out;
}
