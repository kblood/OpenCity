#!/usr/bin/env node
// C14 animals: bake creature-kit real-species individuals (cats and dogs) into GLBs for public/animal-assets.
//
// Used by tools/sync.mjs (planAnimalAssets): the copy is locked in vendor.lock.json like the vehicle assets. The kit source
// is read as COMMITTED (git blobs of one commit, never the working tree), so another lane's uncommitted kit work cannot change
// what is baked, and tools/fetch-vendor.mjs reproduces it from the locked commit on GitHub.
//
//   node tools/animals-bake.mjs --bake <kit-src-dir> <out-dir>   (internal: the child process that does the baking)
//
// The bake runs in a child process whose `three` resolves to OpenCity's own three (r170), whatever the kit pins: three's
// float paths differ slightly between releases, so one pinned three keeps the bytes reproducible. A finished bake is cached
// in .vendor-cache/animals/<key> (key: kit commit, this file, three version), so a sync only bakes when one of them changes.
//
// Node releases differ too: V8's Math functions change in the last bit between releases (Node 22 and 24 disagree on some
// sRGB-to-linear coat colours), so the bake rounds the numbers under glTF `extras` to float32-level precision
// (canonicalGlb). The mesh, skin and clip buffers are float32 already and come out bit-identical; CI (Node 24, Linux),
// this PC and the farm runners then bake the same bytes.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ANIMAL_ASSETS_SCHEMA = 'opencity.animal-assets.v1';
export const CREATURE_KIT_REPO = 'https://github.com/kblood/creature-kit.git';
/** Licence of the baked GLBs: generated creature assets are CC0-1.0 (creature-kit CREATURE_EXPORT_LICENSE); the kit's code is MIT. */
export const ASSET_LICENCE = 'CC0-1.0';
const SELF = fileURLToPath(import.meta.url);

// Who lives in the city: one individual per cat coat and per dog breed (three Labrador coats). Seeds pick the individual
// (size, sex, proportions, coat shading and pattern placement within the breed); seed 0 would be the breed's type specimen.
export const ANIMAL_SET = Object.freeze([
  ['cat-brown-tabby', 1], ['cat-grey-tabby', 2], ['cat-ginger', 3], ['cat-black', 4], ['cat-tuxedo', 5], ['cat-white', 6],
  ['dog-jack-russell', 1], ['dog-beagle', 2], ['dog-border-collie', 3], ['dog-labrador', 4, 'yellow'], ['dog-labrador', 5, 'black'],
  ['dog-labrador', 6, 'chocolate'], ['dog-german-shepherd', 7], ['dog-husky', 8], ['dog-dachshund', 9],
].map(([breed, seed, coat]) => Object.freeze({ breed, seed, coat })));

// Body language baked per clip, in creature-kit ComposerExpression ranges. They match GameSystems fauna bodyLanguage() cues
// (FAUNA_CUE_CLIPS: relaxed idle, friendly idle-happy, curious/alert idle-alert, wary/afraid idle-fear); the renderer
// cross-fades between them. A cat greets tail-up and never wags.
const EXPRESSION = {
  relaxed: { ears: 0, tail: 0, wag: 0, crouch: 0, head: 0 },
  friendly: { ears: 0.3, tail: 0.8, wag: 0.8, crouch: 0, head: 0.2 },
  alert: { ears: 1, tail: 0.2, wag: 0, crouch: 0, head: 0.5 },
  afraid: { ears: -1, tail: -0.9, wag: 0, crouch: 0.8, head: -0.5 },
};
const SLOW = { fps: 15, duration: 4 };
// Per kind. A cat greets tail-up without wagging and flees low to the ground. A dog carries its head above its back, but
// the composer's neutral dog neck is near level (the head hung below the topline in the relaxed close-ups), so dogs lift
// it in every mood but fear; a fleeing dog runs stretched out, head forward, not in the cat's crouch.
const KIND_EXPRESSION = {
  cat: {
    ...EXPRESSION,
    friendly: { ...EXPRESSION.friendly, wag: 0, tail: 1, ears: 0.4 },
    flee: { ...EXPRESSION.afraid, crouch: 0.3 },
  },
  dog: {
    relaxed: { ...EXPRESSION.relaxed, head: 0.6 },
    friendly: { ...EXPRESSION.friendly, head: 0.8 },
    alert: { ...EXPRESSION.alert, head: 1 },
    afraid: EXPRESSION.afraid,
    flee: { ears: -1, tail: -0.5, wag: 0, crouch: 0.1, head: 0.1 },
  },
};
function clipsFor(kind) {
  const mood = KIND_EXPRESSION[kind] ?? KIND_EXPRESSION.dog;
  return [
    { motion: 'idle', expression: mood.relaxed, ...SLOW },
    { motion: 'idle', name: 'idle-happy', expression: mood.friendly, ...SLOW },
    { motion: 'idle', name: 'idle-alert', expression: mood.alert, ...SLOW },
    { motion: 'idle', name: 'idle-fear', expression: mood.afraid, ...SLOW },
    { motion: 'walk', expression: mood.relaxed },
    { motion: 'walk', name: 'walk-happy', expression: mood.friendly },
    { motion: 'walk', name: 'walk-fear', expression: { ...mood.afraid, crouch: 0.5 } },
    { motion: 'run', expression: mood.flee },
    { motion: 'sit', ...SLOW },
    { motion: 'lie', ...SLOW },
    { motion: 'eat', fps: 15, expression: { ...mood.friendly, ears: 0.2, head: 0 } },
  ];
}

const sha256 = data => createHash('sha256').update(data).digest('hex');
function git(dir, args, options = {}) {
  return execFileSync('git', ['-C', dir, ...args], { stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1 << 28, ...options });
}
function tryGit(dir, ...args) {
  try { return git(dir, args, { encoding: 'utf8' }).trim(); } catch { return null; }
}

/**
 * The kit commit to bake: CREATURE_KIT_COMMIT, else the commit vendor.lock.json pins, else the kit's `main` (a checkout
 * without a local main: HEAD). Lockable when a remote's main has it (GitHub, so clean clones can fetch it).
 */
function kitCommit(kit, pinned) {
  const wanted = process.env.CREATURE_KIT_COMMIT || pinned || 'main';
  const commit = tryGit(kit, 'rev-parse', '--verify', `${wanted}^{commit}`)
    ?? (wanted === 'main' ? tryGit(kit, 'rev-parse', '--verify', 'HEAD^{commit}') : null);
  if (!commit) {
    throw new Error(`creature-kit at ${kit} does not have ${wanted}${pinned && wanted === pinned ? ' (pinned by vendor.lock.json)' : ''}: `
      + `fetch it (git -C ${kit} fetch --all), or set CREATURE_KIT_COMMIT=main to move the pin`);
  }
  const remotes = (tryGit(kit, 'for-each-ref', '--format=%(refname:short)', 'refs/remotes') ?? '').split('\n').filter(ref => /\/main$/.test(ref));
  const published = remotes.some(ref => tryGit(kit, 'merge-base', '--is-ancestor', commit, ref) !== null);
  return { commit, published };
}

/** Writes the committed kit source (src/, package.json, LICENSE) of `commit` into `dir`, from git blobs. */
function exportCommittedSource(kit, commit, dir) {
  const listing = git(kit, ['ls-tree', '-r', '-z', commit, '--', 'src', 'package.json', 'LICENSE'], { encoding: 'utf8' });
  const entries = listing.split('\0').filter(Boolean).map(line => {
    const [meta, path] = line.split('\t');
    const [, type, sha] = meta.split(' ');
    return { type, sha, path };
  }).filter(entry => entry.type === 'blob');
  if (!entries.some(entry => entry.path === 'src/fauna-real-species.ts')) {
    throw new Error(`creature-kit ${commit.slice(0, 7)} has no src/fauna-real-species.ts: it predates real species (cc4c311)`);
  }
  const batch = git(kit, ['cat-file', '--batch'], { input: entries.map(entry => entry.sha).join('\n') + '\n' });
  let offset = 0;
  const staging = `${dir}.tmp-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  for (const entry of entries) {
    const eol = batch.indexOf(10, offset);
    const size = Number(batch.subarray(offset, eol).toString('utf8').split(' ')[2]);
    const data = batch.subarray(eol + 1, eol + 1 + size);
    offset = eol + 1 + size + 1;
    const file = join(staging, ...entry.path.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  rmSync(dir, { recursive: true, force: true });
  renameSync(staging, dir);
}

/** Significant digits kept for numbers under glTF `extras`: float32 precision, coarse enough that a last-bit V8 difference
 * (about 1e-16 relative) lands on the same digits except with about 1e-9 odds per number. */
export const EXTRAS_DIGITS = 7;
/** Numbers under `extras` smaller than this are rounding noise (a seam angle of 3e-16 rad) and are written as 0. */
export const EXTRAS_FLOOR = 1e-9;

/**
 * Returns the GLB with every non-integer number under an `extras` key rounded to EXTRAS_DIGITS significant digits (and
 * noise below EXTRAS_FLOOR written as 0), so the bytes do not depend on the Node release that baked them. Only the JSON
 * chunk changes; the binary chunk is copied. Nothing at runtime reads these extras (creature-kit's composer metadata:
 * phenotype, anatomy, clip and LOD reports).
 */
export function canonicalGlb(glb) {
  const bytes = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
  if (bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(16) !== 0x4e4f534a) throw new Error('canonicalGlb: not a GLB');
  const jsonLength = bytes.readUInt32LE(12);
  const round = (value, inExtras) => {
    if (typeof value === 'number') {
      if (!inExtras || !Number.isFinite(value) || Number.isInteger(value)) return value;
      return Math.abs(value) < EXTRAS_FLOOR ? 0 : +value.toPrecision(EXTRAS_DIGITS);
    }
    if (Array.isArray(value)) return value.map(item => round(item, inExtras));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, round(item, inExtras || key === 'extras')]));
    }
    return value;
  };
  const json = round(JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8')), false);
  let text = Buffer.from(JSON.stringify(json), 'utf8');
  if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
  const rest = bytes.subarray(20 + jsonLength);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + text.length + rest.length, 8);
  header.writeUInt32LE(text.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, text, rest]);
}

/** The three.js release the game (and so the bake) resolves; its package.json is not exported, so find it beside the entry. */
function threeVersion() {
  let dir = dirname(fileURLToPath(import.meta.resolve('three')));
  while (!existsSync(join(dir, 'package.json')) && dirname(dir) !== dir) dir = dirname(dir);
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version;
}

/**
 * Plans the public/animal-assets copy for tools/sync.mjs. Returns { copy, source, warnings }. The kit comes from
 * CREATURE_KIT_DIR, else ../creature-kit; `pinned` is the commit vendor.lock.json names (kitCommit). Throws an ENOENT
 * error when there is no kit checkout.
 */
export async function planAnimalAssets({ root, to, pinned = null }) {
  const kit = resolve(process.env.CREATURE_KIT_DIR || join(root, '..', 'creature-kit'));
  if (!existsSync(join(kit, '.git')) && !existsSync(join(kit, 'HEAD'))) {
    const error = new Error(`creature-kit checkout not found at ${kit} (set CREATURE_KIT_DIR)`);
    error.code = 'ENOENT';
    error.path = kit;
    throw error;
  }
  const { commit, published } = kitCommit(kit, pinned);
  const warnings = [];
  if (!published) {
    warnings.push(`creature-kit ${commit.slice(0, 7)} is not on a remote main yet: push it to GitHub so clean clones can bake it.`);
  }
  const three = threeVersion();
  const key = sha256([commit, sha256(readFileSync(SELF)), three].join('\n')).slice(0, 20);
  const cache = join(root, '.vendor-cache', 'animals', key);
  if (!existsSync(join(cache, 'manifest.json'))) {
    const source = join(root, '.vendor-cache', 'creature-kit-src', commit);
    if (!existsSync(join(source, 'src', 'fauna-real-species.ts'))) exportCommittedSource(kit, commit, source);
    const staging = `${cache}.tmp-${process.pid}`;
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    const started = Date.now();
    const run = spawnSync(process.execPath, [SELF, '--bake', source, staging, commit], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
    if (run.status !== 0) {
      rmSync(staging, { recursive: true, force: true });
      throw new Error(`creature-kit bake failed (exit ${run.status ?? run.signal})`);
    }
    rmSync(cache, { recursive: true, force: true });
    mkdirSync(dirname(cache), { recursive: true });
    renameSync(staging, cache);
    console.log(`animals: baked ${ANIMAL_SET.length} individuals from creature-kit ${commit.slice(0, 7)} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  }
  const files = readdirSync(cache).filter(file => file.endsWith('.glb') || file === 'manifest.json').sort();
  const contents = new Map(files.map(file => [file, readFileSync(join(cache, file))]));
  return {
    copy: { name: 'creature-kit animals', key: 'public/animal-assets', commit, to, files, contents,
      origin: 'creature-kit real species (CC0-1.0), baked by tools/animals-bake.mjs' },
    source: { repo: CREATURE_KIT_REPO, ref: 'main', commit, licence: 'MIT', lockable: published },
    warnings,
  };
}

// ------------------------------------------------------------------------------------------------ the bake (child process)
async function bake(sourceDir, outDir, commit) {
  const { register } = await import('node:module');
  const threeURL = import.meta.resolve('three');
  // the kit imports bare 'three': point it at OpenCity's three, so the bytes do not depend on the kit's pinned release
  register(`data:text/javascript,${encodeURIComponent(`const url = ${JSON.stringify(threeURL)};
export async function resolve(specifier, context, next) {
  return specifier === 'three' ? { url, shortCircuit: true } : next(specifier, context);
}`)}`);
  const kit = file => pathToFileURL(join(sourceDir, 'src', file)).href;
  const species = await import(kit('fauna-real-species.ts'));
  const { exportCreatureGlb } = await import(kit('fauna-composer-export.ts'));
  const THREE = await import('three');
  const pkg = JSON.parse(readFileSync(join(sourceDir, 'package.json'), 'utf8'));
  const individuals = [];
  for (const { breed: breedId, seed, coat } of ANIMAL_SET) {
    const individual = species.realSpeciesIndividual(breedId, seed, coat);
    const { breed } = individual;
    const id = `${breedId}${coat ? `-${coat}` : ''}-${seed}`;
    const { glb: exported, report } = exportCreatureGlb(individual.recipe, {
      phenotype: individual.phenotype, anatomy: individual.anatomy, clips: clipsFor(breed.kind),
      target: 'quest-3', seamless: true, gloss: 'drop', fps: 30, name: id,
    });
    const glb = canonicalGlb(exported);
    const file = `${id}.glb`;
    writeFileSync(join(outDir, file), glb);
    const clips = Object.fromEntries(report.clips.map(clip => [clip.name ?? clip.motion,
      { motion: clip.motion, duration: +clip.duration.toFixed(4), speed: +clip.travelSpeed.toFixed(4) }]));
    individuals.push({
      id, file, licence: ASSET_LICENCE, kind: breed.kind, breed: breedId, label: breed.label, species: breed.species,
      coat: individual.coat, seed, sex: individual.sex, size: +individual.size.toFixed(4),
      withers: +(breed.reference.withers * individual.size).toFixed(4), mass: breed.reference.mass,
      reference: breed.reference.source, clips, bytes: glb.length,
      triangles: report.lods.map(level => level.triangles), bones: report.skeleton?.joints ?? report.mesh.bones,
      bounds: report.mesh.restBounds,
    });
    console.log(`animals: ${id} ${(glb.length / 1024).toFixed(0)} KB, walk ${clips.walk.speed} m/s, run ${clips.run.speed} m/s`);
  }
  const manifest = {
    schema: ANIMAL_ASSETS_SCHEMA,
    generator: { name: 'creature-kit', version: pkg.version, commit, repo: CREATURE_KIT_REPO, realSpecies: species.REAL_SPECIES_VERSION,
      three: THREE.REVISION, bake: 'tools/animals-bake.mjs' },
    licence: ASSET_LICENCE,
    provenance: 'Procedurally generated by creature-kit (code: MIT, Copyright the creature-kit authors) from measured breed '
      + 'references; no third-party meshes, textures or scans. Generated creatures are CC0-1.0 (creature-kit '
      + 'CREATURE_EXPORT_LICENSE, 5e4612f).',
    axes: { up: '+Y', forward: '+Z', units: 'metres' },
    individuals,
  };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

if (process.argv[2] === '--bake' && resolve(process.argv[1] ?? '') === SELF) {
  const [, , , sourceDir, outDir, commit] = process.argv;
  try { await bake(resolve(sourceDir), resolve(outDir), commit); }
  catch (error) { console.error(`animals-bake: ${error.stack ?? error.message}`); process.exitCode = 1; }
}
