// One-object convenience: surface + beds + splashes + underwater camera, wired to a water world.
//
//   const visuals = createWaterVisuals({ THREE, scene, camera, renderer, world });
//   await visuals.prewarm();                     // during loading: compiles every water program
//   visuals.beds.apply(sandMaterial, { level }); // before the first render of each bed / shore material
//   each frame (after world.step):  visuals.keepCameraClear(camera, 0.3, diving ? -1 : 0)   // after the camera rig
//                                   visuals.update(dt)
//                                   visuals.applyFog(scene.fog)   // after the game's own fog: underwater fog
//   visuals.setLighting({ sunDirection, sunColor, sky, horizon })  // after the game's time-of-day lighting
// Events (world.emit): water:camera { underwater, depth, body } when the camera crosses the surface (audio lowpass hook).
import { createWaterSurface, WATER_LOOK } from './three-surface.js';
import { createBedMaterials, createBedGeometry } from './three-bed.js';
import { createSplashes, createUnderwaterBackdrop, createUnderwaterOverlay } from './three-effects.js';

export function createWaterVisuals({ THREE, scene = null, camera, renderer = null, world, looks = {}, surface: surfaceOptions = {} } = {}) {
  const surface = createWaterSurface({ THREE, world, scene, looks, ...surfaceOptions });
  const beds = createBedMaterials({ THREE, world });
  const splashes = createSplashes({ THREE, world });
  const overlay = createUnderwaterOverlay({ THREE });
  const backdrop = createUnderwaterBackdrop({ THREE });
  const group = new THREE.Group();
  group.name = 'WaterVisuals';
  group.add(surface.group, splashes.mesh, overlay.mesh, backdrop.mesh);
  scene?.add(group);
  let underwater = false, cameraDepth = 0, cameraBody = null;
  // keepCameraClear: where the rig put the camera, where it was moved to, and which side of the surface it keeps to
  const intended = new THREE.Vector3(), applied = new THREE.Vector3();
  let clearSide = 0, clearApplied = false;
  const fogSaved = { color: new THREE.Color(), near: 0, far: 0, density: 0 };
  const tint = new THREE.Color(), fogColor = new THREE.Color(), shallow = new THREE.Color();
  const lookOf = (body) => ({ ...(WATER_LOOK[body?.style] ?? WATER_LOOK.sea), ...(looks[body?.style] ?? {}) });

  function setQuality(tier = world.quality) {
    surface.setQuality(tier);
    beds.setQuality();
    splashes.setQuality();
  }
  setQuality();

  /**
   * Keeps the camera out of the waterline band. A camera a few centimetres under (or over) the moving surface has the
   * surface cut by its near plane: half the view shows the sky, half the underwater fog, with a seam between them.
   * Within `band` metres of the surface the camera moves to the side `prefer` names (-1 under, for a diver; +1 over,
   * for a swimmer at the surface) or, with 0, to the side it was on (hysteresis, so it never flickers) until the rig
   * takes it past the band. Only y changes. The rig's own position is remembered, so a rig that does not rewrite the
   * camera every frame never inherits the offset. Returns the shift.
   */
  function keepCameraClear(cam = camera, band = 0.3, prefer = 0) {
    if (!cam) return 0;
    const p = cam.position;
    if (!(clearApplied && p.equals(applied))) intended.copy(p);
    const depth = world.immersion([intended.x, intended.y, intended.z]);
    let y = intended.y;
    if (!Number.isFinite(depth)) clearSide = 0;
    else if (depth > band) clearSide = -1;
    else if (depth < -band) clearSide = 1;
    else {
      if (prefer) clearSide = Math.sign(prefer);
      else if (!clearSide) clearSide = depth > 0 ? -1 : 1;
      y = intended.y + (clearSide < 0 ? depth - band : depth + band);
    }
    if (p.y !== y) { p.y = y; cam.updateMatrixWorld(); }
    applied.copy(p);
    clearApplied = true;
    return y - intended.y;
  }

  function update(dt = 0, cam = camera) {
    surface.update(cam, dt);
    beds.update();
    splashes.update(cam);
    if (!cam) return;
    const p = cam.position;
    const immersion = world.immersion([p.x, p.y, p.z]);
    const now = immersion > 0.02;
    cameraDepth = Number.isFinite(immersion) ? immersion : -Infinity;
    if (now !== underwater) {
      underwater = now;
      cameraBody = now ? world.bodyAt(p.x, p.z) : null;
      surface.setUnderwater(now);
      world.emit('water:camera', { underwater: now, depth: cameraDepth, body: cameraBody?.id ?? null });
    }
    if (underwater) {
      const look = lookOf(cameraBody);
      shallow.set(look.shallow);
      tint.set(look.deep).lerp(shallow, 0.35);
      fogColor.set(look.deep).lerp(shallow, 0.25);
      overlay.set(true, { tint, strength: 0.42 + 0.3 * Math.min(1, cameraDepth / 8), time: world.time % 3600 });
      backdrop.set(true, fogColor);
    } else { overlay.set(false); backdrop.set(false); }
  }

  return {
    group, surface, beds, splashes, overlay, backdrop,
    get underwater() { return underwater; },
    get cameraDepth() { return cameraDepth; },
    update, setQuality, keepCameraClear,
    setLighting: (options) => {
      surface.setLighting(options);
      if (options?.sunColor !== undefined) beds.setSun(options.sunStrength ?? 1, options.sunColor);
      else if (options?.sunStrength !== undefined) beds.setSun(options.sunStrength);
    },
    /** Mutates the scene fog while the camera is under water (call after the game's own fog update every frame). */
    applyFog(fog) {
      if (!fog || !underwater) return false;
      const look = lookOf(cameraBody);
      fogSaved.color.copy(fog.color);
      fog.color.copy(fogColor);
      const visibility = Math.max(3, 26 / (look.clarity ?? 1) - Math.min(10, cameraDepth));
      if (fog.isFogExp2) fog.density = 2.2 / visibility;
      else { fog.near = 0.2; fog.far = visibility; }
      return true;
    },
    bedGeometry: (options) => createBedGeometry({ THREE, world, ...options }),
    /** Compiles every water program (call during loading, like the weather precipitation prewarm). */
    async prewarm(target = renderer, cam = camera) {
      if (!target?.compile && !target?.compileAsync) return;
      const hidden = [];
      group.traverse(o => { if (!o.visible) { hidden.push(o); o.visible = true; } });
      const wasUnder = underwater;
      try {
        const root = scene ?? group;
        await (target.compileAsync ? target.compileAsync(root, cam) : target.compile(root, cam));
      } finally {
        for (const o of hidden) o.visible = false;
        surface.setUnderwater(wasUnder);
      }
    },
    dispose() {
      surface.dispose(); splashes.dispose(); overlay.dispose(); backdrop.dispose();
      scene?.remove(group);
    },
  };
}
