// One-object convenience: surface + beds + splashes + underwater camera, wired to a water world.
//
//   const visuals = createWaterVisuals({ THREE, scene, camera, renderer, world });
//   await visuals.prewarm();                     // during loading: compiles every water program
//   visuals.beds.apply(sandMaterial, { level }); // before the first render of each bed / shore material
//   each frame (after world.step):  visuals.update(dt)
//                                   visuals.applyFog(scene.fog)   // after the game's own fog: underwater fog
//   visuals.setLighting({ sunDirection, sunColor, sky, horizon })  // after the game's time-of-day lighting
// Events (world.emit): water:camera { underwater, depth, body } when the camera crosses the surface (audio lowpass hook).
import { createWaterSurface, WATER_LOOK } from './three-surface.js';
import { createBedMaterials, createBedGeometry } from './three-bed.js';
import { createSplashes, createUnderwaterOverlay } from './three-effects.js';

export function createWaterVisuals({ THREE, scene = null, camera, renderer = null, world, looks = {}, surface: surfaceOptions = {} } = {}) {
  const surface = createWaterSurface({ THREE, world, scene, looks, ...surfaceOptions });
  const beds = createBedMaterials({ THREE, world });
  const splashes = createSplashes({ THREE, world });
  const overlay = createUnderwaterOverlay({ THREE });
  const group = new THREE.Group();
  group.name = 'WaterVisuals';
  group.add(surface.group, splashes.mesh, overlay.mesh);
  scene?.add(group);
  let underwater = false, cameraDepth = 0, cameraBody = null;
  const fogSaved = { color: new THREE.Color(), near: 0, far: 0, density: 0 };
  const tint = new THREE.Color();

  function setQuality(tier = world.quality) {
    surface.setQuality(tier);
    beds.setQuality();
    splashes.setQuality();
  }
  setQuality();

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
      const look = { ...(WATER_LOOK[cameraBody?.style] ?? WATER_LOOK.sea), ...(looks[cameraBody?.style] ?? {}) };
      tint.set(look.deep).lerp(new THREE.Color(look.shallow), 0.35);
      overlay.set(true, { tint, strength: 0.42 + 0.3 * Math.min(1, cameraDepth / 8), time: world.time % 3600 });
    } else overlay.set(false);
  }

  return {
    group, surface, beds, splashes, overlay,
    get underwater() { return underwater; },
    get cameraDepth() { return cameraDepth; },
    update, setQuality,
    setLighting: (options) => {
      surface.setLighting(options);
      if (options?.sunColor !== undefined) beds.setSun(options.sunStrength ?? 1, options.sunColor);
      else if (options?.sunStrength !== undefined) beds.setSun(options.sunStrength);
    },
    /** Mutates the scene fog while the camera is under water (call after the game's own fog update every frame). */
    applyFog(fog) {
      if (!fog || !underwater) return false;
      const look = { ...(WATER_LOOK[cameraBody?.style] ?? WATER_LOOK.sea), ...(looks[cameraBody?.style] ?? {}) };
      fogSaved.color.copy(fog.color);
      fog.color.set(look.deep).lerp(new THREE.Color(look.shallow), 0.25);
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
      surface.dispose(); splashes.dispose(); overlay.dispose();
      scene?.remove(group);
    },
  };
}
