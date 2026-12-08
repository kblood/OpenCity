import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { run } from './t6a-runner.mjs';

await run('c', 'perfhud', async ({ open, check, wait, out }) => {
  const page = await open('quality=high&perf=1');
  const panel = '[aria-label="Performance monitor"]';
  const visible = () => wait(selector => {
    const element = document.querySelector(selector);
    return element?.getBoundingClientRect().height > 0 && element.textContent.includes('draws');
  }, panel);
  await check('perf-hud-visible', async () => {
    await visible();
    return page.$eval(panel, element => element.innerText);
  });
  await check('perf-hud-toggle', async () => {
    await page.keyboard.press('p');
    await wait(selector => !document.querySelector(selector)?.getBoundingClientRect().height, panel);
    await page.keyboard.press('p');
    await visible();
  });
  await check('perf-json-download', async () => {
    const session = await page.createCDPSession();
    try {
      await session.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: out });
      await page.click(panel + ' button');
      for (let attempt = 0; attempt < 60; attempt++) {
        const name = (await readdir(out)).find(name => /^opencity-perf-.*\.json$/.test(name));
        if (name) {
          const data = JSON.parse(await readFile(resolve(out, name), 'utf8'));
          assert.equal(data.schema, 1);
          assert.equal(data.quality, 'HIGH');
          assert.equal(data.seed, 1704);
          assert.equal(data.device.hardware, true);
          assert.equal(typeof data.timerQuery, 'boolean');
          for (const key of ['elapsedMs', 'rafCount', 'renderCount', 'droppedRows']) assert.ok(Number.isFinite(data[key]), key);
          assert.ok(data.viewport.width > 0 && data.viewport.height > 0 && data.queries);
          assert.ok(data.samples.length > 0);
          const sample = data.samples.at(-1);
          for (const key of ['calls', 'triangles', 'geometries', 'textures', 'programs', 'heapBytes']) {
            assert.ok(Number.isFinite(sample.renderer[key]), key);
          }
          assert.ok(Number.isFinite(sample.cpuMs.physics) && Object.hasOwn(sample, 'gpuMs'));
          assert.deepEqual(data.latestRenderer, sample.renderer);
          return { name, samples: data.samples.length, device: data.device };
        }
        await delay(200);
      }
      assert.fail('Perf JSON did not download');
    } finally { await session.detach(); }
  });
});
