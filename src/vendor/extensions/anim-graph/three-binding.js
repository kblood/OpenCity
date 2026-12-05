// GameSystems anim-graph extension: three.js binding. Writes a flat pose onto a character that implements the humanoid
// character contract (humanoid/contract.js: root, humanoid, applyPose) and places its root. With a createHumanoid()
// humanoid (character-cc, character-vrm) it writes bone quaternions directly - the same math as humanoid applyPose
// (restLocal * restWorld^-1 * delta * restWorld, deltas of skipped canonical joints folded into the next present one)
// without allocating; other characters get character.applyPose(toCanonical(pose)).
import { JOINT_INDEX } from './skeleton.js';
import { toCanonical, canonicalTarget } from './pose.js';
import { qmul, qmulConjA, qnorm, qident, qrot } from './math.js';

export function bindCharacter(character, { scale = 1 } = {}) {
  const h = character.humanoid;
  const fast = !!(h && h.bones && h.restLocal && h.restWorld && h._fold);
  const entries = [];
  if (fast) for (const [j, bone] of Object.entries(h.bones)) {
    entries.push({ bone, fold: Int16Array.from(h._fold[j].map(n => JOINT_INDEX[n])),
      restLocal: Float32Array.from(h.restLocal[j]), restWorld: Float32Array.from(h.restWorld[j]) });
  }
  const d = new Float32Array(4), t = new Float32Array(4), off = new Float32Array(3), canon = fast ? null : canonicalTarget();
  return {
    fast,
    /** Write the pose to the bones. */
    apply(pose) {
      if (!fast) { character.applyPose(toCanonical(pose, canon)); return; }
      for (let e = 0; e < entries.length; e++) {
        const E = entries[e], f = E.fold;
        qident(d, 0);
        let any = false;
        for (let k = 0; k < f.length; k++) {
          const o = f[k] * 4, q = pose.q;
          if (q[o] === 0 && q[o + 1] === 0 && q[o + 2] === 0) continue;
          qmul(d, 0, d, 0, q, o); any = true;
        }
        if (!any) { E.bone.quaternion.set(E.restLocal[0], E.restLocal[1], E.restLocal[2], E.restLocal[3]); continue; }
        // local = restLocal * conj(restWorld) * d * restWorld
        qmul(t, 0, d, 0, E.restWorld, 0);
        qmulConjA(t, 0, E.restWorld, 0, t, 0);
        qmul(t, 0, E.restLocal, 0, t, 0);
        qnorm(t, 0);
        E.bone.quaternion.set(t[0], t[1], t[2], t[3]);
      }
    },
    /** Place the character root: world position + quaternion of the animation root, plus the pose's pelvis offset. */
    place(position, quaternion, pose) {
      const r = character.root;
      off[0] = pose.root[0] * scale; off[1] = pose.root[1] * scale; off[2] = pose.root[2] * scale;
      qrot(off, 0, quaternion, 0, off, 0);
      r.position.set(position[0] + off[0], position[1] + off[1], position[2] + off[2]);
      r.quaternion.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
      if (scale !== 1) r.scale.setScalar(scale);
    },
  };
}
