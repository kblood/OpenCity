// B1: NPC carjacks on the anim-graph. A thief puppet stands in for the crime system's criminal at the driver's door, a
// driver puppet for the traffic car's seated driver (life-view hides that seat); the pair plays the same 'jack' /
// 'jacked' clips the player's carjack uses, the thief climbs in from the clip's sit point, and gameplay hears the
// markers: onVictimLanded(position, yaw) when the dragged-out driver has got up (the crime system ejects the driver as a
// pedestrian there) and onSeated() once the thief sits (the crime system takes the car). Visual only: no physics.
import { anchorSeat, playPair, ROLE_CLIPS, roleOf } from './car-actions.js';
import { ENTER_SPEED, EXIT_SPEED, JACK_SPEED, toWorld } from './car-entry.js';

const APPROACH_SKIP = 0.4;
const P = [0, 0, 0], Q = [0, 0, 0, 1], W = [0, 0, 0];

/**
 * createNpcCarjack({ pool, modelId, seatId, carState() -> { position, quaternion } | null, from: { position, yaw },
 *   thiefLook, driverLook, ready() -> bool, setDoor(door, fraction), doorFraction(door), onVictimLanded, onSeated })
 *   -> scene | null (no anchors for the seat, or two puppets are not free).
 * scene.update(dt) -> false once it has finished (or the car is gone); scene.cancel() puts both puppets away.
 */
export function createNpcCarjack({ pool, modelId, seatId = 'driver', carState, from, thiefLook = 0, driverLook = 0,
  ready = () => true, setDoor = () => {}, doorFraction = () => 0, onVictimLanded = () => {}, onSeated = () => {} }) {
  const seat = anchorSeat(modelId, seatId);
  if (!seat || !pool || pool.ready < 2) return null;
  const car = carState();
  if (!car) return null;
  const thief = pool.take(thiefLook), driver = pool.take(driverLook);
  if (!thief || !driver) { thief?.release(); driver?.release(); return null; }
  const role = roleOf(seat), door = seat.data.door;
  let phase = 'wait', landed = null, finished = false;
  for (const puppet of [thief, driver]) puppet.actor.setFrame(car.position, car.quaternion);
  thief.actor.stop(0);
  thief.actor.setRoot(from.position, from.yaw);
  const target = toWorld(thief.actor.frame, seat.point('approach', thief.actor.doorState, W), [0, 0, 0]);
  target[1] = from.position[1];
  const [qx, qy, qz, qw] = car.quaternion;
  const carYaw = Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy));
  if (Math.hypot(target[0] - from.position[0], target[2] - from.position[2]) > APPROACH_SKIP) {
    thief.actor.walkTo(target, carYaw + seat.data.approachYaw);
  }
  driver.actor.play(ROLE_CLIPS[role].idle, seat, { blend: 0 });

  function draw(puppet) {
    puppet.actor.placement(P, Q);
    puppet.actor.place(P, Q);
    puppet.actor.apply();
  }

  function end() {
    if (finished) return;
    finished = true;
    thief.release();
    driver.release();
  }

  const scene = {
    get phase() { return phase; },
    get landed() { return landed; },
    get finished() { return finished; },
    /** The car's world position (debug cameras). */
    get position() { const state = carState(); return state ? [...state.position] : null; },
    update(dt) {
      if (finished) return false;
      const state = carState();
      if (!state) { scene.cancel(); return false; }
      for (const puppet of [thief, driver]) {
        puppet.actor.setFrame(state.position, state.quaternion);
        puppet.actor.doorState.doorFraction = doorFraction(door);
      }
      if (phase === 'wait' && !thief.actor.walking && ready()) {
        phase = 'pull';
        playPair(thief.actor, driver.actor, { seat, leaderClip: 'jack', followerClip: ROLE_CLIPS[role].jacked,
          leaderOpts: { from: { position: thief.actor.root.position, yaw: thief.actor.root.yaw }, blend: 0.3, speed: JACK_SPEED },
          followerOpts: { blend: 0.25, speed: JACK_SPEED } });
      }
      thief.actor.update(dt);
      if (!landed) driver.actor.update(dt);
      if ((phase === 'pull' || phase === 'enter') && thief.actor.acting && !thief.actor.done && thief.actor.runner.clip?.curves?.door) {
        setDoor(door, thief.actor.runner.curve('door', thief.actor.doorState.doorFraction));
      }
      if (phase === 'pull' && thief.actor.done) {
        phase = 'enter';
        thief.actor.placement(P, Q);
        thief.actor.setRoot(P, thief.actor.yaw);
        thief.actor.play('enter', seat, { from: { position: thief.actor.root.position, yaw: thief.actor.root.yaw }, blend: 0.35,
          speed: ENTER_SPEED, startAt: thief.actor.actions().enter.meta?.sitFrom ?? 1.5 });
      } else if (phase === 'enter' && thief.actor.done) {
        setDoor(door, 0);
        phase = 'seated';
        thief.actor.play(ROLE_CLIPS[role].idle, seat, { blend: 0.35 });
      }
      draw(thief);
      if (!landed) {
        draw(driver);
        if (phase !== 'wait' && driver.actor.done) {
          driver.actor.placement(P, Q);
          landed = [P[0], P[1], P[2]];
          const yaw = driver.actor.yaw;
          driver.release();
          onVictimLanded(landed, yaw);
        }
      }
      // the crime system takes the car once the thief sits and the driver is out of the way
      if (phase === 'seated' && landed) {
        end();
        onSeated();
        return false;
      }
      return true;
    },
    cancel() {
      if (finished) return;
      if (phase !== 'wait') setDoor(door, 0);
      end();
    },
  };
  return scene;
}

/**
 * createOccupantExit({ pool, modelId, seatId, carState() -> { position, quaternion } | null, look, delay,
 *   setDoor(door, fraction), doorFraction(door), onLanded(position, yaw) }) -> scene | null
 * An occupant who gets out on their own (the others in a car the player carjacks): a puppet in the seat's seated loop
 * plays the seat's exit clip through its own door after `delay` seconds, drives that door from the clip, and hands over
 * (onLanded) where it stands once the clip ends. null when the seat has no anchors or no puppet is free.
 * scene.update(dt) -> false once finished (or the car is gone); scene.cancel() puts the puppet away.
 */
export function createOccupantExit({ pool, modelId, seatId, carState, look = 0, delay = 0, setDoor = () => {},
  doorFraction = () => 0, onLanded = () => {} }) {
  const seat = anchorSeat(modelId, seatId);
  if (!seat || !pool) return null;
  const car = carState();
  if (!car) return null;
  const puppet = pool.take(look);
  if (!puppet) return null;
  const actor = puppet.actor, role = roleOf(seat), door = seat.data.door;
  let wait = delay, phase = 'seated', finished = false;
  actor.stop(0);
  actor.setFrame(car.position, car.quaternion);
  actor.doorState.doorFraction = doorFraction(door);
  actor.play(ROLE_CLIPS[role].idle, seat, { blend: 0 });

  function end() {
    if (finished) return;
    finished = true;
    puppet.release();
  }

  const scene = {
    seatId,
    get phase() { return phase; },
    get finished() { return finished; },
    update(dt) {
      if (finished) return false;
      const state = carState();
      if (!state) { scene.cancel(); return false; }
      actor.setFrame(state.position, state.quaternion);
      actor.doorState.doorFraction = doorFraction(door);
      if (phase === 'seated' && (wait -= dt) <= 0) {
        phase = 'exit';
        actor.play(ROLE_CLIPS[role].exit, seat, { blend: 0.25, speed: EXIT_SPEED * 1.1 });
      }
      actor.update(dt);
      if (phase === 'exit' && actor.acting && !actor.done && actor.runner.clip?.curves?.door) {
        setDoor(door, actor.runner.curve('door', actor.doorState.doorFraction));
      }
      actor.placement(P, Q);
      actor.place(P, Q);
      actor.apply();
      if (phase === 'exit' && actor.done) {
        const at = [P[0], P[1], P[2]], yaw = actor.yaw;
        setDoor(door, 0);
        end();
        onLanded(at, yaw);
        return false;
      }
      return true;
    },
    cancel() {
      if (finished) return;
      if (phase === 'exit') setDoor(door, 0);
      end();
    },
  };
  return scene;
}
