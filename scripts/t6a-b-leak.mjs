import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { classifyPersistent } from './leak-analysis.mjs';
import { integer, options, run } from './t6a-runner.mjs';

const seconds = integer(options({ seconds: '300' }).seconds, 30, 300);
const MiB = 1024 ** 2;
const tolerances = { geometries: 8, textures: 8, programs: 4, heapBytes: 32 * MiB, heapAfterGC: 2 * MiB };
const metrics = Object.keys(tolerances);
const warmupSeconds = seconds < 120 ? 0 : Math.min(120, Math.floor((seconds - 60) / 30) * 30);

await run('b', 'leak', async ({ report, open, capture, check, wait, fixture }) => {
  const page = await open('quality=high&perf=1');
  await page.evaluate(() => window.__opencity.waitForActivation());
  await page.evaluate(() => window.__opencityTest.moneyFixture.grantWeapon('tern'));
  await capture();
  await check('mixed-play-memory', async () => {
    const samples = report.samples = [];
    const play = report.play = [];
    const session = await page.createCDPSession();
    const started = performance.now();
    const until = seconds => delay(Math.max(0, started + seconds * 1000 - performance.now()));
    const sample = async () => {
      await wait(() => window.__opencityPerf.snapshot().latestRenderer);
      const renderer = await page.evaluate(() => {
        const { latestRenderer } = window.__opencityPerf.snapshot();
        window.__opencityPerf.beginCapture();
        return latestRenderer;
      });
      await session.send('HeapProfiler.collectGarbage');
      const { usedSize } = await session.send('Runtime.getHeapUsage');
      const row = { seconds: (performance.now() - started) / 1000, ...renderer, heapAfterGC: usedSize };
      for (const key of metrics) assert.ok(Number.isFinite(row[key]), key);
      samples.push(row);
      console.log('Sample ' + JSON.stringify(row));
    };
    try {
      await sample();
      for (let offset = 0; offset < seconds; offset += 30) {
        const end = Math.min(offset + 30, seconds);
        for (const [leg, type] of ['drive', 'firefight', 'walk'].entries()) {
          const begin = offset + leg * 10;
          if (begin >= end) break;
          await until(begin);
          await wait(() => !window.__opencityTest.player().dead);
          if (!await page.evaluate(() => Boolean(document.pointerLockElement))) await capture();
          await fixture('perf-' + type);
          const legEnd = Math.min(begin + 10, end);
          if (type === 'firefight') {
            await page.keyboard.press('2');
            await page.evaluate(() => window.__opencityTest.benchmarkAction({ ignite: true }));
            await page.mouse.down({ button: 'right' });
            try {
              await page.mouse.down();
              try { await until(Math.min(begin + 2, legEnd)); }
              finally { await page.mouse.up(); }
            } finally { await page.mouse.up({ button: 'right' }); }
            play.push(await page.evaluate(() => ({ type: 'firefight', shots: window.__opencity.combat.getState().shots,
              wanted: window.__opencityTest.wanted().stars })));
            await until(legEnd);
          } else {
            const key = type === 'drive' ? 'ArrowUp' : 'w';
            await page.keyboard.down(key);
            try {
              if (type === 'drive') {
                for (let next = begin + 2.5; next < legEnd; next += 2.5) {
                  await until(next);
                  await page.evaluate(() => window.__opencityTest.benchmarkAction());
                }
              }
              await until(legEnd);
            } finally { await page.keyboard.up(key); }
            play.push(await page.evaluate(type => ({ type, position: window.__opencityTest.player().position,
              speed: window.__opencity.getDriveState().car?.speed }), type));
          }
          if (seconds < 120) await sample();
        }
        if (seconds >= 120) await sample();
      }
    } finally { await session.detach(); }
    assert.ok(play.some(row => row.type === 'drive' && Math.abs(row.speed) > 1));
    assert.ok(play.some(row => row.type === 'firefight' && row.shots > 0));
    // Report the tail fit and require growth above tolerance in both halves.
    report.trend = Object.fromEntries(metrics.map(key => [
      key,
      classifyPersistent(samples.map(sample => ({ seconds: sample.seconds, value: sample[key] })),
        { warmupSeconds, projectSeconds: seconds, tolerance: tolerances[key] }),
    ]));
    const failed = metrics.filter(key => !['flat', 'bounded'].includes(report.trend[key].verdict));
    assert.deepEqual(failed, [], 'Unacceptable memory trends: ' +
      failed.map(key => key + ' (' + report.trend[key].verdict + ')').join(', '));
    return report.trend;
  });
});
