// How long a smoke waits for the game to boot (the first rendered frame with the test hooks up), and what it says when it does not.
//
// The 36-40 s waits the older smokes typed in date from a lighter city. A boot now runs player, combat, life, host, weather and
// water prewarm, the far field and the city tiles before the first frame: 34 s measured on HIGH on this lane's 3080 Ti under load
// (water prewarm 12 s, city tiles 11 s), 61-90 s on MEDIUM in docs/evidence/r7-6, and c14 raised its own wait to 90 s in R7-8.
// A boot that misses this budget is reported with the stages it finished (the "OpenCity boot <stage>" measures main.js records),
// so a hang names the stage it hung in instead of being hidden by a longer wait.
//   import { waitForBoot } from './lib/boot.mjs';
//   await waitForBoot(page);   // after page.goto
export const BOOT_TIMEOUT_MS = 90_000;

/** The boot stages main.js has measured so far: [[name, startMs, durationMs]], plus the loading text on screen. */
export async function bootProgress(page) {
  return page.evaluate(() => ({
    stages: performance.getEntriesByType('measure').filter(entry => entry.name.startsWith('OpenCity boot '))
      .map(entry => [entry.name.slice('OpenCity boot '.length), Math.round(entry.startTime), Math.round(entry.duration)]),
    hooks: Boolean(window.__opencityTest), frames: window.__opencity?.getFrameCount?.() ?? null,
    capture: document.querySelector('#capture')?.textContent?.trim() ?? null,
  })).catch(error => ({ unreadable: error.message }));
}

/** Waits until the test hooks are up and a frame has rendered; on a timeout the error carries the boot progress. */
export async function waitForBoot(page, { timeout = BOOT_TIMEOUT_MS, polling = 120 } = {}) {
  try {
    await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { polling, timeout });
  } catch (error) {
    error.message += ` (boot not done after ${timeout / 1000} s: ${JSON.stringify(await bootProgress(page))})`;
    throw error;
  }
}
