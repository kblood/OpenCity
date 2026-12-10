import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkFile, findReusedLoads, scanScripts, tokenize } from '../scripts/lib/load-sites.mjs';
import { freshPage } from '../scripts/smoke-page.mjs';

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const lines = src => findReusedLoads(src).map(v => v.line);

test('no script under scripts/ loads the game a second time on a reused page (the C16 pattern)', () => {
  const found = scanScripts(scripts).flatMap(({ file, violations }) => violations.map(v => `${file}:${v.line} ${v.text}: ${v.reason}`));
  assert.deepEqual(found, [], 'use `page = await freshPage(browser, page, { setup })` from scripts/smoke-page.mjs before each load');
});

test('a tier loop that loads into one page is flagged; a fresh page per pass is not', () => {
  const reused = `
const page = await browser.newPage();
for (const tier of tiers) {
  await page.goto(url(tier));
  await shots(tier);
}`;
  assert.deepEqual(lines(reused), [4]);
  const fresh = `
let page;
for (const tier of tiers) {
  page = await freshPage(browser, page, { setup });
  await page.goto(url(tier));
}`;
  assert.deepEqual(lines(fresh), []);
  const single = 'for (const tier of tiers) await page.goto(url(tier));';
  assert.deepEqual(lines(single), [1]);
});

test('a boot function called once per tier is followed to its callers (c14: MEDIUM then LOW in one tab)', () => {
  const c14 = `
async function boot(quality) {
  await page.goto(url(quality));
  await wait();
}
async function playerTier(tier) { await boot(tier); await approach(); }
async function player() {
  for (const tier of tiers) {
    try { await playerTier(tier); } catch (error) { report(error); }
  }
}
page = await browser.newPage();
await player();`;
  assert.deepEqual(lines(c14), [9]);
  const fixed = c14.replace('async function boot(quality) {\n', 'async function boot(quality) {\n  page = await freshPage(browser, page, { setup: watch });\n');
  assert.deepEqual(lines(fixed), []);
  const twice = `
const boot = async tier => { await page.goto(url(tier)); };
page = await browser.newPage();
await boot('medium');
await check();
await boot('low');`;
  assert.deepEqual(lines(twice), [6]);
});

test('a reload, or a second goto, on a loaded page is flagged; a teleport is not a load', () => {
  assert.deepEqual(lines(`
await page.goto(url);
await page.keyboard.press('KeyK');
await page.reload();`), [4]);
  assert.deepEqual(lines(`
await page.goto(normal);
await page.goto(isolated);`), [3]);
  assert.deepEqual(lines(`
await page.goto(url);
await page.evaluate(() => window.__opencityTest.goto('quay', { dz: 4 }));
const goto = name => page.evaluate(n => window.__opencityTest.goto(n), name);
await goto('beach');`), []);
  assert.deepEqual(lines(`
await page.goto(url);
await page.goto('about:blank');`), []);
});

test('branches that never both run are not a second load', () => {
  assert.deepEqual(lines(`
page = await browser.newPage();
if (mode === 'bench') await bench(); else await player();
async function bench() { await page.goto(a); }
async function player() { await page.goto(b); }`), []);
  assert.deepEqual(lines(`
page = await browser.newPage();
if (only === 'camera') {
  await page.goto(a);
  return;
}
await page.goto(b);`), []);
  assert.deepEqual(lines(`
page = await browser.newPage();
await (mode === 'a' ? page.goto(a) : page.goto(b));`), []);
});

test('a fresh callback handed to an imported smoke, and an accepted load, are not flagged', () => {
  assert.deepEqual(lines(`
export async function smokeThing({ page, fresh }) {
  await page.goto(a);
  page = await fresh();
  await page.goto(b);
}`), []);
  // without the callback the second load would reuse the page: the smoke must require it, not skip it
  assert.deepEqual(lines(`
export async function smokeThing({ page, fresh }) {
  await page.goto(a);
  if (fresh) page = await fresh();
  await page.goto(b);
}`), [5]);
  assert.deepEqual(lines(`
await page.goto(a);
// fresh-page: ok the tab was replaced by the helper above
await page.goto(b);`), []);
});

test('a new tab per load that never closes the old one is flagged', () => {
  assert.deepEqual(lines(`
async function open(query) {
  page = await browser.newPage();
  await page.goto(url(query));
}
for (const tier of tiers) await open(tier);`), [3]);
  assert.deepEqual(lines(`
for (const tier of tiers) {
  const page = await browser.newPage();
  await page.goto(url(tier));
  await page.close();
}`), []);
});

test('a fresh page that may not run is looked through, unless every arm opens one', () => {
  assert.deepEqual(lines(`
let page;
for (const tier of tiers) {
  if (tier === 'HIGH') page = await freshPage(browser, page);
  await page.goto(url(tier));
}`), [5]);
  assert.deepEqual(lines(`
await page.goto(a);
if (isolated) page = await freshPage(browser, page, { context }); else page = await freshPage(browser, page);
await page.goto(b);`), []);
  // a call that only looks like a fresh page is not one: fresh() and freshPage() are
  assert.deepEqual(lines(`
await page.goto(a);
await freshCar();
await page.goto(b);`), [4]);
  // if (loads++): a fresh page on every load but the first, which runs on the page the script opened for it
  assert.deepEqual(lines(`
let loads = 0;
async function boot(quality) {
  if (loads++) page = await freshPage(browser, page);
  await page.goto(url(quality));
}
page = await freshPage(browser, null);
await boot('medium');
await boot('low');`), []);
});

test('a retry loop that leaves on success, and the arms of a switch, are not a second load', () => {
  assert.deepEqual(lines(`
for (let attempt = 0; attempt < 3; attempt++) {
  try { await page.goto(url); break; } catch (error) { last = error; }
}`), []);
  assert.deepEqual(lines(`
for (let attempt = 0; attempt < 3; attempt++) {
  await page.goto(url);
  if (await ready()) break;
}`), [3]);
  assert.deepEqual(lines(`
page = await browser.newPage();
switch (mode) {
  case 'a': await page.goto(a); break;
  case 'b':
  case 'c': await page.goto(b); break;
  default: await page.goto(c);
}`), []);
  assert.deepEqual(lines(`
page = await browser.newPage();
switch (mode) {
  case 'a': await page.goto(a);
  case 'b': await page.goto(b); break;
}`), [5]);
});

test('a helper that hands its new tab to the caller leaves the closing to the caller (ast0-shots)', () => {
  const helper = `
async function open(tier) {
  const page = await browser.newPage();
  await page.goto(url(tier));
  return { page, wait };
}`;
  assert.deepEqual(lines(`${helper}
for (const tier of tiers) {
  const { page } = await open(tier);
  await shots(page);
  await page.close();
}`), []);
  assert.deepEqual(lines(`${helper}
for (const tier of tiers) {
  const { page } = await open(tier);
  await shots(page);
}`), [3]);
  // a function that returns something else about the page still has to close it itself
  assert.deepEqual(lines(`
async function boot(quality) {
  page = await browser.newPage();
  await page.goto(url(quality));
  return page.$eval('#quality', element => element.textContent);
}
for (const tier of tiers) await boot(tier);`), [3]);
});

test('a smoke imported from another script is followed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'load-sites-'));
  try {
    writeFileSync(join(dir, 'camera-smoke.mjs'), 'export async function smokeCamera({ page }) {\n  await page.goto(url);\n}\n');
    writeFileSync(join(dir, 'main-smoke.mjs'), [
      "import { smokeCamera } from './camera-smoke.mjs';",
      'page = await browser.newPage();',
      'await page.goto(first);',
      'await smokeCamera({ page });',
      '',
    ].join('\n'));
    assert.deepEqual(checkFile(join(dir, 'main-smoke.mjs')).map(v => [v.line, v.text]), [[4, 'smokeCamera']]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the tokenizer skips strings, templates, regexes and comments', () => {
  const tokens = tokenize("const a = '/* not a comment */'; // page.goto(x)\nconst r = /goto\\(/g; const t = `${page.goto(u)} {`;");
  const ids = tokens.filter(token => token.t === 'id').map(token => token.v);
  assert.deepEqual(ids, ['const', 'a', 'const', 'r', 'const', 't', 'page', 'goto', 'u']);
  assert.equal(tokens.find(token => token.v === 'goto').line, 2);
});

test('freshPage closes the old page, opens the new one in its context and runs setup on it', async () => {
  const log = [];
  const makePage = (context, id) => ({
    id, closed: false, browserContext: () => context, isClosed() { return this.closed; },
    async close() { this.closed = true; log.push(`close ${id}`); },
  });
  let pages = 0;
  const context = { name: 'ctx', newPage: async () => { const page = makePage(context, ++pages); log.push(`open ${page.id}`); return page; } };
  const other = { name: 'default', newPage: async () => makePage(other, ++pages) };
  const browser = { defaultBrowserContext: () => other };
  const first = await freshPage(browser, null, { context, setup: page => log.push(`setup ${page.id}`) });
  const second = await freshPage(browser, first, { setup: async page => log.push(`setup ${page.id}`) });
  assert.deepEqual(log, ['open 1', 'setup 1', 'close 1', 'open 2', 'setup 2']);
  assert.equal(second.browserContext(), context, 'the new page stays in the old page\'s context');
  const third = await freshPage(browser, second.closed ? second : (await second.close(), second));
  assert.equal(third.browserContext(), other, 'a closed old page falls back to the default context');
});
