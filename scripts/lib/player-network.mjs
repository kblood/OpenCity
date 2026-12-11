// Unity players and the network (launcher v5). A DEVELOPMENT player's boot.config says player-connection-mode=Listen:
// the player listens for the editor and the profiler on every interface and multicasts its address. On this PC that
// made Windows Firewall show an "allow access" prompt (rundll32 FirewallControlPanel.dll,ShowNotificationDialog naming
// ~/.opencity/gpu-farm/artifacts/<sha256>/OpenCity.exe) on the user's desktop, where it takes the focus, once for every
// new build (2026-12-11, two prompts). Nothing a job starts may listen on a non-loopback interface, and the firewall is
// the user's to change, not ours.
//
// So before a player runs (gpu-run on this PC, a Windows runner), guardPlayer() rewrites the unpacked copy's
// boot.config (that copy is ours: ~/.opencity/gpu-farm/artifacts/<sha256>/) to keep the player connection on 127.0.0.1:
//   player-connection-listen-address=127.0.0.1, player-connection-multicast=false, player-connection-debug=0,
//   wait-for-managed-debugger=0, and no player-connection-ip lines.
// OpenCityUnity's PlayerConnectionGuard writes the same lines into every development build. The editor's Attach to
// player and the profiler still reach the player from this PC; a profile without a live connection is
// `-profiler-enable -profiler-log-file test-results/<x>/profile.raw [-profiler-capture-frame-count N]` on the player.
// A release build has no player connection (no player-connection-mode line) and is left alone. A step whose arguments
// set the player connection or a managed debugger itself is refused (playerArgsProblem).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** The lines a development player's boot.config ends with: the player connection on 127.0.0.1 only. */
export const LOOPBACK_LINES = Object.freeze(['player-connection-listen-address=127.0.0.1', 'player-connection-multicast=false',
  'player-connection-debug=0', 'wait-for-managed-debugger=0']);
const OWNED = new Set(['player-connection-ip', 'player-connection-listen-address', 'player-connection-multicast', 'player-connection-debug',
  'wait-for-managed-debugger']);
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|localhost)$/i;

const keyOf = line => line.split('=')[0].trim();
const lines = text => String(text ?? '').split(/\r?\n/).filter(Boolean);

/** The boot.config of the player executable `exe`: <name>_Data/boot.config next to it. */
export const bootConfigOf = exe => join(dirname(exe), `${basename(exe).replace(/\.(exe|x86_64)$/i, '')}_Data`, 'boot.config');

/** boot.config as { key: [values] }. */
export function parseBoot(text) {
  const out = {};
  for (const line of lines(text)) {
    const at = line.indexOf('=');
    const key = (at < 0 ? line : line.slice(0, at)).trim();
    (out[key] ??= []).push(at < 0 ? '' : line.slice(at + 1).trim());
  }
  return out;
}

/** Is this a development player (it has a player connection)? */
export const isDevBoot = text => Boolean(parseBoot(text)['player-connection-mode']);

/**
 * Why a player with this boot.config would open a socket on a non-loopback interface (or wait for a debugger), or null.
 * A release build (no player connection) is fine.
 */
export function bootProblem(text) {
  const boot = parseBoot(text);
  if (!boot['player-connection-mode']) return null;
  const one = key => boot[key]?.at(-1);
  const problems = [];
  const address = one('player-connection-listen-address');
  if (!address || !LOOPBACK.test(address)) problems.push(`its player connection listens on ${address ? address : 'every interface'}`);
  if (String(one('player-connection-multicast') ?? 'true').toLowerCase() !== 'false') problems.push('it multicasts its address');
  if (one('player-connection-debug') === '1') problems.push('it starts a managed debugger (listens on 0.0.0.0)');
  if (one('wait-for-managed-debugger') === '1') problems.push('it waits for a managed debugger');
  return problems.length ? `development player (${one('player-connection-mode')} player connection): ${problems.join(', ')}` : null;
}

/** boot.config text with the player connection held to 127.0.0.1 (LOOPBACK_LINES); a release boot.config unchanged. */
export function loopbackOnly(text) {
  if (!isDevBoot(text)) return text;
  return `${[...lines(text).filter(line => !OWNED.has(keyOf(line))), ...LOOPBACK_LINES].join('\n')}\n`;
}

/**
 * Makes the player at `exe` safe to run on this machine: a development build's boot.config is rewritten to
 * loopbackOnly (when `patch`). Returns { dev, patched, problem }: problem is why it would still listen on the network
 * (no boot.config to read, a write that failed, or patch off), else null.
 */
export function guardPlayer(exe, { patch = true, read = file => readFileSync(file, 'utf8'), write = writeFileSync, exists = existsSync } = {}) {
  const file = bootConfigOf(exe);
  if (!exists(file)) return { dev: false, patched: false, problem: `no ${file}: cannot tell whether this player listens on the network` };
  let text;
  try { text = read(file); } catch (error) { return { dev: false, patched: false, problem: `cannot read ${file} (${error.message})` }; }
  const dev = isDevBoot(text);
  if (!bootProblem(text)) return { dev, patched: false, problem: null };
  if (patch) {
    try {
      write(file, loopbackOnly(text));
      const again = bootProblem(read(file));
      return { dev, patched: !again, problem: again };
    } catch (error) { return { dev, patched: false, problem: `${bootProblem(text)}; rewriting ${file} failed (${error.message})` }; }
  }
  return { dev, patched: false, problem: bootProblem(text) };
}

/**
 * Why a player step's arguments would open the player (or a debugger) to the network, or null: boot.config keys given
 * on the command line (-player-connection-*, -wait-for-managed-debugger) and debugger agents are refused.
 */
export function playerArgsProblem(argv = []) {
  const bad = argv.map(String).filter(word => /^-{1,2}(player-connection-|wait-for-managed-debugger|debugger-agent|monoProfiler)/i.test(word));
  return bad.length ? `player arguments ${bad.join(' ')} would open the player connection or a debugger to the network (not allowed here)` : null;
}
