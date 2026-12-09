import { Vector2 } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { resolveKey } from '../navigation/settings.js';
import { createCaptureCamera } from './camera.js';
import { createReplayStage } from './stage.js';
import './style.css';

const cameraKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight']);
const shotTypes = new Set(['orbit', 'chase', 'free']);

export function openCaptureViewer({ mode, renderer, playScene, scenery, liveCamera, liveFocus, layout, quality,
  preferences, session, vehicles, parent, frameScene, onClose }) {
  const replay = mode === 'replay';
  const advanced = quality === 'HIGH' || quality === 'MEDIUM';
  const events = new AbortController();
  const signal = events.signal;
  const camera = liveCamera.clone();
  const keys = new Set();
  const canvas = renderer.domElement;
  const screenSize = new Vector2();
  const initialFocus = Math.min(42, Math.max(1, liveCamera.position.distanceTo(liveFocus)));
  const panel = document.createElement('section');
  panel.className = 'capture-viewer';
  panel.dataset.type = mode;
  panel.setAttribute('aria-label', replay ? 'Crash replay' : 'Photo mode');
  panel.innerHTML = replay ? `
    <header><h2>Crash replay</h2><button data-close>Exit replay</button></header>
    <div class="capture-timeline"><div class="capture-markers" aria-hidden="true"></div>
      <input aria-label="Replay timeline" data-scrub type="range" min="0" step=".001" value="0">
    </div>
    <div class="capture-actions">
      <button data-play>Play</button>
      <label>Speed <select data-speed><option value=".25">0.25×</option><option value=".5" selected>0.5×</option><option value="1">1×</option></select></label>
      <label>Camera <select data-camera><option value="orbit">Orbit</option><option value="chase">Chase</option><option value="free">Free</option></select></label>
      <output data-time></output>
    </div>
    <p data-hint>Drag the view to orbit. Scroll to zoom.</p>` : `
    <header><h2>Photo mode</h2><button data-close>Exit photo mode</button></header>
    <div class="capture-lens">
      <label>Field of view <input data-fov type="range" min="25" max="95" step="1" value="${liveCamera.fov}"></label>
      <label>Roll <input data-roll type="range" min="-45" max="45" step="1" value="0"></label>
      <label>Exposure <input data-exposure type="range" min="-2" max="2" step=".05" value="0"></label>
      ${advanced ? `<label class="capture-check">Depth of field <input data-dof type="checkbox"></label>
      <label>Focus distance <input data-focus type="range" min="1" max="42" step=".25" value="${initialFocus}" disabled></label>` : ''}
      <label class="capture-check">Hide HUD <input data-hud type="checkbox" checked></label>
    </div>
    <div class="capture-actions"><button data-save>Save PNG</button><button data-reset>Reset camera</button></div>
    <p>Drag to look. WASD moves. Q / E descends or rises. Shift moves faster.</p>
    <p role="status" data-status></p>`;
  const get = name => panel.querySelector(`[data-${name}]`);
  const scrub = get('scrub'), display = get('time'), play = get('play'), speed = get('speed');
  const fov = get('fov'), roll = get('roll'), exposure = get('exposure'), dof = get('dof'), distance = get('focus');
  const start = session?.start ?? 0, end = session?.end ?? 0;
  const duration = (end - start) / 1000;
  const impact = session?.timeline.findLast(event => event.type === 'impact');
  let cursor = impact ? Math.max(start, impact.time - 2000) : start;
  let renderedCursor, playing = false, frame = 0, last;
  let pointer, pointerX, pointerY;
  let composer, bokeh, output, composerWidth, composerHeight, composerRatio;
  const stage = replay ? createReplayStage({ playScene, scenery, session, vehicles, quality, wake }) : null;
  const scene = stage?.scene ?? playScene;
  const control = createCaptureCamera(camera, layout, liveCamera, liveFocus, replay);
  if (replay) {
    scrub.max = duration.toString();
    const rail = panel.querySelector('.capture-markers');
    let lastMarker = -Infinity;
    for (const { type, time } of session.timeline) {
      if (!['impact', 'explosion'].includes(type) || time < start || time - lastMarker < 120) continue;
      lastMarker = time;
      const marker = document.createElement('i');
      marker.style.left = `${100 * (time - start) / (end - start)}%`;
      rail.append(marker);
    }
  }
  parent.dataset.captureHud = 'hidden';
  parent.append(panel);
  (play ?? get('close')).focus({ preventScroll: true });

  function wake() {
    if (!frame && !signal.aborted && !document.hidden) frame = requestAnimationFrame(draw);
  }

  function draw(now) {
    frame = 0;
    const elapsed = last === undefined ? 0 : Math.min(.1, (now - last) / 1000);
    last = now;
    if (replay && playing) {
      cursor = Math.min(end, cursor + elapsed * 1000 * Number(speed.value));
      if (cursor >= end) setPlaying(false);
    }
    if (stage && renderedCursor !== cursor) {
      stage.update(cursor);
      renderedCursor = cursor;
    }
    const focus = stage?.focus ?? liveFocus;
    control.update(focus, stage?.heading ?? 0, stage?.speed ?? 0, keys, elapsed, roll?.valueAsNumber ?? 0);
    camera.aspect = liveCamera.aspect;
    camera.far = liveCamera.far;
    camera.fov = fov?.valueAsNumber ?? preferences.fov;
    camera.updateProjectionMatrix();
    if (replay) {
      scrub.value = ((cursor - start) / 1000).toString();
      display.value = `${((cursor - start) / 1000).toFixed(2)} / ${duration.toFixed(2)} s`;
    }
    frameScene(focus, replay);
    const previousExposure = renderer.toneMappingExposure;
    renderer.toneMappingExposure *= 2 ** (exposure?.valueAsNumber ?? 0);
    try {
      if (dof?.checked) {
        if (!composer) {
          composer = new EffectComposer(renderer);
          bokeh = new BokehPass(scene, camera, { aperture: .0025, maxblur: .018 });
          output = new OutputPass();
          composer.addPass(new RenderPass(scene, camera));
          composer.addPass(bokeh);
          composer.addPass(output);
        }
        renderer.getSize(screenSize);
        const ratio = renderer.getPixelRatio();
        if (ratio !== composerRatio) composer.setPixelRatio(composerRatio = ratio);
        if (screenSize.x !== composerWidth || screenSize.y !== composerHeight) {
          composer.setSize(composerWidth = screenSize.x, composerHeight = screenSize.y);
        }
        bokeh.uniforms.focus.value = distance.valueAsNumber;
        composer.render();
      } else renderer.render(scene, camera);
    } finally {
      renderer.toneMappingExposure = previousExposure;
    }
    if (playing || (keys.size > 0 && control.mode === 'free')) wake();
    else last = undefined;
  }

  function setPlaying(value) {
    playing = value;
    play.textContent = value ? 'Pause' : 'Play';
  }

  function togglePlay() {
    if (cursor >= end) cursor = start;
    setPlaying(!playing);
    wake();
  }

  function seek(time) {
    cursor = Math.max(start, Math.min(end, time));
    setPlaying(false);
    wake();
  }

  function dispose() {
    if (pointer !== undefined && canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    events.abort();
    cancelAnimationFrame(frame);
    stage?.dispose();
    composer?.dispose();
    bokeh?.dispose();
    output?.dispose();
    panel.remove();
    delete parent.dataset.captureHud;
  }

  function close() { dispose(); onClose(); }

  function save() {
    const status = get('status');
    const button = get('save');
    status.textContent = '';
    button.disabled = true;
    cancelAnimationFrame(frame);
    draw(performance.now());
    canvas.toBlob(blob => {
      button.disabled = false;
      if (!blob) { status.textContent = 'PNG capture failed.'; return; }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `OpenCity-${new Date().toISOString().replaceAll(':', '-')}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = 'PNG saved.';
    }, 'image/png');
  }

  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (button === get('close')) close();
    if (button && button === play) togglePlay();
    if (button && button === get('save')) save();
    if (button && button === get('reset')) {
      control.reset();
      fov.value = liveCamera.fov;
      roll.value = exposure.value = 0;
      wake();
    }
  }, { signal });
  panel.addEventListener('input', event => {
    if (event.target === scrub) seek(start + scrub.valueAsNumber * 1000);
    if (event.target === get('camera') && shotTypes.has(event.target.value)) {
      control.select(event.target.value);
      get('hint').textContent = control.mode === 'free' ?
        'Drag to look. WASD moves. Q / E descends or rises. Shift moves faster.' : 'Drag the view to orbit. Scroll to zoom.';
    }
    if (event.target === dof) distance.disabled = !dof.checked;
    if (event.target === get('hud')) parent.dataset.captureHud = event.target.checked ? 'hidden' : 'shown';
    wake();
  }, { signal });

  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointer !== undefined) return;
    pointer = event.pointerId;
    pointerX = event.clientX; pointerY = event.clientY;
    canvas.setPointerCapture(pointer);
    event.preventDefault();
  }, { signal });
  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== pointer) return;
    control.drag(event.clientX - pointerX, event.clientY - pointerY);
    pointerX = event.clientX; pointerY = event.clientY;
    wake();
  }, { signal });
  canvas.addEventListener('lostpointercapture', () => { pointer = undefined; }, { signal });
  canvas.addEventListener('wheel', event => {
    if (!replay || control.mode === 'free') return;
    control.zoom(event.deltaY);
    wake();
    event.preventDefault();
  }, { signal, passive: false });

  window.addEventListener('keydown', event => {
    // Capture before the desktop input listener if closing re-enables it.
    if (event.code === 'Escape' || (!event.ctrlKey && !event.metaKey && !event.altKey &&
        resolveKey(event.code, preferences.bindings) === (replay ? 'KeyV' : 'KeyZ'))) {
      if (!event.repeat) close();
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.target?.matches?.('input, select, button') && event.code === 'Space') return;
    if (replay && event.code === 'Space' && !event.repeat) {
      event.preventDefault();
      togglePlay();
    }
    if (cameraKeys.has(event.code) && control.mode === 'free') {
      event.preventDefault();
      keys.add(event.code);
      wake();
    }
  }, { signal, capture: true });
  window.addEventListener('keyup', event => keys.delete(event.code), { signal });
  window.addEventListener('blur', () => keys.clear(), { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      keys.clear();
      last = undefined;
      cancelAnimationFrame(frame);
      frame = 0;
    } else wake();
  }, { signal });
  wake();
  return { close, dispose, wake, inspect: () => ({ mode, playing, cursor, start, end, frame: renderedCursor,
    camera: { mode: control.mode, position: camera.position.toArray(), fov: camera.fov },
    history: stage?.inspect(), depthOfField: dof?.checked ?? false,
  }) };
}
