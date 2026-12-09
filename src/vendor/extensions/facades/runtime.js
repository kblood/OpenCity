// The facade system a game holds: shared uniforms, per-tier settings, the atlas, and helpers to patch materials and
// attach the per-instance attributes to instanced batches. Tier and lighting changes are uniform writes only.
import { fallbackTextures, loadFacadeAtlas, textureBytes } from './loader.js';
import { KIND_CARDS, LAYERS, ROOMS } from './materials.js';
import { ATTRIBUTES, STRIDE, packFacade } from './params.js';
import { patchFacadeMaterial } from './shader.js';

/**
 * Per-tier look. parallax: interior-mapped rooms (else a flat baked picture of the room); normal: normal-map strength
 * (0 skips the fetch); wear: weathering strength; materials/rooms/signs: texture size of the layers, room cards and sign
 * lettering.
 */
export const FACADE_TIERS = Object.freeze({
  HIGH: Object.freeze({ parallax: 1, normal: 1, wear: 1, materials: 512, rooms: 512, signs: 512, anisotropy: 8 }),
  MEDIUM: Object.freeze({ parallax: 1, normal: 1, wear: 1, materials: 512, rooms: 256, signs: 512, anisotropy: 8 }),
  LOW: Object.freeze({ parallax: 0, normal: 0.7, wear: 1, materials: 256, rooms: 256, signs: 256, anisotropy: 4 }),
  MINIMAL: Object.freeze({ parallax: 0, normal: 0, wear: 0.8, materials: 128, rooms: 128, signs: 256, anisotropy: 2 }),
});

/** The uniform set every patched material shares (pass the same object to every patch). */
export function createFacadeUniforms(THREE) {
  const fallback = fallbackTextures(THREE, { layers: LAYERS.length, rooms: ROOMS.length });
  const grey = 0.5; // linear value of the fallback albedo (sRGB 188)
  return {
    fcAlbedo: { value: fallback.albedo },
    fcNormal: { value: fallback.normal },
    fcRooms: { value: fallback.rooms },
    fcSigns: { value: fallback.signs },
    fcLayer: { value: LAYERS.map(() => new THREE.Vector4(0.5, 1, 1, 0)) },
    fcMean: { value: LAYERS.map(() => new THREE.Vector3(grey, grey, grey)) },
    fcKind: { value: KIND_CARDS.map(([first, count]) => new THREE.Vector2(Math.max(first, 0), Math.max(count, 1))) },
    fcTier: { value: new THREE.Vector4(1, 1, 1, 0) },
    fcLight: { value: new THREE.Vector4(0, 0.22, 1.4, 1) },
    fcCard: { value: new THREE.Vector4(1, ROOMS.length, 0, 0) },
    fcSign: { value: new THREE.Vector4(0, 8, 0, 0) },
    fcZenith: { value: new THREE.Color(0.32, 0.48, 0.72) },
    fcHorizon: { value: new THREE.Color(0.68, 0.76, 0.84) },
    fcGround: { value: new THREE.Color(0.16, 0.16, 0.16) },
    fallback,
  };
}

/** Four InstancedBufferAttributes from a packed Float32Array (count x STRIDE, params.js packFacade). */
export function facadeAttributes(THREE, packed) {
  const count = packed.length / STRIDE;
  return ATTRIBUTES.map((name, a) => {
    const data = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) for (let k = 0; k < 4; k++) data[i * 4 + k] = packed[i * STRIDE + a * 4 + k];
    return [name, new THREE.InstancedBufferAttribute(data, 4)];
  });
}

/**
 * @param {object} options
 * @param {object} options.THREE three.js namespace
 * @param {string} options.baseUrl folder holding manifest.json and the strips
 * @param {string} [options.tier] starting tier; it also picks the texture size, which later tier steps keep (a texture
 *   swap would upload tens of MB mid-game; call reload() from a settings change instead)
 */
export function createFacades({ THREE, baseUrl, tier = 'HIGH', renderer = null }) {
  const uniforms = createFacadeUniforms(THREE);
  const { fallback, ...shared } = uniforms;
  let settings = FACADE_TIERS[tier] ?? FACADE_TIERS.HIGH;
  let loaded = null, loading = null, textureTier = tier;
  const patched = new Set();

  function applyTier() {
    uniforms.fcTier.value.set(settings.parallax, settings.normal, settings.wear, 0);
  }
  applyTier();

  async function load(forTier = textureTier) {
    const wanted = FACADE_TIERS[forTier] ?? settings;
    const atlas = await loadFacadeAtlas({ THREE, baseUrl, materialSize: wanted.materials, roomSize: wanted.rooms, signSize: wanted.signs,
      anisotropy: wanted.anisotropy });
    atlas.manifest.layers.forEach((layer, index) => {
      if (layer.id !== LAYERS[index]) throw new Error(`facades: atlas layer ${index} is ${layer.id}, the shader expects ${LAYERS[index]}`);
      uniforms.fcLayer.value[index].set(1 / layer.metres[0], layer.tint, layer.normal, layer.metal ?? (layer.id === 'metal-rib' ? 0.35 : 0));
      uniforms.fcMean.value[index].set(...layer.mean);
    });
    const previous = loaded;
    uniforms.fcAlbedo.value = atlas.textures.albedo;
    uniforms.fcNormal.value = atlas.textures.normal;
    if (atlas.textures.rooms) {
      atlas.rooms.forEach((room, index) => {
        if (room.id !== ROOMS[index]?.id) throw new Error(`facades: room card ${index} is ${room.id}, expected ${ROOMS[index]?.id}`);
      });
      uniforms.fcRooms.value = atlas.textures.rooms;
      uniforms.fcCard.value.set(atlas.textures.rooms.image.width, atlas.rooms.length, 0, 0);
    }
    if (atlas.textures.signs) {
      uniforms.fcSigns.value = atlas.textures.signs;
      uniforms.fcSign.value.set(atlas.signs.length, atlas.manifest.signAspect ?? 8, 0, 0);
    } else {
      uniforms.fcSigns.value = fallback.signs;
      uniforms.fcSign.value.x = 0;
    }
    if (renderer) for (const texture of Object.values(atlas.textures)) if (texture) renderer.initTexture(texture);
    loaded = atlas;
    textureTier = forTier;
    if (previous) for (const texture of Object.values(previous.textures)) texture?.dispose();
    return api.stats();
  }

  const api = {
    uniforms: shared,
    /** Load (or reload, for a new tier) the atlas; resolves to stats(). Until then the fallbacks draw. */
    load(forTier) {
      loading = load(forTier).finally(() => { loading = null; });
      return loading;
    },
    get ready() { return Boolean(loaded); },
    /** Tier step: uniforms only. Textures stay at the size they were loaded at. */
    setQuality(next) {
      settings = FACADE_TIERS[next] ?? settings;
      applyTier();
    },
    /**
     * Light for this frame. night: 0 day .. 1 full night; daylight: how bright rooms look from outside by day;
     * zenith/horizon/ground: what the glass reflects (THREE.Color or [r, g, b], linear).
     */
    setLighting({ night = 0, daylight = 0.22, lamps = 1.4, reflection = 1, zenith, horizon, ground } = {}) {
      uniforms.fcLight.value.set(night, daylight, lamps, reflection);
      const set = (uniform, value) => { if (value) Array.isArray(value) ? uniform.value.setRGB(...value) : uniform.value.copy(value); };
      set(uniforms.fcZenith, zenith);
      set(uniforms.fcHorizon, horizon);
      set(uniforms.fcGround, ground);
    },
    /** Patch a MeshStandardMaterial to draw facades (before other onBeforeCompile hooks that extend its cache key). */
    patch(material) {
      patchFacadeMaterial(material, shared);
      patched.add(material);
      return material;
    },
    /**
     * Give an InstancedMesh its facade attributes. `specs` is one spec (or null) per instance, or a packed
     * Float32Array. The mesh needs its own geometry (clone a shared one first).
     */
    attach(mesh, specs) {
      const count = mesh.count ?? mesh.instanceMatrix.count;
      const packed = specs instanceof Float32Array ? specs : new Float32Array(count * STRIDE);
      if (!(specs instanceof Float32Array)) specs.forEach((spec, index) => packFacade(packed, index * STRIDE, spec));
      for (const [name, attribute] of facadeAttributes(THREE, packed)) mesh.geometry.setAttribute(name, attribute);
      return mesh;
    },
    stats() {
      return {
        tier: Object.keys(FACADE_TIERS).find(key => FACADE_TIERS[key] === settings) ?? null,
        textureTier, ready: Boolean(loaded), loading: Boolean(loading), materials: patched.size,
        textureBytes: loaded ? loaded.bytes : 0, layerSize: loaded?.size ?? 0,
        roomSize: loaded?.textures.rooms?.image.width ?? 0, rooms: loaded?.rooms?.length ?? 0,
        signSize: loaded?.textures.signs?.image.width ?? 0, signs: loaded?.signs?.length ?? 0,
      };
    },
    dispose() {
      if (loaded) for (const texture of Object.values(loaded.textures)) texture?.dispose();
      for (const texture of Object.values(fallback)) texture?.dispose?.();
      loaded = null;
    },
  };
  return api;
}

export { textureBytes };
