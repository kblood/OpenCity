import { createCheckpointSystem } from '../../vendor/extensions/checkpoint/index.js';
import { createMissionSystem } from './gamesystems.js';

const near = (a, b, radius) => Boolean(a && b && Math.hypot(a.x - b.x, a.z - b.z) <= radius);

export function evaluateObjective(objective, world, elapsed) {
  const { position, point, target, driving, stars, enemies } = world;
  const radius = objective.radius ?? 9;
  switch (objective.type) {
    case 'go': return (!objective.inVehicle || driving?.id === target?.id && Boolean(driving)) && near(position, point, radius);
    case 'enter': return Boolean(driving && (!objective.target || driving.id === target?.id));
    case 'deliver': return Boolean(driving && (!objective.target || driving.id === target?.id) &&
      Math.abs(driving.speed) < 2 && near(position, point, radius));
    case 'follow': return near(position, target?.position, radius) && near(target?.position, point, 2);
    case 'chase': return near(position, target?.position, radius);
    case 'escape': return Boolean(point && near(position, point, 18) && !near(position, target?.position, radius));
    case 'loseWanted': return world.wantedSeen && stars === 0;
    case 'eliminate': return enemies.length > 0 && enemies.every(enemy => enemy && !enemy.alive);
    case 'survive': return elapsed >= objective.seconds;
    default: throw new Error(`Unknown objective ${objective.type}`);
  }
}

export function createMissionRunner({ world, capture, restore, enter, finish, evaluate = evaluateObjective }) {
  let mission, index = 0, retryPoint, failure;
  const engine = createMissionSystem({
    clearSeconds: 0.1,
    evaluate: state => failure
      ? { clear: false, failed: true, reason: failure }
      : { clear: evaluate(mission.objectives[index], world(), state.elapsed) },
  });
  const checkpoint = capture && createCheckpointSystem({ sceneId: 'opencity-mission' });
  if (checkpoint) {
    checkpoint.register('objective', engine);
    checkpoint.register('world', {
      capture,
      prepareRestore: snapshot => ({ commit: () => restore(snapshot) }),
    });
  }
  function begin() {
    failure = null;
    engine.start({ timeLimit: mission.objectives[index].limit ?? 0 });
    enter(mission.objectives[index], index);
    retryPoint = checkpoint?.capture();
  }
  return {
    get mission() { return mission; },
    get objective() { return mission?.objectives[index]; },
    state: engine.state,
    start(data) {
      if (mission) return false;
      mission = data;
      index = 0;
      try { begin(); }
      catch (error) { mission = undefined; engine.reset(); throw error; }
      return true;
    },
    step(dt, reason) {
      if (!mission || engine.state().status !== 'active') return;
      failure = reason;
      engine.step(dt);
      if (engine.state().status !== 'succeeded') return;
      if (++index < mission.objectives.length) begin();
      else {
        const completed = mission;
        mission = undefined;
        finish(completed);
      }
    },
    retry() {
      if (!retryPoint || engine.state().status !== 'failed') return false;
      checkpoint.restore(retryPoint);
      failure = null;
      enter(mission.objectives[index], index, true);
      return true;
    },
    cancel() { mission = retryPoint = undefined; engine.reset(); },
    dispose() { checkpoint?.dispose(); engine.dispose(); },
  };
}
