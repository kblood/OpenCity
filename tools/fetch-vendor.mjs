#!/usr/bin/env node
// Restore the vendored code and synced assets in a clean clone, from the commits vendor.lock.json names.
//
//   node tools/fetch-vendor.mjs                 fetch, sync with --locked, verify every hash
//   node tools/fetch-vendor.mjs --cache <dir>   keep the fetched sources somewhere else (default .vendor-cache/)
//
// 1. GameSystems (public, github.com/kblood/GameSystems) at the locked commit: a shallow, blob-filtered, sparse fetch of
//    extensions/, export/vehicles/ and export/weapons/ only.
// 2. CharacterCreator (public) at the locked MIT commit: output/ and web/. GameSystems' own character-cc sync_cc.mjs turns
//    it into the character-cc snapshot that the private Contracts repo would otherwise supply (assets + vendor/cc).
// 3. creature-kit (public, MIT) at the locked commit: src/ only. tools/animals-bake.mjs bakes public/animal-assets from it.
// 4. tools/sync.mjs --locked with GAMESYSTEMS_DIR, CONTRACTS_DIR and CREATURE_KIT_DIR pointing at the cache. The sync refuses
//    to finish unless every vendored file matches the sha256 in vendor.lock.json.
// Needs git and network access to github.com; no sibling checkouts.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const argv = process.argv.slice(2);
const option = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const cache = resolve(root, option('--cache') ?? '.vendor-cache');
// CharacterCreator is GPL-3.0-or-later after 0d78054 (2026-10-03). Only MIT commits may be vendored (LICENSE-NOTES.md).
const MIT_CHARACTER_CREATOR = new Set(['dc664c07cb10b3e8da3b79d510dfd0e80f7a13e7']);

const lock = JSON.parse(readFileSync(join(root, 'vendor.lock.json'), 'utf8'));
const log = message => console.log(`fetch-vendor: ${message}`);

function git(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

/** A sparse, shallow, blob-filtered checkout of `commit` in `dir` (re-used when it is already there). */
function checkoutAt({ repo, commit }, dir, paths) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error(`vendor.lock.json has no full commit for ${repo}`);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, '.git'))) {
    git(dir, 'init', '--quiet');
    git(dir, 'remote', 'add', 'origin', repo);
  }
  // Byte-exact files: no CRLF conversion whatever the global git config says.
  git(dir, 'config', 'core.autocrlf', 'false');
  git(dir, 'config', 'core.eol', 'lf');
  git(dir, 'config', 'remote.origin.promisor', 'true');
  git(dir, 'config', 'remote.origin.partialclonefilter', 'blob:none');
  git(dir, 'sparse-checkout', 'set', ...paths);
  let head = null;
  try { head = git(dir, 'rev-parse', 'HEAD'); } catch { /* empty repository */ }
  if (head !== commit) {
    log(`fetching ${repo} at ${commit.slice(0, 7)} (${paths.join(', ')})`);
    git(dir, 'fetch', '--quiet', '--depth', '1', '--filter=blob:none', 'origin', commit);
    git(dir, 'checkout', '--quiet', '--force', '--detach', commit);
  } else {
    git(dir, 'checkout', '--quiet', '--force', '--detach', commit);
    log(`${repo} already at ${commit.slice(0, 7)}`);
  }
  return dir;
}

try {
  const { GameSystems, CharacterCreator, CreatureKit } = lock.sources ?? {};
  if (!GameSystems || !CharacterCreator) throw new Error('vendor.lock.json lacks sources.GameSystems or sources.CharacterCreator');
  if (!MIT_CHARACTER_CREATOR.has(CharacterCreator.commit)) {
    throw new Error(`CharacterCreator ${CharacterCreator.commit} is not an allowed MIT commit; see LICENSE-NOTES.md`);
  }
  const gameSystems = checkoutAt(GameSystems, join(cache, 'GameSystems'), ['extensions', 'export/vehicles', 'export/weapons']);
  const characterCreator = checkoutAt(CharacterCreator, join(cache, 'CharacterCreator'), ['output', 'web']);
  const creatureKit = CreatureKit ? checkoutAt(CreatureKit, join(cache, 'creature-kit'), ['src']) : null;

  // The character-cc snapshot, laid out the way the Contracts checkout holds it.
  const contracts = join(cache, 'contracts');
  const ext = join(contracts, 'src', 'extensions', 'character-cc');
  const { syncCharacterCreator } = await import(pathToFileURL(join(gameSystems, 'extensions', 'character-cc', 'sync_cc.mjs')).href);
  const snapshot = syncCharacterCreator({
    source: characterCreator, assetsDir: join(ext, 'assets'), vendorDir: join(ext, 'vendor', 'cc'), manifestRoot: contracts,
    commit: CharacterCreator.commit, log: { warn: message => log(message) },
  });
  log(`character-cc snapshot: ${snapshot.files.length} files from CharacterCreator ${CharacterCreator.commit.slice(0, 7)}`);

  const result = spawnSync(process.execPath, [join(root, 'tools', 'sync.mjs'), '--locked'], {
    cwd: root, stdio: 'inherit',
    env: { ...process.env, GAMESYSTEMS_DIR: gameSystems, CONTRACTS_DIR: contracts, ...(creatureKit ? { CREATURE_KIT_DIR: creatureKit } : {}) },
  });
  if (result.status !== 0) throw new Error('tools/sync.mjs --locked failed');
  log(`src/vendor, public/vehicle-assets, public/avatar-assets${creatureKit ? ' and public/animal-assets' : ''} match vendor.lock.json `
    + `(GameSystems ${GameSystems.commit.slice(0, 7)}${creatureKit ? `, creature-kit ${CreatureKit.commit.slice(0, 7)}` : ''})`);
} catch (error) {
  console.error(`fetch-vendor: ${error.message}`);
  process.exitCode = 1;
}
