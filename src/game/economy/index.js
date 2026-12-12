import * as THREE from 'three';
import { COLLISION } from '../physics.js';
import { arrestEligible, createHoldup, createMugging, PICKUP_CAP, PRICES } from './model.js';
import { economyLocations, storeParts } from './locations.js';
import { mountShops } from './shops.js';
import { mountOutfitters } from './outfitters.js';
import { buildStorefronts } from './storefronts.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createStaticInstances } from '../../vendor/extensions/static-instances/index.js';
import { createPrompt } from '../../vendor/extensions/onboarding/index.js';
import './style.css';

const money = amount => '$' + amount.toLocaleString('en-US');
const levels = { MINIMAL: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };

export function createMoneyHUD(parent) {
  function element(className) {
    const node = document.createElement('div');
    node.className = className;
    parent.append(node);
    return node;
  }
  const cash = element('wallet-cash');
  const prompt = element('wallet-prompt');
  const busted = element('wallet-busted');
  busted.hidden = true;
  return { parent, prompt, busted, update(balance, delta) {
    cash.textContent = money(balance);
    if (!delta) return;
    if (parent.dataset.reducedMotion === 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    cash.getAnimations().forEach(animation => animation.cancel());
    cash.animate([
      { color: delta > 0 ? '#8df8ae' : '#ff958b', transform: 'scale(1.16)' },
      { color: '#fff', transform: 'scale(1)' },
    ], { duration: 650 });
  }, dispose() { cash.remove(); prompt.remove(); busted.remove(); } };
}

export function createCityEconomy({ scene, camera, physics, city, vehicles, combat, life, host, wallet, hud, message, input, wake, pause, shopKey,
  renderer, player, look, clock }) {
  const locations = economyLocations(city);
  const promptView = createPrompt(hud.prompt); // "J · Use ATM · Quay Credit" drawn with a key cap
  const store = new THREE.Vector3(...locations.store);
  const spray = new THREE.Vector3(...locations.respray);
  const clerk = store.clone().add(new THREE.Vector3(0, 1.44, 0.85));
  // SMOKE-FIX: once a walk-in storefront has replaced the market kiosk, its B10 clerk stands at this very spot and the B10 stick-up
  // (business/stickup.js) owns the robbery. The kiosk's box clerk, arms, bag and holdup stay with the kiosk; before, both ran at
  // the same till (two clerks drawn in one place, two bags, two payouts and two police reports for one robbery).
  const marketSlot = city.replacedKiosks?.has('store')
    ? (city.buildingSites ?? []).flatMap(site => site.businesses ?? []).find(slot => slot.kiosk === 'store') : null;
  const kioskHoldup = !city.replacedKiosks?.has('store');
  const root = new THREE.Group();
  root.name = 'City economy';
  scene.add(root);
  const fixedBoxes = [];
  const transform = new THREE.Object3D();
  function fixedBox(at, size, color, tier = 'MINIMAL') {
    transform.position.copy(at);
    transform.scale.set(...size);
    transform.updateMatrix();
    fixedBoxes.push({ matrix: transform.matrix.clone(), color: new THREE.Color(color), level: levels[tier] });
  }
  function box(at, size, color) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshStandardMaterial({ color }));
    mesh.position.copy(at);
    root.add(mesh);
    return mesh;
  }
  // Every sign face shares one atlas texture and one mesh per 128 m cell instead of a texture and two draws per sign.
  const signs = [];
  function sign(text, at, width, height, background = '#17332f') {
    signs.push({ text, at: at.clone(), width, height, background });
    fixedBox(at, [width, height, 0.07], background);
  }
  function buildSigns() {
    const SLOT = 112, PAD = 8, W = 512, H = 96;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = SLOT * signs.length;
    const ctx = canvas.getContext('2d');
    ctx.font = 'bold 41px sans-serif';
    ctx.textAlign = 'center';
    signs.forEach(({ text, background }, slot) => {
      ctx.fillStyle = background;
      ctx.fillRect(0, slot * SLOT, W, SLOT);
      ctx.fillStyle = '#fff2d6';
      ctx.fillText(text, 256, slot * SLOT + PAD + 63, 490);
    });
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.MeshBasicMaterial({ map: texture });
    const cells = new Map();
    signs.forEach(({ at, width, height }, slot) => {
      const key = Math.floor(at.x / 128) + ',' + Math.floor(at.z / 128);
      if (!cells.has(key)) cells.set(key, []);
      const v0 = 1 - (slot * SLOT + PAD + H) / canvas.height, v1 = 1 - (slot * SLOT + PAD) / canvas.height;
      for (const facing of [-1, 1]) {
        const face = new THREE.PlaneGeometry(width, height);
        const uv = face.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setY(i, v0 + uv.getY(i) * (v1 - v0));
        face.rotateY(facing === 1 ? 0 : Math.PI);
        face.translate(at.x, at.y, at.z + facing * 0.039);
        cells.get(key).push(face);
      }
    });
    for (const faces of cells.values()) {
      const geometry = mergeGeometries(faces);
      for (const face of faces) face.dispose();
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = 'Sign faces';
      mesh.matrixAutoUpdate = false;
      root.add(mesh);
    }
  }
  // B10: a walk-in storefront (business/plaza.js) replaces the market kiosk when the city carries `replacedKiosks`
  if (!city.replacedKiosks?.has('store')) {
    for (const { at, size, color } of storeParts) fixedBox(store.clone().add(new THREE.Vector3(...at)), size, color);
    sign('WREN CORNER MARKET', store.clone().add(new THREE.Vector3(0, 2.61, -1.94)), 4.8, 0.65);
  }
  const stationSign = new THREE.Vector3(...locations.station.position).add(new THREE.Vector3(1, 1.65, 0));
  buildStorefronts({ box: fixedBox, sign, locations, replaced: city.replacedKiosks,
    homeShell: Boolean(city.buildingSites?.some(site => site.id === 'wren-garage')) });
  if (!city.replacedKiosks?.has('station')) {      // R7-6b: the real city's police station is a unit of the service row
    sign('POLICE STATION', stationSign, 2.7, 0.45);
    fixedBox(stationSign.clone().setY(.9), [.09, 1.5, .09], 0x325650);
  }
  if (!city.replacedKiosks?.has('respray')) fixedBox(spray.clone(), [4, 0.025, 5], 0x346052);
  if (kioskHoldup) {
    fixedBox(clerk.clone().add(new THREE.Vector3(0, -0.35, 0)), [0.46, 0.75, 0.31], 0xd98958);
    fixedBox(clerk.clone().add(new THREE.Vector3(0, 0.18, 0)), [0.28, 0.34, 0.28], 0xb47c5e);
    fixedBox(clerk.clone().add(new THREE.Vector3(0, 0.35, 0)), [0.29, 0.12, 0.29], 0x332b28);
  }
  buildSigns();
  const fixedGeometry = new THREE.BoxGeometry();
  const fixedMaterial = new THREE.MeshStandardMaterial();
  const staticProps = createStaticInstances({ THREE, parent: root, geometry: fixedGeometry, material: fixedMaterial,
    instances: fixedBoxes, cellSize: 64, levelCount: Object.keys(levels).length });
  fixedBoxes.length = 0;
  const arms = (kioskHoldup ? [-0.28, 0.28] : []).map(x => box(clerk.clone().add(new THREE.Vector3(x, -0.24, -0.08)),
    [0.14, 0.49, 0.15], 0xb47c5e));
  // B9-2: when a storefront unit has taken the market over, the beacon hangs where that unit's alarm is (robbery.alarm, on
  // its wall), not where the old kiosk's back panel stood (inside the new shop).
  const marketAlarm = marketSlot?.robbery?.alarm;
  const beacon = box(marketAlarm ? new THREE.Vector3(...marketAlarm)
    : store.clone().add(new THREE.Vector3(-1.9, 2.26, -1.93)), [0.2, 0.15, 0.12], 0x722e25);
  beacon.material.emissive.setHex(0xf13b20);
  beacon.material.emissiveIntensity = 0;
  const bag = box(store.clone().add(new THREE.Vector3(0.65, 1.15, 0)), [0.38, 0.23, 0.27], 0x926f45);
  bag.visible = false;
  const pickupGeometry = new THREE.BoxGeometry(0.28, 0.11, 0.21);
  const pickupMaterial = new THREE.MeshStandardMaterial({ color: 0x87ed91, emissive: 0x1d582e });
  const pickups = [];
  const direction = new THREE.Vector3(), offset = new THREE.Vector3(), end = new THREE.Vector3(), aimEnd = new THREE.Vector3();
  const mugging = createMugging(), holdup = createHoldup();
  const pedestrians = combat.pedestrians;
  let time = 0, last, tier = 'HIGH', nextDemand = 0, action = false, arrestAt = null;
  let pickupSerial = 0, tracking, alarmUntil = 0;
  const shops = mountShops({ parent: hud.parent, locations, vehicles, combat, life, host, wallet, pause,
    key: shopKey, marketClosed: () => time < alarmUntil, hour: () => clock?.hour ?? 12 });
  // C16: clothes store and barber (needs the renderer and the player's wardrobe; without them there are no outfitters).
  const outfitters = renderer && player && look ? mountOutfitters({ parent: hud.parent, renderer, scene, player, look, locations,
    vehicles, combat, life, host, wallet, pause, key: shopKey }) : null;
  // T2 street parking fills the kerb in front of the drive-in bays. A parked car there blocks the garage's car delivery
  // (buyCar refuses within 4 m) and the drive-in, so the Wren Flat bay and the respray stay clear. Only when kerb parking
  // is on: registering rebakes the kerb, which would undo ?parking=off.
  const parking = vehicles.parking;
  const keepClear = parking?.registry?.ownedBy?.('kerb')?.length > 0;
  if (keepClear) {
    parking.registerExclusions('economy', [locations.homeBay, locations.respray].map(([x, , z]) => ({ x, z, r: 2.5, fit: true })));
  }
  function removePickup(index) {
    const [pickup] = pickups.splice(index, 1);
    pickup.mesh.removeFromParent();
    host.emit('map:marker', { id: pickup.id });
  }
  function drop(amount, position) {
    if (!amount) return;
    while (pickups.length >= PICKUP_CAP[tier]) removePickup(0);
    const mesh = new THREE.Mesh(pickupGeometry, pickupMaterial);
    mesh.position.fromArray(position);
    mesh.position.y += 0.2;
    root.add(mesh);
    const id = 'wallet-' + ++pickupSerial;
    pickups.push({ id, mesh, amount, expires: time + 35 });
    host.emit('map:marker', { id, position: mesh.position.toArray(), kind: 'cash' });
  }
  function clearMugging() {
    const target = mugging.target;
    if (target) pedestrians.demand(target.id, target.generation, 'cancel', vehicles.target, time);
    mugging.cancel();
  }
  function clearEncounter() {
    clearMugging();
    tracking = undefined;
    holdup.cancel(time);
    bag.visible = false;
    action = false;
  }
  function sees(from, to) {
    return !physics.raycast(from.toArray(), to.toArray(), { mask: COLLISION.city });
  }
  function centered(point, cone) {
    offset.copy(point).sub(camera.position).normalize();
    return direction.dot(offset) >= cone;
  }
  function aimedPedestrian() {
    aimEnd.copy(camera.position).addScaledVector(direction, 20);
    const hit = combat.aimTrace(camera.position, aimEnd);
    return hit?.kind === 'pedestrian' ? hit.id : null;
  }
  const subscriptions = [
    host.on('pedestrian:wallet-drop', ({ id, generation, position }) => {
      drop(pedestrians.claimWallet(id, generation), position);
    }),
    host.on('combat:player-damaged', () => {
      if (mugging.target || bag.visible) clearEncounter();
    }),
    host.on('combat:player-respawned', () => {
      const paid = wallet.spend(PRICES.hospital, true);
      message('Hospital fee ' + money(paid));
    }),
    // the storefront's stick-up still lights the market beacon, sounds its alarm and shuts the counter for a while
    host.on('business:alarm', ({ id, position }) => {
      if (!marketSlot || id !== marketSlot.id) return;
      alarmUntil = time + 9;
      host.emit('economy:store-alarm', { position: position ?? clerk.toArray() });
      wake();
    }),
    host.on('vehicle:ownership-lost', () => message('Your registered car was destroyed.')),
    host.on('city:quick-load', () => {
      clearEncounter();
      alarmUntil = 0;
      while (pickups.length) removePickup(0);
    }),
  ];
  const controls = new AbortController();
  window.addEventListener('keydown', event => {
    if (event.code !== 'KeyU' || event.repeat || !input.locked || event.ctrlKey || event.altKey || event.metaKey) return;
    action = true;
    wake();
  }, { signal: controls.signal });
  hud.update(wallet.cash, 0);
  return {

    setQuality(next) {
      tier = next;
      staticProps.setLevel(levels[next]);
      while (pickups.length > PICKUP_CAP[tier]) removePickup(0);
    },
    get arresting() { return arrestAt !== null; },
    publishLocations() {
      host.emit('map:marker', { id: 'wren-market', position: locations.store, kind: 'store' });
      host.emit('map:marker', { id: 'respray', position: locations.respray, kind: 'respray' });
      shops.publishLocations();
      outfitters?.publishLocations();
    },
    action: code => shops.action(code) || Boolean(outfitters?.action(code)),
    get outfitters() { return outfitters; },
    getBlips() {
      return [
        { id: 'wren-market', kind: 'store', x: store.x, z: store.z },
        { id: 'respray', kind: 'respray', x: spray.x, z: spray.z },
        ...(outfitters?.blips() ?? []),
        ...pickups.map(({ mesh }) => ({ kind: 'cash', x: mesh.position.x, z: mesh.position.z })),
      ];
    },
    tick(now, running) {
      const dt = last === undefined ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      if (arrestAt !== null && now >= arrestAt) {
        arrestAt = null;
        life.clearWanted();
        vehicles.respawn(locations.station);
        hud.busted.hidden = true;
        return true;
      }
      if (!running || combat.dead || arrestAt !== null) {
        if (mugging.target || bag.visible || action || tracking) clearEncounter();
        promptView.set(null);
        return false;
      }
      time += dt;
      beacon.material.emissiveIntensity = time < alarmUntil ? 1 : 0;
      const at = vehicles.target;
      const use = action;
      action = false;
      let changed = false;
      for (let i = pickups.length - 1; i >= 0; i--) {
        const pickup = pickups[i];
        const collect = !vehicles.driving && pickup.mesh.position.distanceTo(at) < 1;
        if (collect) wallet.credit(pickup.amount);
        if (collect || pickup.expires <= time) { removePickup(i); changed = true; }
      }
      if (life.wanted.stars && (life.wanted.stars !== 1 || vehicles.driving || !combat.resistingArrest) && arrestEligible({
        stars: life.wanted.stars, distance: life.arrestDistance(at),
        driving: vehicles.driving, speed: vehicles.current?.speed ?? 0,
      })) {
        const paid = wallet.spend(PRICES.bail, true);
        hud.busted.textContent = 'BUSTED · Bail ' + money(paid);
        hud.busted.hidden = false;
        // Busted in a stopped car: the officer drags the player out first (B1), then the station.
        const officer = vehicles.driving ? life.arrestOfficer?.(at) ?? null : null;
        const extraction = vehicles.driving ? vehicles.extract?.(officer?.position ?? null) ?? 0 : 0;
        if (extraction && officer) life.concealOfficer(officer.id);
        arrestAt = now + 1900 + extraction * 1000;
        input.clear();
        clearEncounter();
        return true;
      }

      let prompt = shops.prompt || (outfitters?.prompt ?? '');
      if (vehicles.driving && Math.abs(vehicles.current.speed) < 1.2 && at.distanceTo(spray) < 3) {
        if (use) message(shops.respray());
      } else if (!vehicles.driving) {
        const armed = combat.aiming;
        if (!armed) tracking = undefined;
        if (armed || use || mugging.target) camera.getWorldDirection(direction);
        const nearStore = at.distanceTo(clerk) < 7;
        const aimClerk = kioskHoldup && nearStore && armed && at.z < store.z && centered(clerk, 0.998) && sees(camera.position, clerk);
        const storeResult = holdup.tick(time, aimClerk, use);
        if (storeResult?.alarm) {
          alarmUntil = time + 9;
          message('Market alarm triggered.');
          life.reportRobbery('storeRobbery', clerk);
          host.emit('economy:store-alarm', { position: clerk.toArray() });
        }
        if (storeResult?.payout) {
          drop(storeResult.payout, store.clone().add(new THREE.Vector3(0.6, 0, -0.85)).toArray());
          changed = true;
        }
        bag.visible = storeResult?.progress !== undefined;
        for (const [i, arm] of arms.entries()) {
          arm.rotation.x = bag.visible ? 0.75 + 0.25 * Math.sin(time * 9 + i * Math.PI) : 0;
        }
        if (bag.visible) {
          bag.scale.y = 0.25 + 0.75 * storeResult.progress;
          prompt = 'U · Hurry the clerk · bag ' + Math.round(storeResult.progress * 100) + '% full';
        }

        const held = mugging.target;
        if (held) {
          const target = pedestrians.walletTarget(held.id);
          if (target) end.fromArray(target.position).y += 1.35;
          const valid = target?.generation === held.generation &&
            Math.hypot(end.x - at.x, end.z - at.z) < (held.armed ? 11 : 2.7) &&
            sees(camera.position, end) &&
            (!held.armed || armed && (centered(end, 0.991) || aimedPedestrian() === held.id));
          const result = mugging.tick(time, valid);
          if (result) {
            pedestrians.demand(held.id, held.generation, result.outcome, at, life.time);
            if (result.outcome === 'pay') drop(pedestrians.claimWallet(held.id, held.generation), target.position);
            if (result.outcome !== 'cancel') message({ pay: 'Wallet dropped', flee: 'Victim fled',
              fight: 'Victim fought back', report: 'Victim called it in' }[result.outcome]);
            host.emit('economy:mugging-resolved', { id: held.id, outcome: result.outcome });
          }
        } else if (!bag.visible && !aimClerk && time >= nextDemand && (armed || use)) {
          let target;
          if (armed) {
            const id = aimedPedestrian();
            if (id) target = pedestrians.walletTarget(id);
          } else {
            target = pedestrians.walletNearby(at).map(actor => pedestrians.walletTarget(actor.id, true)).filter(Boolean)
              .filter(person => {
                end.fromArray(person.position).y += 1.35;
                return centered(end, 0.89) && sees(camera.position, end);
              }).sort((a, b) => Number(b.struck) - Number(a.struck) || at.distanceToSquared(end.fromArray(a.position)) -
                at.distanceToSquared(end.fromArray(b.position)))[0];
          }
          const inReach = target && end.fromArray(target.position).distanceTo(at) < (armed ? 10 : 2.3);
          if (!inReach) tracking = undefined;
          else if (armed && (tracking?.id !== target.id || tracking?.generation !== target.generation)) {
            tracking = { ...target, since: time };
          }
          if (inReach && (!armed || time - tracking.since >= 0.3)) {
            tracking = undefined;
            target.armed = armed;
            mugging.demand(target, armed ? combat.selectedWeapon : null, time);
            pedestrians.demand(target.id, target.generation, 'hold', at, life.time);
            life.reportRobbery('mugging', end, target);
            nextDemand = time + 8;
          }
        }
        if (mugging.target) prompt = 'Hands up';
      } else if (mugging.target || bag.visible || tracking) clearEncounter();
      promptView.set(prompt);
      return changed || bag.visible || Boolean(mugging.target);
    },
    dispose() {
      controls.abort();
      if (keepClear) parking.unregisterExclusions('economy');
      shops.dispose();
      outfitters?.dispose();
      staticProps.dispose();
      fixedGeometry.dispose();
      fixedMaterial.dispose();
      subscriptions.forEach(unsubscribe => unsubscribe());
      const geometries = new Set([pickupGeometry]), materials = new Set([pickupMaterial]);
      root.traverse(node => {
        if (!node.isMesh) return;
        geometries.add(node.geometry);
        materials.add(node.material);
      });
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) {
        material.map?.dispose();
        material.dispose();
      }
      root.removeFromParent();
      hud.dispose();
    },
  };
}
