import * as THREE from 'three';
import { worldToPose } from '../../vendor/extensions/character-cc/vendor/cc/animation/canonical.js';

export function poseSeated(character, driving = false) {
  const heads = character.restHeads();
  const world = {};
  const rest = new THREE.Vector3(), bone = new THREE.Vector3(), direction = new THREE.Vector3(), rotation = new THREE.Quaternion();
  for (const [side, sign] of [['left', 1], ['right', -1]]) {
    for (const [joint, end, vector] of [
      ['UpperLeg', 'LowerLeg', [sign * .1, .14, 1]],
      ['LowerLeg', 'Foot', [0, -.61, .79]],
      ['UpperArm', 'LowerArm', driving ? [sign * .16, -.82, .59] : [sign * .12, -.98, .16]],
      ['LowerArm', 'Hand', driving ? [-sign * .34, .19, 1] : [-sign * .12, -.12, .98]],
    ]) {
      const id = side + joint;
      rest.fromArray(heads[side + end]).sub(bone.fromArray(heads[id])).normalize();
      direction.fromArray(vector).normalize();
      world[id] = rotation.setFromUnitVectors(rest, direction).toArray();
    }
  }
  character.applyPose({ joints: worldToPose(world) });
  return new THREE.Vector3(0, -heads.hips[1] - .12, 0);
}
