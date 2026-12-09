// Side-effect import: raises the default polling interval of Page/Frame.waitForFunction.
// Puppeteer polls on every animation frame ('raf') unless told otherwise, which evaluates the predicate 60+ times per
// second inside the page being tested. Anything polling faster than MIN_POLL_MS (including 'raf' and the default) is
// slowed to it. Slower explicit intervals and 'mutation' polling are kept. Override with OPENCITY_POLL_MS.
import { Frame, Page } from 'puppeteer-core';

const MIN_POLL_MS = Number(process.env.OPENCITY_POLL_MS) || 100;

function floorPolling(args) {
  const options = args[1] ?? {}; // waitForFunction(fn, options?, ...predicateArgs)
  const polling = options.polling;
  if (polling === 'mutation' || (typeof polling === 'number' && polling >= MIN_POLL_MS)) return args;
  const next = [...args];
  next[1] = { ...options, polling: MIN_POLL_MS };
  return next;
}

for (const proto of [Frame?.prototype, Page?.prototype]) {
  const original = proto?.waitForFunction;
  if (typeof original !== 'function' || original.__pollingFloor) continue;
  const wrapped = function waitForFunction(...args) { return original.apply(this, floorPolling(args)); };
  wrapped.__pollingFloor = true;
  proto.waitForFunction = wrapped;
}
