// Character water state: dry, wading, swimming, diving, drowning. Engine-free; the game's controller feeds it the feet
// position and its input every fixed step and applies the outputs (speed scale, a target height while swimming, the
// animation to play). Breath, drowning and per-region soaking are tracked here; the game decides what drowning costs.
//
// Events (emit, with { id, ... }):
//   water:enter / water:exit     feet get wet / dry             swim:start / swim:stop   deep water / standing again
//   swim:dive / swim:surface     head goes under / comes up     swim:breath-low          breath under 25 %
//   swim:drowning                breath ran out (every second)  swim:recovered           breath back above 25 %
//   water:soaked                 { regions } changed by 0.1 or more (the wet-clothing hook for character systems)
//   water:splash                 { x, y, z, strength } entering fast, strokes
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const SWIM_MODES = Object.freeze(['dry', 'wading', 'swimming', 'diving', 'drowning']);
export const SOAK_REGIONS = Object.freeze({ feet: [0, 0.1], legs: [0.1, 0.52], torso: [0.52, 0.82], arms: [0.55, 0.85], head: [0.86, 1] });

export function createSwimmer({
  id = null, height = 1.76, emit = () => {}, world = null,
  swimEnter = 1.3, swimExit = 1.1, floatDepth = 1.32,     // water column (m) to start / stop swimming; feet below the surface when floating
  breathS = 32, drownTickS = 1, recoverS = 6, breathLow = 0.25,
  swimSpeed = 1.25, sprintSpeed = 2.05, diveSpeed = 1.15, wadeDrag = 0.6,
  soakRiseS = 0.6, dryS = 180, rainSoakS = 90, strokeS = 0.31,
} = {}) {
  let mode = 'dry', breath = 1, headImmersion = -height, column = 0, waterAtFeet = 0, drownClock = 0, strokeClock = 0;
  let wetFeet = false, lowWarned = false;
  const soaked = Object.fromEntries(Object.keys(SOAK_REGIONS).map(k => [k, 0]));
  const reported = { ...soaked };
  const state = {
    get mode() { return mode; }, get breath() { return breath; }, get headImmersion() { return headImmersion; },
    get headDepth() { return headImmersion; }, get column() { return column; }, get depthAtFeet() { return waterAtFeet; },
    soaked, speedScale: 1, maxSpeed: 0, targetFeetY: NaN, verticalIntent: 0, animation: 'none', inWater: false, drownDamage: 0,
  };
  const post = (name, data) => emit(name, { id, ...data });

  function setMode(next, at) {
    if (next === mode) return;
    const prev = mode;
    mode = next;
    const swimming = m => m === 'swimming' || m === 'diving' || m === 'drowning';
    if (swimming(next) && !swimming(prev)) post('swim:start', { at });
    if (!swimming(next) && swimming(prev)) post('swim:stop', { at });
  }

  /**
   * One fixed step. feet: [x, y, z] world (bottom of the character); surface: moving surface height there (NaN: no water);
   * bed: bed height there (NaN: unknown); input: { dive, ascend, sprint, moving }; rain: 0..1 rain on the character.
   */
  function step(dt, { feet, surface, bed = NaN, input = {}, rain = 0 } = {}) {
    const has = Number.isFinite(surface);
    waterAtFeet = has ? surface - feet[1] : 0;
    column = has ? (Number.isFinite(bed) ? surface - bed : waterAtFeet) : 0;
    headImmersion = has ? surface - (feet[1] + height * 0.93) : -height;
    const wet = waterAtFeet > 0.04;
    if (wet !== wetFeet) {
      wetFeet = wet;
      post(wet ? 'water:enter' : 'water:exit', { x: feet[0], y: feet[1], z: feet[2] });
      if (wet && world) world.disturb({ x: feet[0], z: feet[2], radius: 0.5, strength: 0.6, kind: 'splash' });
    }
    // Mode.
    const deep = mode === 'dry' || mode === 'wading' ? column > swimEnter && waterAtFeet > swimEnter - 0.25 : column > swimExit;
    if (!wet && mode !== 'swimming' && mode !== 'diving' && mode !== 'drowning') setMode('dry', feet);
    else if (!deep) setMode('wading', feet);
    else if (breath <= 0) setMode('drowning', feet);
    else if (input.dive || headImmersion > 0.15) {
      if (mode !== 'diving') { setMode('diving', feet); post('swim:dive', { x: feet[0], y: feet[1], z: feet[2] }); }
    } else if (mode === 'diving') {
      if (headImmersion < 0) { setMode('swimming', feet); post('swim:surface', { x: feet[0], y: feet[1], z: feet[2], breath }); }
    } else setMode('swimming', feet);
    // Breath: spent with the head under, recovered in the air.
    if (headImmersion > 0) breath = Math.max(0, breath - dt / breathS);
    else breath = Math.min(1, breath + dt / recoverS);
    if (!lowWarned && breath < breathLow) { lowWarned = true; post('swim:breath-low', { breath }); }
    if (lowWarned && breath > breathLow + 0.05) { lowWarned = false; post('swim:recovered', { breath }); }
    state.drownDamage = 0;
    if (mode === 'drowning') {
      drownClock += dt;
      if (drownClock >= drownTickS) { drownClock -= drownTickS; state.drownDamage = 1; post('swim:drowning', { x: feet[0], y: feet[1], z: feet[2] }); }
      if (headImmersion < 0) setMode('swimming', feet);
    } else drownClock = 0;
    // Outputs for the controller.
    state.inWater = wet;
    if (mode === 'dry') {
      state.speedScale = 1; state.maxSpeed = 0; state.targetFeetY = NaN; state.verticalIntent = 0; state.animation = 'none';
    } else if (mode === 'wading') {
      const t = clamp(waterAtFeet / swimEnter, 0, 1);
      state.speedScale = 1 - wadeDrag * t; state.maxSpeed = 0; state.targetFeetY = NaN; state.verticalIntent = 0;
      state.animation = t > 0.25 ? 'wade' : 'none';
    } else {
      const diving = mode === 'diving' || mode === 'drowning';
      state.speedScale = 1;
      state.maxSpeed = diving ? diveSpeed : input.sprint ? sprintSpeed : swimSpeed;
      state.targetFeetY = diving ? NaN : surface - floatDepth;
      state.verticalIntent = mode === 'drowning' ? -0.25 : diving ? (input.ascend ? 1 : input.dive ? -1 : 0.15) : 0;
      state.animation = diving ? 'dive' : input.moving ? 'swim' : 'tread';
      // a wake: a light ring of froth each arm stroke where the body is, so a swimmer leaves a trail (stronger or longer
      // lived, the overlapping rings pile up into a white patch over the body)
      if (!diving && input.moving && world) {
        strokeClock += dt;
        if (strokeClock >= strokeS) {
          strokeClock -= strokeS;
          world.disturb({ x: feet[0], z: feet[2], radius: 0.42, strength: input.sprint ? 0.55 : 0.4, life: 1.8, kind: 'wake' });
        }
      }
    }
    // Soaking per region: what is under the surface soaks fast; rain soaks the upper body slowly; everything dries.
    for (const [name, [lo, hi]] of Object.entries(SOAK_REGIONS)) {
      const mid = feet[1] + height * (lo + hi) / 2;
      const under = has && surface > mid;
      let s = soaked[name];
      if (under) s = Math.min(1, s + dt / soakRiseS);
      else {
        s = Math.max(0, s - dt / dryS);
        if (rain > 0 && name !== 'feet' && name !== 'legs') s = Math.min(Math.max(s, 0.65 * rain), s + rain * dt / rainSoakS);
      }
      soaked[name] = s;
    }
    let changed = false;
    for (const name of Object.keys(soaked)) if (Math.abs(soaked[name] - reported[name]) >= 0.1) changed = true;
    if (changed) { Object.assign(reported, soaked); post('water:soaked', { regions: { ...soaked } }); }
    return state;
  }

  return {
    step, state,
    get mode() { return mode; },
    get breath() { return breath; },
    reset() { mode = 'dry'; breath = 1; drownClock = 0; wetFeet = false; lowWarned = false; for (const k of Object.keys(soaked)) soaked[k] = reported[k] = 0; },
    capture: () => ({ mode, breath, soaked: { ...soaked }, wetFeet, lowWarned, drownClock }),
    restore(s) { mode = s.mode; breath = s.breath; Object.assign(soaked, s.soaked); Object.assign(reported, s.soaked); wetFeet = s.wetFeet; lowWarned = s.lowWarned; drownClock = s.drownClock; },
  };
}
