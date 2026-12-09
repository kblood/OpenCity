// Asset licence check (CI step "assets"; `npm run check:assets`).
// Every tracked file under public/assets and public/audio must be covered by a provenance or licence manifest:
//   - a JSON manifest whose objects carry a `file` (or `path`) plus a `licence`/`license` (own or inherited from an ancestor object),
//     found in public/ as licences.json, asset_licenses.json, manifest.json or provenance.json, or
//   - a path mentioned in a notes file (LICENSE-NOTES.md, CREDITS.md, README.md in public/ or in the file's ancestor folders).
// It flags NC/ND licences and licences it cannot recognise, and lists files nothing covers.
// Exit code: gaps and unknown licences are reported and fail only with --strict; NC/ND licences always fail.
// Report-only is the default while the existing gaps are closed (see docs/GOALS.md R2).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const strict = process.argv.includes('--strict');
const ROOTS = ['public/assets', 'public/audio'];
const MANIFEST_NAMES = new Set(['licences.json', 'licenses.json', 'asset_licenses.json', 'manifest.json', 'provenance.json']);
const NOTES_NAMES = ['LICENSE-NOTES.md', 'CREDITS.md', 'CREDITS.txt', 'LICENCES.md', 'LICENSES.md', 'README.md'];
const BAD = /\b(?:cc[- ]?by[- ]?)?nc\b|non[- ]?commercial|\bnd\b|no[- ]?deriv/i;
const OK = /\b(?:cc0|cc[- ]by|mit|apache|bsd|isc|unlicense|public domain|original|project-original|zlib|ofl|sil)\b/i;

const norm = p => p.split(sep).join('/');

function listFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--', ...ROOTS], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
    const files = out.split('\0').filter(Boolean);
    if (files.length) return files;
  } catch { /* not a git checkout: fall back to walking the folders */ }
  const files = [];
  const walk = dir => {
    for (const name of readdirSync(join(root, dir))) {
      const rel = posix.join(dir, name);
      if (statSync(join(root, rel)).isDirectory()) walk(rel); else files.push(rel);
    }
  };
  for (const dir of ROOTS) if (existsSync(join(root, dir))) walk(dir);
  return files;
}

// Collect `file` entries from a manifest: path (relative to the manifest or to public/) -> licence text.
function collect(node, inherited, found) {
  if (Array.isArray(node)) { for (const item of node) collect(item, inherited, found); return; }
  if (!node || typeof node !== 'object') return;
  const own = node.licence ?? node.license;
  const licence = typeof own === 'string' ? own : inherited;
  const file = typeof node.file === 'string' ? node.file : typeof node.path === 'string' ? node.path : null;
  if (file) found.push({ file, licence });
  for (const value of Object.values(node)) collect(value, licence, found);
}

const files = listFiles();
const covered = new Map(); // public-relative path -> { licence, by }
const manifests = [];
for (const file of files) {
  if (!MANIFEST_NAMES.has(posix.basename(file))) continue;
  let data;
  try { data = JSON.parse(readFileSync(join(root, file), 'utf8')); } catch (error) { console.error(`asset-licences: cannot parse ${file}: ${error.message}`); process.exitCode = 1; continue; }
  const found = [];
  collect(data, undefined, found);
  if (!found.length) continue;
  manifests.push(file);
  const dir = posix.dirname(file);
  for (const { file: entry, licence } of found) {
    for (const candidate of [posix.join(dir, entry), posix.join('public', entry)]) {
      if (!covered.has(candidate)) covered.set(candidate, { licence, by: file });
    }
  }
}

const notes = [];
for (const file of files) if (NOTES_NAMES.includes(posix.basename(file))) notes.push(file);
for (const name of NOTES_NAMES) if (existsSync(join(root, name))) notes.push(name);
const noteText = notes.map(file => ({ file, text: readFileSync(join(root, file), 'utf8') }));

const gaps = [];
const unknown = [];
const bad = [];
const provenanceDocs = new Set([...manifests, ...notes]);
let coveredCount = 0;
for (const file of files) {
  if (provenanceDocs.has(file)) { coveredCount++; continue; } // the manifests and notes are the provenance itself
  let entry = covered.get(file);
  if (!entry) {
    const publicRel = relative('public', file).split(sep).join('/');
    const hit = noteText.find(note => note.text.includes(file) || note.text.includes(publicRel));
    if (hit) entry = { licence: 'see notes', by: hit.file };
  }
  if (!entry) { gaps.push(file); continue; }
  coveredCount++;
  if (entry.licence && BAD.test(entry.licence)) bad.push(`${file}: ${entry.licence} (${entry.by})`);
  else if (entry.licence === undefined) unknown.push(`${file}: ${entry.by} lists it without a licence`);
  else if (entry.licence !== 'see notes' && !OK.test(entry.licence)) unknown.push(`${file}: unrecognised licence "${entry.licence}" (${entry.by})`);
}

console.log(`asset-licences: ${files.length} tracked files under ${ROOTS.join(' and ')}; ${coveredCount} covered by ${manifests.length} manifest(s) and ${notes.length} notes file(s).`);
if (bad.length) { console.log(`\nNC/ND licences (${bad.length}), the game may be sold:`); for (const line of bad) console.log(`  ${line}`); }
if (unknown.length) { console.log(`\nUnrecognised or missing licence (${unknown.length}):`); for (const line of unknown) console.log(`  ${line}`); }
if (gaps.length) { console.log(`\nNo provenance or licence entry (${gaps.length}):`); for (const line of gaps) console.log(`  ${line}`); }
const failing = bad.length > 0 || (strict && (gaps.length > 0 || unknown.length > 0));
if (!failing && (gaps.length || unknown.length)) console.log('\nasset-licences: report-only; add a manifest entry for each file above, then switch the CI step to --strict.');
if (failing) process.exitCode = 1;
else if (!gaps.length && !unknown.length) console.log('asset-licences: all files covered.');
