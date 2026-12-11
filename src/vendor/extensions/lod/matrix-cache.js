// Update-rate LOD for a three.js scene graph: compose a node's local matrix only when its position, rotation or scale
// changed, and multiply its world matrix only when that or its parent's changed.
//
// three.js walks the whole scene every frame (Object3D.updateMatrixWorld). Each node with `matrixAutoUpdate` composes its
// local matrix from position / quaternion / scale and flags its world matrix dirty, and the scene itself is such a node, so
// every frame forces every world matrix below it to be multiplied again: a parked car, a skeleton standing still and a
// shop sign cost the same as a moving bus. With the cache installed, a node whose transform is unchanged costs ten number
// comparisons; the world-matrix multiply runs for what moved and what hangs below it.
//
// Same results as three.js for every documented way of moving a node (position / rotation / quaternion / scale, lookAt,
// applyMatrix4, updateMatrix, matrixWorldNeedsUpdate, re-parenting, matrixWorldAutoUpdate switched off and on again). What it does not see: a `.matrix` written by hand on a
// node with `matrixAutoUpdate` off and no `matrixWorldNeedsUpdate = true` after it (three.js documents that flag for this),
// and a world matrix written by hand (three.js overwrites those too, a frame later).
//
// Skinned rigs (`markRig(root)`): while nothing under a marked root changed since the last walk (a pose not applied again,
// a seated driver), the rig is held: its bones keep their world matrices and its skeletons their bone texture (no
// multiply, no Skeleton.update, no upload), and the skinned meshes' bind inverses stay with them. three skins a vertex with
// meshWorld x bindMatrixInverse x boneWorld x boneInverse, so a held rig whose root moves draws exactly as if it had been
// walked: the pose relative to the mesh did not change. Anything hung under a bone (a hat) follows the root by the
// root's own move since the last walk. The first change under the root walks the whole rig again.
//
// Engine-free: pass three's Object3D (and Skeleton, for held bone textures). Opt in once at start-up:
// `installMatrixCache(THREE.Object3D, { Skeleton: THREE.Skeleton })`.

const INSTALLED = Symbol.for('gamesystems.lod.matrixCache');
/** Depth of `skipHidden` roots the current walk is inside (hidden nodes under them are not walked). */
let hiddenDepth = 0;

/** Stores the transform a node's local matrix was composed from (`composed` 1) or last seen at (0, a hand-kept matrix). */
function store(object, composed) {
  const cache = object._lodLocal ??= new Float64Array(11);
  const { position: p, quaternion: q, scale: s } = object;
  cache[0] = p.x; cache[1] = p.y; cache[2] = p.z;
  cache[3] = q._x; cache[4] = q._y; cache[5] = q._z; cache[6] = q._w;
  cache[7] = s.x; cache[8] = s.y; cache[9] = s.z;
  cache[10] = composed;
}

/** True when the node's transform differs from the stored one. */
function moved(cache, object) {
  const { position: p, quaternion: q, scale: s } = object;
  return cache[0] !== p.x || cache[1] !== p.y || cache[2] !== p.z ||
    cache[3] !== q._x || cache[4] !== q._y || cache[5] !== q._z || cache[6] !== q._w ||
    cache[7] !== s.x || cache[8] !== s.y || cache[9] !== s.z;
}

/** True when no node under `node` moved, changed parent or was flagged since the last walk. */
function still(node) {
  const children = node.children;
  for (let i = 0, l = children.length; i < l; i++) {
    const child = children[i], cache = child._lodLocal;
    if (cache === undefined || child._lodParent !== node || child.matrixWorldNeedsUpdate === true) return false;
    if (cache[10] !== (child.matrixAutoUpdate ? 1 : 0) || moved(cache, child)) return false;
    if (child._lodStale === true && child.matrixWorldAutoUpdate === true) return false;
    if (child._lodSkipped === true || !still(child)) return false;
  }
  return true;
}

/** After a full walk of a rig: the root's world, the skeletons drawn under it and the world of everything under a bone. */
function prime(rig, node, underBone) {
  const children = node.children;
  for (let i = 0, l = children.length; i < l; i++) {
    const child = children[i];
    if (child.isSkinnedMesh === true && child.skeleton && !rig.skeletons.includes(child.skeleton)) rig.skeletons.push(child.skeleton);
    if (underBone && child.isBone !== true) (child._lodHeldWorld ??= child.matrixWorld.clone()).copy(child.matrixWorld);
    prime(rig, child, underBone || child.isBone === true);
  }
}

/** A held rig whose root moved: meshes follow their parents, bones keep their worlds, what hangs under a bone moves by delta. */
function follow(node, delta, underBone, stats) {
  const children = node.children;
  for (let i = 0, l = children.length; i < l; i++) {
    const child = children[i];
    if (child.isBone === true) { follow(child, delta, true, stats); continue; }
    if (child.matrixWorldAutoUpdate === true) {
      if (underBone && child._lodHeldWorld !== undefined) child.matrixWorld.multiplyMatrices(delta, child._lodHeldWorld);
      else child.matrixWorld.multiplyMatrices(node.matrixWorld, child.matrix);
      if (stats) stats.multiplied++;
    }
    follow(child, delta, underBone, stats);
  }
}

/**
 * Hidden nodes under `root` (not `root` itself) are not walked while hidden, and are walked whole when shown again (an
 * interior shown only while ridden, a level of detail switched off). Only for subtrees where nothing reads the world
 * matrix of a hidden node directly (`getWorldPosition` and other `updateWorldMatrix` callers are fine).
 */
export function skipHidden(root, on = true) {
  root._lodSkipHidden = on;
  return root;
}

/** Marks `root` as a skinned rig the matrix cache may hold (bones and skeletons under it). Idempotent. */
export function markRig(root) {
  root._lodRig ??= { primed: false, drift: false, world0: null, delta: null, skeletons: [] };
  return root;
}

/** Ends holding `root` (its skeletons update again); the next walk is a full one. */
export function unmarkRig(root) {
  const rig = root._lodRig;
  if (!rig) return root;
  for (const skeleton of rig.skeletons) skeleton._lodHeld = false;
  delete root._lodRig;
  return root;
}

/**
 * Patches `Object3D.prototype` (`updateMatrix`, `updateMatrixWorld`) of the given three.js build, and with `Skeleton`
 * `Skeleton.prototype.update` (a held rig keeps its bone texture). Idempotent. Returns a function that restores the
 * original methods. `stats` (optional) counts per walk: `{ visited, composed, multiplied, held }`.
 */
export function installMatrixCache(Object3D, { stats = null, Skeleton = null } = {}) {
  const proto = Object3D.prototype;
  if (proto[INSTALLED]) return proto[INSTALLED];
  const compose = proto.updateMatrix, walk = proto.updateMatrixWorld;
  const boneUpdate = Skeleton?.prototype.update;
  if (Skeleton) {
    Skeleton.prototype.update = function update() {
      if (this._lodHeld !== true) boneUpdate.call(this);
    };
  }

  proto.updateMatrix = function updateMatrix() {
    compose.call(this);
    store(this, 1);
  };

  proto.updateMatrixWorld = function updateMatrixWorld(force) {
    if (hiddenDepth > 0 && this.visible === false) {
      this._lodSkipped = true;
      return;
    }
    if (stats) stats.visited++;
    // Shown again after being skipped: its parent may have moved meanwhile.
    if (this._lodSkipped === true) {
      this._lodSkipped = false;
      force = true;
    }
    const cache = this._lodLocal;
    if (this.matrixAutoUpdate) {
      // Composed from this very transform already: nothing to do (three composes again every frame).
      if (cache === undefined || cache[10] !== 1 || moved(cache, this)) {
        this.updateMatrix(); // flags the world matrix
        if (stats) stats.composed++;
      }
    } else if (cache === undefined || cache[10] !== 0 || moved(cache, this)) {
      // A node with a hand-kept matrix that applyMatrix4 / decompose moved: its world matrix follows, as three's walk would.
      store(this, 0);
      this.matrixWorldNeedsUpdate = true;
    }
    // A node moved under another parent (or seen for the first time) gets its world matrix from the new one.
    if (this._lodParent !== this.parent) {
      this._lodParent = this.parent;
      this.matrixWorldNeedsUpdate = true;
    }
    // `_lodStale`: a change arrived while `matrixWorldAutoUpdate` was off. three composes every frame, so it multiplies
    // as soon as the flag is back on; without the per-frame compose the cache has to remember the change.
    if (this.matrixWorldNeedsUpdate || force || (this._lodStale === true && this.matrixWorldAutoUpdate === true)) {
      if (this.matrixWorldAutoUpdate === true) {
        if (this.parent === null) this.matrixWorld.copy(this.matrix);
        else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
        this._lodStale = false;
        if (stats) stats.multiplied++;
      } else this._lodStale = true;
      this.matrixWorldNeedsUpdate = false;
      force = true;
    }
    const rig = this._lodRig;
    if (rig !== undefined) {
      if (rig.primed && still(this)) {
        // Held: `force` here means the root's world changed this walk (or a caller forced it).
        for (const skeleton of rig.skeletons) skeleton._lodHeld = true;
        if (force) {
          rig.delta.copy(rig.world0).invert().premultiply(this.matrixWorld);
          follow(this, rig.delta, false, stats);
          rig.drift = true;
        }
        if (stats) stats.held++;
        return;
      }
      // Bones held while the root moved are where the root was: walk them all again.
      if (rig.drift) force = true;
      for (const skeleton of rig.skeletons) skeleton._lodHeld = false;
    }
    const children = this.children;
    if (this._lodSkipHidden === true) {
      hiddenDepth++;
      try {
        for (let i = 0, l = children.length; i < l; i++) children[i].updateMatrixWorld(force);
      } finally {
        hiddenDepth--;
      }
    } else for (let i = 0, l = children.length; i < l; i++) children[i].updateMatrixWorld(force);
    if (rig !== undefined) {
      rig.skeletons.length = 0;
      prime(rig, this, false);
      (rig.world0 ??= this.matrixWorld.clone()).copy(this.matrixWorld);
      rig.delta ??= this.matrixWorld.clone();
      rig.primed = true;
      rig.drift = false;
    }
  };

  const uninstall = () => {
    if (Skeleton) Skeleton.prototype.update = boneUpdate;
    proto.updateMatrix = compose;
    proto.updateMatrixWorld = walk;
    delete proto[INSTALLED];
  };
  proto[INSTALLED] = uninstall;
  return uninstall;
}
