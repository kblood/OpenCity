import { createMapView } from './map.js';
import { createPauseMenu } from './menu.js';
import { keyLabel } from './settings.js';

const toPoint = array => array && { x: array[0], z: array[2] };

export function mountNavigationHud({ city, navigation, preferences, vehicles, player, life, host, onPause, apply, soundPanel }) {
  const panel = document.querySelector('.minimap');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 192;
  panel.replaceChildren(canvas);
  panel.setAttribute('aria-label', 'Minimap');
  canvas.setAttribute('aria-hidden', 'true');
  const draw = createMapView(city, navigation, preferences);
  const crimes = [], markers = new Map();
  let nextDraw = -Infinity, lastCar, redraws = 0, cpuMs = 0;
  let time = 0;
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
  const menu = createPauseMenu({ city, draw, navigation, settings: preferences, state, onPause, apply, soundPanel });
  const prompts = [
    ['#vehicle-prompt kbd', 'KeyF', '✕'], ['#passenger-prompt kbd', 'KeyF', '✕'],
    ['#panel-prompt kbd', 'KeyE', 'RB'], ['#seat-prompt kbd:first-of-type', 'ShiftLeft', 'LB'], ['#seat-prompt kbd:last-of-type', 'KeyF', '✕'],
  ];
  function glyphs(gamepad) {
    for (const [selector, action, glyph] of prompts) {
      document.querySelector(selector).textContent = gamepad ? glyph : keyLabel(preferences.bindings[action] ?? action);
    }
    document.querySelector('#walk-keys').classList.toggle('gamepad-active', gamepad);
    document.querySelector('#drive-keys').classList.toggle('gamepad-active', gamepad);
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
    },
  };
}
