#!/usr/bin/env node
// Adapted from ZombieGame's sync: mirror extensions, record hashes, check the import graph,
// and take the MIT CharacterCreator snapshot and runtime assets from Contracts.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init, parse } from 'es-module-lexer';
import { avatarAssetFiles } from '../src/game/avatar-config.js';
import { splitVehicle } from './vehicle-rig/split.mjs';
import { vehicleSplitRules } from './vehicle-rig/models.mjs';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const src = join(root, 'src');
const vendor = join(src, 'vendor');
const extensions = join(vendor, 'extensions');
const avatarAssets = join(root, 'public', 'avatar-assets');
async function defaultGameSystems() {
  try {
    return await realpath(join(root, '../temp/gs-main'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return join(root, '../GameSystems');
  }
}
const gameSystems = await realpath(resolve(process.env.GAMESYSTEMS_DIR || await defaultGameSystems()));
const meleeSource = resolve(process.env.GAMESYSTEMS_MELEE_DIR || join(root, '../temp/gs-melee'));
const contracts = await realpath(resolve(process.env.CONTRACTS_DIR || join(root, '../NightfallContractsWebXR-interaction')));
const EXTENSIONS = ['host', 'adapters', 'avatar', 'character-cc', 'humanoid', 'audio', 'ai', 'hitreact',
  'vehicle', 'vehicle-dynamics', 'vehicle-damage', 'checkpoint', 'gore', 'fire-fx', 'thermal', 'pools', 'smoke', 'flow',
  'anim-graph', 'melee', 'static-instances', 'smashables', 'police-response', 'weather', 'weapons'];
const JOINT_LIMIT_FILES = { 'anim-graph': 'limits.js', humanoid: 'joint_limits.js' };
// Files the game cannot do without. A GameSystems source that lacks them is the wrong branch: vehicle-damage without crumple.js is
// the old radial dent that leaves most hits on most models invisible (goal A3).
const REQUIRED_FILES = { 'vehicle-damage': ['crumple.js'] };
// Files the anim-graph (melee) source adds to an extension the GameSystems source otherwise owns: the car-entry anchors.
const ANIM_OVERLAY_FILES = { vehicle: ['anchors.js'] };
const VEHICLE_IDS = ['aster_sedan', 'vireo_coupe', 'mote_hatch', 'halden_suv', 'tolvan_box'];
const ANCHOR_FILES = VEHICLE_IDS.map(id => `${id}.anchors.json`);
const VEHICLE_FILES = VEHICLE_IDS.flatMap(id => [
  `${id}.glb`, `${id}.vehicle.json`, `${id}.seats.json`,
  ...(id === 'aster_sedan' ? ['aster_sedan_low.glb'] : [`${id}_lod1.glb`, `${id}_lod2.glb`]),
]);
const check = process.argv.includes('--check');
const checkLabel = check ? 'check' : 'sync';
const joinRelative = (dir, path) => join(dir, ...path.split('/'));
const slash = path => path.split(sep).join('/');
const sha256 = data => createHash('sha256').update(data).digest('hex');

function isWithin(parent, path) {
  const rel = relative(parent, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function optional(promise, fallback) {
  try { return await promise; }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function assertOwned(path) {
  for (const source of [gameSystems, contracts, meleeSource]) {
    if (isWithin(source, path) || isWithin(path, source)) {
      throw new Error(`Sync destination overlaps a source checkout: ${path}`);
    }
  }
  for (let dir = path; dir !== root; dir = dirname(dir)) {
    if (!isWithin(root, dir)) throw new Error(`Sync destination outside OpenCity: ${path}`);
    const info = await optional(lstat(dir), null);
    if (info && !info.isDirectory()) throw new Error(`Sync destination must be a local directory: ${dir}`);
  }
}

async function listFiles(dir, { recursive = true, skip = [] } = {}) {
  const entries = await optional(readdir(dir, { withFileTypes: true }), []);
  const files = [];
  for (const entry of entries) {
    if (skip.includes(entry.name)) continue;
    if (entry.isFile()) files.push(entry.name);
    else if (entry.isDirectory()) {
      if (recursive) {
        files.push(...(await listFiles(join(dir, entry.name))).map(file => `${entry.name}/${file}`));
      }
    } else {
      throw new Error(`Expected a regular file or directory: ${join(dir, entry.name)}`);
    }
  }
  return files.sort();
}

function revision(source = gameSystems) {
  try {
    return execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

async function extensionContents(name, from, to, files, rev, overlay = {}) {
  const source = `GameSystems/extensions/${name}`;
  const contents = new Map();
  const hashes = {};
  for (const file of files) {
    const data = await readFile(overlay[file] ?? joinRelative(from, file));
    contents.set(file, data);
    hashes[file] = sha256(data);
  }
  const previous = await optional(readFile(join(to, 'SYNCED.json'), 'utf8'), '');
  let old;
  try { old = JSON.parse(previous); } catch { /* Regenerate malformed metadata. */ }
  const same = old?.source === source && JSON.stringify(old.files) === JSON.stringify(hashes);
  contents.set('SYNCED.json', Buffer.from(JSON.stringify({
    source,
    gameSystemsCommit: same ? old.gameSystemsCommit ?? rev : rev,
    files: hashes,
  }, null, 2) + '\n'));
  return contents;
}

async function plan() {
  const copies = [];
  const rev = revision();
  for (const name of EXTENSIONS) {
    let from = join(gameSystems, 'extensions', name);
    const to = join(extensions, name);
    const skip = name === 'character-cc' ? ['vendor', 'assets'] : [];
    await assertOwned(to);
    const options = { recursive: false, skip: ['SYNCED.json'] };
    let sourceRevision = rev;
    let files = await listFiles(from, options);
    const required = JOINT_LIMIT_FILES[name];
    if ((name === 'melee' && !files.length) || (required && !files.includes(required))) {
      from = join(meleeSource, 'extensions', name);
      files = await listFiles(from, options);
      sourceRevision = revision(meleeSource);
    }
    if (!files.length) throw new Error(`GameSystems extension is missing or empty: ${from}`);
    if (required && !files.includes(required)) throw new Error(`Missing ${required} in ${from}. Set GAMESYSTEMS_MELEE_DIR to the joint-limit worktree.`);
    for (const file of REQUIRED_FILES[name] ?? []) {
      if (!files.includes(file)) throw new Error(`Missing ${file} in ${from}: that GameSystems source predates what the game needs (see docs/P6A_DAMAGE_NOTES.md).`);
    }
    const overlay = {};
    for (const file of ANIM_OVERLAY_FILES[name] ?? []) {
      if (files.includes(file)) continue;
      overlay[file] = join(meleeSource, 'extensions', name, file);
      files = [...files, file].sort();
    }
    const contents = await extensionContents(name, from, to, files, sourceRevision, overlay);
    copies.push({ name, from, to, files, skip, contents });
  }

  const vehicles = join(gameSystems, 'export', 'vehicles');
  const vehicleSpecs = join(vendor, 'vehicles');
  const vehicleAssets = join(root, 'public', 'vehicle-assets');
  await assertOwned(vehicleSpecs);
  await assertOwned(vehicleAssets);
  // The GameSystems export fuses bumpers into the body and groups Aster glass/lamps by material.
  // Split them here (deterministically) so the damage rigs can address bumpers, panes and lamps.
  const glbFiles = VEHICLE_FILES.filter(file => file.endsWith('.glb'));
  const glbContents = new Map();
  for (const file of glbFiles) {
    const id = file.replace(/.glb$/, '');
    const rules = vehicleSplitRules[id];
    if (!rules) throw new Error(`No vehicle split rules for ${file}`);
    glbContents.set(file, splitVehicle(await readFile(joinRelative(vehicles, file)), rules).buffer);
  }
  // Car-entry anchors come from the GameSystems export when it has them, otherwise from the anim-graph source.
  const sidecars = [...VEHICLE_FILES.filter(file => file.endsWith('.json')), ...ANCHOR_FILES];
  const sidecarContents = new Map();
  for (const file of sidecars) {
    const primary = await optional(readFile(joinRelative(vehicles, file)), null);
    sidecarContents.set(file, primary ?? await readFile(join(meleeSource, 'export', 'vehicles', file)));
  }
  copies.push(
    { name: 'Vehicle visual assets', from: vehicles, to: vehicleAssets, files: glbFiles, contents: glbContents },
    { name: 'Vehicle sidecars', from: vehicles, to: vehicleSpecs, files: sidecars, contents: sidecarContents },
  );

  // Weapon models and the attachment library (W2). The catalog travels with the weapons extension; the GLBs are served.
  const weapons = join(gameSystems, 'export', 'weapons');
  const weaponAssets = join(root, 'public', 'weapon-assets');
  await assertOwned(weaponAssets);
  // validation.json is the manifest of built models and their sockets; the view loads only what it lists.
  const weaponFiles = (await listFiles(weapons, { recursive: false }))
    .filter(file => file.endsWith('.glb') || file === 'validation.json');
  if (!weaponFiles.includes('morrow.glb')) throw new Error(`GameSystems weapon export missing at ${weapons}`);
  copies.push({ name: 'Weapon models', from: weapons, to: weaponAssets, files: weaponFiles });

  const character = join(contracts, 'src', 'extensions', 'character-cc');
  const cc = join(character, 'vendor', 'cc');
  const ccFiles = await listFiles(cc);
  if (!ccFiles.includes('character.js')) {
    throw new Error(`Contracts character snapshot missing at ${cc}. Use CONTRACTS_DIR to point to a synced checkout.`);
  }
  const from = join(character, 'assets');
  const json = async name => JSON.parse(await readFile(join(from, name), 'utf8'));
  const [hair, clothing] = await Promise.all(['hair.json', 'clothing.json'].map(json));
  const availableAssets = new Set(await listFiles(from));
  const assets = [...new Set(avatarAssetFiles({ hair, clothing }))].sort();
  for (const file of assets) {
    if (!availableAssets.has(file)) throw new Error(`Avatar asset missing in Contracts: ${file}`);
  }
  const ccTarget = join(extensions, 'character-cc', 'vendor', 'cc');
  await assertOwned(ccTarget);
  await assertOwned(avatarAssets);
  copies.push({ name: 'Contracts character modules', from: cc, to: ccTarget, files: ccFiles });
  copies.push({ name: 'Contracts avatar assets', from, to: avatarAssets, files: assets });
  return copies;
}

async function checkImportGraph(copies) {
  await init;
  const planned = new Map(copies.flatMap(({ from, to, files, contents }) => files.map(file => [
    joinRelative(to, file), contents?.get(file) ?? joinRelative(from, file),
  ])));
  const queue = (await listFiles(src, { skip: ['vendor'] }))
    .filter(file => /\.(m?js)$/.test(file)).map(file => joinRelative(src, file));
  const seen = new Set();
  const used = new Set();
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const source = planned.get(file) ?? file;
    const code = Buffer.isBuffer(source) ? source.toString('utf8') : await readFile(source, 'utf8');
    const [imports] = parse(code, slash(relative(root, file)));
    for (const { n: specifier } of imports) {
      if (!specifier?.startsWith('.')) continue;
      const target = resolve(dirname(file), specifier.split(/[?#]/)[0]);
      if (isWithin(extensions, target)) {
        const [name] = slash(relative(extensions, target)).split('/');
        if (!EXTENSIONS.includes(name)) {
          throw new Error(`Extension "${name}" imported by ${relative(root, file)} is missing from EXTENSIONS`);
        }
        used.add(name);
      }
      if (isWithin(vendor, target) && !planned.has(target)) {
        throw new Error(`Unsynced import "${specifier}" in ${relative(root, file)}`);
      }
      if (/\.(m?js)$/.test(target)) queue.push(target);
    }
  }
  return [...used].sort();
}

async function compareCopy({ from, to, files, skip, contents }) {
  const names = new Set(contents?.keys() ?? files);
  const stale = (await listFiles(to, { skip })).filter(file => !names.has(file));
  const changed = [...stale];
  for (const file of names) {
    const dest = joinRelative(to, file);
    const data = contents?.get(file) ?? await readFile(joinRelative(from, file));
    const old = await optional(readFile(dest), null);
    if (old?.equals(data)) continue;
    changed.push(file);
    if (!check) {
      await mkdir(dirname(dest), { recursive: true });
      // Stage on the same filesystem but outside the mirrored directories.
      // Replacement also leaves the original inode intact if it had a hard link.
      const temporary = join(vendor, `.sync-${randomUUID()}`);
      try {
        await writeFile(temporary, data, { flag: 'wx' });
        await rename(temporary, dest);
      } finally {
        await rm(temporary, { force: true });
      }
    }
  }
  if (!check) {
    for (const file of stale) await rm(joinRelative(to, file), { force: true });
  }
  return changed;
}

try {
  const copies = await plan();
  const used = await checkImportGraph(copies);
  let differences = 0;
  for (const copy of copies) {
    const changed = await compareCopy(copy);
    differences += changed.length;
    if (changed.length) console.log(`${checkLabel} ${copy.name}: ${changed.length} file(s) ${check ? 'differ' : 'changed'}`);
  }
  console.log(`${checkLabel}: ${differences} differences across ${EXTENSIONS.length} extensions, vehicle assets and Contracts. Imports: ${used.join(', ') || 'none'}.`);
  if (check && differences) process.exitCode = 1;
} catch (error) {
  console.error(`${checkLabel}: ${error.message}`);
  process.exitCode = 1;
}
