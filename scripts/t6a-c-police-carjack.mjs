import { carjack, integer, options, run } from './t6a-runner.mjs';

const runs = integer(options({ runs: '10' }).runs, 1, 10);
await run('c', 'police-carjack', async ({ open, capture, check, fixture, wait, report }) => {
  const attempts = report.attempts = [];
  let failures = 0;
  for (let index = 1; index <= runs; index++) {
    const record = { index };
    attempts.push(record);
    const pass = await check('police-carjack-' + index, async () => {
      const page = await open('quality=minimal');
      await capture();
      return carjack({ page, fixture, wait }, 'police', record);
    });
    if (!pass) failures++;
  }
  report.failureRate = { failures, runs, fraction: failures / runs };
  console.log((failures ? 'FAIL' : 'PASS') + ' police-carjack-rate ' + failures + '/' + runs);
});
