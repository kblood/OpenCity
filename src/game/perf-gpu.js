const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render|warp|microsoft basic/i;
const MAX_PENDING_FRAMES = 96;

export function webglDevice(gl) {
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
  const api = renderer?.match(/D3D\s*11|Direct3D11|Vulkan|Metal|OpenGL(?: ES)?/i)?.[0] ?? null;
  return {
    renderer,
    vendor: debug && gl.getParameter(debug.UNMASKED_VENDOR_WEBGL),
    version: gl.getParameter(gl.VERSION),
    backend: /(?:Direct3D|D3D)\s*11/i.test(api) ? 'D3D11' : api,
    hardware: renderer ? !SOFTWARE.test(renderer) : null,
  };
}

export function createGpuTimer(renderer) {
  const gl = renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const pending = [], free = [];
  const counts = { skipped: 0, discarded: 0, disjoints: 0 };
  let queries, active, latest, pollAt = 0;
  const shadowMap = renderer.shadowMap;
  const originalShadow = shadowMap.render;
  const originalSetTarget = renderer.setRenderTarget;
  let inShadow = false, outputTarget, pass;

  function end() {
    if (!active) return;
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    active = null;
  }

  function switchPass(name) {
    end();
    pass = name;
    active = free.pop() ?? gl.createQuery();
    if (!active) return;
    gl.beginQuery(ext.TIME_ELAPSED_EXT, active);
    queries.push({ name, query: active });
  }

  if (ext) {
    shadowMap.render = function (lights, scene, camera) {
      if (!queries || !shadowMap.enabled || !lights.length || !(shadowMap.autoUpdate || shadowMap.needsUpdate)) {
        return originalShadow.call(this, lights, scene, camera);
      }
      switchPass('shadows');
      inShadow = true;
      try { return originalShadow.call(this, lights, scene, camera); }
      finally { inShadow = false; switchPass('scene'); }
    };
    // Three r170 binds an offscreen target for the optional transmission pass between shadows and the scene.
    renderer.setRenderTarget = function (target, ...args) {
      if (queries && !inShadow) {
        const name = target === outputTarget ? 'scene' : 'offscreen';
        if (name !== pass) switchPass(name);
      }
      return originalSetTarget.call(this, target, ...args);
    };
  }

  function discard() {
    counts.discarded += pending.length;
    for (const { parts } of pending) for (const { query } of parts) gl.deleteQuery(query);
    pending.length = 0;
  }

  function poll(force = false) {
    if (!pending.length || (!force && performance.now() < pollAt)) return;
    pollAt = performance.now() + 100;
    if (gl.isContextLost() || gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      counts.disjoints++;
      discard();
      return;
    }
    while (pending.length) {
      const { parts, sample } = pending[0];
      // The final query becomes available after all earlier segments of this frame have completed.
      if (!gl.getQueryParameter(parts.at(-1).query, gl.QUERY_RESULT_AVAILABLE)) break;
      const passes = {};
      let total = 0;
      for (const { name, query } of parts) {
        const ms = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
        passes[name] = (passes[name] ?? 0) + ms;
        total += ms;
        free.push(query);
      }
      sample.gpuMs = total;
      sample.gpuPassesMs = passes;
      latest = sample;
      pending.shift();
    }
  }

  return {
    supported: Boolean(ext),
    get pending() { return pending.length; },
    get latest() { return latest; },
    hasPending(samples) { return pending.some(({ sample }) => samples.has(sample)); },
    counts,
    begin() {
      if (!ext || gl.isContextLost()) return;
      poll();
      if (pending.length >= MAX_PENDING_FRAMES) { counts.skipped++; return; }
      outputTarget = renderer.getRenderTarget();
      queries = [];
      switchPass('scene');
    },
    finish(sample) {
      if (!queries) return;
      end();
      if (queries.length) pending.push({ parts: queries, sample });
      queries = null;
    },
    poll,
    dispose() {
      if (!ext) return;
      shadowMap.render = originalShadow;
      renderer.setRenderTarget = originalSetTarget;
      end();
      discard();
      for (const query of free) gl.deleteQuery(query);
      free.length = 0;
    },
  };
}
