import { createGpuTimer, webglDevice } from './perf-gpu.js';

const MAX_SAMPLES = 30_000;
const CPU_SYSTEMS = ['physics', 'vehicles', 'traffic', 'pedestrians', 'police', 'effects', 'animation',
  'trafficVisuals', 'renderSubmit', 'cityTick', 'emergency', 'cityView', 'tilePhysics',
  'navigation', 'minimap', 'hud', 'replay', 'audio', 'gpuQueries'];
const TASK_SYSTEMS = { traffic: 'traffic', pedestrians: 'pedestrians', population: 'pedestrians',
  wanted: 'police', 'parked-cars': 'vehicles', emergency: 'emergency' };

const emptyCpuTimes = Object.fromEntries(CPU_SYSTEMS.map(name => [name, 0]));

function renderStats(renderer) {
  const { calls, triangles } = renderer.info.render;
  const { geometries, textures } = renderer.info.memory;
  return { calls, triangles, geometries, textures, programs: renderer.info.programs?.length ?? null,
    heapBytes: performance.memory?.usedJSHeapSize ?? null };
}

export function createPerformanceMonitor({ renderer, parent, getContext, physics, cityPhysics, cityView, player, vehicles,
  combat, life, scheduler, navigation, navigationHud, recording }) {
  const gl = renderer.getContext();
  const device = webglDevice(gl);
  const gpu = createGpuTimer(renderer);
  const activationTrace = new URLSearchParams(location.search).get('activationTrace') === '1';
  const panel = document.createElement('aside');
  panel.setAttribute('aria-label', 'Performance monitor');
  panel.style.cssText = 'position:fixed;right:8px;top:8px;z-index:20;max-width:calc(100vw - 16px);' +
    'background:#101820ef;color:#eff8ff;padding:8px;font:12px/1.35 monospace;border-radius:4px';
  const hud = document.createElement('pre');
  hud.style.cssText = 'white-space:pre-wrap;margin:0 0 6px';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Export perf JSON';
  panel.append(hud, button);
  parent.append(panel);

  let samples = [], startTime = performance.now(), startGpu = { ...gpu.counts };
  let rafCount = 0, renderCount = 0, callbackTotalMs = 0, lastRender, frame, latest, lastHud = -Infinity, disposed = false;
  let hudTimer;

  const restore = [];
  let previousRenderer;
  const seenPrograms = new Set(renderer.info.programs?.map(program => program.id));
  function instrument(object, key, wrap) {
    const original = object[key];
    object[key] = wrap(original);
    restore.push(() => { object[key] = original; });
  }

  function record(name, start, end, subtract = 0) {
    if (!frame) return;
    if (activationTrace && end > start) {
      const measure = `OpenCity/${name}`;
      performance.measure(measure, { start, end });
      performance.clearMeasures(measure);
    }
    frame.cpuMs[name] += Math.max(0, end - start - subtract);
  }

  function timed(name, original, excludePhysics = false) {
    return function (...args) {
      if (!frame) return original.apply(this, args);
      const physicsBefore = frame.cpuMs.physics;
      const start = performance.now();
      try { return original.apply(this, args); }
      finally {
        record(name, start, performance.now(), excludePhysics ? frame.cpuMs.physics - physicsBefore : 0);
      }
    };
  }

  function timedStream(name, owner, original) {
    const update = timed(name, original);
    if (!activationTrace) return update;
    return function (...args) {
      const result = update.apply(this, args);
      if (frame) {
        const stats = owner.streaming;
        if (stats?.lastWorkAt >= frame.start) (frame.streaming ??= {})[name] = stats;
      }
      return result;
    };
  }

  if (activationTrace) {
    for (const name of ['bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D', 'texStorage2D',
      'compressedTexImage2D', 'compileShader', 'linkProgram', 'getProgramParameter', 'getShaderParameter',
      'getProgramInfoLog', 'getShaderInfoLog', 'getActiveUniform', 'getActiveAttrib', 'getUniformLocation']) {
      instrument(gl, name, run => function (...args) {
        if (!frame) return run.apply(this, args);
        const stat = frame.webgl[name] ??= { count: 0, ms: 0, maxMs: 0 };
        const start = performance.now();
        try { return run.apply(this, args); }
        finally {
          const ms = performance.now() - start;
          stat.count++;
          stat.ms += ms;
          stat.maxMs = Math.max(stat.maxMs, ms);
        }
      });
    }
  }

  function updateHud() {
    if (disposed) return;
    gpu.poll(true);
    lastHud = performance.now();
    const row = latest;
    const lastGpu = gpu.latest;
    const ms = value => value == null ? '—' : value.toFixed(2);
    const heap = row?.renderer.heapBytes;
    hud.textContent = [
      `${getContext().quality} · ${device.renderer ?? 'WebGL2'}`,
      row ? `Frame ${ms(row.frameMs)} ms · JS ${ms(row.callbackMs)} ms · GPU ${gpu.supported ? ms(lastGpu?.gpuMs) + ' ms' : 'unavailable'}` : 'Waiting for first render',
      lastGpu ? `GPU passes ${Object.entries(lastGpu.gpuPassesMs).map(([name, time]) => `${name} ${ms(time)}`).join(' · ')}` : '',
      row ? CPU_SYSTEMS.map(name => `${name} ${ms(row.cpuMs[name])}`).join(' · ') : '',
      row ? `${row.renderer.calls} draws · ${row.renderer.triangles.toLocaleString()} tris · ${row.renderer.geometries} geo · ${row.renderer.textures} tex · ${row.renderer.programs ?? '—'} programs` : '',
      row ? Object.entries(row.resourceDelta).filter(([, delta]) => delta)
        .map(([name, delta]) => `${name} ${delta > 0 ? '+' : ''}${delta}`).join(' · ') : '',
      `JS heap ${heap == null ? 'unavailable' : (heap / 1048576).toFixed(1) + ' MiB'} · P toggles HUD`,
    ].filter(Boolean).join('\n');
  }

  function beginCapture() {
    gpu.poll(true);
    startGpu = { ...gpu.counts };
    startTime = performance.now();
    samples = [];
    rafCount = renderCount = 0;
    callbackTotalMs = 0;
    lastRender = undefined;
    previousRenderer = renderStats(renderer);
    return startTime;
  }

  function snapshot() {
    const first = renderCount > MAX_SAMPLES ? renderCount % MAX_SAMPLES : 0;
    const rows = first ? [...samples.slice(first), ...samples.slice(0, first)] : [...samples];
    return {
      schema: 1, ...getContext(), device, timerQuery: gpu.supported,
      viewport: { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight, pixelRatio: renderer.getPixelRatio() },
      elapsedMs: performance.now() - startTime, rafCount, renderCount, callbackTotalMs, droppedRows: renderCount - rows.length,
      queries: { ...Object.fromEntries(Object.entries(gpu.counts).map(([name, count]) => [name, count - startGpu[name]])),
        pending: gpu.pending },
      latestRenderer: latest?.renderer ?? null, samples: rows,
    };
  }

  async function finishCapture() {
    const result = snapshot();
    const captured = new Set(result.samples);
    const deadline = performance.now() + 1500;
    // Sample references can receive asynchronously resolved GPU results while the window stays fixed.
    while (gpu.hasPending(captured) && performance.now() < deadline) {
      gpu.poll(true);
      if (!gpu.hasPending(captured)) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    result.queries = snapshot().queries;
    return result;
  }

  button.addEventListener('click', async () => {
    const data = await finishCapture();
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `opencity-perf-${new Date().toISOString().replaceAll(':', '-')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  instrument(physics, 'stepFixed', run => {
    const step = timed('physics', run);
    return function (...args) {
      if (frame) frame.physicsSteps++;
      return step.apply(this, args);
    };
  });
  instrument(cityPhysics, 'updateTiles', run => timedStream('tilePhysics', cityPhysics, run));
  instrument(cityView, 'updateVisibility', run => timedStream('cityView', cityView, run));
  instrument(vehicles, 'step', run => timed('vehicles', run, true));
  instrument(vehicles, 'refresh', run => timed('vehicles', run));
  instrument(vehicles, 'render', run => timed('vehicles', run));
  instrument(player, 'renderPose', run => timed('animation', run));
  instrument(combat, 'tick', run => timed('effects', run));
  instrument(combat, 'render', run => timed('effects', run));
  instrument(life, 'tick', run => timed('cityTick', run));
  instrument(life, 'render', run => timed('trafficVisuals', run));
  instrument(navigation, 'update', run => timed('navigation', run));
  instrument(navigationHud, 'draw', run => timed('minimap', run));
  instrument(recording, 'sample', run => timed('replay', run));
  restore.push(combat.instrumentAudio(run => timed('audio', run)));
  restore.push(scheduler.instrumentUpdates((id, run) => TASK_SYSTEMS[id] ? timed(TASK_SYSTEMS[id], run) : run));
  instrument(renderer, 'render', run => {
    const submit = timed('renderSubmit', run);
    return function (scene, camera) {
      if (!frame) return run.call(this, scene, camera);
      const queryStart = performance.now();
      gpu.begin();
      record('gpuQueries', queryStart, performance.now());
      try { return submit.call(this, scene, camera); }
      finally {
        const stats = renderStats(renderer);
        const resourceDelta = {
          geometries: stats.geometries - (previousRenderer?.geometries ?? stats.geometries),
          textures: stats.textures - (previousRenderer?.textures ?? stats.textures),
          programs: stats.programs - (previousRenderer?.programs ?? stats.programs),
        };
        const newPrograms = [];
        for (const { id, name } of renderer.info.programs ?? []) {
          if (seenPrograms.has(id)) continue;
          seenPrograms.add(id);
          newPrograms.push({ id, name });
        }
        previousRenderer = stats;
        frame.sample = { atMs: frame.start - startTime, frameMs: lastRender === undefined ? null : frame.now - lastRender,
          startMs: frame.start, rafMs: frame.now, physicsSteps: frame.physicsSteps,
          cpuMs: frame.cpuMs, gpuMs: null, gpuPassesMs: null, renderer: stats, resourceDelta, newPrograms,
          streaming: frame.streaming, webgl: frame.webgl };
        lastRender = frame.now;
        gpu.finish(frame.sample);
      }
    };
  });

  const api = { beginCapture, finishCapture, snapshot };
  window.__opencityPerf = api;
  updateHud();

  function endFrame() {
    rafCount++;
    const callbackMs = performance.now() - frame.start;
    callbackTotalMs += callbackMs;
    if (frame.sample) {
      latest = frame.sample;
      latest.callbackMs = callbackMs;
      samples[renderCount % MAX_SAMPLES] = latest;
      renderCount++;
      if (frame.now - lastHud >= 250) updateHud();
      if (!hudTimer && gpu.pending) hudTimer = setTimeout(() => { hudTimer = null; updateHud(); }, 250);
    }
    frame = null;
  }

  return {
    wrapFrame(callback) {
      return now => {
        frame = { now, start: performance.now(), physicsSteps: 0, webgl: {},
          cpuMs: { ...emptyCpuTimes } };
        try { callback(now); }
        finally { endFrame(); }
      };
    },
    recordHud(start) { record('hud', start, performance.now()); },
    pause() { lastRender = undefined; },
    dispose() {
      disposed = true;
      clearTimeout(hudTimer);
      for (const reset of restore.reverse()) reset();
      gpu.dispose();
      panel.remove();
      if (window.__opencityPerf === api) delete window.__opencityPerf;
    },
  };
}
