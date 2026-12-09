import * as THREE from 'three';
import { missions } from './data.js';
import { createMissionRunner } from './runner.js';
import { createSaveSlots, emptyProfile } from './saves.js';
import { createPrompt } from '../../vendor/extensions/onboarding/index.js';
import './style.css';

const point = ([x, y, z]) => ({ x, y, z });
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const dollars = amount => '$' + amount.toLocaleString();

export function mountMissions({ parent, city, scene, vehicles, combat, life, economy, wallet, navigation, host, pause, openMap, subtitles, clock,
  sideJobActive = () => false, appearance = null }) {
  const block = Math.floor(city.grid.blocks / 2);
  const road = ([x, z]) => ({ x: city.coordinates[block + x], y: 0, z: city.coordinates[block + z] });
  const sidewalk = offset => {
    const { x, z } = road(offset);
    return { x: x + 7.3, y: 0.16, z: z + 20 };
  };
  const safehouse = sidewalk([-1, -1]);
  const bed = { ...safehouse, z: safehouse.z - 5 };
  const slots = createSaveSlots(localStorage, city.seed);
  let profile = emptyProfile();
  let vehicle, actor, rival, last, route, nextRoute = 0, wasWanted = false, report = '', reportTime = 0;
  let mode = 'phone';

  const dialog = document.createElement('dialog');
  dialog.className = 'mission-phone';
  const hud = document.createElement('aside');
  hud.className = 'mission-hud';
  hud.hidden = true;
  parent.append(hud, dialog);
  const hudPrompt = createPrompt(hud);

  const geometry = new THREE.TorusGeometry(1, .075, 8, 32);
  const marker = (where, color, size, parent = scene) => {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .8 }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(where.x, where.y + .22, where.z);
    mesh.scale.setScalar(size);
    parent.add(mesh);
    return mesh;
  };
  const coronaGeometry = new THREE.CylinderGeometry(.96, 1.05, 1.7, 24, 1, true);
  const coronaMaterial = new THREE.MeshBasicMaterial({
    color: 0xf0c879, transparent: true, opacity: .14, depthWrite: false, side: THREE.DoubleSide,
    // One flat colour: back and front layers blend the same in either order, so skip three's two-pass draw (it re-picks the
    // shader program on every draw).
    forceSinglePass: true,
  });
  const starts = missions.map(mission => {
    const location = sidewalk(mission.start);
    const group = new THREE.Group();
    group.position.set(location.x, location.y, location.z);
    marker({ x: 0, y: 0, z: 0 }, 0xf0c879, 1.15, group);
    const corona = new THREE.Mesh(coronaGeometry, coronaMaterial);
    corona.position.y = .88;
    group.add(corona);
    scene.add(group);
    return group;
  });
  const destination = marker(safehouse, 0x55dfcd, 2.8);
  destination.visible = false;
  const homeMarkers = [marker(safehouse, 0x9fe5fa, .9), marker(bed, 0xa59af2, .8)];
  const facade = new THREE.CanvasTexture(Object.assign(document.createElement('canvas'), { width: 512, height: 128 }));
  facade.colorSpace = THREE.SRGBColorSpace;
  const ink = facade.image.getContext('2d');
  ink.fillStyle = '#172831';
  ink.fillRect(0, 0, 512, 128);
  ink.fillStyle = '#bdebf4';
  ink.font = 'bold 47px sans-serif';
  ink.textAlign = 'center';
  ink.fillText('WREN FLAT', 256, 57);
  ink.font = '26px sans-serif';
  ink.fillText('SAVE  /  REST', 256, 98);
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(3.1, .78), new THREE.MeshBasicMaterial({ map: facade, side: THREE.DoubleSide }));
  sign.rotation.y = -Math.PI / 2;
  sign.position.set(safehouse.x + .9, 2.3, safehouse.z);
  // B9: the Wren Flat shell carries its own plaque, and this free-standing panel would cut through its carport.
  if (!city.buildingSites?.some(site => site.id === 'wren-garage')) scene.add(sign);
  const cot = new THREE.Group();
  cot.position.set(bed.x + .7, bed.y, bed.z);
  for (const [size, height, color] of [
    [[.62, .18, 1.65], .22, 0x57534c],
    [[.62, .12, 1.65], .37, 0x9c95b5],
    [[.52, .11, .38], .48, 0xe8dfce],
  ]) {
    const part = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshStandardMaterial({ color }));
    part.position.set(0, height, height === .48 ? -.56 : 0);
    cot.add(part);
  }
  scene.add(cot);

  const emitMarker = (id, position, kind) => host.emit('map:marker', { id: 'mission-' + id, position, kind });
  emitMarker('home', safehouse, 'safehouse');
  function startsVisible() {
    missions.forEach((mission, index) => {
      starts[index].visible = !runner.mission && (mission.repeat || !Object.hasOwn(profile.completed, mission.id));
      emitMarker(mission.id, starts[index].visible ? sidewalk(mission.start) : null, 'mission-start');
    });
  }
  function cleanObjective() {
    if (actor) combat.pedestrians.crime.release(actor);
    actor = undefined;
    if (rival) life.removeMissionRival(rival);
    rival = undefined;
    emitMarker('actor', null);
    emitMarker('rival', null);
    emitMarker('target', null);
    emitMarker('objective', null);
    destination.visible = false;
    if (navigation.waypoint === route) navigation.set(null);
    route = undefined;
    nextRoute = 0;
  }
  function alarm() {
    life.wanted.crime('storeRobbery', vehicles.target, [{ id: 'mission-alarm', official: true, delay: .5 }], life.time);
  }
  function place(objective) {
    if (!objective.at) return null;
    if (['deliver', 'loseWanted', 'escape', 'survive'].includes(objective.type) || objective.inVehicle) return road(objective.at);
    const location = sidewalk(objective.at);
    return objective.type === 'follow' ? { ...location, z: location.z - 13 } : location;
  }
  function enter(objective, index, retry) {
    cleanObjective();
    if (index === 0) wasWanted = life.wanted.stars > 0;
    if (objective.heat || retry && objective.heatOnRetry) {
      wasWanted = false;
      alarm();
    }
    if (objective.rival) rival = life.spawnMissionRival(vehicles.target);
    if (objective.actor) {
      const location = sidewalk(objective.at);
      actor = combat.pedestrians.crime.script([location.x, location.y, location.z], life.time, {
        role: objective.actor, goal: objective.type === 'follow' ? place(objective) : null, speed: 1.35,
      });
      if (actor && objective.type === 'eliminate') combat.pedestrians.crime.hold(actor, true);
    }
  }
  function save(slot) {
    if (runner.mission || combat.dead || economy.arresting) throw new Error('Save when free to roam.');
    profile.hours = clock?.hour ?? profile.hours;
    slots.write(slot, vehicles.captureCheckpoint(), profile, appearance?.capture() ?? null);
    slots.active = slot;
  }
  function removeVehicle() {
    if (vehicle) vehicles.releaseMissionVehicle(vehicle);
    vehicle = undefined;
  }
  function load(slot) {
    if (runner.mission || combat.dead || economy.arresting) throw new Error('Load when free to roam.');
    const saved = slots.read(slot);
    if (!saved) throw new Error('This slot is empty.');
    vehicles.restoreCheckpoint(saved.world);
    // C16: the slot's look and owned clothes (none saved: the preset look). Loads garments in the background.
    appearance?.restore(saved.appearance ?? null).catch(error => console.warn('appearance restore failed:', error));
    life.clearWanted();
    profile = saved.profile;
    if (saved.savedAt !== null) clock?.setHour(profile.hours);
    slots.active = slot;
    startsVisible();
  }
  function finish(mission) {
    cleanObjective();
    removeVehicle();
    const count = profile.completed[mission.id] ?? 0;
    profile.completed[mission.id] = count + 1;
    const payout = mission.payout + (mission.repeat ? Math.min(count, 20) * 35 : 0);
    wallet.credit(payout);
    showReport(`Mission passed · ${mission.name} · ${dollars(payout)}`);
    startsVisible();
    try { save(slots.active); }
    catch (error) { showReport(`${report} · Autosave failed: ${error.message}`); }
  }
  const runner = createMissionRunner({
    world() {
      const objective = runner.objective;
      const car = vehicles.combatCar(vehicle);
      const person = actor && combat.pedestrians.crime.state(actor);
      return {
        position: vehicles.target, point: place(objective), target: objective.target === 'actor' ? person :
          objective.target === 'rival' ? { position: life.missionRival(rival) } :
          car && { ...car, position: point(car.position) },
        driving: vehicles.driver ? vehicles.current : null,
        stars: life.wanted.stars, wantedSeen: wasWanted,
        enemies: [person],
      };
    },
    capture: () => vehicles.captureCheckpoint(),
    restore(snapshot) { vehicles.restoreCheckpoint(snapshot, vehicle); life.clearWanted(); },
    enter, finish,
  });
  function start(mission) {
    if (runner.mission || combat.dead || economy.arresting) return false;
    if (sideJobActive()) throw new Error('Finish or leave your current side activity first.');
    if (!mission.repeat && Object.hasOwn(profile.completed, mission.id)) return false;
    if (mission.model) {
      const where = sidewalk(mission.vehicle);
      vehicle = vehicles.spawnMissionVehicle([where.x - 2.5, 0, where.z], {
        modelId: mission.model, locked: mission.locked,
      });
    }
    reportTime = 0;
    try { runner.start(mission); }
    catch (error) { cleanObjective(); removeVehicle(); throw error; }
    startsVisible();
    return true;
  }

  function showReport(text) { report = text; reportTime = 8; }
  function show(next) {
    mode = next;
    renderDialog();
    dialog.showModal();
    pause(true);
  }
  function close(resume = true) {
    dialog.close();
    pause(false, resume);
  }
  function renderDialog(message = '') {
    dialog.replaceChildren();
    const heading = document.createElement('h2');
    heading.textContent = mode === 'phone' ? 'Contacts' : 'Wren Flat';
    dialog.append(heading);
    const button = (text, action, disabled = false) => {
      const element = document.createElement('button');
      element.textContent = text;
      element.disabled = disabled;
      element.addEventListener('click', () => {
        try { action(); }
        catch (error) { renderDialog(error.message); }
      });
      dialog.append(element);
    };
    if (runner.mission) {
      if (runner.state().status === 'failed') button('Retry checkpoint', () => { runner.retry(); close(); });
      button('Abandon mission', () => { runner.cancel(); cleanObjective(); removeVehicle(); startsVisible(); close(); });
    } else if (mode === 'phone') {
      for (const mission of missions) {
        const done = !mission.repeat && Object.hasOwn(profile.completed, mission.id);
        button(`${mission.contact} · ${mission.name}${done ? ' ✓' : ''}`, () => { if (start(mission)) close(); }, done);
      }
      button(`Quick-save to slot ${slots.active}`, () => { save(slots.active); close(); showReport('Game saved'); });
    }
    if (mode === 'safehouse' && !runner.mission) {
      for (const slot of [1, 2, 3]) {
        let saved, description = 'Empty';
        try {
          saved = slots.read(slot);
          if (saved) {
            const count = missions.filter(mission => !mission.repeat && saved.profile.completed[mission.id]).length;
            const time = saved.savedAt ? new Date(saved.savedAt).toLocaleString() : 'Legacy quick-save';
            description = `${time} · ${dollars(saved.world.state.economy?.cash ?? 350)} · ${count}/3 missions · ${Math.floor(saved.profile.playTime / 60)} min played`;
          }
        } catch { description = 'Unreadable'; }
        const label = document.createElement('p');
        label.textContent = `Slot ${slot} · ${description}`;
        dialog.append(label);
        button(`Save in slot ${slot}`, () => { save(slot); renderDialog('Game saved.'); });
        button(`Load slot ${slot}`, () => { load(slot); close(); showReport('Game loaded'); }, !saved);
      }
    }
    button('Map', () => { close(false); openMap(); });
    button('Resume', () => close());
    if (message) {
      const status = document.createElement('p');
      status.setAttribute('role', 'status');
      status.textContent = message;
      dialog.append(status);
    }
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  startsVisible();

  return {
    get active() { return Boolean(runner.mission); },
    inspect: () => ({ mission: runner.mission?.id, objective: runner.objective?.type,
      state: runner.state().status, vehicle, actor, rival }),
    action(code) {
      if (runner.mission && ['KeyK', 'KeyL'].includes(code)) {
        showReport('Finish or abandon the mission before using quick-save or quick-load.');
        return true;
      }
      if (code === 'KeyO') { show('phone'); return true; }
      if (code !== 'KeyJ' || sideJobActive()) return false;
      if (runner.state().status === 'failed') { runner.retry(); return true; }
      if (runner.mission || vehicles.driving) return false;
      if (distance(vehicles.target, bed) < 2) {
        profile.hours = ((clock?.hour ?? profile.hours) + 6) % 24;
        clock?.setHour(profile.hours);
        showReport('Rested for six hours');
        return true;
      }
      if (distance(vehicles.target, safehouse) < 2.5) { show('safehouse'); return true; }
      const index = starts.findIndex(mesh => mesh.visible && distance(vehicles.target, mesh.position) < 2.5);
      return index >= 0 && start(missions[index]);
    },
    tick(now, playing) {
      const dt = last === undefined ? 0 : Math.min(3, Math.max(0, (now - last) / 1000));
      last = now;
      if (playing) { profile.playTime += dt; reportTime -= dt; }
      const objective = runner.objective;
      let text = reportTime > 0 ? report : '';
      if (objective) {
        const target = vehicle && vehicles.combatCar(vehicle);
        const person = actor && combat.pedestrians.crime.state(actor);
        wasWanted ||= life.wanted.stars > 0;
        const reason = combat.dead ? 'You were hospitalized.' : economy.arresting ? 'You were arrested.' :
          vehicle && (!target || target.destroyed) ? 'The mission vehicle was lost.' :
          objective.minHealth && target.health < objective.minHealth ? 'The coupe took too much damage.' :
          objective.actor && (!person || objective.type === 'follow' && !person.alive) ? 'The mission contact is unavailable.' : null;
        if (playing || reason) runner.step(dt, reason);
        const current = runner.objective;
        const state = runner.state();
        if (current && state.status === 'failed') {
          text = `Mission failed · ${state.reason === 'timeout' ? 'Time ran out.' : state.reason} · J to retry`;
        } else if (current) {
          const person = actor && combat.pedestrians.crime.state(actor);
          const car = vehicle && vehicles.combatCar(vehicle);
          const carPoint = car && point(car.position);
          const goal = current.type === 'enter' ? carPoint : place(current);
          destination.visible = Boolean(goal);
          if (goal) destination.position.set(goal.x, goal.y + .2, goal.z);
          if (now >= nextRoute) {
            nextRoute = now + 650;
            emitMarker('actor', person?.position, current.type === 'eliminate' ? 'mission-enemy' : 'mission-target');
            emitMarker('target', carPoint, 'mission-target');
            emitMarker('rival', rival && life.missionRival(rival), 'mission-enemy');
            emitMarker('objective', goal, 'mission-objective');
            if (goal && (!route || distance(route, goal) > 5)) {
              route = { ...goal };
              navigation.set(route);
            }
          }
          const remaining = current.limit ? ` · ${Math.ceil(current.limit - state.elapsed)}s` :
            current.seconds ? ` · ${Math.max(0, Math.ceil(current.seconds - state.elapsed))}s` : '';
          text = current.text + remaining;
          if (reportTime > 0) text += "\n" + report;
          if (subtitles() && state.elapsed < 7 && current.dialogue) text += '\n' + current.dialogue;
        } else text = report;
      } else if (!text && !vehicles.driving) {
        if (distance(vehicles.target, bed) < 2) text = 'J · Rest for six hours';
        else if (distance(vehicles.target, safehouse) < 2.5) text = 'J · Save or load · Wren Flat';
        else {
          const index = starts.findIndex(mesh => mesh.visible && distance(vehicles.target, mesh.position) < 2.5);
          if (index >= 0) text = 'J · Start mission · ' + missions[index].name;
        }
      }
      hud.dataset.result = text.startsWith('Mission passed') ? 'passed' : text.startsWith('Mission failed') ? 'failed' : '';
      hudPrompt.set(text || null); // "J · Start mission · …" gets a key cap
      hud.hidden = !text;
    },
    dispose() {
      cleanObjective();
      runner.dispose();
      for (const start of starts) {
        start.children[0].material.dispose();
        scene.remove(start);
      }
      coronaGeometry.dispose();
      coronaMaterial.dispose();
      for (const mesh of [...homeMarkers, destination, sign]) {
        scene.remove(mesh);
        mesh.material.dispose();
      }
      scene.remove(cot);
      for (const part of cot.children) {
        part.geometry.dispose();
        part.material.dispose();
      }
      sign.geometry.dispose();
      facade.dispose();
      geometry.dispose();
      dialog.remove();
      hud.remove();
    },
  };
}
