// Smashable street furniture (goal B8). The rules and the physics live in the GameSystems `smashables` extension; this file hosts
// them in the city: where the props stand (layout.js), what they look like (kit.js, view.js), who can hit them (cars, the player on
// foot) and what the rest of the game hears about it (host events for sound and the police).
//
// Cost: while nothing is near a mover and nothing is loose, `update` returns after one cheap pass and `active` is false, so the game
// loop does not simulate or render on this system's account. Only props hit within the last few seconds are dynamic bodies.
import { createSmashables, STREET_KINDS } from '../../vendor/extensions/smashables/index.js';
import { streetProps } from './layout.js';
import { createKit } from './kit.js';
import { createPropsView } from './view.js';

// Loose props live in their own collision group: they land on the city but never push a car or catch a wheel ray.
export const PROP_GROUPS = Object.freeze({ solid: 1, hits: -1, debris: 32, debrisMask: 33 });
const HALF_PERSON = 0.3;
const MOVING = 0.6; // m/s: the kit's swept test ignores slower movers
const DISARM_S = 2; // the kit drops an armed prop no mover has come near for 1.2 s, checked every 0.5 s

/**
 * The player on foot as a smashables mover, filled from `pose` into `person` (reused), or null when the player cannot hit anything.
 * A grounded player is listed. So is an airborne one who is moving, so a body contact with a prop is credited to the player: the kit
 * releases a contact whose mover is missing from the frame's list as an 'npc' hit, and stepping up a kerb (where bins and benches
 * stand) reads as airborne for a step. Airborne, the mover carries no horizontal speed, so the swept test never knocks a prop over
 * mid-jump. An airborne player at rest (a teleport or respawn settling onto the ground) is not listed: listing arms the props round
 * the mover, and nothing disarms them once the player stands idle.
 */
export function footMover(person, pose) {
  const moving = Math.hypot(pose.velocity[0], pose.velocity[2]) >= MOVING;
  if (!pose.grounded && !moving) return null;
  const carry = pose.grounded ? 1 : 0;
  person.position[0] = pose.position[0]; person.position[1] = pose.position[1]; person.position[2] = pose.position[2];
  person.velocity[0] = pose.velocity[0] * carry; person.velocity[1] = 0; person.velocity[2] = pose.velocity[2] * carry;
  person.yaw = pose.yaw;
  return person;
}

export function createProps({ parent, city, adapter, vehicles, player, emit = () => {}, cityView, tier = 'MEDIUM', enabled = true }) {
  const layout = streetProps(city);
  const kit = createKit();
  const view = createPropsView({ parent, props: layout.props, kit, lamps: cityView?.lamps, tier });
  view.setTier(tier);
  let smash;
  const smashEvents = (name, detail) => {
    view.handle(name, detail, smash?.get(detail.id));
    emit(name, detail);
  };
  smash = createSmashables({ physics: adapter, emit: smashEvents, tier, groups: PROP_GROUPS });
  // Bollards are static boxes in the physics city, not smashables, so they are not added here; they still draw from the kit.
  smash.add(layout.props.filter(prop => prop.kind !== 'bollard').map(({ level, ...prop }) => prop));
  const person = { id: 'player', kind: 'person', owner: 'player', position: [0, 0, 0], velocity: [0, 0, 0], yaw: 0, half: [HALF_PERSON, HALF_PERSON],
    height: 1.8, massKg: 75 };
  const none = [];
  const observer = { x: 0, z: 0 };
  let disposed = false, lastAwake = false, quiet = Infinity;

  function movers() {
    const list = vehicles.propMovers(observer, 40);
    if (!vehicles.driving) {
      const foot = footMover(person, player.getPose());
      if (foot) list.push(foot);
    }
    return list;
  }

  return {
    smash, view, layout, kit,
    get tier() { return smash.tier; },
    /** Physics has work for the frame: a prop is still tumbling, or a hit has not been applied yet. */
    get active() { return enabled && smash.active; },
    get warmRoots() { return enabled ? [view.warmRoot()] : []; },
    /** Something on screen is moving on this system's account (loose props, a hydrant jet). */
    get visualActivity() { return enabled && (smash.active || view.jets > 0); },
    /** Advances the rules. Call once per frame, before the fixed-step loop. `dt` is the frame time in seconds. */
    update(dt) {
      if (!enabled || disposed) return;
      const target = vehicles.target;
      observer.x = target.x; observer.z = target.z;
      const live = vehicles.driving || player.active;
      quiet = live ? 0 : quiet + dt;
      // Nobody can hit anything and nothing is moving: nothing to do (the common idle frame). For a moment after the last mover the
      // rules still run with nobody listed, so the props armed round where it stopped get their bodies back out of the physics
      // world; without it they stayed armed for as long as the player stood still (b8 real MINIMAL idle: 3 armed lamps).
      if (!smash.active && !live && !view.jets && quiet > DISARM_S) return;
      smash.update(dt, live ? movers() : none);
      view.update(dt, observer.x, observer.z);
    },
    /** Moves the loose meshes to their bodies. Call when rendering a frame. */
    sync() {
      if (!enabled || disposed) return;
      if (smash.active || view.looseMeshes || lastAwake) view.sync(smash.eachLoose);
      lastAwake = smash.active;
    },
    setTier(name) { smash.setTier(name); view.setTier(name); },
    /** Puts every prop in a streamed tile back (the tile has unloaded). */
    resetTile(tile) { smash.resetTile(tile); },
    /** Puts every prop back. A checkpoint load, or a new game, starts with a whole street. */
    reset() { smash.resetAll(); view.reset(); },
    stats() { return { ...smash.stats(), jets: view.jets, jetPoints: view.jetPointCount, meshes: view.looseMeshes, stubs: view.stubCount,
      lampsOut: view.hidden('lamp') }; },
    dispose() {
      disposed = true;
      smash.dispose();
      view.dispose();
      kit.dispose();
    },
  };
}
export { STREET_KINDS };
