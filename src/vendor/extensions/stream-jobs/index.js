// stream-jobs: build streamed content in the background and put it into the scene without a hitch.
//
//   Worker side       serveJobs({ tile: payload => build(payload), ... })        handlers return plain data with typed arrays;
//                                                                                 their buffers are transferred, not copied
//   Main thread       const pool = createJobPool({ spawn: () => new Worker(url, { type: 'module' }), size: 2,
//                                                 fallback: (type, payload) => handlers[type](payload) })
//                     pool.run('tile', { index }, { key: 'tile:3', priority: distance }).then(data => queue.push(...))
//                     const queue = createApplyQueue({ budgetMs: 1.5 })
//                     queue.push({ key: 'tile:3', priority: distance, run: () => mount(data) })
//                     queue.drain()                                               once per frame: runs tasks until the budget is spent
//
// The pool is the generator side (jobs run off the main thread, results come back as transferable ArrayBuffers); the queue is
// the upload side (the main thread only mounts and adds, a frame budget at a time, nearest first). Both are engine-free: no
// three.js, no DOM beyond the Worker-like objects the caller spawns. Without Workers (node tests, a browser that refuses the
// worker) the pool runs `fallback` on the main thread, a job per macrotask, so the results are the same, only not parallel.
//
// Determinism: a job's result depends only on its payload and the code the worker runs, so a game that runs the same handler
// in a worker and in the fallback gets bit-identical buffers (the same code on the same numbers).

/** Every ArrayBuffer held by a typed array (or a bare ArrayBuffer) in `value`, once each: the transfer list of a result. */
export function collectTransferables(value, out = new Set()) {
  if (value == null || typeof value !== 'object') return out;
  if (ArrayBuffer.isView(value)) {
    // A view over a shared or detached buffer cannot be transferred; a SharedArrayBuffer is shared, not moved.
    if (value.buffer instanceof ArrayBuffer && value.buffer.byteLength) out.add(value.buffer);
    return out;
  }
  if (value instanceof ArrayBuffer) { if (value.byteLength) out.add(value); return out; }
  if (Array.isArray(value)) { for (const item of value) collectTransferables(item, out); return out; }
  if (value instanceof Map) { for (const item of value.values()) collectTransferables(item, out); return out; }
  for (const key in value) collectTransferables(value[key], out);
  return out;
}

/**
 * The worker side: answers `{ id, type, payload }` messages with `{ id, result }` (buffers transferred) or `{ id, error }`.
 * `handlers[type](payload)` may return a promise. Returns a function that stops serving.
 */
export function serveJobs(handlers, scope = globalThis) {
  const listener = async event => {
    const { id, type, payload } = event.data ?? {};
    if (id === undefined) return;
    try {
      const handler = handlers[type];
      if (!handler) throw new Error(`stream-jobs: no handler for ${type}`);
      const started = performance.now();
      const result = await handler(payload);
      const ms = performance.now() - started;
      scope.postMessage({ id, result, ms }, [...collectTransferables(result)]);
    } catch (error) {
      scope.postMessage({ id, error: String(error?.stack ?? error) });
    }
  };
  scope.addEventListener('message', listener);
  return () => scope.removeEventListener('message', listener);
}

/**
 * A pool of workers running jobs. `spawn(index)` returns a Worker-like object (postMessage, addEventListener, terminate);
 * `init` (optional) is a message every worker gets first, before any job (the world seed and settings, say). Jobs wait in
 * one queue ordered by `priority` (lower first) and go to the first idle worker. A job may carry a `key`: `cancel(key)`
 * drops it while it still waits (its promise rejects with a `cancelled` error) and `prioritise(key, p)` moves it.
 * `fallback(type, payload)` runs a job on this thread when there are no workers (size 0, or spawn threw).
 */
export function createJobPool({ spawn, size = 1, init = null, fallback = null, onError = null } = {}) {
  const workers = [];
  const waiting = [];
  const running = new Map();
  let nextId = 1, sequence = 0, completed = 0, failed = 0, busyMs = 0, terminated = false, fallbackTimer = null;
  const keyed = new Map();

  for (let i = 0; i < size && spawn; i++) {
    let worker;
    try { worker = spawn(i); } catch (error) { onError?.(error); break; }
    if (!worker) break;
    const slot = { worker, job: null };
    worker.addEventListener('message', event => finish(slot, event.data));
    worker.addEventListener('error', event => {
      // A worker that fails to load (a module error) fails its job; the pool keeps going with the rest, or the fallback.
      onError?.(event?.error ?? event);
      const job = slot.job;
      slot.job = null;
      slot.dead = true;
      if (job) settle(job, null, new Error(`stream-jobs: worker ${i} failed`));
      pump();
    });
    if (init) worker.postMessage({ init });
    workers.push(slot);
  }

  function settle(job, result, error) {
    running.delete(job.id);
    if (job.key !== undefined && keyed.get(job.key) === job) keyed.delete(job.key);
    if (error) { failed++; job.reject(error); } else { completed++; job.resolve(result); }
  }

  function finish(slot, data) {
    const job = slot.job;
    if (!job || data?.id !== job.id) return;
    slot.job = null;
    busyMs += data.ms ?? 0;
    if (data.error !== undefined) settle(job, null, new Error(data.error));
    else settle(job, data.result);
    pump();
  }

  function take() {
    if (!waiting.length) return null;
    let best = 0;
    for (let i = 1; i < waiting.length; i++) {
      const a = waiting[i], b = waiting[best];
      if (a.priority < b.priority || (a.priority === b.priority && a.order < b.order)) best = i;
    }
    return waiting.splice(best, 1)[0];
  }

  function runFallback() {
    fallbackTimer = null;
    const job = take();
    if (!job) return;
    running.set(job.id, job);
    const started = performance.now();
    Promise.resolve().then(() => fallback(job.type, job.payload)).then(
      result => { busyMs += performance.now() - started; settle(job, result); },
      error => settle(job, null, error),
    ).finally(() => { if (waiting.length && !terminated) fallbackTimer = setTimeout(runFallback, 0); });
  }

  function pump() {
    if (terminated) return;
    const live = workers.filter(slot => !slot.dead);
    if (!live.length) {
      if (fallback && waiting.length && !fallbackTimer && !running.size) fallbackTimer = setTimeout(runFallback, 0);
      else if (!fallback) for (const job of waiting.splice(0)) settle(job, null, new Error('stream-jobs: no workers and no fallback'));
      return;
    }
    for (const slot of live) {
      if (slot.job) continue;
      const job = take();
      if (!job) return;
      slot.job = job;
      running.set(job.id, job);
      slot.worker.postMessage({ id: job.id, type: job.type, payload: job.payload }, job.transfer ?? []);
    }
  }

  return {
    /** Queues a job; resolves with the handler's result. A queued job with the same key is replaced (its promise rejects). */
    run(type, payload, { priority = 0, key, transfer } = {}) {
      if (terminated) return Promise.reject(new Error('stream-jobs: the pool was terminated'));
      if (key !== undefined) this.cancel(key);
      return new Promise((resolve, reject) => {
        const job = { id: nextId++, order: sequence++, type, payload, priority, key, transfer, resolve, reject };
        if (key !== undefined) keyed.set(key, job);
        waiting.push(job);
        pump();
      });
    },
    /** Drops a job that has not started (true), else false: a running job finishes and resolves as usual. */
    cancel(key) {
      const job = keyed.get(key);
      const index = job ? waiting.indexOf(job) : -1;
      if (index < 0) return false;
      waiting.splice(index, 1);
      keyed.delete(key);
      const error = new Error('stream-jobs: cancelled');
      error.cancelled = true;
      job.reject(error);
      return true;
    },
    prioritise(key, priority) {
      const job = keyed.get(key);
      if (job && waiting.includes(job)) job.priority = priority;
    },
    has(key) { return keyed.has(key); },
    get size() { return workers.filter(slot => !slot.dead).length; },
    get pending() { return waiting.length + running.size; },
    stats() {
      return { workers: workers.filter(slot => !slot.dead).length, waiting: waiting.length, running: running.size, completed, failed,
        busyMs: +busyMs.toFixed(1), fallback: !workers.some(slot => !slot.dead) };
    },
    terminate() {
      terminated = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      for (const slot of workers) slot.worker.terminate?.();
      const error = new Error('stream-jobs: the pool was terminated');
      error.cancelled = true;
      for (const job of [...waiting.splice(0), ...running.values()]) { running.delete(job.id); job.reject(error); }
      keyed.clear();
    },
  };
}

/**
 * The main-thread side: tasks that mount finished results, run nearest first under a per-frame budget. `drain()` once a
 * frame runs tasks in priority order (lower first) until `budgetMs` is spent; a task whose `cost` estimate would not fit still
 * runs when nothing else ran this frame (`minPerFrame`, so a big tile cannot starve), and a task may return `'more'` to be run again
 * (a long upload cut into slices). `priority` may be a function, read at drain time (a distance that changes as the player
 * moves). Keys replace: pushing a key that waits replaces that task.
 */
export function createApplyQueue({ budgetMs = 2, minPerFrame = 1, now = () => performance.now() } = {}) {
  const tasks = new Map();
  let order = 0, ran = 0, frames = 0, lastWorkAt = null, lastWorkMs = 0, peakMs = 0, budget = budgetMs;
  const value = task => typeof task.priority === 'function' ? task.priority() : task.priority ?? 0;
  return {
    /** `cost` (ms, optional): an estimate; a task that would overrun the budget waits for the next frame unless nothing ran yet. */
    push({ key = Symbol('task'), priority = 0, cost = 0, run }) {
      tasks.set(key, { key, priority, cost, run, order: order++ });
      return key;
    },
    cancel(key) { return tasks.delete(key); },
    has(key) { return tasks.has(key); },
    get size() { return tasks.size; },
    get budgetMs() { return budget; },
    set budgetMs(ms) { budget = ms; },
    /** Runs tasks for at most the budget (ms); returns { ran, ms, left }. */
    drain(limit = budget) {
      if (!tasks.size) return { ran: 0, ms: 0, left: 0 };
      const start = now();
      const sorted = [...tasks.values()].map(task => ({ task, p: value(task) }))
        .sort((a, b) => a.p - b.p || a.task.order - b.task.order);
      let count = 0;
      for (const { task } of sorted) {
        if (count >= minPerFrame && now() - start + (task.cost ?? 0) > limit) break;
        if (!tasks.has(task.key)) continue;
        tasks.delete(task.key);
        const more = task.run();
        count++;
        if (more === 'more') tasks.set(task.key, { ...task, order: order++ });
        if (now() - start >= limit) break;
      }
      const ms = now() - start;
      ran += count;
      frames++;
      lastWorkAt = start;
      lastWorkMs = ms;
      peakMs = Math.max(peakMs, ms);
      return { ran: count, ms, left: tasks.size };
    },
    stats: () => ({ waiting: tasks.size, ran, frames, lastWorkAt, lastWorkMs, peakMs, budgetMs: budget }),
    clear() { tasks.clear(); },
  };
}
