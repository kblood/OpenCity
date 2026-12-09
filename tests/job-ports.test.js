import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  excludedRanges, jobPorts, parseExcludedRanges, portExcluded, portsForSlot, portsOverlap, scanPorts, scanText, usableSlots,
} from '../scripts/lib/job-ports.mjs';
import { portInSlot, slotIndex, slotPort } from '../scripts/lib/slot-port.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const scripts = join(root, 'scripts');

test('every script that binds a strictPort scans to known ports', () => {
  const unknown = [];
  let count = 0;
  for (const name of readdirSync(scripts).filter(file => file.endsWith('.mjs'))) {
    if (!readFileSync(join(scripts, name), 'utf8').includes('strictPort')) continue;
    count += 1;
    const scan = scanPorts(join(scripts, name), { root });
    if (scan.unknown || !scan.ports.length) unknown.push(name);
  }
  assert.ok(count > 50, `found ${count} strictPort scripts`);
  assert.deepEqual(unknown, [], 'scripts whose port the scanner cannot read (add a pattern to job-ports.mjs, or use slotPort)');
});

// Ports that two scripts share by default: they could never run side by side in one slot. The migrated ones are
// port-aware now, so a second slot moves them.
const SHARED = {
  5564: ['c1-missions-smoke', 'c14-animals-smoke'],
  5593: ['b10-plaza-shots', 'b9-capture-smoke', 'c3-emergency-smoke'],
  5531: ['b5-map-smoke', 'c9-radio-smoke'],
  5441: ['crime-smoke', 'vehicle-damage-smoke'],
  5583: ['s1-gunshot-smoke', 'w2-store-smoke'],
  5781: ['bus1-shots', 'r4-5-hitch'],
  5776: ['r7-5-bench', 'r7-6-player'],
  5777: ['r7-7a-player', 'r7-7b-player'],
  5762: ['r7-2-drive', 'r7-4-player'],
  5571: ['t1-transit-smoke', 'v2-social-smoke'],
};
const MIGRATED = { 'gate-smoke': 5787, 'b2-audio-smoke': 5525, 'load-memory-probe': 5394, 'r1-player-smoke': 5393, 'c13-weather-smoke': 5533,
  'l1-player-car-smoke': 5498 };

test('the shared-default port table matches the code, and those scripts are port-aware', () => {
  for (const [port, names] of Object.entries(SHARED)) {
    for (const name of names) {
      const scan = scanPorts(join(scripts, `${name}.mjs`), { root });
      assert.ok(scan.ports.includes(Number(port)), `${name} binds ${port} (found ${scan.ports})`);
      assert.equal(scan.aware, true, `${name} uses slotPort(${port})`);
    }
  }
  for (const [name, port] of Object.entries(MIGRATED)) {
    const scan = scanPorts(join(scripts, `${name}.mjs`), { root });
    assert.deepEqual(scan.ports, [port], name);
    assert.equal(scan.aware, true, name);
  }
});

test('scanText reads the port shapes the smokes use', () => {
  assert.deepEqual(scanText("preview: { port: 5525, strictPort: true }").literal, [5525]);
  assert.deepEqual(scanText('port: Number(process.env.OPENCITY_C14_PORT ?? 5564), strictPort: true').literal, [5564]);
  assert.deepEqual(scanText("port: { type: 'string', default: '5787' },").literal, [5787]);
  assert.deepEqual(scanText("const port = Number(option('port', 5421));").literal, [5421]);
  assert.deepEqual(scanText("port: Number(process.env.T6A_PORT) || (lane === 'b' ? 5402 : 5403), strictPort: true").literal, [5402, 5403]);
  assert.deepEqual(scanText('port: options.port ? Number(options.port) : existingDist ? 5403 : 5347, strictPort: true').literal, [5347, 5403]);
  assert.deepEqual(scanText("const port = Number(arg('port', 5671)); port: port + (key === 'after' ? 1 : 0), strictPort").literal, [5671, 5672]);
  const aware = scanText('port: Number(process.env.OPENCITY_C14_PORT ?? slotPort(5564)), strictPort: true');
  assert.deepEqual(aware.aware, [5564]);
  assert.deepEqual(aware.literal, []);
  assert.equal(scanText('await preview({ preview: { strictPort: true } })').server, true);
});

test('jobPorts over several scripts; unknown when a server port cannot be read', () => {
  const job = jobPorts(['scripts/r1-player-smoke.mjs', 'scripts/c13-weather-smoke.mjs'], { root });
  assert.deepEqual(job.ports, [5393, 5533]);
  assert.equal(job.aware, true);
  assert.equal(jobPorts(['scripts/no-such-script.mjs'], { root }).unknown, true);
});

test('slotPort: slot 0 unchanged, slot k adds 10000 × k, OPENCITY_SMOKE_PORT wins in slot 0 only', () => {
  assert.equal(slotPort(5564, {}), 5564);
  assert.equal(slotPort(5564, { OPENCITY_SLOT: '0' }), 5564);
  assert.equal(slotPort(5564, { OPENCITY_SLOT: '1' }), 15_564);
  assert.equal(slotPort(5564, { OPENCITY_SLOT: '3' }), 35_564);
  assert.equal(slotPort(5564, { OPENCITY_SMOKE_PORT: '5643' }), 5643);
  assert.equal(slotPort(5564, { OPENCITY_SLOT: '0', OPENCITY_SMOKE_PORT: '5643' }), 5643);
  assert.equal(slotPort(5564, { OPENCITY_SLOT: '2', OPENCITY_SMOKE_PORT: '5643' }), 25_564, 'ignored in slots 1-3: every slot would bind one port');
  assert.equal(slotPort(5564, { OPENCITY_SMOKE_PORT: '' }), 5564);
  assert.throws(() => slotIndex({ OPENCITY_SLOT: '4' }), /0\.\.3/);
  assert.throws(() => slotIndex({ OPENCITY_SLOT: 'x' }), /0\.\.3/);
  assert.equal(portInSlot(5393, 2), 25_393);
  assert.deepEqual(portsForSlot({ ports: [5393, 5631], literal: [5631] }, 1), [15_393, 5631]);
  assert.equal(portsForSlot({ unknown: true }, 1), null);
  assert.equal(portsOverlap([1, 2], [3]), false);
  assert.equal(portsOverlap([1, 2], [2]), true);
  assert.equal(portsOverlap(null, []), true);
});

const NETSH = `
Protocol tcp Port Exclusion Ranges

Start Port    End Port
----------    --------
      5357        5357
     15500       15599
     25380       25479     *
     50000       50059     *

* - Administered port exclusions.
`;

test('excluded port ranges: the netsh parser and the slots they rule out', () => {
  const ranges = parseExcludedRanges(NETSH);
  assert.deepEqual(ranges, [{ start: 5357, end: 5357 }, { start: 15_500, end: 15_599 }, { start: 25_380, end: 25_479 }, { start: 50_000, end: 50_059 }]);
  assert.equal(portExcluded(15_564, ranges), true);
  assert.equal(portExcluded(5564, ranges), false);
  // 5564 -> 15564 (excluded), 25564 (free), 35564 (free); 5393 -> 25393 (excluded).
  assert.deepEqual(usableSlots([5564], ranges), [0, 2, 3]);
  assert.deepEqual(usableSlots([5393], ranges), [0, 1, 3]);
  assert.deepEqual(excludedRanges({ platform: 'linux' }), []);
  assert.deepEqual(excludedRanges({ platform: 'win32', run: () => ({ status: 0, stdout: NETSH }) }).length, 4);
  assert.deepEqual(excludedRanges({ platform: 'win32', run: () => { throw new Error('no netsh'); } }), []);
});
