import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { integer, options, run } from './t6a-runner.mjs';

const seconds = integer(options({ seconds: '300' }).seconds, 30, 300);
const metrics = ['geometries', 'textures', 'programs', 'heapBytes', 'heapAfterGC'];

function trend(samples, key) {
  const x = samples.map(sample => sample.seconds / 60);
  const y = samples.map(sample => sample[key]);
  const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const xMean = average(x), yMean = average(y);
  const variance = x.reduce((sum, value) => sum + (value - xMean) ** 2, 0);
  const covariance = x.reduce((sum, value, index) => sum + (value - xMean) * (y[index] - yMean), 0);
  return { min: Math.min(...y), max: Math.max(...y), delta: y.at(-1) - y[0],
    perMinute: variance ? covariance / variance : null };
}

await run('b', 'leak', async ({ report, open, capture, check, wait, fixture }) => {
  const page = await open('quality=high&perf=1');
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
        }
        await sample();
      }
    } finally { await session.detach(); }
    assert.ok(play.some(row => row.type === 'drive' && Math.abs(row.speed) > 1));
    assert.ok(play.some(row => row.type === 'firefight' && row.shots > 0));
    const warmed = samples.slice(samples.length >= 5 ? 2 : 0);
    report.trend = Object.fromEntries(metrics.map(key => [key, trend(warmed, key)]));
    return report.trend;
  });
});
