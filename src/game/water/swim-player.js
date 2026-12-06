// C15: the player in the water. The GameSystems swimmer (vendor/extensions/water/swim.js) decides the mode (dry, wading,
// swimming, diving, drowning), breath and soaking; this file moves the player's capsule for it and picks the clip.
//
// player.js calls (all optional hooks, see setWater there):
//   beforeStep({ handle, move, heading, input, jump }) every fixed step: null on dry land (the walk controller runs),
//                     { swimming: false, speedScale } while wading, { swimming: true } when this file moved the capsule
//   gait(next)        the clip to play instead of the walk gait ('swim', 'tread', 'dive') or `next`
//   visualOffset(visual, dt)  metres to lift the drawn avatar so the clip's waterline sits on the moving surface
//
// Controls: W A S D swim, Shift sprint-swim, C (held) dives, Space (held) rises; Space at a quay wall, a pool edge or the
// canal side climbs out, swimming or wading (W towards the edge). Breath lasts about 32 s under water; drowning costs health through the `swim:drowning` event.
import { createSwimmer, SWIM_CLIPS, WATERLINE } from '../../vendor/extensions/water/index.js';

const HEIGHT = 1.76, HALF = 0.88, MASS = 75, GRAVITY = 9.81;
const HIP = 0.53 * HEIGHT;
const FLOAT_K = 22, FLOAT_C = 8.5;        // spring holding the floating swimmer at the waterline (1/s^2, 1/s)
const STEER = 3.2, DIVE_STEER = 2.4;      // velocity blend rates (1/s)
const CLIMB_HEIGHT = 2.5;                 // highest edge (above the surface) a swimmer can pull out onto
const CLIMB_WINDOW = 0.3;                 // s a Space press keeps reaching for an edge (pressed just before it)

export function createSwimController({ world, adapter, emit = () => {}, collisionMask = -1, ignoreGroup = 2 }) {
  const swimmer = createSwimmer({ id: 'player', height: HEIGHT, emit, world });
  const state = swimmer.state;
  const flow = [0, 0];
  let climb = null;        // { phase: 'rise' | 'step', top, dir: [x, z], clock, stepping }
  let climbTry = null;     // why the last Space at an edge did or did not climb (debug: inspect().climbTry)
  let reach = 0;           // s left of the last Space press's reach for an edge
  let offset = 0, inWater = false;
  let lastSurface = NaN;

  function tryClimb(x, feetY, z, dirX, dirZ, surface) {
    const no = reason => { climbTry = { reason, at: [x, feetY, z], surface }; return false; };
    if (!(Math.hypot(dirX, dirZ) > 0.2) || typeof adapter.raycast !== 'function') return no('not moving');
    const l = Math.hypot(dirX, dirZ), fx = dirX / l, fz = dirZ / l;
    // a wall in front at the waterline ...
    const wall = adapter.raycast([x, surface + 0.1, z], [x + fx * 0.9, surface + 0.1, z + fz * 0.9], { group: ignoreGroup, mask: collisionMask & ~ignoreGroup });
    if (!wall) return no('no wall');
    if (Math.abs(wall.normal[1]) > 0.5) return no('wall not upright ' + wall.normal.map(v => v.toFixed(2)));
    // ... with a walkable top within reach, and room to stand on it
    const ax = wall.point[0] + fx * 0.55, az = wall.point[2] + fz * 0.55;
    const top = adapter.raycast([ax, surface + CLIMB_HEIGHT + 0.3, az], [ax, surface - 0.2, az], { group: ignoreGroup, mask: collisionMask & ~ignoreGroup });
    if (!top) return no('no top');
    if (top.normal[1] < 0.7) return no('top not walkable ' + top.normal.map(v => v.toFixed(2)) + ' at ' + top.point.map(v => v.toFixed(2)));
    const rise = top.point[1] - surface;
    if (rise < 0.05 || rise > CLIMB_HEIGHT) return no('rise ' + rise.toFixed(2));
    const head = adapter.raycast([ax, top.point[1] + 0.05, az], [ax, top.point[1] + HEIGHT, az], { group: ignoreGroup, mask: collisionMask & ~ignoreGroup });
    if (head) return no('no head room at ' + head.point.map(v => v.toFixed(2)));
    climbTry = { reason: 'climb', at: [x, feetY, z], top: top.point[1] };
    climb = { phase: 'rise', top: top.point[1], dir: [fx, fz], clock: 0, stepping: 0, from: feetY };
    emit('swim:climb', { id: 'player', x, y: top.point[1], z });
    return true;
  }

  function steer(handle, vx, vy, vz, rateXZ, rateY, dt, cancelGravity = true) {
    const v = adapter.velocity(handle).linear;
    const kx = Math.min(1, rateXZ * dt), ky = Math.min(1, rateY * dt);
    adapter.applyImpulse(handle, [
      MASS * (vx - v[0]) * kx,
      MASS * ((vy - v[1]) * ky + (cancelGravity ? GRAVITY * dt : 0)),
      MASS * (vz - v[2]) * kx,
    ]);
  }

  return {
    swimmer,
    clips: SWIM_CLIPS,
    get mode() { return swimmer.mode; },
    get swimming() { const m = swimmer.mode; return m === 'swimming' || m === 'diving' || m === 'drowning' || Boolean(climb); },
    /** No blob shadow on the bed under a swimmer or a wader in deep water. */
    get hideShadow() { return this.swimming || state.depthAtFeet > 0.25; },
    /** The capsule needs stepping (afloat, under water or climbing out). */
    get active() { return this.swimming; },

    beforeStep({ handle, move, heading, input, jump = false, dt = 1 / 120 }) {
      const [x, y, z] = adapter.pose(handle).position;
      const feetY = y - HALF;
      if (climb) {
        climb.clock += dt;
        if (climb.phase === 'rise') {
          // straight up the face (a little pressed into it), then over the edge
          steer(handle, climb.dir[0] * 0.4, 3.4, climb.dir[1] * 0.4, 12, 14, dt);
          if (feetY >= climb.top + 0.06) climb.phase = 'step';
        } else {
          climb.stepping += dt;
          steer(handle, climb.dir[0] * 2.4, 0.4, climb.dir[1] * 2.4, 14, 10, dt);
        }
        // The step gets its own time to carry the body over the edge, however long the rise took (a 2 m quay
        // takes about a second); a climb that cannot rise gives up.
        if (climb.stepping > 0.45 || climb.clock > 1.4 + (climb.top - climb.from) / 3.4) {
          climbTry = { ...climbTry, ended: climb.phase, clock: +climb.clock.toFixed(2), feet: +feetY.toFixed(2) };
          climb = null;
        }
        return { swimming: true };
      }
      const body = world.bodyAt(x, z);
      if (!body && swimmer.mode === 'dry') { inWater = false; return null; }
      const surface = body ? world.getSurfaceHeight(x, z) : NaN;
      const bed = body ? world.getBedHeight(x, z) : NaN;
      lastSurface = surface;
      const moving = move.lengthSq() > 0.01;
      const s = swimmer.step(dt, {
        feet: [x, feetY, z], surface, bed,
        input: { dive: input.held('KeyC'), ascend: input.held('Space'), sprint: input.sprint, moving },
        rain: world.rain,
      });
      inWater = s.inWater;
      const mode = swimmer.mode;
      if (mode === 'dry') return null;
      const sin = Math.sin(heading), cos = Math.cos(heading);
      const fx = move.y * sin - move.x * cos, fz = move.y * cos + move.x * sin;
      // Space at an edge climbs out, swimming or wading (the lido's shallow end); the press keeps reaching for a moment,
      // so pressing just before the wall still climbs. Anywhere else Space stays a jump (wading) or a rise (swimming).
      reach = jump ? CLIMB_WINDOW : Math.max(0, reach - dt);
      if (reach > 0 && moving && (mode === 'swimming' || mode === 'wading') && tryClimb(x, feetY, z, fx, fz, surface)) {
        reach = 0;
        return { swimming: true };
      }
      if (mode === 'wading') return { swimming: false, speedScale: s.speedScale };
      // Swimming, diving, drowning: the capsule floats; W A S D steer relative to the camera, the current carries.
      world.getFlow(x, z, flow);
      const vx = fx * s.maxSpeed + flow[0], vz = fz * s.maxSpeed + flow[1];
      if (Number.isFinite(s.targetFeetY)) {
        // floating: a damped spring to the waterline (it rides the waves)
        const v = adapter.velocity(handle).linear;
        const ay = FLOAT_K * (s.targetFeetY - feetY) - FLOAT_C * v[1];
        steer(handle, vx, v[1] + ay * dt, vz, STEER, 1 / dt, dt);
      } else {
        // under water: C sinks, Space rises, otherwise a slow drift up
        steer(handle, vx, s.verticalIntent * 1.25, vz, DIVE_STEER, 3, dt);
      }
      return { swimming: true };
    },

    gait(next) {
      if (climb) return 'climb';
      const animation = state.animation;
      return animation === 'swim' || animation === 'tread' || animation === 'dive' ? animation : next;
    },

    /** Lift of the drawn avatar (smoothed) so the clip's waterline sits on the surface where it is drawn. */
    visualOffset(visual, dt, clip) {
      let want = 0;
      if (!climb && (clip === 'swim' || clip === 'tread')) {
        const surface = world.getSurfaceHeight(visual.x, visual.z);
        if (Number.isFinite(surface)) want = Math.max(-0.6, Math.min(0.6, surface - WATERLINE[clip] * HIP - visual.y));
      }
      offset += (want - offset) * Math.min(1, 9 * dt);
      if (Math.abs(offset) < 1e-4 && want === 0) offset = 0;
      return offset;
    },

    inspect() {
      return { mode: swimmer.mode, breath: swimmer.breath, headDepth: state.headImmersion, column: state.column, depthAtFeet: state.depthAtFeet,
        soaked: { ...state.soaked }, climbing: Boolean(climb), climbClock: climb ? +climb.clock.toFixed(2) : null, climbTry, inWater, surface: lastSurface };
    },
    reset() { swimmer.reset(); climb = null; climbTry = null; reach = 0; offset = 0; },
    dispose() {},
  };
}
