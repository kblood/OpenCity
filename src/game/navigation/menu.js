import { QUALITY_NAMES } from '../quality.js';
import { actions, keyLabel, saveSettings } from './settings.js';
import './style.css';
import { buildInfoSection, buildLabelElement } from '../build-info.js';

const fields = [
  ['quality', 'Quality', ['AUTO', ...QUALITY_NAMES]],
  ['sensitivity', 'Mouse sensitivity', [.25, 3, .05]],
  ['invertY', 'Invert vertical look'], ['fov', 'Field of view', [45, 80, 1]],
  ['shake', 'Camera shake'], ['reducedMotion', 'Reduced motion'],
  ['hudScale', 'HUD scale', [.8, 1.4, .05]], ['accessibleColors', 'Colour-blind-safe map'],
  ['subtitles', 'Subtitles'],
];

export function createPauseMenu({ city, draw, navigation, settings, state, onPause, apply, soundPanel, timeWeather, stats, capture, controls }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'pause-menu';
  dialog.setAttribute('aria-label', 'Pause menu');
  dialog.innerHTML = `
    <nav><button data-tab="resume">Resume</button><button data-tab="map">Map</button>
    <button data-tab="settings">Settings</button><button data-tab="controls">Controls</button>
    ${stats ? '<button data-tab="stats">Stats</button>' : ''}
    ${capture ? '<button data-viewer="replay">Crash replay</button><button data-viewer="photo">Photo mode</button>' : ''}</nav>
    <p data-viewer-message role="status" hidden></p>
    <section data-page="map">
      <canvas width="680" height="530" tabindex="0" aria-label="City map. Use arrow keys to pan and Enter to set a waypoint"></canvas>
      <div class="map-actions"><button data-zoom="1.25">Zoom in</button><button data-zoom=".8">Zoom out</button>
      <button data-waypoint="set">Set at center</button><button data-waypoint="clear">Clear waypoint</button></div>
      <p>Click to set a waypoint. Drag to pan. Scroll to zoom.</p>
      ${stats ? '<p>⚑ Race grid · ◇ Checkpoint · T Taxi · ↗ Stunt ramp · ◆ Nearby atlas tab</p>' : ''}
      <p class="shop-map-legend">$ ATM · M Market · A Armory · R Repair / respray · G Wren Flat garage</p>
      <p class="shop-map-legend">+ Quay Medical · F Slate Fire &amp; Rescue · H Hospital</p>
    </section>
    <section data-page="settings" hidden></section>
    <section data-page="controls" hidden>
      <p class="controls-lead">F1 or Tab shows this list during play. <button type="button" data-tips="restart">Show first-run tips again</button></p>
      <div class="onboarding-grid" data-controls-grid></div>
      <p>Gamepad · Left stick moves or steers. Right stick looks. LT aims or brakes. RT fires or accelerates.
      A jumps or handbrakes. X enters or exits. Hold LB with X to ride as a passenger. Y reloads. LB switches weapon. RB operates vehicle panels. Menu pauses.</p>
      <h3 class="remap-heading">Remap keys</h3></section>
    ${stats ? '<section data-page="stats" hidden><dl></dl></section>' : ''}`;
  dialog.append(buildInfoSection());
  dialog.querySelector('nav')?.append(buildLabelElement());
  document.body.append(dialog);
  const canvas = dialog.querySelector('canvas');
  const pages = Array.from(dialog.querySelectorAll('[data-page]'));
  const preference = pages[1];
  const bindingList = pages[2];
  let openedAt;
  let tab = 'map', center = { x: 0, z: 0 }, zoom = 1, drag, binding;
  const pixels = () => canvas.height * zoom / (city.cityEdge * 2.12);
  function paint() {
    if (!dialog.open || tab !== 'map') return;
    draw(canvas, center, pixels(), 0, state(), performance.now(), true);
    const ctx = canvas.getContext('2d');
    ctx.resetTransform();
    ctx.strokeStyle = '#fff9';
    ctx.beginPath();
    ctx.moveTo(canvas.width / 2 - 7, canvas.height / 2);
    ctx.lineTo(canvas.width / 2 + 7, canvas.height / 2);
    ctx.moveTo(canvas.width / 2, canvas.height / 2 - 7);
    ctx.lineTo(canvas.width / 2, canvas.height / 2 + 7);
    ctx.stroke();
  }
  function pan(x, z) {
    const limit = city.cityEdge;
    center.x = Math.max(-limit, Math.min(limit, center.x + x));
    center.z = Math.max(-limit, Math.min(limit, center.z + z));
    paint();
  }
  function changeZoom(factor) {
    zoom = Math.max(.65, Math.min(7, zoom * factor));
    paint();
  }
  function setPoint(point) {
    const edge = city.cityEdge;
    if (point && (Math.abs(point.x) > edge || Math.abs(point.z) > edge)) return;
    navigation.set(point);
    paint();
  }
  function show(next) {
    tab = next;
    if (next === 'stats') {
      const list = dialog.querySelector('[data-page="stats"] dl');
      list.replaceChildren(...stats().flatMap(([label, value]) => [
        Object.assign(document.createElement('dt'), { textContent: label }),
        Object.assign(document.createElement('dd'), { textContent: value }),
      ]));
    }
    if (next === 'controls' && controls) {
      dialog.querySelector('[data-controls-grid]').replaceChildren(...controls.cards());
    }
    if (timeWeather && next === 'settings') {
      weather.value = timeWeather.weather;
      dayMinutes.value = timeWeather.daySeconds / 60;
    }
    for (const page of pages) page.hidden = page.dataset.page !== tab;
    for (const button of dialog.querySelectorAll('[data-tab]:not([data-tab="resume"])')) {
      button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
    }
    paint();
  }
  function toggle() {
    if (dialog.open) {
      dialog.close();
      binding = null;
      updateBindings();
      onPause(false);
    } else {
      center = { x: 0, z: 0 };
      zoom = 1;
      onPause(true);
      openedAt = performance.now();
      openingPress = escapeDown;
      dialog.showModal();
      dialog.querySelector('[data-viewer-message]').hidden = true;
      show('map');
      canvas.focus();
    }
  }
  // The Escape that releases pointer lock can also reach the newly opened dialog. That press is told apart by the key itself (still
  // down when the menu opened, until its keyup), not only by time: opening the menu draws the map, and a slow frame (the real city
  // after a page reload, c8 smoke) took longer than the time window, so the opening Escape closed the menu again at once.
  let escapeDown = false, openingPress = false;
  window.addEventListener('keydown', event => { if (event.code === 'Escape') escapeDown = true; }, true);
  window.addEventListener('keyup', event => { if (event.code === 'Escape') escapeDown = openingPress = false; }, true);
  window.addEventListener('blur', () => { escapeDown = openingPress = false; });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!openingPress && performance.now() - openedAt > 150) toggle();
  });
  dialog.addEventListener('click', event => {
    const { tab: target, zoom: change, waypoint, viewer, tips } = event.target.dataset;
    if (tips === 'restart') {
      controls?.restartTips();
      event.target.textContent = 'Tips will show when you resume';
      return;
    }
    if (viewer) {
      const problem = capture(viewer, true);
      if (problem) {
        const status = dialog.querySelector('[data-viewer-message]');
        status.hidden = false;
        status.textContent = problem;
      } else {
        dialog.close();
        binding = null;
        updateBindings();
      }
      return;
    }
    if (target === 'resume') toggle();
    else if (target) show(target);
    if (change) changeZoom(Number(change));
    if (waypoint) setPoint(waypoint === 'clear' ? null : { ...center });
  });
  const canvasUnit = () => canvas.width / canvas.getBoundingClientRect().width / pixels();
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    changeZoom(event.deltaY < 0 ? 1.15 : 1 / 1.15);
  }, { passive: false });
  canvas.addEventListener('pointerdown', event => {
    canvas.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, y: event.clientY, moved: false };
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    pan(-dx * canvasUnit(), -dy * canvasUnit());
    drag = { x: event.clientX, y: event.clientY, moved: true };
  });
  canvas.addEventListener('pointercancel', () => { drag = null; });
  canvas.addEventListener('pointerup', event => {
    if (drag && !drag.moved) {
      const rect = canvas.getBoundingClientRect(), unit = canvasUnit();
      setPoint({ x: center.x + (event.clientX - rect.left - rect.width / 2) * unit,
        z: center.z + (event.clientY - rect.top - rect.height / 2) * unit });
    }
    drag = null;
  });
  canvas.addEventListener('keydown', event => {
    const offset = 30 / pixels();
    const moves = { ArrowUp: [0, -offset], ArrowDown: [0, offset], ArrowLeft: [-offset, 0], ArrowRight: [offset, 0] };
    if (moves[event.code]) pan(...moves[event.code]);
    else if (event.code === 'Enter' || event.code === 'Space') setPoint({ ...center });
    else if (event.code === 'Delete') setPoint(null);
    else return;
    event.preventDefault();
  });
  function changed(key) {
    saveSettings(settings);
    apply(key);
    paint();
  }
  for (const [key, title, values] of fields) {
    const select = typeof values?.[0] === 'string';
    const input = document.createElement(select ? 'select' : 'input');
    const label = document.createElement('label');
    label.textContent = title;
    if (select) {
      for (const value of values) input.add(new Option(value === 'AUTO' ? 'Auto (lowers quality when the frame rate drops)' : value, value));
    } else if (values) {
      input.type = 'range';
      [input.min, input.max, input.step] = values;
    } else input.type = 'checkbox';
    if (input.type === 'checkbox') input.checked = settings[key];
    else input.value = settings[key];
    input.addEventListener('input', () => {
      settings[key] = select ? input.value : values ? input.valueAsNumber : input.checked;
      changed(key);
    });
    label.append(input);
    preference.append(label);
  }
  const weather = document.createElement('select');
  const dayMinutes = document.createElement('input');
  if (timeWeather) {
    // 'Automatic' follows the seeded schedule; the rest pin one kind (the debug key Y cycles through them too).
    for (const value of ['auto', ...timeWeather.kinds]) weather.add(new Option(value === 'auto' ? 'Automatic' : value[0].toUpperCase() + value.slice(1), value));
    const weatherRow = document.createElement('label');
    weatherRow.textContent = 'Weather';
    weatherRow.append(weather);
    weather.addEventListener('change', () => timeWeather.setWeather(weather.value));
    const timeRow = document.createElement('label');
    timeRow.textContent = 'Day length in real minutes';
    dayMinutes.type = 'number';
    dayMinutes.min = '1';
    dayMinutes.max = '1440';
    dayMinutes.step = 'any';
    dayMinutes.addEventListener('change', () => {
      if (dayMinutes.validity.valid) timeWeather.setDaySeconds(dayMinutes.valueAsNumber * 60);
      dayMinutes.value = timeWeather.daySeconds / 60;
    });
    timeRow.append(dayMinutes);
    preference.append(weatherRow, timeRow);
  }
  preference.append(soundPanel);
  const buttons = new Map();
  for (const [key, label] of Object.entries(actions)) {
    const row = document.createElement('label');
    row.textContent = label;
    const button = document.createElement('button');
    button.addEventListener('click', () => { binding = key; updateBindings(); });
    row.append(button);
    bindingList.append(row);
    buttons.set(key, button);
  }
  function updateBindings() {
    for (const [key, button] of buttons) {
      button.textContent = key === binding ? 'Press a key' : keyLabel(settings.bindings[key] ?? key);
    }
  }
  const bindingStatus = document.createElement('p');
  bindingStatus.setAttribute('role', 'status');
  bindingList.append(bindingStatus);
  dialog.addEventListener('keydown', event => {
    if (!binding || event.code === 'Tab') return;
    if (event.code === 'Escape') {
      event.preventDefault();
      binding = null;
      updateBindings();
      return;
    }
    event.preventDefault();
    const code = event.code;
    const conflict = Object.keys(actions).some(key => key !== binding && (settings.bindings[key] ?? key) === code);
    if (conflict || !/^(Key[A-Z]|Digit[0-9]|Space|ShiftLeft|ShiftRight|Comma|Period)$/.test(code) ||
        ['KeyQ', 'KeyK', 'KeyL', 'KeyT', 'KeyX', 'KeyU', 'KeyM', 'KeyP', 'Digit1', 'Digit2'].includes(code)) {
      bindingStatus.textContent = 'Choose an unused key.';
      return;
    }
    settings.bindings = { ...settings.bindings, [binding]: code };
    binding = null;
    bindingStatus.textContent = '';
    changed('bindings');
    updateBindings();
  });
  updateBindings();
  return {
    toggle,
    gamepad({ up, down, left, right, accept, back, clear, panX, panY, zoom: factor, dt }) {
      if (!dialog.open) return false;
      if (back) { toggle(); return true; }
      const focus = [...dialog.querySelectorAll('button, input, select, canvas, summary')]
        .filter(element => element.getClientRects().length);
      const active = document.activeElement;
      if (up || down) focus[(focus.indexOf(active) + (up ? focus.length - 1 : 1)) % focus.length]?.focus();
      if (active === canvas && accept) setPoint({ ...center });
      else if (accept) active.click?.();
      if (tab === 'map') {
        if (clear) setPoint(null);
        if (panX || panY) pan(panX * dt / pixels(), panY * dt / pixels());
        if (factor) changeZoom(Math.exp(-factor * dt / 450));
      }
      if ((left || right) && (active.type === 'range' || active.tagName === 'SELECT')) {
        const direction = right ? 1 : -1;
        if (active.tagName === 'SELECT') active.selectedIndex = Math.max(0, Math.min(active.length - 1, active.selectedIndex + direction));
        else if (right) active.stepUp();
        else active.stepDown();
        active.dispatchEvent(new Event('input'));
      }
      return true;
    },
    dispose: () => dialog.remove(),
  };
}
