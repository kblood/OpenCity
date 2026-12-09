import test from 'node:test';
import assert from 'node:assert/strict';
import { RUN_SPEED, WALK_SPEED } from '../src/game/player-speeds.js';
import { ENTER_MAX, STEP_OUT_MAX, STOPPED_SPEED, THRESHOLDS, diveDamage, entryChoice, exitChoice } from '../src/game/vehicles/moving-transfer.js';

test('B11 thresholds derive from the on-foot speeds', () => {
  assert.ok(ENTER_MAX > RUN_SPEED && ENTER_MAX <= RUN_SPEED * 1.15, 'catch up to a little over sprint');
  assert.equal(STEP_OUT_MAX, (WALK_SPEED + RUN_SPEED) / 2);
  assert.ok(Math.abs(THRESHOLDS.enterMax.kmh - 18.02) < 0.05, `catch below ~18 km/h (${THRESHOLDS.enterMax.kmh})`);
  assert.ok(Math.abs(THRESHOLDS.stepOutMax.kmh - 11.7) < 0.05);
});

test('B11 entry choice: stopped, walk, run alongside, too fast', () => {
  assert.equal(entryChoice(0), 'stopped');
  assert.equal(entryChoice(STOPPED_SPEED + 0.01), 'walk');
  assert.equal(entryChoice(10 / 3.6), 'run', '10 km/h is a sprint alongside');
  assert.equal(entryChoice(-10 / 3.6), 'run', 'rolling backwards counts by magnitude');
  assert.equal(entryChoice(ENTER_MAX), 'run');
  assert.equal(entryChoice(ENTER_MAX + 0.01), 'too-fast');
  assert.equal(entryChoice(30 / 3.6), 'too-fast');
});

test('B11 exit choice: exit when stopped, step out up to a jog, dive above', () => {
  assert.equal(exitChoice(0.2), 'exit');
  assert.equal(exitChoice(5 / 3.6), 'step', 'walking pace steps out');
  assert.equal(exitChoice(STEP_OUT_MAX), 'step');
  assert.equal(exitChoice(STEP_OUT_MAX + 0.01), 'dive');
  assert.equal(exitChoice(60 / 3.6), 'dive');
});

test('B11 dive damage: free up to sprint speed, grows with the square of the excess, capped', () => {
  assert.equal(diveDamage(RUN_SPEED), 0);
  assert.equal(diveDamage(15 / 3.6), 0);
  const at = kmh => diveDamage(kmh / 3.6);
  assert.ok(at(30) > 0 && at(30) < 10, `30 km/h ${at(30)}`);
  assert.ok(at(60) > 40 && at(60) < 60, `60 km/h ${at(60)}`);
  assert.ok(at(40) < at(50) && at(50) < at(60) && at(60) < at(70), 'monotonic');
  assert.equal(at(200), 80, 'capped: a dive alone does not kill a healthy player');
});
