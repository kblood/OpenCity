import * as THREE from 'three';

export const materialsOf = node => Array.isArray(node.material) ? node.material : node.material ? [node.material] : [];

// Glass that faces the sky (a raked windshield or rear window, a glass roof) mirrors it: real glass at that angle reads as a pale,
// nearly opaque sheet from chase height, not as a hole onto the seats. Model-agnostic: it follows each pixel's surface normal, so a
// car with a short roof and a long, flat backlight no longer reads open-topped, while side windows keep the occupants visible.
// One shader variant shared by every pane. `sky` is the daytime default of the mirrored sky (linear RGB).
export const SKY_GLASS = Object.freeze({ opacity: 0.84, from: 0.3, to: 0.8, sky: '0.50, 0.60, 0.68', mix: 0.42 });

// The sky the panes mirror, one uniform for every pane. A fixed daytime sky lit the windscreens as pale sheets at night (OpenCity
// M1-E blind review 1: a windscreen at 135/255 above a body at 15/255 at 22:00). A host with a day/night sky sets it each time its
// sky changes (`setSkyGlass`, or `setSkyGlassFromHemisphere`); a uniform write, nothing compiles.
const skyGlassColor = { value: new THREE.Color(...SKY_GLASS.sky.split(',').map(Number)) };
export function setSkyGlass(r, g, b) { skyGlassColor.value.setRGB(r, g, b); }
// A HemisphereLight's sky radiance (its irradiance, colour x intensity, over pi), tinted to the default's blue: at the default's
// noon (a pale cyan sky at intensity ~2.15) it gives the default back, at night it follows the dark sky down.
export const SKY_GLASS_TINT = Object.freeze([0.98, 1.02, 1.14]);
export function setSkyGlassFromHemisphere(light, tint = SKY_GLASS_TINT) {
  const k = light.intensity / Math.PI;
  setSkyGlass(light.color.r * k * tint[0], light.color.g * k * tint[1], light.color.b * k * tint[2]);
}
export const skyGlassSky = () => skyGlassColor.value;

export function skyGlass(material) {
  if (Object.hasOwn(material, 'clone')) return;
  // The scratch and damage layers clone each pane before patching it, and Material.copy drops shader hooks, so a clone re-applies them.
  material.clone = function () {
    const copy = Object.getPrototypeOf(this).clone.call(this);
    skyGlass(copy);
    return copy;
  };
  material.customProgramCacheKey = () => 'vehicle-sky-glass';
  material.onBeforeCompile = shader => {
    shader.uniforms.uVehicleSkyGlass = skyGlassColor;
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      uniform vec3 uVehicleSkyGlass;`).replace('#include <opaque_fragment>', `
      float skyFacing = smoothstep(${SKY_GLASS.from.toFixed(2)}, ${SKY_GLASS.to.toFixed(2)},
        dot(normalize(normal), normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz)));
      outgoingLight = mix(outgoingLight, uVehicleSkyGlass, skyFacing * ${SKY_GLASS.mix.toFixed(2)});
      diffuseColor.a = mix(diffuseColor.a, ${SKY_GLASS.opacity.toFixed(2)}, skyFacing);
      #include <opaque_fragment>`);
  };
}

/** Materials inside a car that its glass does not show from afar (the seats and dash do, as the dark shapes behind the panes). */
export const CABIN = /^(?:Carpet|Headliner|Gauge|Display|Engine|Reservoir|Cargo_Floor|Cargo_Liner)/;

/**
 * Prepares a freshly loaded vehicle GLB in place: the far-LOD window pane, the paint metalness cap, and the transmission-to-alpha
 * conversion with the tinted near glass. Returns the set of GPU resources (geometries, materials, textures) the file owns, so the
 * renderer can dispose them. `batched` (the instanced path is on) also stops distant meshes casting shadows. `distant` is true for the `_low` and `_lod1`/`_lod2` files.
 */
export function prepareVehicleSource(scene, { distant, flags, batched = false, cabin = true }) {
  const owned = new Set();
  let farGlass;
  scene.traverse(node => {
    if (!node.isMesh) return;
    // `cabin: false` (the furthest mesh level) leaves out what only shows up close: carpet, headliner, screens, the engine bay
    // and a box body's load floor. The nodes stay (attach points); their meshes do not draw.
    if (!cabin && materialsOf(node).every(material => CABIN.test(material.name ?? ''))) node.visible = false;
    if (batched && distant) node.castShadow = false; // batched far cars cast no shadow (the instanced draws are shadowless)
    owned.add(node.geometry);
    // The far LOD bakes its windows as opaque dark panes (a shared atlas or a flat Glass_Dark), which hides the driver and
    // passengers seated behind them. A dark see-through pane keeps the look at a distance and lets the occupants show.
    if (flags.farGlass && /^Glass_/.test(node.name) && !materialsOf(node).some(material => material.transparent || material.transmission)) {
      farGlass ??= new THREE.MeshStandardMaterial({ name: 'Glass_Far', color: '#10171c', roughness: 0.12, metalness: 0,
        transparent: true, opacity: 0.38, depthWrite: false });
      node.material = farGlass;
    }
    for (const material of materialsOf(node)) {
      owned.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) owned.add(value);
      if (material.name === 'Paint' || material.name.startsWith('Paint_DeepPetrol')) {
        material.metalness = Math.min(0.52, material.metalness);
      }
      if (!material.transmission) continue;
      material.transmission = 0;
      material.transparent = true;
      material.opacity = 0.28;
      material.depthWrite = false;
      // A pane is one layer: three's back-then-front pass for double-sided transparents bought nothing here and re-picked
      // the shader program twice per pane per frame (OpenCity P1 profile: the largest single CPU cost in the render loop).
      material.forceSinglePass = true;
      material.metalness = 0;
      // Every mesh level tints its panes alike: a `_lod1` pane left at the file's pale transmission colour lit up the windscreen
      // as the car switched level (L1-perf).
      if (flags.nearGlass && /^Glass(?:_|$)/.test(material.name)) {
        // Keep the dielectric highlight while alpha blending leaves the occupants readable.
        material.color.set('#263b4a');
        material.opacity = 0.55;
        material.roughness = 0.15;
        material.specularColor.set('#d0e3f0');
      }
      // Mid-distance LODs (a `_low`, a `_lod1`) still show the cabin, so their raked panes mirror the sky too.
      if (flags.nearGlass && /^Glass(?:_|$)/.test(material.name)) skyGlass(material);
    }
  });
  return owned;
}
