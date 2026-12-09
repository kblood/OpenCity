// C15: the player in the water. The GameSystems swimmer (vendor/extensions/water/swim.js) decides the mode (dry, wading,
// swimming, diving, drowning), breath and soaking; this file moves the player's capsule for it and picks the clip.
//
// player.js calls (all optional hooks, see setWater there):
//   beforeStep({ handle, move, heading, input, jump }) every fixed step: null on dry land (the walk controller runs),
//                     { swimming: false, speedScale } while wading, { swimming: true } when this file moved the capsule
//   gait(next)        the clip to play instead of the walk gait ('swim', 'tread', 'dive') or `next`
//   visualOffset(visual, dt)  metres to lift the drawn avatar so the clip's waterline sits on the moving surface
//
// Controls: W A S D swim, Shift sprint-swim, C (held) dives, Space (held) rises; Space at an edge climbs out, swimming or
// wading (W towards the edge): straight over a pool edge or anything within arm's reach of the surface, up a ladder on the
// quay, canal and mole walls (water/layout.js puts one every 30 m). Breath lasts about 32 s under water; drowning costs
// health through the `swim:drowning` event.
//
// A climb follows the haul-out clip's timeline (CLIMB_PHASES), so the hands stay on the edge: up the ladder first if
// there is one, then reach (the body stays in the water), press (up until the shoulders are about 0.6 m over the edge),
// knee (onto it) and stand (forward over it).
import { createSwimmer, SWIM_CLIPS, WATERLINE, CLIMB_PHASES, CLIMB_EDGE } from '../../vendor/extensions/water/index.js';

const HEIGHT = 1.76, HALF = 0.88, MASS = 75, GRAVITY = 9.81;
const HIP = 0.53 * HEIGHT;
const FLOAT_K = 22, FLOAT_C = 8.5;        // spring holding the floating swimmer at the waterline (1/s^2, 1/s)
const STEER = 3.2, DIVE_STEER = 2.4;      // velocity blend rates (1/s)
const CLIMB_HEIGHT = 2.5;                 // highest edge (above the surface) a swimmer can climb out onto (by a ladder)
const HAUL_REACH = 0.75;                  // highest edge above the surface a swimmer hauls out over with no ladder
const CLIMB_WINDOW = 0.3;                 // s a Space press keeps reaching for an edge (pressed just before it)
const LADDER_SNAP = 1.1;                  // m along the wall within which an edge is climbed by its ladder
const LADDER_OFF = 0.46;                  // m from the wall face to the body's axis on a ladder (rails 0.1 out, the capsule)
const HUG = 0.36;                         // m from the wall face to the body's axis once the reach has drawn it in (radius 0.34)
const LADDER_SPEED = 1.05;                // m/s up a ladder
// The body moves between the clip's edge heights on its timeline, so the clip's hands stay on the edge: the ladder ends and
// the reach holds with the edge CLIMB_EDGE.reach over the feet, the press ends with it CLIMB_EDGE.press over them, and
// the knee phase ends with the feet just over it.
const REACH_FEET = CLIMB_EDGE.reach, PRESS_FEET = CLIMB_EDGE.press, TOP_FEET = CLIMB_EDGE.top;
const { reach: REACH_S, press: PRESS_S, knee: KNEE_S, stand: STAND_S } = CLIMB_PHASES;

export function createSwimController({ world, adapter, emit = () => {}, collisionMask = -1, ignoreGroup = 2, ladders = [] }) {
  const swimmer = createSwimmer({ id: 'player', height: HEIGHT, emit, world });
  const state = swimmer.state;
  const flow = [0, 0];
  let climb = null;        // { phase: 'ladder' | 'reach' | 'press' | 'knee' | 'stand', top, dir: [x, z], clock, phaseClock, ladder }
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
    // a wall taller than arm's reach is climbed by its ladder, if there is one at hand
    const ladder = rise > HAUL_REACH ? ladderAt(wall.point[0], wall.point[2], fx, fz) : null;
    if (rise > HAUL_REACH && !ladder) return no('no ladder (rise ' + rise.toFixed(2) + ')');
    climbTry = { reason: 'climb', at: [x, feetY, z], top: top.point[1], ladder: Boolean(ladder) };
    // a climb faces the wall square on, however the swimmer came at it
    const nl = Math.hypot(wall.normal[0], wall.normal[2]);
    const dir = ladder ? [-ladder.nx, -ladder.nz] : nl > 0.5 ? [-wall.normal[0] / nl, -wall.normal[2] / nl] : [fx, fz];
    // where the hands go: the ladder's top, or where the swimmer met the wall
    const face = ladder ? [ladder.x, ladder.z] : [wall.point[0], wall.point[2]];
    climb = { phase: ladder ? 'ladder' : 'reach', top: top.point[1], dir, face, clock: 0, phaseClock: 0, from: feetY, ladder };
    emit('swim:climb', { id: 'player', x, y: top.point[1], z, ladder: Boolean(ladder) });
    return true;
  }

  /** The ladder on the wall in front (facing the swimmer, within LADDER_SNAP of where the swimmer meets the wall). */
  function ladderAt(wx, wz, fx, fz) {
    let best = null, bestAlong = LADDER_SNAP;
    for (const l of ladders) {
      if (-(l.nx * fx + l.nz * fz) < 0.5) continue;
      const dx = wx - l.x, dz = wz - l.z;
      if (Math.abs(dx * l.nx + dz * l.nz) > 0.6) continue;           // on that wall's face
      const along = Math.abs(dx * -l.nz + dz * l.nx);
      if (along < bestAlong) { best = l; bestAlong = along; }
    }
    return best;
  }

  function nextPhase(phase, feetY) { climb.phase = phase; climb.phaseClock = 0; climb.phaseFrom = feetY; }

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
    /** The yaw a climb faces (towards the edge or the ladder), or null when not climbing. */
    get climbYaw() { return climb ? Math.atan2(climb.dir[0], climb.dir[1]) : null; },
    /** The capsule needs stepping (afloat, under water or climbing out). */
    get active() { return this.swimming; },

    beforeStep({ handle, move, heading, input, jump = false, dt = 1 / 120 }) {
      const [x, y, z] = adapter.pose(handle).position;
      const feetY = y - HALF;
      if (climb) {
        climb.clock += dt;
        climb.phaseClock += dt;
        const [dx, dz] = climb.dir, top = climb.top;
        if (climb.phase === 'ladder') {
          // up the ladder, held on its line, until the edge is at the shoulders
          const l = climb.ladder;
          const ox = l.x + l.nx * LADDER_OFF - x, oz = l.z + l.nz * LADDER_OFF - z;
          steer(handle, ox * 6, LADDER_SPEED, oz * 6, 10, 10, dt);
          if (feetY >= top - REACH_FEET) nextPhase('reach', feetY);
        } else if (climb.phase === 'reach') {
          // the hands go up onto the edge; the body settles to the clip's reach height, pressed to the wall
          const left = Math.max(REACH_S - climb.phaseClock, dt);
          // and in against the wall (the press-up needs the edge within arm's reach; a climb starts up to 0.9 m out), on
          // the ladder's line when there is one
          let gx = climb.face[0] - dx * HUG - x, gz = climb.face[1] - dz * HUG - z;
          if (!climb.ladder) { const along = Math.max(0, gx * dx + gz * dz); gx = dx * along; gz = dz * along; }
          const vy = Math.min(1.2, Math.max(-0.8, (top - REACH_FEET - feetY) / left));
          const pull = Math.min(1, 2.5 * left / Math.max(Math.hypot(gx, gz), 1e-6)) / left;   // at most 2.5 m/s
          steer(handle, gx * pull + dx * 0.3, vy, gz * pull + dz * 0.3, 14, 12, dt);
          if (climb.phaseClock >= REACH_S) nextPhase('press', feetY);
        } else if (climb.phase === 'press') {
          // up past the planted hands, arriving as the press ends
          const left = Math.max(PRESS_S - climb.phaseClock, dt);
          steer(handle, dx * 0.3, Math.max(0, (top - PRESS_FEET - feetY) / left), dz * 0.3, 10, 30, dt);
          if (climb.phaseClock >= PRESS_S) nextPhase('knee', feetY);
        } else if (climb.phase === 'knee') {
          // a knee onto the edge: the body rises clear of it
          const left = Math.max(KNEE_S - climb.phaseClock, dt);
          steer(handle, dx * 0.5, Math.max(0.6, (top - TOP_FEET - feetY) / left), dz * 0.5, 10, 30, dt);
          if (feetY >= top - TOP_FEET || climb.phaseClock >= KNEE_S + 0.35) nextPhase('stand', feetY);
        } else {
          // forward over the edge and up
          steer(handle, dx * 2.2, 0.3, dz * 2.2, 14, 10, dt);
        }
        // a climb that cannot rise gives up
        const ladderS = climb.ladder ? (top - REACH_FEET - climb.from) / LADDER_SPEED : 0;
        if ((climb.phase === 'stand' && climb.phaseClock >= STAND_S) || climb.clock > ladderS + REACH_S + PRESS_S + KNEE_S + STAND_S + 1.2) {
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
      if (climb) return climb.phase === 'ladder' ? 'ladder' : 'climb';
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
        soaked: { ...state.soaked }, climbing: Boolean(climb), climbClock: climb ? +climb.clock.toFixed(2) : null, climbPhase: climb?.phase ?? null,
        phaseClock: climb ? +climb.phaseClock.toFixed(2) : null, climbTry, inWater, surface: lastSurface };
    },
    reset() { swimmer.reset(); climb = null; climbTry = null; reach = 0; offset = 0; },
    dispose() {},
  };
}
