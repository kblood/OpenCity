// An environment map from the sky, for scene.environment: car paint, chrome and glass reflect the sky the player sees, and
// physically based materials take their skylight from it (blue from above, the ground's colour from below).
//
// The sky is drawn into a small cube render target by a second dome (three-dome.js, without stars and without the sun's
// disc: the directional light already draws the sun's highlight). Re-baking is amortised: `update()` draws at most
// `facesPerFrame` cube faces a frame and hands the finished cube to three's PMREM (WebGLCubeUVMaps re-filters a render
// target texture in place when its pmremVersion moves), so the texture object, its size and so every program that samples
// it stay the same: no relink, no new allocation, just one frame with a small blur pass when a bake completes.
//
//   const env = createSkyEnvironment({ THREE, renderer, size: 128 });
//   scene.environment = env.texture;
//   env.bakeNow(state);                               // at start-up (before warming the programs)
//   if (env.update(state)) requestRender();           // per frame: true while a bake is in progress
import { envChanged, envSignature } from './core.js';
import { createSkyDome } from './three-dome.js';

/**
 * size: cube face size (power of two; 64 or 128 is plenty for a sky). facesPerFrame: the amortisation (1: a bake takes 6
 * frames plus the filtering frame). features: what the env's dome draws (default: gradient, glow and clouds; no stars,
 * no disc). thresholds: envChanged options (how far the sky may drift before a rebake).
 */
export function createSkyEnvironment({ THREE, renderer, size = 128, facesPerFrame = 1, features = null, thresholds = undefined } = {}) {
  if (!THREE || !renderer) throw new TypeError('createSkyEnvironment needs THREE and a renderer');
  const target = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false, depthBuffer: false });
  target.texture.name = 'Sky environment';
  const dome = createSkyDome({ THREE, features: features ?? { sun: true, moon: false, stars: false, clouds: 2 }, renderOrder: 0 });
  // The env dome is drawn on its own: no depth test, and no sun disc radiance (glow only).
  dome.material.depthTest = false;
  dome.material.side = THREE.DoubleSide; // the cube faces flip x (negative fov): draw either winding
  dome.uniforms.skyDisc.value.x = 0;
  const scene = new THREE.Scene();
  scene.add(dome.mesh);
  // three's own cube camera, for its face cameras (orientation and the negative fov of its cube convention); one face is
  // drawn at a time with its child camera.
  const cube = new THREE.CubeCamera(0.1, 10, target);
  cube.updateMatrixWorld();
  let baked = null, pending = null, face = 6, state = null, bakes = 0, faceDraws = 0;

  function drawFace(i) {
    if (cube.coordinateSystem !== renderer.coordinateSystem) {
      cube.coordinateSystem = renderer.coordinateSystem;
      cube.updateCoordinateSystem();
      cube.updateMatrixWorld(true);
    }
    const camera = cube.children[i];
    const previous = renderer.getRenderTarget(), activeFace = renderer.getActiveCubeFace(), activeLevel = renderer.getActiveMipmapLevel();
    const xr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    // The cube holds linear radiance: no tone mapping on the way in (the material reads toneMapped per target).
    renderer.setRenderTarget(target, i);
    renderer.render(scene, camera);
    renderer.setRenderTarget(previous, activeFace, activeLevel);
    renderer.xr.enabled = xr;
    faceDraws++;
  }

  function finish() {
    target.texture.needsPMREMUpdate = true;
    baked = pending;
    pending = null;
    bakes++;
  }

  const api = {
    /** The texture to set as scene.environment (a cube render target; three filters it to PMREM on use). */
    texture: target.texture,
    dome, size,
    get baking() { return face < 6; },
    /** The state `update` last saw. */
    get state() { return state; },
    stats() { return { size, bakes, faceDraws, baking: face < 6 }; },
    /** Apply a sky state to the env dome (same fields as SkyDome.update). */
    setState(next) {
      state = next;
      dome.update({ ...next, sunRadiance: 0 });
      return api;
    },
    /** Bake all six faces now (start-up, a teleport, a tier change). */
    bakeNow(next = state) {
      if (next) api.setState(next);
      pending = envSignature(state ?? {});
      for (let i = 0; i < 6; i++) drawFace(i);
      face = 6;
      finish();
      return api;
    },
    /**
     * Per frame. Starts a bake when the sky has drifted past the thresholds since the last one, then draws
     * `facesPerFrame` faces a frame. While a bake runs the env dome keeps the state the bake started with, so the six
     * faces agree. Returns true while a bake is in progress (the frame after it completes included: render it).
     */
    update(next) {
      if (face >= 6) {
        if (!next) return false;
        const signature = envSignature(next);
        if (!envChanged(baked, signature, thresholds)) return false;
        api.setState(next);
        pending = signature;
        face = 0;
      }
      for (let n = 0; n < facesPerFrame && face < 6; n++) drawFace(face++);
      if (face >= 6) finish();
      return true;
    },
    dispose() {
      dome.dispose();
      target.dispose();
    },
  };
  return api;
}
