import { createMapView } from './map.js';
import { createPauseMenu } from './menu.js';
import { keyLabel } from './settings.js';
import { DISTRICTS, districtAt } from '../city/districts.js';

const toPoint = array => array && { x: array[0], z: array[2] };

export function mountNavigationHud({ city, navigation, preferences, vehicles, player, life, host, onPause, apply, soundPanel, timeWeather, stats, capture }) {
  const panel = document.querySelector('.minimap');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 192;
  panel.replaceChildren(canvas);
  const districtLabel = document.createElement('span');
  districtLabel.setAttribute('role', 'status');
  districtLabel.className = 'district-label';
  panel.after(districtLabel);
  panel.setAttribute('aria-label', 'Minimap');
  canvas.setAttribute('aria-hidden', 'true');
  const draw = createMapView(city, navigation, preferences);
  const crimes = [], markers = new Map();
  let nextDraw = -Infinity, lastCar, redraws = 0, cpuMs = 0;
  let time = 0;
  let district, candidate, candidateSince;
  const unsubscribe = [
    host.on('wanted:reported', ({ position }) => crimes.push({ position, until: time + 12000 })),
    host.on('map:marker', ({ id, position, kind }) => {
      if (position) markers.set(id, { ...(Array.isArray(position) ? toPoint(position) : position), kind });
      else markers.delete(id);
    }),
  ];
  function state() {
    const current = vehicles.current;
    if (current) lastCar = current.id;
    while (crimes[0]?.until < time) crimes.shift();
    return {
      position: vehicles.target, heading: current ? vehicles.heading : player.viewYaw,
      speed: Math.abs(current?.speed ?? 0), car: current ? null : toPoint(vehicles.combatCar(lastCar)?.position),
      police: life.mapPolice(), wanted: life.wanted.stats(),
      crimes: [...crimes.map(report => report.position),
        ...life.crime.incidents({ includeResolved: false }).map(incident => incident.position)],
      markers: markers.values(),
    };
  }
  const menu = createPauseMenu({ city, draw, navigation, settings: preferences, state, onPause, apply, soundPanel, timeWeather, stats, capture });
  const prompts = [
    ['#vehicle-prompt kbd', 'KeyF', '✕'], ['#passenger-prompt kbd', 'KeyF', '✕'],
    ['#panel-prompt kbd', 'KeyE', 'RB'], ['#seat-prompt kbd:first-of-type', 'ShiftLeft', 'LB'], ['#seat-prompt kbd:last-of-type', 'KeyF', '✕'],
  ];
  const moveKeys = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
  const hintBindings = {
    WASD: moveKeys, Shift: ['ShiftLeft'], Space: ['Space'], R: ['KeyR'],
    S: ['KeyS'], C: ['KeyC'], F: ['KeyF'], G: ['KeyG'],
  };
  const walkGlyphs = { WASD: 'LS', Shift: 'LS click', Space: 'A', 'RMB / LMB': 'LT / RT', '1 / 2': 'LB', R: 'Y' };
  const driveGlyphs = { WASD: 'LT / RT / LS', S: 'LT', Space: 'A', C: 'RS click', F: 'X' };
  const hintGroups = [
    { glyphs: walkGlyphs, selector: '#walk-keys kbd' },
    { glyphs: driveGlyphs, selector: '#drive-keys kbd' },
  ].flatMap(group => [...document.querySelectorAll(group.selector)].map(element => ({
    element, label: element.textContent, padLabel: group.glyphs[element.textContent],
  })));
  const labelFor = action => keyLabel(preferences.bindings[action] ?? action);
  function glyphs(gamepad) {
    for (const [selector, action, glyph] of prompts) {
      document.querySelector(selector).textContent = gamepad ? glyph : labelFor(action);
    }
    for (const { element, label, padLabel } of hintGroups) {
      const keys = hintBindings[label];
      const mapped = keys?.some(key => preferences.bindings[key] && preferences.bindings[key] !== key);
      const keyboardLabel = mapped ? keys.map(labelFor).join(' / ') : label;
      element.textContent = gamepad && padLabel ? padLabel : keyboardLabel;
    }
  }
  return {
    menu, glyphs,
    invalidate() { nextDraw = -Infinity; },
    draw(now, level) {
      if (now < nextDraw) return;
      const start = performance.now();
      time = now;
      nextDraw = now + [500, 200, 100, 100][level] - 2;
      const snapshot = state();
      const location = districtAt(city, snapshot.position);
      if (location !== candidate) {
        candidate = location;
        candidateSince = now;
      }
      if (location !== district && (!district || now - candidateSince > 450)) {
        district = location;
        districtLabel.textContent = DISTRICTS[location].name;
      }
      const radius = 52 + Math.min(42, snapshot.speed * 1.65);
      draw(canvas, snapshot.position, canvas.width / (2 * radius), snapshot.heading - Math.PI, snapshot, now);
      redraws++;
      cpuMs += performance.now() - start;
    },
    metrics: () => ({ redraws, cpuMs }),
    dispose() {
      for (const off of unsubscribe) off();
      menu.dispose();
      canvas.remove();
      districtLabel.remove();
    },
  };
}
