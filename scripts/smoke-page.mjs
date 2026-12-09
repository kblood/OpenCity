// One page per game load, for smokes and benches that load the game more than once in one browser.
//
// Loading the game again in the SAME tab does not free the previous load: Chrome keeps 3 or 4 earlier documents of the
// tab alive for a while, each with its wasm and ArrayBuffer memory. On Linux the sandbox caps a renderer's data segment
// at 8 GB, and a tab reloaded a handful of times reached 6.6 GB there before the renderer killed itself (docs/GPU_FARM.md,
// "Why Mint's renderer died"). Closing the old page first frees all of that, on every machine.
//
//   import { freshPage } from './smoke-page.mjs';
//   let page;
//   for (const run of runs) { page = await freshPage(browser, page); await page.goto(url(run)); ... }
//
// The new page opens in the old page's browser context (the default one the first time), so cookies, localStorage
// and the HTTP cache carry over, as they did with one tab: smokes that reload to test a save still work. Pass
// `{ context: await browser.createBrowserContext() }` for a fully separate profile instead. Pass `{ setup }` to put the
// script's listeners (pageerror, console, ...) and defaults on every new page, since they do not carry over.
//
// A second `page.goto` or `page.reload` on a page that already holds a game load is flagged by the static check in
// scripts/lib/load-sites.mjs (tests/load-sites.test.js), the C16 pattern of docs/GPU_FARM.md.

/** Close `old` (if any) and return a new page in its browser context, or in `options.context`. */
export async function freshPage(browser, old, { context, setup } = {}) {
  const target = context ?? (old && !old.isClosed() ? old.browserContext() : null) ?? browser.defaultBrowserContext();
  if (old && !old.isClosed()) await old.close().catch(() => {});
  const page = await target.newPage();
  if (setup) await setup(page);
  return page;
}
