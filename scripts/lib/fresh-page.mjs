// A fresh page for every game load.
//
// A smoke that reloads the game in one tab (page.goto again) leaves the old documents alive, each holding wasm and
// ArrayBuffer memory. On Linux the renderer's data segment is capped (RLIMIT_DATA, 8 GB) and Mint's RAM is 15 GB, so
// three or four loads in one tab crash the renderer or trip the runner's memory guard (docs/GPU_FARM.md, Mint).
// freshPage opens a new tab and then closes the previous one, so the old document is released before the next load.
// It imports the polling floor, so waitForFunction on the new page keeps the throttled polling.
import './polling-floor.mjs';

/**
 * @param {import('puppeteer-core').Browser | import('puppeteer-core').BrowserContext} owner the browser or context to open the tab in
 * @param {import('puppeteer-core').Page | null} [previous] the tab of the last load; it is closed once the new one exists
 * @param {(page: import('puppeteer-core').Page) => unknown} [setup] listeners and defaults to put on the new page
 * @returns {Promise<import('puppeteer-core').Page>}
 */
export async function freshPage(owner, previous = null, setup = null) {
  const page = await owner.newPage();
  if (setup) await setup(page);
  if (previous && !previous.isClosed()) await previous.close().catch(() => {});
  return page;
}
