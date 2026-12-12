// Pre-commit check for agents (`npm run precommit`). Checks the STAGED content, not the working tree, so hunk-staged
// commits are covered (commit cf5e20f staged lines inside the wrong functions and broke master):
//   1. node --check on each staged .js/.mjs blob  (what `git show :<path> > tmp.mjs && node --check tmp.mjs` does by hand)
//   2. ESLint (parse errors, no-undef) on each staged blob, via stdin with the file's own path for the config
// Exits 1 on any failure. Warnings are printed only with --warnings.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { windowsHide: true, cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
const showWarnings = process.argv.includes('--warnings');

const staged = git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').split('\0').filter(file => /\.m?js$/.test(file));
if (!staged.length) { console.log('precommit: no staged .js/.mjs files.'); process.exit(0); }

const temp = mkdtempSync(join(tmpdir(), 'opencity-precommit-'));
let failed = 0;
try {
  for (const [index, file] of staged.entries()) {
    const blob = execFileSync('git', ['show', `:${file}`], { windowsHide: true, cwd: root, maxBuffer: 1 << 28 });
    const copy = join(temp, `${index}.mjs`);
    writeFileSync(copy, blob);
    const check = spawnSync(process.execPath, ['--check', copy], { windowsHide: true, encoding: 'utf8' });
    if (check.status !== 0) { failed++; console.error(`FAIL node --check ${file} (staged content)\n${check.stderr.replaceAll(copy, file)}`); continue; }
    const lint = spawnSync(process.execPath, ['node_modules/eslint/bin/eslint.js', '--stdin', '--stdin-filename', file, '--format', 'json'], { windowsHide: true, cwd: root, input: blob, encoding: 'utf8', maxBuffer: 1 << 26 });
    let report;
    try { report = JSON.parse(lint.stdout)[0]; } catch { failed++; console.error(`FAIL eslint ${file}: ${lint.stderr || lint.stdout}`); continue; }
    for (const message of report.messages) {
      if (message.severity === 2) { failed++; console.error(`FAIL eslint ${file}:${message.line}:${message.column} ${message.message} (${message.ruleId ?? 'parse'})`); }
      else if (showWarnings) console.log(`warn eslint ${file}:${message.line}:${message.column} ${message.message} (${message.ruleId})`);
    }
  }
} finally { rmSync(temp, { recursive: true, force: true }); }

console.log(failed ? `precommit: ${failed} problem(s) in the staged content of ${staged.length} file(s).` : `precommit: ${staged.length} staged file(s) pass node --check and ESLint.`);
process.exit(failed ? 1 : 0);
