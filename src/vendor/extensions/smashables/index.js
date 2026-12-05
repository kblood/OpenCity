// smashables: breakable street furniture for a game that drives cars and walks people through a city.
//
// The extension owns the rules and the physics, not the pictures:
//   * Props are plain records ({ id, kind, x, y, z, yaw, tile }) that sit still, with no physics body at all, and their
//     picture is whatever batch the game draws them in. Nothing here costs anything while nobody is near.
//   * Only props within `arm` metres of a mover (a car, a person) own a static body, so the mover is stopped by a
//     bollard or a slow bump into a bench. Bodies appear and vanish with the movers; they are never created per frame.
//   * A mover that is fast enough to break a prop is detected one step AHEAD of the contact (a swept footprint test), so the
//     prop is already loose when the car arrives and the car loses speed by the prop's weight, not by a solid wall.
//   * A broken prop becomes a dynamic body (a bin or bench tumbles, a lamp post snaps at the base and falls, a hydrant
//     pops off and leaves a stub). Dynamic bodies go to sleep when they settle and stay asleep until something hits them.
//     The total is capped per tier; the oldest are removed first. Tiles that unload reset their props.
//   * Props are never saved: a reset (tile unload, checkpoint load, resetAll) puts every prop back.
//
// The extension never imports a physics engine or a renderer. It talks to the adapter in host/physics.js and reports
// through `emit(name, detail)`:
//   prop:smash   { id, kind, mode: 'tumble'|'snap'|'pop'|'gone', point, speed, owner, moverId, massKg, surface, major, body, jetSeconds? }
//   prop:reset   { id, kind }                 the prop is whole again (the game restores its picture)
//   prop:gone    { id, kind }                 a loose prop was removed to stay under the tier's cap
//   prop:clatter { id, kind, surface, speed, point }   a loose prop hit something hard (rate limited)
//
// Movers: { id, kind: 'vehicle'|'person', owner: 'player'|'npc', position: [x, y, z], velocity: [x, y, z], yaw, half: [halfWidth,
//   halfLength], height, massKg, apply?(impulse, point), crumple?({ point, normal, deltaV, damage, kind }) }; normal points out of the mover towards the prop.
//   yaw is the heading about +Y: the forward axis is (sin yaw, cos yaw).

const TIERS = Object.freeze({
  MINIMAL: Object.freeze({ rank: 0, dynamic: 0, arm: 10 }),
  LOW: Object.freeze({ rank: 1, dynamic: 12, arm: 12 }),
  MEDIUM: Object.freeze({ rank: 2, dynamic: 24, arm: 14 }),
  HIGH: Object.freeze({ rank: 3, dynamic: 36, arm: 16 }),
});

// knock: the approach speed (m/s) at which a mover of that kind breaks the prop loose. Slower contact is an ordinary solid hit.
// loss: the share of the mover's speed that breaking the prop costs it (a heavier prop costs more). dent: the crumple delta-v
// per m/s of approach speed (the game's crumple path starts at about 1.2 m/s, so a bin never dents a car and a lamp does from
// about 36 km/h). damage: body damage per m/s. cap: the dynamic shape a hydrant leaves flying.
export const STREET_KINDS = Object.freeze({
  lamp: Object.freeze({
    behaviour: 'snap', shape: Object.freeze({ type: 'box', size: Object.freeze([0.2, 5.5, 0.2]) }), massKg: 150, surface: 'metal',
    minTier: 'MINIMAL', knock: Object.freeze({ vehicle: 5, person: Infinity }), loss: 0.14, dent: 0.12, damage: 0.0035, major: true,
    snapRate: 1.4,
  }),
  hydrant: Object.freeze({
    behaviour: 'pop', shape: Object.freeze({ type: 'cylinder', radius: 0.2, height: 0.75 }), massKg: 95, surface: 'metal',
    minTier: 'LOW', knock: Object.freeze({ vehicle: 4.5, person: Infinity }), loss: 0.1, dent: 0.1, damage: 0.0025, major: true,
    cap: Object.freeze({ shape: Object.freeze({ type: 'cylinder', radius: 0.17, height: 0.45 }), massKg: 38, lift: 0.3 }),
    jetSeconds: Object.freeze([20, 30]),
  }),
  bin: Object.freeze({
    behaviour: 'tumble', shape: Object.freeze({ type: 'cylinder', radius: 0.29, height: 0.9 }), massKg: 16, surface: 'metal',
    minTier: 'LOW', knock: Object.freeze({ vehicle: 0.8, person: 1.1 }), loss: 0.03, dent: 0.035, damage: 0, major: false,
  }),
  bench: Object.freeze({
    behaviour: 'tumble', shape: Object.freeze({ type: 'box', size: Object.freeze([1.8, 0.85, 0.6]) }), massKg: 60, surface: 'wood',
    minTier: 'MEDIUM', knock: Object.freeze({ vehicle: 1.5, person: 4.6 }), loss: 0.06, dent: 0.06, damage: 0, major: true,
  }),
  fence: Object.freeze({
    behaviour: 'tumble', shape: Object.freeze({ type: 'box', size: Object.freeze([2.4, 0.9, 0.12]) }), massKg: 35, surface: 'wood',
    minTier: 'MEDIUM', knock: Object.freeze({ vehicle: 2, person: Infinity }), loss: 0.05, dent: 0.045, damage: 0, major: false,
  }),
  // Heavy: never breaks. The game puts its collider into the static city (it has no body here) and the car crashes into it.
  bollard: Object.freeze({
    behaviour: 'solid', shape: Object.freeze({ type: 'box', size: Object.freeze([0.32, 0.9, 0.32]) }), massKg: Infinity, surface: 'metal',
    minTier: 'MINIMAL', knock: Object.freeze({ vehicle: Infinity, person: Infinity }), loss: 0, dent: 0, damage: 0, major: false,
  }),
});

const LOOK = 0.04;          // s of travel added to the swept footprint on top of the frame time
const PAD = 0.12;           // m
const MAX_AGE = 14;         // s a loose prop may stay awake before it is put to sleep where it lies
const SETTLE_SPEED = 0.16;  // m/s
const SETTLE_SPIN = 0.5;    // rad/s
const SETTLE_TIME = 0.7;    // s
const CLATTER_GAP = 0.35;   // s

const hypot = Math.hypot;
function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}
const yawQuaternion = yaw => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function createSmashables({
  physics, kinds = STREET_KINDS, emit = () => {}, tier = 'MEDIUM', cell = 8,
  // solid: group of the static bodies armed near movers; hits: the movers' groups they collide with. debris: the group of
  // loose props (kept apart from the city so wheel and exit rays do not read them as ground); debrisMask: what they hit.
  groups = { solid: 1, hits: -1, debris: 16, debrisMask: -1 },
} = {}) {
  const props = new Map();
  const grid = new Map();
  const byTile = new Map();
  const armed = new Set();
  const loose = [];      // dynamic and settled props, oldest first
  const movers = new Map();
  const pending = [];    // contact-triggered smashes, applied in update()
  let config = TIERS[tier] ?? TIERS.MEDIUM;
  let tierName = TIERS[tier] ? tier : 'MEDIUM';
  let time = 0, armTimer = 0, settleTimer = 0, awake = 0, smashed = 0, disposed = false;

  const key = (cx, cz) => `${cx},${cz}`;
  const enabled = prop => prop.def.behaviour !== 'solid' && TIERS[prop.def.minTier].rank <= config.rank;

  function add(list) {
    for (const item of list) {
      const def = kinds[item.kind];
      if (!def) throw new RangeError(`Unknown prop kind: ${item.kind}`);
      if (props.has(item.id)) throw new Error(`Duplicate prop id: ${item.id}`);
      const prop = { ...item, y: item.y ?? 0, yaw: item.yaw ?? 0, def, state: 'intact', body: null, armBody: null, seen: 0, born: 0,
        quiet: 0, clatterAt: -Infinity, jetUntil: 0 };
      props.set(prop.id, prop);
      const k = key(Math.floor(prop.x / cell), Math.floor(prop.z / cell));
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(prop);
      if (prop.tile !== undefined) {
        if (!byTile.has(prop.tile)) byTile.set(prop.tile, []);
        byTile.get(prop.tile).push(prop);
      }
    }
  }

  function near(x, z, radius, visit) {
    const x0 = Math.floor((x - radius) / cell), x1 = Math.floor((x + radius) / cell);
    const z0 = Math.floor((z - radius) / cell), z1 = Math.floor((z + radius) / cell);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const list = grid.get(key(cx, cz));
      if (list) for (const prop of list) visit(prop);
    }
  }

  function arm(prop) {
    if (prop.armBody || prop.state !== 'intact') return;
    const { shape } = prop.def;
    const height = shape.type === 'box' ? shape.size[1] : shape.height;
    prop.armBody = physics.addBody(shape, 0, { position: [prop.x, prop.y + height / 2, prop.z], quaternion: yawQuaternion(prop.yaw) },
      { userData: { surface: prop.def.surface, smashable: prop.id }, group: groups.solid, mask: groups.hits, contacts: true });
    armed.add(prop);
  }

  function disarm(prop) {
    if (!prop.armBody) return;
    physics.remove(prop.armBody);
    prop.armBody = null;
    armed.delete(prop);
  }

  function armWindow(list) {
    const wanted = new Set();
    for (const mover of list) {
      near(mover.position[0], mover.position[2], config.arm, prop => {
        if (prop.state === 'intact' && enabled(prop)) wanted.add(prop);
      });
    }
    for (const prop of wanted) {
      prop.seen = time;
      arm(prop);
    }
    for (const prop of armed) if (!wanted.has(prop) && time - prop.seen > 1.2) disarm(prop);
  }

  function looseBody(prop, shape, massKg, position, velocity, spin) {
    return physics.addBody(shape, massKg, { position, quaternion: yawQuaternion(prop.yaw) }, {
      userData: { surface: prop.def.surface, smashable: prop.id, debris: true }, group: groups.debris, mask: groups.debrisMask,
      velocity, spin, contacts: true, linearDamping: 0.4, angularDamping: 0.9, friction: 0.8,
    });
  }

  function release(prop, mover, speed, point) {
    const { def } = prop;
    disarm(prop);
    const [vx, , vz] = mover.velocity;
    const flat = hypot(vx, vz);
    let dx, dz;
    if (flat > 0.3) { dx = vx / flat; dz = vz / flat; } else {
      dx = prop.x - mover.position[0]; dz = prop.z - mover.position[2];
      const length = hypot(dx, dz) || 1; dx /= length; dz /= length;
    }
    const side = hash(prop.id) - 0.5;
    const result = { id: prop.id, kind: prop.kind, owner: mover.owner ?? 'npc', moverId: mover.id, speed, massKg: def.massKg,
      surface: def.surface, major: Boolean(def.major), point, mode: def.behaviour === 'tumble' ? 'tumble' : def.behaviour };
    prop.state = 'dynamic';
    prop.born = time;
    prop.quiet = 0;
    let shape = def.shape, massKg = def.massKg, lift = 0;
    if (def.behaviour === 'pop') { shape = def.cap.shape; massKg = def.cap.massKg; lift = def.cap.lift; }
    if (config.dynamic <= 0) {
      prop.state = def.behaviour === 'pop' ? 'popped' : 'gone';
      result.mode = def.behaviour === 'pop' ? 'pop' : 'gone';
    } else {
      const height = shape.type === 'box' ? shape.size[1] : shape.height;
      let velocity, spin;
      if (def.behaviour === 'snap') {
        // A hinge about the base: the centre moves with omega x r, so the pole falls away from the car.
        const rate = clamp(def.snapRate + speed * 0.06, 1, 3.4);
        spin = [dz * rate, side * 0.2, -dx * rate];
        velocity = cross(spin, [0, height / 2, 0]);
        velocity[1] = 0;
      } else if (def.behaviour === 'pop') {
        const carry = Math.min(speed * 0.35, 6);
        velocity = [dx * carry + side * 1.4, 4.4 + speed * 0.18, dz * carry - side * 1.1];
        spin = [side * 5, side * 3, -side * 4];
      } else {
        const carry = Math.min(speed * 0.85, 13);
        velocity = [dx * carry - dz * side * 1.5, 1.1 + Math.min(speed * 0.1, 3.5), dz * carry + dx * side * 1.5];
        const rate = clamp(speed * 0.9, 2, 11);
        spin = [dz * rate + side * 2, side * 5, -dx * rate - side * 2];
      }
      prop.body = looseBody(prop, shape, massKg, [prop.x, prop.y + height / 2 + lift + 0.02, prop.z], velocity, spin);
      loose.push(prop);
      awake++;
      result.body = prop.body;
      while (loose.length > config.dynamic) removeLoose(loose[0]);
    }
    if (def.behaviour === 'pop') {
      const [lo, hi] = def.jetSeconds;
      result.jetSeconds = lo + (hi - lo) * hash(prop.id + ':jet');
      prop.jetUntil = time + result.jetSeconds;
    }
    smashed++;
    // The mover pays for the prop's weight: a share of its speed, and a reduced dent and damage on the crumple path.
    if (mover.kind === 'vehicle' && def.loss > 0 && flat > 0.5) {
      const dv = Math.min(3, flat * def.loss);
      mover.apply?.([-dx * mover.massKg * dv, 0, -dz * mover.massKg * dv], point);
      const deltaV = speed * def.dent;
      if (deltaV > 0.4 || def.damage > 0) {
        mover.crumple?.({ point, normal: [dx, 0, dz], deltaV, damage: Math.min(0.12, speed * def.damage), kind: prop.kind });
      }
    }
    emit('prop:smash', result);
    return result;
  }

  function removeLoose(prop) {
    const index = loose.indexOf(prop);
    if (index >= 0) loose.splice(index, 1);
    if (prop.state === 'dynamic') awake = Math.max(0, awake - 1);
    if (prop.body) {
      physics.remove(prop.body);
      prop.body = null;
    }
    prop.state = prop.def.behaviour === 'pop' ? 'popped' : 'gone';
    emit('prop:gone', { id: prop.id, kind: prop.kind });
  }

  function restore(prop) {
    disarm(prop);
    if (prop.state === 'dynamic') awake = Math.max(0, awake - 1);
    if (loose.includes(prop)) loose.splice(loose.indexOf(prop), 1);
    if (prop.body) {
      physics.remove(prop.body);
      prop.body = null;
    }
    if (prop.state === 'intact') return;
    prop.state = 'intact';
    prop.jetUntil = 0;
    emit('prop:reset', { id: prop.id, kind: prop.kind });
  }

  // Does the mover's footprint, swept ahead by its own travel, reach the prop? Returns the approach speed or 0.
  function reach(mover, prop, look) {
    const px = prop.x - mover.position[0], pz = prop.z - mover.position[2];
    if (Math.abs(prop.y - mover.position[1]) > 4 + mover.height) return 0;
    const s = Math.sin(mover.yaw), c = Math.cos(mover.yaw);
    const lx = px * c - pz * s, lz = px * s + pz * c;
    const vx = mover.velocity[0], vz = mover.velocity[2];
    const vlx = vx * c - vz * s, vlz = vx * s + vz * c;
    const { shape } = prop.def;
    const radius = shape.type === 'box' ? Math.max(shape.size[0], shape.size[2]) / 2 : shape.radius;
    if (Math.abs(lx) > mover.half[0] + radius + PAD + Math.abs(vlx) * look) return 0;
    if (Math.abs(lz) > mover.half[1] + radius + PAD + Math.abs(vlz) * look) return 0;
    const distance = hypot(px, pz) || 1;
    const along = (vx * px + vz * pz) / distance;
    // A graze still hits: whatever the angle, an overlapping footprint carries at least half the mover's speed into the prop.
    return Math.max(along, 0.5 * hypot(vx, vz));
  }

  function trigger(list, dt) {
    const look = dt + LOOK;
    for (const mover of list) {
      const speed = hypot(mover.velocity[0], mover.velocity[2]);
      if (speed < 0.6) continue;
      const span = Math.max(mover.half[0], mover.half[1]) + speed * look + 2.5;
      near(mover.position[0], mover.position[2], span, prop => {
        if (prop.state !== 'intact' || !enabled(prop)) return;
        const approach = reach(mover, prop, look);
        if (approach >= prop.def.knock[mover.kind]) {
          release(prop, mover, approach, [prop.x, prop.y + 0.5, prop.z]);
        }
      });
    }
  }

  const canSleep = typeof physics.isSleeping === 'function';
  function settle(dt) {
    for (const prop of loose) {
      const body = prop.body;
      if (!body) continue;
      const asleep = canSleep && physics.isSleeping(body) === true;
      if (prop.state === 'settled') {
        // A settled prop that something has since woken is moving again.
        if (canSleep && !asleep) { prop.state = 'dynamic'; prop.quiet = 0; prop.born = time; awake++; }
        continue;
      }
      if (asleep) { prop.state = 'settled'; awake = Math.max(0, awake - 1); continue; }
      const v = physics.velocity(body);
      const moving = hypot(...v.linear) > SETTLE_SPEED || hypot(...v.angular) > SETTLE_SPIN;
      prop.quiet = moving ? 0 : prop.quiet + dt;
      if ((prop.quiet >= SETTLE_TIME || time - prop.born > MAX_AGE) && prop.state === 'dynamic') {
        if (physics.sleep) physics.sleep(body);
        prop.state = 'settled';
        awake = Math.max(0, awake - 1);
      }
    }
  }

  const unsubscribe = physics.onContact?.(contact => {
    if (disposed) return;
    const prop = props.get(contact.a?.userData?.smashable);
    if (!prop) return;
    if (prop.state === 'intact') {
      // The car got there before the swept test did (a frame hitch): break it now, with the contact's own speed.
      const other = contact.b?.userData;
      const kind = other?.vehicleId !== undefined ? 'vehicle' : other?.player ? 'person' : null;
      if (kind && contact.speed >= prop.def.knock[kind]) pending.push({ prop, kind, id: other.vehicleId ?? 'player', speed: contact.speed, point: contact.point });
      return;
    }
    if (prop.state === 'dynamic' || prop.state === 'settled') {
      if (contact.speed > 1.8 && time - prop.clatterAt > CLATTER_GAP) {
        prop.clatterAt = time;
        emit('prop:clatter', { id: prop.id, kind: prop.kind, surface: prop.def.surface, speed: contact.speed, point: contact.point });
      }
    }
  });

  return {
    add,
    get(id) { return props.get(id); },
    get size() { return props.size; },
    get tier() { return tierName; },
    get active() { return awake > 0 || pending.length > 0; },
    setTier(next) {
      const name = String(next).toUpperCase();
      if (!TIERS[name] || name === tierName) return;
      tierName = name;
      config = TIERS[name];
      for (const prop of armed) if (!enabled(prop)) disarm(prop);
      while (loose.length > config.dynamic) removeLoose(loose[0]);
    },
    /** Advances the rules by `dt` seconds. `list` holds this frame's movers (see the header). */
    update(dt, list = []) {
      if (disposed) return;
      time += dt;
      movers.clear();
      for (const mover of list) movers.set(mover.id, mover);
      if (pending.length) {
        for (const { prop, kind, id, speed, point } of pending.splice(0)) {
          const mover = movers.get(id);
          if (prop.state === 'intact' && mover) release(prop, mover, speed, point);
          else if (prop.state === 'intact' && kind) release(prop, { id, kind, owner: 'npc', position: [prop.x, prop.y, prop.z],
            velocity: [0, 0, 0], massKg: 1000 }, speed, point);
        }
      }
      if (list.length) {
        armTimer -= dt;
        if (armTimer <= 0) { armTimer = 0.2; armWindow(list); }
        trigger(list, dt);
      } else if (armed.size) {
        armTimer -= dt;
        if (armTimer <= 0) { armTimer = 0.5; armWindow(list); }
      }
      if (loose.length) {
        settleTimer -= dt;
        if (settleTimer <= 0) { settle(0.25); settleTimer = 0.25; }
      }
    },
    /** Each loose prop's pose, for drawing: visit(prop, { position, quaternion }). */
    eachLoose(visit) {
      for (const prop of loose) if (prop.body) visit(prop, physics.pose(prop.body));
    },
    resetTile(tile) { for (const prop of byTile.get(tile) ?? []) restore(prop); },
    resetAll() { for (const prop of props.values()) restore(prop); pending.length = 0; },
    stats() {
      return { props: props.size, armed: armed.size, loose: loose.length, awake, smashed, tier: tierName, dynamicCap: config.dynamic };
    },
    dispose() {
      disposed = true;
      unsubscribe?.();
      for (const prop of props.values()) { disarm(prop); if (prop.body) { physics.remove(prop.body); prop.body = null; } }
      props.clear(); grid.clear(); byTile.clear(); loose.length = 0; armed.clear();
    },
  };
}
