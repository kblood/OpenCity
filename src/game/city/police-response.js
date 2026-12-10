import * as THREE from 'three';
import { interceptionSite, roadblockFormation, stripContact } from '../../vendor/extensions/police-response/index.js';
import { WHEEL_NAMES } from '../../vendor/extensions/vehicle-dynamics/index.js';
import { projectArc, sampleArc } from '../../systems/traffic/graph.js';
import { wheelHub } from '../vehicles/trace.js';
import { trafficModel } from '../vehicles/catalog.js';
import { createAirLight, createPoliceAir } from './police-air.js';

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const coordinates = ({ x, y = 0, z }) => [x, y, z];

function makeStrip(scene, { x, y = 0, z, yaw, pitch = 0, halfWidth }) {
  const root = new THREE.Group();
  root.position.set(x, y + .028, z);
  root.rotation.set(pitch, yaw, 0, 'YXZ');
  const bed = new THREE.BoxGeometry(halfWidth * 2, .055, .42);
  const tip = new THREE.ConeGeometry(.049, .152, 4);
  const rubber = new THREE.MeshBasicMaterial({ color: 0x392c1f });
  const yellow = new THREE.MeshBasicMaterial({ color: 0xfcb943 });
  root.add(new THREE.Mesh(bed, rubber));
  for (let side = -1; side <= 1; side += 2) {
    const studs = new THREE.InstancedMesh(tip, yellow, 10);
    const transform = new THREE.Matrix4();
    for (let i = 0; i < studs.count; i++) {
      transform.makeTranslation((i - 4.5) * halfWidth / 5, .09, side * .11);
      studs.setMatrixAt(i, transform);
    }
    root.add(studs);
  }
  scene.add(root);
  return () => {
    scene.remove(root);
    for (const mesh of root.children) if (mesh.isInstancedMesh) mesh.dispose();
    for (const resource of [bed, tip, rubber, yellow]) resource.dispose();
  };
}

/** Metres from the suspect within which a lane is theirs: the street they stand by or drive on, never closed by a roadblock. */
export const SUSPECT_LANE_METRES = 12;
export const besideSuspect = (lane, point) => projectArc(lane, point).distance < SUSPECT_LANE_METRES;

export function createPoliceResponse({ scene, city, traffic, scheduler, vehicles, physics, wanted, emit, requestShadow }) {
  const roadblocks = new Set();
  let strip, formation, air, serial = 0, sampleAt = -Infinity, nextRoadblock = 0;
  const airLight = createAirLight(scene);
  const lanes = traffic.network.lanes;
  const canPlace = (lane, point, clearance) => !traffic.network.isClosed(lane.id) && city.isLoaded?.(point) !== false &&
    !scheduler.spatial.query(point.x, point.z, clearance, item => item.kind === 'traffic' || item.obstacle).length;

  function clearStrip() {
    strip?.dispose();
    strip = null;
  }
  function clearRoadblock() {
    for (const id of roadblocks) traffic.remove(id, 'stand-down');
    roadblocks.clear();
    formation = null;
  }
  function clearAir() {
    air?.dispose();
    air = null;
  }

  function placeStrip(point, heading, now) {
    let maxAhead = 46;
    if (formation) {
      const dx = formation.point.x - point.x, dz = formation.point.z - point.z;
      const sine = Math.sin(heading), cosine = Math.cos(heading);
      const ahead = dx * sine + dz * cosine;
      if (ahead > 0 && Math.abs(dx * cosine - dz * sine) < 3.5) maxAhead = Math.min(maxAhead, ahead - 9);
    }
    if (maxAhead < 16) return;
    let site;
    for (const distance of [31, 24, 39]) {
      site = interceptionSite({ origin: point, heading, distance: Math.min(distance, maxAhead), minAhead: 16, maxAhead, maxLateral: 2.45,
        lanes, project: projectArc, sample: sampleArc, available: (lane, at) => canPlace(lane, at, 3) });
      if (site) break;
    }
    if (!site) return;
    const { pose, lateral } = site;
    // Cover one wheel track on the predicted path. A driver can dodge its short span.
    const offset = THREE.MathUtils.clamp(-lateral, -1.25, 1.25) - .83;
    const placement = { ...pose, x: pose.x + Math.cos(pose.yaw) * offset, z: pose.z - Math.sin(pose.yaw) * offset, halfWidth: 1.15 };
    strip = { ...placement, id: `spike-${++serial}`, at: now, hits: [], previous: [], dispose: makeStrip(scene, placement) };
    emit('police:spike-strip', { id: strip.id, position: coordinates(strip), lane: site.lane.id });
  }

  function placeRoadblock(point, heading, stars, now) {
    const truck = stars >= 4;
    const routeHeading = heading ?? traffic.nearestLane(point)?.segments[0]?.yaw;
    // A roadblock closes its lanes to every route, the units' too, so it stands on none that passes the suspect: on the legacy
    // grid's 48 m blocks a site 43-66 m ahead was always past the next junction, but a real-world block runs to 136 m, and a
    // formation on the suspect's own street left the units no open lane within 60 m of them (none ever arrived).
    const available = (lane, at) => !besideSuspect(lane, point) && (!strip || distance(at, strip) > 9) && canPlace(lane, at, 5);
    const site = routeHeading === undefined ? null : interceptionSite({ origin: point, heading: routeHeading, distance: 66,
      minAhead: 43, endMargin: truck ? 17 : 10, lanes, project: projectArc, sample: sampleArc, available });
    const plans = site ? roadblockFormation(site, { lanes, project: projectArc, sample: sampleArc, truck, available }) : [];
    if (plans.length < (truck ? 3 : 2)) {
      if (heading !== undefined || truck) return;
      const fallback = traffic.dispatch(point, point, 'roadblock');
      if (!fallback) return;
      plans.push({ fallback, pose: fallback.pose });
    }
    formation = { point: site?.pose ?? plans[0].pose, at: now, truck };
    for (const plan of plans) {
      const car = plan.fallback ?? traffic.spawn(plan.lane.id, plan.s, { role: 'roadblock', speed: 0,
        modelId: plan.truck ? 'tolvan_box' : undefined, yawOffset: plan.yawOffset, closeLane: !plan.auxiliary });
      if (!car) continue;
      roadblocks.add(car.id);
      emit('police:roadblock', { id: car.id, modelId: trafficModel(car), lane: car.edge, position: coordinates(car.pose), truck: Boolean(plan.truck) });
    }
    nextRoadblock = now + 5;
  }

  function checkTyres(car) {
    const near = car && Math.hypot(car.position[0] - strip.x, car.position[2] - strip.z) < 14;
    if (!near || car.id !== strip.car) {
      strip.previous.length = 0;
      strip.car = car?.id;
    }
    if (!near) return;
    for (let i = 0; i < WHEEL_NAMES.length; i++) {
      const wheel = WHEEL_NAMES[i], tyre = car.tires[wheel];
      if (tyre.state !== 'intact') continue;
      const hub = wheelHub(car, i);
      const contact = [hub[0], hub[1] - tyre.radiusM, hub[2]];
      const previous = strip.previous[i];
      strip.previous[i] = contact;
      if (!previous || Math.abs(car.speed) < .5 || car.wheels[i]?.grounded === false) continue;
      const hit = stripContact(strip, previous, contact);
      if (!hit || !vehicles.burstTire(car.id, wheel, hit)) continue;
      strip.hits.push(wheel);
      emit('police:spiked', { id: strip.id, vehicleId: car.id, wheel, position: hit });
    }
  }

  return {
    roadblocks,
    get moving() { return Boolean(air); },
    get air() { return air; },
    contact(target) { return air && { id: 'police-air', position: air.position, range: 58, air: true,
      visible: point => air.sees(point, target) }; },
    update(now, observer, target, stars, heading, quality) {
      if (stars < 5) clearAir();
      else if (!air) {
        air = createPoliceAir(scene, physics, target, heading ?? 0, now, requestShadow, airLight.light);
        emit('police:airborne', { id: 'police-air', position: air.position.toArray() });
      }
      air?.update(target, heading ?? 0, now, wanted.state === 'pursuit');
      if (stars < 3) { clearStrip(); clearRoadblock(); return; }
      if (strip && (distance(observer, strip) > 85 || now - strip.at > 28)) clearStrip();
      if (formation && (distance(observer, formation.point) > 118 || now - formation.at > 42 ||
          ![...roadblocks].some(id => traffic.get(id)) || formation.truck !== (stars >= 4))) clearRoadblock();
      if (wanted.state !== 'pursuit' || now < sampleAt) return;
      sampleAt = now + 1.5;
      if (!strip && heading !== undefined && vehicles.current && Math.abs(vehicles.current.speed) > 3) placeStrip(target, heading, now);
      if (!formation && now >= nextRoadblock) placeRoadblock(target, heading, stars, now);
    },
    tick() { if (strip) checkTyres(vehicles.current); },
    render(now) { air?.render(now); },
    setQuality: airLight.setQuality,
    *blips() {
      if (strip) yield { x: strip.x, z: strip.z, kind: 'spike' };
      if (air) yield { x: air.position.x, z: air.position.z, kind: 'air' };
    },
    stats: () => ({ strip: strip && { id: strip.id, position: coordinates(strip), yaw: strip.yaw, hits: strip.hits.slice() },
      roadblockCars: [...roadblocks].map(id => traffic.get(id)).filter(Boolean).map(car => ({ id: car.id,
        modelId: trafficModel(car), position: coordinates(car.pose), yaw: car.pose.yaw })), air: air?.info() ?? null }),
    clear() { clearAir(); clearStrip(); clearRoadblock(); sampleAt = -Infinity; nextRoadblock = 0; },
  };
}
