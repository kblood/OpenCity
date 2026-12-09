// Transit visuals, all GameSystems vehicle-render and transit-kit work drawn as instances:
//   - buses: the 12 m low-floor city bus (city-bus.js, bus-fleet.js) with four levels of detail, doors that open at stops, turning
//     wheels, lamps and a destination display. The bus the player drives (vehicles/procedural.js) is drawn by the same fleet;
//   - trains: the 12 m metro car (metro-train.js, train-fleet.js): cabs at the ends of a train and gangways between its cars, sliding
//     doors on the platform side, bogies, a pantograph, a lit saloon and a destination display; four levels of detail per car;
//   - bus stops: the shelter glass, the lit map and advert panels, the stop flag and timetable (transit/shelter-view.js). The
//     shelter's frame, roof and bench are city structures (structures.js), drawn with the city's boxes.
// A game with its own models hands them in: models.bus(line, tier) / models.train(line, tier) -> { root, set(pose, state), dispose() }.
import * as THREE from 'three';
import { createBusFleet, createTrainFleet } from '../../vendor/extensions/vehicle-render/index.js';
import { createShelterPanes } from '../../vendor/extensions/transit/shelter-view.js';
import { skipHidden } from '../../vendor/extensions/lod/matrix-cache.js';
import { visualLOD } from '../vehicles/parking.js';
import { proceduralCars } from '../vehicles/procedural.js';
import { QUALITY } from '../quality.js';

// A bus is about 2.6 times a car's length: it keeps each mesh level this much farther than a car does (vehicles/parking.js CAR_LOD,
// which L1-perf tunes per tier), and past the car's LOD2 range it draws its far level instead of an impostor. A metro car is the
// same 12 m and uses the same ranges, per car.
export const BUS_LOD_SCALE = 1.6;
export const busLevel = (distance, tier, current) => {
  const level = visualLOD(distance / BUS_LOD_SCALE, tier, { currentLOD: current === 3 ? 'impostor' : current, limit: Infinity });
  return level === 'impostor' || level === null ? 3 : level;
};
/** The display text of a bus run: the line and the last stop of the leg it is on. */
export const busSign = (line, leg = 0) => ({ route: line.id, destination: line.legs?.[leg]?.stops?.at(-1)?.name ?? line.headsign ?? line.name });
/** The display text the player's own bus shows: its shift's line, or out of service. */
const OWN_SIGN = { route: '', destination: 'Not in service' };
const OWN_ACCENT = '#2a7de1';
// The platforms stand on the outer sides of the line and each leg runs on its right-hand track: the doors open on the right.
const TRAIN_DOOR_SIDE = 'right';

/** The vehicle-system state of the player's bus as a fleet pose: its body quaternion, the front door from the door part. */
function ownBusPose(entry) {
  const { state, coreState } = entry;
  const [x, y, z] = state.position;
  const [qx, qy, qz, qw] = state.quaternion;
  const door = coreState?.parts?.door_fl?.fraction ?? 0;
  const yaw = Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy));
  return { x, y, z, yaw, quaternion: { x: qx, y: qy, z: qz, w: qw }, doors: door > 0.05, braking: (state.controls?.brake ?? 0) > 0.05 };
}

/**
 * Pooled drawing of runs: buses join the bus fleet and trains the train fleet when a run is first drawn and leave when it stops
 * being drawn. `observer()` is where levels of detail are measured from (the camera); `beams` the headlight pools and spots;
 * `stops` the bus stop panes (structures.js stopPanes) for the shelter view.
 */
export function createTransitVisuals({ scene, tier = 'MEDIUM', models, observer, beams, stops = [] }) {
  const root = new THREE.Group();
  root.name = 'Transit';
  scene.add(root);
  skipHidden(root); // L1-perf2: hidden buses, trains and panes are not walked by the matrix pass until shown
  const live = new Map();
  const shadows = QUALITY[tier]?.shadows ?? false;
  const fleet = createBusFleet({ parent: root, shadows });
  const trains = createTrainFleet({ parent: root, shadows });
  const panes = createShelterPanes({ THREE, parent: root });
  panes.add(stops);
  const levels = new Map(); // run id (a train's car: run id + '/' + index) -> level of detail
  const own = new Set(); // the player's buses in the bus fleet (procedural vehicle ids)
  const point = new THREE.Vector3(), forward = new THREE.Vector3();
  const [, lampY, lampZ] = fleet.spec.headlamp;
  let quality = tier, last = null, night = false;
  let ownLook = { accent: OWN_ACCENT, ...OWN_SIGN };

  function beam(key, pose, eye) {
    const sin = Math.sin(pose.yaw), cos = Math.cos(pose.yaw);
    forward.set(sin, 0, cos);
    point.set(pose.x + sin * lampZ, (pose.y ?? 0) + lampY, pose.z + cos * lampZ);
    beams.collectAt?.(key, point, forward, eye ?? point);
  }

  return {
    root, fleet, trains, panes,
    get count() { return live.size + fleet.count + trains.count; },
    get draws() { return fleet.draws + trains.draws + (panes.drawn ? 1 : 0); },
    setQuality(next) {
      if (next === quality) return;
      quality = next;
      fleet.setShadows(QUALITY[next]?.shadows ?? false);
      trains.setShadows(QUALITY[next]?.shadows ?? false);
      for (const item of live.values()) item.dispose();
      live.clear();
    },
    /** `items`: [{ run, line, kind, pose|poses, state }] to draw this frame; `now` in seconds; `lampsOn` night lighting. */
    sync(items, { now, lampsOn = items[0]?.state.lampsOn ?? false } = {}) {
      const seen = new Set();
      const eye = observer?.();
      night = lampsOn;
      fleet.setLights({ night: lampsOn });
      trains.setLights({ night: lampsOn });
      for (const item of items) {
        const id = item.run.id;
        seen.add(id);
        const custom = models?.[item.kind];
        if (item.kind === 'bus' && !custom) {
          const { pose, state, line } = item;
          const sign = busSign(line, item.run.leg);
          if (!fleet.has(id)) fleet.add(id, { accent: line.color, ...sign });
          else fleet.sign(id, sign.route, sign.destination);
          const distance = eye ? Math.hypot(pose.x - eye.x, (pose.y ?? 0) - eye.y, pose.z - eye.z) : 0;
          const lod = state.ridden ? 0 : busLevel(distance, quality, levels.get(id));
          levels.set(id, lod);
          fleet.set(id, { x: pose.x, y: pose.y ?? 0, z: pose.z, yaw: pose.yaw, pitch: pose.pitch ?? 0, lod, doors: state.doors, braking: state.braking });
          if (beams && lampsOn && lod < 3) beam(`bus:${id}`, pose, eye);
          continue;
        }
        if (item.kind === 'train' && !custom) {
          const { poses, state, line } = item;
          const sign = busSign(line, item.run.leg);
          if (!trains.has(id)) trains.add(id, { cars: poses.length, accent: line.color, ...sign });
          else trains.sign(id, sign.route, sign.destination);
          const lods = poses.map((car, i) => {
            const key = `${id}/${i}`;
            const distance = eye ? Math.hypot(car.x - eye.x, (car.y ?? 0) - eye.y, car.z - eye.z) : 0;
            const lod = state.ridden ? 0 : busLevel(distance, quality, levels.get(key));
            levels.set(key, lod);
            return lod;
          });
          levels.set(id, Math.min(...lods));
          trains.set(id, { cars: poses, lods, doors: state.doors, doorSide: TRAIN_DOOR_SIDE });
          continue;
        }
        let visual = live.get(id);
        if (!visual) {
          visual = custom(item.line, quality);
          root.add(visual.root);
          live.set(id, visual);
        }
        visual.set(item.kind === 'train' ? item.poses : item.pose, item.state);
      }
      for (const [id, visual] of live) if (!seen.has(id)) { visual.dispose(); live.delete(id); }
      for (const id of [...levels.keys()]) {
        if (id.startsWith('own:')) continue;
        const run = id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : id;
        if (seen.has(run)) continue;
        levels.delete(id);
        fleet.remove(id);
        trains.remove(id);
      }
      panes.update(eye, { night: lampsOn ? 1 : 0, sky: lampsOn ? 0.25 : 1 });
      if (now === undefined) this.flush(undefined);
    },
    /**
     * Places the buses the player drives (read from the vehicle system after it has drawn its cars this frame, so the body sits
     * where the camera is following it) and advances doors and wheels of every bus and train. `now` in seconds.
     */
    flush(now) {
      const dt = last === null || now === undefined ? 0 : Math.min(0.25, Math.max(0, now - last));
      if (now !== undefined) last = now;
      const eye = observer?.();
      const present = new Set();
      for (const entry of proceduralCars.values()) {
        if (entry.modelId !== 'city_bus' || !entry.state?.position || !entry.root.parent) continue;
        const key = `own:${entry.id}`;
        present.add(key);
        if (!fleet.has(key)) fleet.add(key, { ...ownLook });
        const pose = ownBusPose(entry);
        const distance = eye ? Math.hypot(pose.x - eye.x, pose.y - eye.y, pose.z - eye.z) : 0;
        const lod = distance < 30 ? 0 : busLevel(distance, quality, levels.get(key));
        levels.set(key, lod);
        fleet.set(key, { ...pose, lod });
        if (beams && night && lod < 3) beam(`bus:${key}`, pose, eye);
      }
      for (const key of own) if (!present.has(key)) { fleet.remove(key); levels.delete(key); }
      own.clear();
      for (const key of present) own.add(key);
      fleet.update(dt);
      trains.update(dt);
    },
    /** The player's bus shows a shift's line (its colour and display), or `null`: out of service. */
    ownLine(line = null, leg = 0) {
      const next = line ? { accent: line.color ?? OWN_ACCENT, ...busSign(line, leg) } : { accent: OWN_ACCENT, ...OWN_SIGN };
      if (next.accent === ownLook.accent && next.route === ownLook.route && next.destination === ownLook.destination) return;
      ownLook = next;
      for (const key of own) fleet.add(key, ownLook);
    },
    dispose() {
      for (const visual of live.values()) visual.dispose();
      live.clear();
      fleet.dispose();
      trains.dispose();
      panes.dispose();
      root.removeFromParent();
    },
  };
}
