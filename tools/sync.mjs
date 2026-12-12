#!/usr/bin/env node
// Adapted from ZombieGame's sync: mirror extensions, record hashes, check the import graph,
// and take the MIT CharacterCreator snapshot and runtime assets from Contracts.
//
//   node tools/sync.mjs            copy GameSystems as COMMITTED at HEAD of main (git blobs, not the working tree), then
//                                  write vendor.lock.json. Other lanes' uncommitted files in the shared gs-main worktree
//                                  are ignored, so one lane's committed and pushed work can be locked at any time.
//   node tools/sync.mjs --write    the same, spelled out
//   node tools/sync.mjs --worktree copy the LIVE GameSystems files (uncommitted work included) for local iteration; never
//                                  writes the lock. `npm run dev` and `npm run build` use this.
//   node tools/sync.mjs --check    verify src/vendor and the synced asset folders against vendor.lock.json; needs no
//                                  sibling checkout. When the GameSystems source is present, its drift is reported too.
//   node tools/sync.mjs --locked   copy from the sources but never rewrite the lock: the result must match it exactly
//                                  (tools/fetch-vendor.mjs uses this after fetching the locked commits from GitHub).
//
// Sources. GameSystems comes from its `main` branch only: the gs-main worktree (../temp/gs-main), else ../GameSystems.
// GAMESYSTEMS_DIR overrides it, and the sync warns when that source is not on main. The lock is written only when HEAD is
// on origin/main (pushed), because tools/fetch-vendor.mjs and CI fetch the locked commit from GitHub. Contracts (CONTRACTS_DIR, default
// ../NightfallContractsWebXR-interaction) supplies the CharacterCreator MIT snapshot that its character-cc sync produced.
//
// Text files (.js, .json, ...) are copied with LF line endings, so the hashes in vendor.lock.json do not depend on the
// checkout's core.autocrlf and a clean clone on any OS reproduces them.
//
// Animals (C14): public/animal-assets is baked from creature-kit (CREATURE_KIT_DIR, default ../creature-kit) at the commit
// the lock pins (sources.CreatureKit), by tools/animals-bake.mjs. `CREATURE_KIT_COMMIT=main npm run sync` moves the pin.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init, parse } from 'es-module-lexer';
import { avatarAssetFiles } from '../src/game/avatar-config.js';
import { splitVehicle } from './vehicle-rig/split.mjs';
import { vehicleSplitRules } from './vehicle-rig/models.mjs';
import { planAnimalAssets } from './animals-bake.mjs';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const src = join(root, 'src');
const vendor = join(src, 'vendor');
const extensions = join(vendor, 'extensions');
const avatarAssets = join(root, 'public', 'avatar-assets');
const lockPath = join(root, 'vendor.lock.json');
const LOCK_SCHEMA = 'opencity.vendor-lock.v1';
const GAMESYSTEMS_REPO = 'https://github.com/kblood/GameSystems.git';
const CHARACTER_CREATOR_REPO = 'https://github.com/kblood/CharacterCreator.git';
const EXTENSIONS = ['host', 'adapters', 'avatar', 'character-cc', 'humanoid', 'audio', 'ai', 'hitreact',
  'vehicle', 'vehicle-dynamics', 'vehicle-damage', 'checkpoint', 'gore', 'fire-fx', 'thermal', 'pools', 'smoke', 'flow',
  'vehicle-render', 'vehicle-materials', 'anim-graph', 'melee', 'static-instances', 'smashables', 'police-response', 'weather', 'business', 'perception', 'social', 'barks', 'weapon-pose', 'world-layout',
  'weapons', 'gunshot-audio', 'onboarding', 'parking', 'transit', 'fauna', 'fauna-view', 'buildings', 'garages', 'water', 'facades', 'lod',
  'impostors', 'far-field', 'sky', 'stream-jobs', 'traffic-signals'];
// Files the game cannot do without. A GameSystems source that lacks them predates what the game needs: vehicle-damage
// without crumple.js is the old radial dent (goal A3); anim-graph and humanoid without the joint limits are pre-A6b.
const REQUIRED_FILES = {
  'vehicle-damage': ['crumple.js'], 'anim-graph': ['limits.js'], humanoid: ['joint_limits.js'], vehicle: ['anchors.js'],
};
const VEHICLE_IDS = ['vireo_coupe', 'mote_hatch', 'halden_suv', 'tolvan_box', 'skarv_gt', 'linden_saloon'];
const ANCHOR_FILES = VEHICLE_IDS.map(id => `${id}.anchors.json`);
const VEHICLE_FILES = VEHICLE_IDS.flatMap(id => [
  `${id}.glb`, `${id}.vehicle.json`, `${id}.seats.json`, `${id}_lod1.glb`, `${id}_lod2.glb`,
]);
// CharacterCreator is GPL-3.0-or-later after 0d78054 (2026-10-03). Only these MIT commits may be vendored (LICENSE-NOTES.md).
const MIT_CHARACTER_CREATOR = new Set(['dc664c07cb10b3e8da3b79d510dfd0e80f7a13e7']);
const TEXT = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.css', '.html', '.glsl', '.wgsl', '.svg', '.csv']);
// Generated per-folder metadata. It is written by the sync but not locked: it names the local source and commit.
const METADATA = 'SYNCED.json';

const argv = process.argv.slice(2);
const check = argv.includes('--check');
const locked = argv.includes('--locked');
const live = argv.includes('--worktree');
if (live && (check || locked)) throw new Error('--worktree cannot be combined with --check or --locked');
const mode = check ? 'check' : locked ? 'locked' : live ? 'worktree' : 'sync';
const joinRelative = (dir, path) => join(dir, ...path.split('/'));
const slash = path => path.split(sep).join('/');
const sha256 = data => createHash('sha256').update(data).digest('hex');
const rel = path => slash(relative(root, path));

function isWithin(parent, path) {
  const r = relative(parent, path);
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

async function optional(promise, fallback) {
  try { return await promise; }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

/** CRLF -> LF for text files, so the vendored bytes are the same on every checkout. */
function normalise(file, data) {
  if (!TEXT.has(extname(file).toLowerCase()) || !data.includes(13)) return data;
  return Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}

async function listFiles(dir, { recursive = true, skip = [] } = {}) {
  const entries = await optional(readdir(dir, { withFileTypes: true }), []);
  const files = [];
  for (const entry of entries) {
    if (skip.includes(entry.name)) continue;
    if (entry.isFile()) files.push(entry.name);
    else if (entry.isDirectory()) {
      if (recursive) {
        files.push(...(await listFiles(join(dir, entry.name), { skip })).map(file => `${entry.name}/${file}`));
      }
    } else {
      throw new Error(`Expected a regular file or directory: ${join(dir, entry.name)}`);
    }
  }
  return files.sort();
}

function git(source, ...args) {
  try {
    // trimEnd, not trim: porcelain output starts with a status column that may be a space.
    return execFileSync('git', ['-C', source, ...args], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd();
  } catch {
    return null;
  }
}

async function defaultGameSystems() {
  try {
    return await realpath(join(root, '../temp/gs-main'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return join(root, '../GameSystems');
  }
}

/** The sources: resolved paths, commits and warnings. Throws when a source checkout is missing. */
async function sources() {
  const gameSystems = await realpath(resolve(process.env.GAMESYSTEMS_DIR || await defaultGameSystems()));
  const contracts = await realpath(resolve(process.env.CONTRACTS_DIR || join(root, '../NightfallContractsWebXR-interaction')));
  const commit = git(gameSystems, 'rev-parse', 'HEAD');
  const warnings = [];
  const notes = [];
  let lockable = Boolean(commit) && !live;
  if (!locked) {
    const branch = git(gameSystems, 'rev-parse', '--abbrev-ref', 'HEAD');
    const onMain = branch === 'main'
      || ['main', 'origin/main'].some(ref => git(gameSystems, 'merge-base', '--is-ancestor', 'HEAD', ref) !== null);
    if (!commit) warnings.push(`GameSystems source ${gameSystems} is not a git checkout: the lock cannot name a commit.`);
    else if (!onMain) {
      lockable = false;
      warnings.push(`GameSystems source ${gameSystems} is on "${branch}", not main. OpenCity syncs from GameSystems main only: `
        + 'merge the branch into main first. A lane that truly needs an unmerged branch must say so in review.');
    } else if (!live && git(gameSystems, 'merge-base', '--is-ancestor', 'HEAD', 'origin/main') === null) {
      lockable = false;
      warnings.push(`GameSystems HEAD ${commit.slice(0, 7)} is not on origin/main yet. Push GameSystems main, then run npm run sync `
        + 'again: CI and clean clones fetch the locked commit from GitHub.');
    }
    // Uncommitted work in the synced paths: other lanes' WIP in the shared worktree. Only the synced extensions matter.
    const synced = new Set([...EXTENSIONS.map(name => `extensions/${name}/`), 'export/vehicles/', 'export/weapons/', 'export/facades/', 'audio/gunshots/']);
    const dirty = (git(gameSystems, 'status', '--porcelain', '--untracked-files=all', '--', 'extensions', 'export/vehicles', 'export/weapons', 'export/facades', 'audio/gunshots') ?? '')
      .split('\n').filter(Boolean).map(line => line.slice(3).replace(/^"|"$/g, ''))
      .filter(path => [...synced].some(prefix => path.startsWith(prefix)));
    if (dirty.length) {
      const where = [...new Set(dirty.map(path => path.split('/').slice(0, 2).join('/')))].join(', ');
      notes.push(live
        ? `copying uncommitted GameSystems work in ${where} (this copy does not match the lock; --check will say so)`
        : `uncommitted GameSystems work in ${where} is NOT in this copy (it is synced as committed at ${commit?.slice(0, 7)}). `
          + 'Commit it to GameSystems main and push to lock it, or use `npm run dev` / `npm run sync -- --worktree` to try it.');
    }
  }
  const reader = live || !commit ? liveReader(gameSystems) : committedReader(gameSystems, commit);
  return { gameSystems, contracts, commit, warnings, notes, lockable, reader };
}

/** GameSystems files from the working tree (--worktree, or a source that is not a git checkout). */
function liveReader(gameSystems) {
  return {
    label: 'working tree',
    list: dir => listFiles(joinRelative(gameSystems, dir), { recursive: false, skip: [METADATA] }),
    async readMany(paths) {
      const contents = new Map();
      for (const path of paths) contents.set(path, await readFile(joinRelative(gameSystems, path)));
      return contents;
    },
  };
}

/** GameSystems files as committed at `rev`: git blobs, untouched by the working tree, core.autocrlf or other lanes' WIP. */
function committedReader(gameSystems, rev) {
  const run = (args, input) => {
    const result = spawnSync('git', ['-C', gameSystems, ...args], { windowsHide: true, input, maxBuffer: 1 << 30 });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr?.toString().trim()}`);
    return result.stdout;
  };
  return {
    label: `commit ${rev.slice(0, 7)}`,
    async list(dir) {
      const files = [];
      for (const entry of run(['ls-tree', '-z', rev, '--', `${dir}/`]).toString('utf8').split('\0').filter(Boolean)) {
        const [meta, path] = entry.split('\t');
        const [mode, type] = meta.split(' ');
        const name = path.slice(dir.length + 1);
        if (type !== 'blob' || name === METADATA) continue;
        if (mode === '120000') throw new Error(`Expected a regular file, found a symlink: ${path} at ${rev.slice(0, 7)}`);
        files.push(name);
      }
      return files.sort();
    },
    async readMany(paths) {
      // One `git cat-file --batch` for every path: "<sha> blob <size>\n<bytes>\n" per object, "<name> missing\n" if absent.
      const out = run(['cat-file', '--batch'], paths.map(path => `${rev}:${path}\n`).join(''));
      const contents = new Map();
      let at = 0;
      for (const path of paths) {
        const end = out.indexOf(10, at);
        const header = out.subarray(at, end).toString('utf8');
        if (header.endsWith(' missing')) {
          throw Object.assign(new Error(`${path} is not committed at GameSystems ${rev.slice(0, 7)}`), { code: 'ENOENT', path });
        }
        const size = Number(header.split(' ')[2]);
        contents.set(path, out.subarray(end + 1, end + 1 + size));
        at = end + 1 + size + 1;
      }
      return contents;
    },
  };
}

/** Read `files` under `dir` (GameSystems-relative) through the reader, LF-normalised, keyed by the name inside `dir`. */
async function readSource(reader, dir, files) {
  const blobs = await reader.readMany(files.map(file => `${dir}/${file}`));
  return new Map(files.map(file => [file, normalise(file, blobs.get(`${dir}/${file}`))]));
}

async function assertOwned(path, roots) {
  for (const source of roots) {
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

async function readContents(from, files) {
  const contents = new Map();
  for (const file of files) contents.set(file, normalise(file, await readFile(joinRelative(from, file))));
  return contents;
}

/** Every copy the sync makes: { name, key, to, files, skip, contents, extension?, commit? }. */
async function plan({ gameSystems, contracts, commit: rev, reader }) {
  const roots = [gameSystems, contracts];
  const copies = [];
  for (const name of EXTENSIONS) {
    const from = join(gameSystems, 'extensions', name);
    const to = join(extensions, name);
    const skip = name === 'character-cc' ? ['vendor', 'assets', METADATA] : [METADATA];
    await assertOwned(to, roots);
    const files = await reader.list(`extensions/${name}`);
    if (!files.length) {
      throw new Error(`GameSystems extension "${name}" is missing or empty in ${reader.label} of ${gameSystems}. `
        + 'Commit it to GameSystems main and push (or try it with --worktree).');
    }
    for (const file of REQUIRED_FILES[name] ?? []) {
      if (!files.includes(file)) {
        throw new Error(`Missing ${file} in ${from} (${reader.label}): that GameSystems source predates what the game needs. Sync from GameSystems main.`);
      }
    }
    const contents = await readSource(reader, `extensions/${name}`, files);
    const commit = (rev && git(gameSystems, 'log', '-1', '--format=%H', rev, '--', `extensions/${name}`)) || rev;
    contents.set(METADATA, Buffer.from(JSON.stringify({
      source: `GameSystems/extensions/${name}`,
      gameSystemsCommit: rev,
      extensionCommit: commit,
      files: Object.fromEntries(files.map(file => [file, sha256(contents.get(file))])),
    }, null, 2) + '\n'));
    copies.push({ name, key: name, extension: true, commit, to, files, skip, contents });
  }

  const vehicles = join(gameSystems, 'export', 'vehicles');
  const vehicleSpecs = join(vendor, 'vehicles');
  const vehicleAssets = join(root, 'public', 'vehicle-assets');
  await assertOwned(vehicleSpecs, roots);
  await assertOwned(vehicleAssets, roots);
  // The GameSystems export fuses bumpers into the body.
  // Split them here (deterministically) so the damage rigs can address bumpers, panes and lamps.
  const glbFiles = VEHICLE_FILES.filter(file => file.endsWith('.glb'));
  const glbContents = new Map();
  for (const file of glbFiles) {
    const id = file.replace(/.glb$/, '');
    const rules = vehicleSplitRules[id];
    if (!rules) throw new Error(`No vehicle split rules for ${file}`);
    glbContents.set(file, Buffer.from(splitVehicle((await reader.readMany([`export/vehicles/${file}`])).get(`export/vehicles/${file}`), rules).buffer));
  }
  // GameSystems tools/lod (lod-kit) LODs, served under vehicle-assets/lod-kit/ and used with ?carLods=kit. They are copied
  // as built, not split: they carry KHR_mesh_quantization (Int8/Int16 normals) and the split's tight repack would break
  // the 4-byte vertex alignment. Nothing in them needs splitting: the damage rigs address LOD0 only.
  const lodKitFiles = (await reader.list('export/vehicles/lod-kit')).filter(file => /_lod[12]\.glb$/.test(file));
  for (const [file, data] of await readSource(reader, 'export/vehicles/lod-kit', lodKitFiles)) glbContents.set(`lod-kit/${file}`, data);
  glbFiles.push(...lodKitFiles.map(file => `lod-kit/${file}`));
  const sidecars = [...VEHICLE_FILES.filter(file => file.endsWith('.json')), ...ANCHOR_FILES].sort();
  const vehicleCommit = (rev && git(gameSystems, 'log', '-1', '--format=%H', rev, '--', 'export/vehicles')) || rev;
  copies.push(
    { name: 'Vehicle visual assets', key: rel(vehicleAssets), commit: vehicleCommit, to: vehicleAssets, files: glbFiles,
      contents: glbContents, origin: 'GameSystems/export/vehicles (split by tools/vehicle-rig)' },
    { name: 'Vehicle sidecars', key: rel(vehicleSpecs), commit: vehicleCommit, to: vehicleSpecs, files: sidecars,
      contents: await readSource(reader, 'export/vehicles', sidecars), origin: 'GameSystems/export/vehicles' },
  );

  // Weapon models and the attachment library (W2). The catalog travels with the weapons extension; the GLBs are served.
  // validation.json is the manifest of built models and their sockets; the view loads only what it lists, at LOD0.
  const weaponAssets = join(root, 'public', 'weapon-assets');
  await assertOwned(weaponAssets, roots);
  const weaponFiles = (await reader.list('export/weapons'))
    .filter(file => file.endsWith('.glb') && !file.endsWith('_lod1.glb') || file === 'validation.json');
  if (!weaponFiles.includes('validation.json') || !weaponFiles.includes('attachments.glb')) {
    throw new Error(`GameSystems weapon export missing in export/weapons (${reader.label}). Sync from GameSystems main.`);
  }
  const weaponCommit = (rev && git(gameSystems, 'log', '-1', '--format=%H', rev, '--', 'export/weapons')) || rev;
  copies.push({ name: 'Weapon models', key: rel(weaponAssets), commit: weaponCommit, to: weaponAssets, files: weaponFiles,
    contents: await readSource(reader, 'export/weapons', weaponFiles), origin: 'GameSystems/export/weapons' });

  // S1: the gunshot banks (CC0 procedural renders, listed with hashes in their licences.json) for extensions/gunshot-audio.
  const gunshotAudio = join(root, 'public', 'gunshot-audio');
  await assertOwned(gunshotAudio, roots);
  const gunshotFiles = await reader.list('audio/gunshots');
  if (!gunshotFiles.includes('licences.json')) {
    throw new Error(`GameSystems audio/gunshots is missing or has no licences.json in ${reader.label}. Sync from GameSystems main.`);
  }
  copies.push({ name: 'Gunshot banks', key: rel(gunshotAudio), to: gunshotAudio, files: gunshotFiles,
    commit: (rev && git(gameSystems, 'log', '-1', '--format=%H', rev, '--', 'audio/gunshots')) || rev,
    contents: await readSource(reader, 'audio/gunshots', gunshotFiles), origin: 'GameSystems/audio/gunshots' });

  // R7-4: the facade atlas (CC0 trim sheet, ambientCG layers, Blender room cards; licences.json lists every source).
  const facadeAssets = join(root, 'public', 'facade-assets');
  await assertOwned(facadeAssets, roots);
  const facadeFiles = (await reader.list('export/facades')).filter(file => file.endsWith('.webp') || file === 'manifest.json' || file === 'licences.json');
  if (!facadeFiles.includes('manifest.json') || !facadeFiles.includes('licences.json')) {
    throw new Error(`GameSystems export/facades is missing its manifest or licences in ${reader.label}. Sync from GameSystems main.`);
  }
  copies.push({ name: 'Facade atlas', key: rel(facadeAssets), to: facadeAssets, files: facadeFiles,
    commit: (rev && git(gameSystems, 'log', '-1', '--format=%H', rev, '--', 'export/facades')) || rev,
    contents: await readSource(reader, 'export/facades', facadeFiles), origin: 'GameSystems/export/facades' });

  const character = join(contracts, 'src', 'extensions', 'character-cc');
  const cc = join(character, 'vendor', 'cc');
  // Contracts' own SYNCED.json records the CharacterCreator commit and a timestamp; it is read, not copied.
  const ccFiles = await listFiles(cc, { skip: [METADATA] });
  if (!ccFiles.includes('character.js')) {
    throw new Error(`Contracts character snapshot missing at ${cc}. Use CONTRACTS_DIR to point to a synced checkout.`);
  }
  const ccManifest = JSON.parse(await optional(readFile(join(cc, METADATA), 'utf8'), '{}'));
  const ccCommit = ccManifest.sourceCommit ?? null;
  if (!MIT_CHARACTER_CREATOR.has(ccCommit)) {
    throw new Error(`Contracts' character snapshot comes from CharacterCreator ${ccCommit}, which is not an allowed MIT commit `
      + '(CharacterCreator is GPL after 0d78054). Re-sync Contracts from the MIT commit, or record an owner grant first.');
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
  await assertOwned(ccTarget, roots);
  await assertOwned(avatarAssets, roots);
  copies.push({ name: 'Contracts character modules', key: rel(ccTarget), characterCreator: true, commit: ccCommit,
    to: ccTarget, files: ccFiles, skip: [METADATA], contents: await readContents(cc, ccFiles),
    origin: 'CharacterCreator web/ via Contracts character-cc (sync_cc.mjs)' });
  copies.push({ name: 'Contracts avatar assets', key: rel(avatarAssets), characterCreator: true, commit: ccCommit,
    to: avatarAssets, files: assets, contents: await readContents(from, assets),
    origin: 'CharacterCreator output/ via Contracts character-cc (sync_cc.mjs)' });

  // C14 animals: creature-kit real-species individuals baked to GLBs from the pinned kit commit (tools/animals-bake.mjs).
  const animalAssets = join(root, 'public', 'animal-assets');
  await assertOwned(animalAssets, roots);
  const animals = await planAnimalAssets({ root, to: animalAssets, pinned: (await readLock())?.sources?.CreatureKit?.commit });
  if (!locked) for (const warning of animals.warnings) console.warn(`${mode}: warning: ${warning}`);
  copies.push({ ...animals.copy, creatureKit: animals.source });
  return copies;
}

/** The copies vendor.lock.json describes, read from what is on disk now. */
function lockedCopies(lock) {
  const copies = [];
  for (const [name, entry] of Object.entries(lock.extensions ?? {})) {
    copies.push({ name, key: name, extension: true, to: join(extensions, name), files: Object.keys(entry.files).sort(),
      skip: name === 'character-cc' ? ['vendor', 'assets', METADATA] : [METADATA], hashes: entry.files });
  }
  for (const [key, entry] of Object.entries(lock.copies ?? {})) {
    copies.push({ name: key, key, to: joinRelative(root, key), files: Object.keys(entry.files).sort(), skip: [METADATA],
      hashes: entry.files });
  }
  return copies;
}

function buildLock(copies, { commit }) {
  const ccCommit = copies.find(copy => copy.characterCreator)?.commit ?? null;
  const kit = copies.find(copy => copy.creatureKit)?.creatureKit;
  const hashes = copy => Object.fromEntries(copy.files.map(file => [file, sha256(copy.contents.get(file))]));
  return {
    schema: LOCK_SCHEMA,
    note: 'Written by `npm run sync` (tools/sync.mjs). Do not edit by hand. `node tools/sync.mjs --check` fails when the vendor '
      + 'copy differs; `node tools/fetch-vendor.mjs` restores it in a clean clone from these commits.',
    sources: {
      GameSystems: { repo: GAMESYSTEMS_REPO, ref: 'main', commit },
      CharacterCreator: { repo: CHARACTER_CREATOR_REPO, commit: ccCommit, licence: 'MIT snapshot',
        via: 'NightfallContractsWebXR character-cc: GameSystems extensions/character-cc/sync_cc.mjs' },
      ...(kit ? { CreatureKit: { repo: kit.repo, ref: kit.ref, commit: kit.commit, licence: kit.licence,
        via: 'tools/animals-bake.mjs bakes public/animal-assets from it' } } : {}),
    },
    extensions: Object.fromEntries(copies.filter(copy => copy.extension)
      .map(copy => [copy.name, { commit: copy.commit, files: hashes(copy) }])),
    copies: Object.fromEntries(copies.filter(copy => !copy.extension)
      .map(copy => [copy.key, { from: copy.origin, commit: copy.commit, files: hashes(copy) }])),
  };
}

/**
 * Source files with uncommitted changes (another lane's work in progress in the shared checkout): their import errors are
 * warnings, not failures, so one lane's WIP against an unmerged GameSystems change does not block every sync. A clean
 * checkout (CI, a fresh clone) has none, so there every import error fails.
 */
function untrackedSources() {
  const out = git(root, 'status', '--porcelain', '-z', '--untracked-files=all', '--', 'src');
  return new Set((out ?? '').split('\0').filter(entry => /^.. /.test(entry)).map(entry => joinRelative(root, entry.slice(3))));
}

async function checkImportGraph(planned, extensionNames) {
  await init;
  const untracked = untrackedSources();
  const fail = (file, message) => {
    if (!untracked.has(file)) throw new Error(message);
    console.warn(`${mode}: warning (file with uncommitted changes, not failed): ${message}`);
  };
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
    const [imports] = parse(code, rel(file));
    for (const { n: specifier } of imports) {
      if (!specifier?.startsWith('.')) continue;
      const target = resolve(dirname(file), specifier.split(/[?#]/)[0]);
      if (isWithin(extensions, target)) {
        const [name] = slash(relative(extensions, target)).split('/');
        if (!extensionNames.includes(name)) {
          fail(file, `Extension "${name}" imported by ${relative(root, file)} is missing from EXTENSIONS`);
          continue;
        }
        used.add(name);
      }
      if (isWithin(vendor, target) && !planned.has(target)) {
        fail(file, `Unsynced import "${specifier}" in ${relative(root, file)}`);
        continue;
      }
      if (/\.(m?js)$/.test(target)) queue.push(target);
    }
  }
  return [...used].sort();
}

/** Write (sync) or compare (dry) one copy. Returns the files that differ. */
async function applyCopy({ to, files, skip = [], contents }, { write }) {
  const names = new Set(contents.keys());
  const stale = (await listFiles(to, { skip })).filter(file => !names.has(file));
  const changed = [...stale];
  for (const file of names) {
    const dest = joinRelative(to, file);
    const data = contents.get(file);
    const old = await optional(readFile(dest), null);
    if (old?.equals(data)) continue;
    if (file !== METADATA) changed.push(file);
    if (write) {
      await mkdir(dirname(dest), { recursive: true });
      // Stage on the same filesystem but outside the mirrored directories.
      // Replacement also leaves the original inode intact if it had a hard link.
      const temporary = join(vendor, `.sync-${randomUUID()}`);
      await mkdir(vendor, { recursive: true });
      try {
        await writeFile(temporary, data, { flag: 'wx' });
        await rename(temporary, dest);
      } finally {
        await rm(temporary, { force: true });
      }
    }
  }
  if (write) {
    for (const file of stale) await rm(joinRelative(to, file), { force: true });
  }
  return changed;
}

/** Compare what is on disk with the lock. Returns a list of problems (empty when it matches). */
async function verifyAgainstLock(lock) {
  const problems = [];
  if (lock.schema !== LOCK_SCHEMA) problems.push(`vendor.lock.json: schema is ${lock.schema}, expected ${LOCK_SCHEMA}`);
  const names = Object.keys(lock.extensions ?? {});
  const missingNames = EXTENSIONS.filter(name => !names.includes(name));
  const extraNames = names.filter(name => !EXTENSIONS.includes(name));
  if (missingNames.length || extraNames.length) {
    problems.push(`vendor.lock.json extensions differ from EXTENSIONS in tools/sync.mjs (missing: ${missingNames.join(', ') || 'none'}; `
      + `extra: ${extraNames.join(', ') || 'none'}). Run npm run sync.`);
  }
  for (const copy of lockedCopies(lock)) {
    const stale = (await listFiles(copy.to, { skip: copy.skip })).filter(file => !Object.hasOwn(copy.hashes, file));
    const missing = [];
    const changed = [];
    for (const [file, hash] of Object.entries(copy.hashes)) {
      const data = await optional(readFile(joinRelative(copy.to, file)), null);
      if (!data) missing.push(file);
      else if (sha256(data) !== hash) changed.push(file);
    }
    const list = (label, files) => files.length ? [`${label} ${files.slice(0, 6).join(', ')}${files.length > 6 ? ` (+${files.length - 6})` : ''}`] : [];
    const parts = [...list('missing', missing), ...list('changed', changed), ...list('not in the lock', stale)];
    if (parts.length) problems.push(`${rel(copy.to)}: ${parts.join('; ')}`);
  }
  return problems;
}

async function readLock() {
  const text = await optional(readFile(lockPath, 'utf8'), null);
  if (text === null) return null;
  return JSON.parse(text);
}

async function runCheck() {
  const lock = await readLock();
  if (!lock) throw new Error('vendor.lock.json is missing. Run npm run sync (with the GameSystems main and Contracts checkouts) to write it.');
  const problems = await verifyAgainstLock(lock);
  for (const problem of problems) console.error(`check: ${problem}`);
  if (problems.length) {
    console.error('check: the vendor copy differs from vendor.lock.json. Run `npm run sync` (sibling checkouts) or '
      + '`node tools/fetch-vendor.mjs` (clean clone, fetches the locked commits) to restore it.');
  }
  // The import graph over what is on disk, so a check needs no source checkout.
  const planned = new Map(lockedCopies(lock).flatMap(({ to, files }) => files.map(file => [joinRelative(to, file), joinRelative(to, file)])));
  const used = problems.length ? [] : await checkImportGraph(planned, Object.keys(lock.extensions));
  // Drift: when the GameSystems main checkout is here, say whether it has moved past the lock.
  let drift = '';
  try {
    const found = await sources();
    for (const warning of found.warnings) console.warn(`check: warning: ${warning}`);
    for (const note of found.notes) console.log(`check: note: ${note}`);
    const fresh = buildLock(await plan(found), found);
    const differ = [];
    for (const group of ['extensions', 'copies']) {
      for (const [key, entry] of Object.entries(fresh[group])) {
        if (JSON.stringify(entry.files) !== JSON.stringify(lock[group]?.[key]?.files)) differ.push(key);
      }
    }
    drift = differ.length
      ? ` NOTICE: committed GameSystems ${found.commit?.slice(0, 7)} differs from the lock in ${differ.join(', ')}; run npm run sync and commit vendor.lock.json.`
      : ` Committed GameSystems ${found.commit?.slice(0, 7)} matches the lock.`;
  } catch (error) {
    drift = ` (no source checkout to compare: ${error.code === 'ENOENT' ? 'not found' : error.message})`;
  }
  console.log(`check: ${problems.length} problem(s) against vendor.lock.json (GameSystems ${lock.sources?.GameSystems?.commit?.slice(0, 7)}, `
    + `${Object.keys(lock.extensions ?? {}).length} extensions). Imports: ${used.join(', ') || 'n/a'}.${drift}`);
  if (problems.length) process.exitCode = 1;
}

async function runSync() {
  let found;
  try {
    found = await sources();
  } catch (error) {
    // A clean clone has no sibling checkouts. `npm run dev`/`build` still run this sync first: accept a vendor copy that
    // matches the lock (tools/fetch-vendor.mjs restored it), and say how to get one when it does not.
    if (error.code !== 'ENOENT' || locked) throw error;
    const lock = await readLock();
    const problems = lock ? await verifyAgainstLock(lock) : ['vendor.lock.json is missing'];
    if (problems.length) {
      throw new Error(`no GameSystems/Contracts checkout (${error.path ?? error.message}) and the vendor copy does not match `
        + `vendor.lock.json (${problems[0]}${problems.length > 1 ? `, +${problems.length - 1} more` : ''}). `
        + 'In a clean clone run `node tools/fetch-vendor.mjs` first.');
    }
    console.log('sync: no source checkouts here; src/vendor and the synced assets match vendor.lock.json, nothing to do.');
    return;
  }
  for (const warning of found.warnings) console.warn(`${mode}: warning: ${warning}`);
  for (const note of found.notes) console.log(`${mode}: note: ${note}`);
  const copies = await plan(found);
  const planned = new Map(copies.flatMap(({ to, contents }) => [...contents.keys()].map(file => [joinRelative(to, file), contents.get(file)])));
  const used = await checkImportGraph(planned, EXTENSIONS);
  let differences = 0;
  for (const copy of copies) {
    const changed = await applyCopy(copy, { write: true });
    differences += changed.length;
    if (changed.length) console.log(`${mode} ${copy.name}: ${changed.length} file(s) changed`);
  }
  const lock = buildLock(copies, found);
  if (locked) {
    const expected = await readLock();
    if (!expected) throw new Error('--locked needs vendor.lock.json');
    const problems = await verifyAgainstLock(expected);
    for (const problem of problems) console.error(`locked: ${problem}`);
    if (problems.length) throw new Error('the fetched sources do not reproduce vendor.lock.json (see above)');
  } else if (live) {
    console.log('worktree: live GameSystems files copied for local iteration; vendor.lock.json is untouched. '
      + 'Lock committed work with `npm run sync`.');
  } else if (!found.lockable || copies.some(copy => copy.creatureKit && !copy.creatureKit.lockable)) {
    console.warn('sync: vendor.lock.json was NOT updated: GameSystems HEAD (or the creature-kit commit) is not pushed main '
      + '(see the warnings above). This vendor copy is for local iteration only; `--check` fails until the lock is rewritten.');
  } else {
    const text = JSON.stringify(lock, null, 2) + '\n';
    const old = await optional(readFile(lockPath, 'utf8'), null);
    if (old !== text) {
      await writeFile(lockPath, text);
      console.log(`sync: wrote vendor.lock.json (GameSystems ${found.commit?.slice(0, 7) ?? 'unknown'}). Commit it with the change that needs it.`);
    }
  }
  console.log(`${mode}: ${differences} differences across ${EXTENSIONS.length} extensions, vehicle assets and Contracts. Imports: ${used.join(', ') || 'none'}.`);
}

try {
  if (check) await runCheck();
  else await runSync();
} catch (error) {
  console.error(`${mode}: ${error.message}`);
  process.exitCode = 1;
}
