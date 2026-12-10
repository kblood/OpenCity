import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { missingSyncedFiles, readLock, syncedDirs } from '../tools/vendor-dirs.mjs';

const root = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

test('the synced folders come from the lock, weapon-assets included', () => {
  const dirs = syncedDirs(readLock(root));
  for (const dir of ['src/vendor', 'public/weapon-assets', 'public/vehicle-assets', 'public/avatar-assets', 'public/facade-assets',
    'public/gunshot-audio', 'public/animal-assets']) assert.ok(dirs.includes(dir), dir);
  assert.ok(!dirs.some(dir => dir.startsWith('src/vendor/')), 'copies inside src/vendor fold into src/vendor');
});

test('every synced folder is gitignored, so only the lock-driven flows produce it', () => {
  const ignored = readFileSync(join(root, '.gitignore'), 'utf8').split(/\r?\n/).map(line => line.trim().replace(/^\/|\/$/g, ''));
  for (const dir of syncedDirs(readLock(root))) assert.ok(ignored.includes(dir), `${dir} in .gitignore`);
});

test('missingSyncedFiles names each listed file that is not on disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-vendor-dirs-'));
  try {
    const lock = { copies: { 'public/weapon-assets': { files: { 'validation.json': 'x', 'tern.glb': 'y' } },
      'src/vendor/vehicles': { files: { 'a.json': 'z' } } } };
    mkdirSync(join(dir, 'public', 'weapon-assets'), { recursive: true });
    writeFileSync(join(dir, 'public', 'weapon-assets', 'tern.glb'), '');
    assert.deepEqual(missingSyncedFiles(dir, { lock }).sort(), ['public/weapon-assets/validation.json', 'src/vendor/vehicles/a.json']);
    assert.deepEqual(missingSyncedFiles(dir, { lock, only: 'public/' }), ['public/weapon-assets/validation.json']);
    assert.deepEqual(syncedDirs(lock), ['public/weapon-assets', 'src/vendor']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
