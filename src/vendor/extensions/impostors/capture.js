// Capture: renders a model's albedo and its normals into a two-target atlas, one view per tile. Shared by the octahedral
// (cars, props) and yaw-ring (people) impostors. Adapted from three.ez octahedral-impostor's createTextureAtlas and its atlas
// shaders (MIT, Copyright (c) 2025 Andrea Gargaro; see LICENSE-NOTES.md), changed to:
//   - write normals in the model's own frame (not the capture camera's), so an impostor is lit in the scene like the model;
//   - write a part class into the normal target's alpha (1-3: tint slots such as car paint, 4: lamp), so one bake serves
//     every paint colour and lamps can glow at night, with the part's roughness packed beside it (`packPart`), so glass,
//     chrome and paint keep their sheen next to matte rubber;
//   - capture see-through parts (glass) as the sky-lit panes they read as from outside (no environment reflection here);
//   - capture skinned and morphed meshes (people), opaque, with an alpha cut-out.
import * as THREE from 'three';

/** Part classes written into the normal target's alpha (with the roughness, see IMPOSTOR_PART_GLSL). */
export const PART = Object.freeze({ PLAIN: 0, TINT: 1, TINT_B: 2, TINT_C: 3, LAMP: 4 });
/**
 * A TINT part is captured at this grey, not white, and the impostor multiplies by tint / TINT_BASE. The albedo atlas is
 * mip-mapped but the part classes are not (they cannot be filtered), so at a distance a texel classed plain can hold some
 * filtered paint: grey there reads as a trim edge, where white read as a bright speck.
 */
export const TINT_BASE = 0.5;

/** GLSL: unpacks the normal target's alpha into the part class and the roughness (0..1). */
export const IMPOSTOR_PART_GLSL = /* glsl */`
vec2 impostorPart(float alpha) {
  float packed = floor(alpha * 255.0 + 0.5);
  return vec2(floor(packed / 32.0), mod(packed, 32.0) / 31.0);
}`;

const vertexShader = /* glsl */`
#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <color_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
uniform mat3 captureFrame;
varying vec3 vCaptureNormal;
void main() {
  #include <uv_vertex>
  #include <color_vertex>
  #include <morphinstance_vertex>
  #include <morphcolor_vertex>
  #include <batching_vertex>
  #include <beginnormal_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  vec3 captureNormal = objectNormal;
  #ifdef USE_INSTANCING
  captureNormal = mat3(instanceMatrix) * captureNormal;
  #endif
  vCaptureNormal = captureFrame * (mat3(modelMatrix) * captureNormal);
  #include <project_vertex>
}`;

const fragmentShader = /* glsl */`
uniform vec3 diffuse;
uniform float opacity;
uniform float captureClass;
uniform float captureRough;
uniform float captureCut;
#include <common>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
varying vec3 vCaptureNormal;
layout(location = 0) out vec4 gAlbedo;
layout(location = 1) out vec4 gNormal;
layout(location = 2) out vec4 gMask; // ignored by a two-target atlas
void main() {
  vec4 diffuseColor = vec4(diffuse, opacity);
  #include <map_fragment>
  #include <color_fragment>
  #include <alphamap_fragment>
  if (diffuseColor.a < captureCut) discard;
  gAlbedo = vec4(diffuseColor.rgb, 1.0);
  vec3 n = normalize(vCaptureNormal) * (gl_FrontFacing ? 1.0 : -1.0);
  // Part class in the high bits, roughness (0..31) in the low bits of one byte: decode with IMPOSTOR_PART_GLSL.
  gNormal = vec4(n * 0.5 + 0.5, (captureClass * 32.0 + floor(clamp(captureRough, 0.0, 1.0) * 31.0 + 0.5)) / 255.0);
  // The filterable mask (octahedral atlases): r the captured paint grey of a TINT part, g lamp coverage. Mip-filtered with the
  // albedo, it tints exactly the paint share of a blended texel, where the nearest-sampled class could only tint all or none.
  gMask = vec4(captureClass == ${PART.TINT}.0 ? dot(diffuseColor.rgb, vec3(1.0 / 3.0)) : 0.0, captureClass == ${PART.LAMP}.0 ? 1.0 : 0.0, 0.0, 1.0);
}`;

const frame = { value: new THREE.Matrix3() };
const cache = new WeakMap(); // source material -> { key -> capture material }

/** A see-through pane (window glass): transmissive, or transparent, mostly clear and untextured. Hair cards and other
 * textured cut-outs are not panes and keep their colours. */
const isGlass = source => source.transmission > 0 || Boolean(source.transparent && (source.opacity ?? 1) < 0.75 && !source.map);

/** The colour a capture stand-in draws `source` in, written to `target`. */
function captureBase(source, part, target) {
  const tinted = part >= PART.TINT && part <= PART.TINT_C;
  const glass = isGlass(source);
  // Glass on the mesh LODs (vehicle-render/glass.js: the tinted near pane, `Glass_Far`) reads as a dark blue-grey sheet over
  // the dim cabin from any distance the impostor takes over at. It is captured at that colour (a paler sky average lit the
  // windows up white as the car turned into its impostor, L1-perf), glossy, and lit like the rest, so it darkens by night.
  if (glass && !tinted) return target.set(0x2f3b43);
  if (tinted) target.setScalar(TINT_BASE);
  else if (source.color) target.copy(source.color);
  else target.setScalar(1);
  // The impostor shades as a dielectric. A metal's diffuse share is (1 - metalness) and its colour comes back as a tinted
  // reflection the impostor does not have, so a metallic part (car paint) is captured darker to read the same from afar.
  if (source.metalness > 0) target.multiplyScalar(1 - 0.7 * Math.min(source.metalness, 1));
  return target;
}

function refreshCapture(material, source, part) {
  captureBase(source, part, material.uniforms.diffuse.value);
  return material;
}

/**
 * The capture stand-in of one source material. `part` is a PART class; a TINT part is captured TINT_BASE grey (times its
 * texture), so the impostor multiplies in any paint colour at run time.
 */
function captureMaterial(source, part) {
  let byPart = cache.get(source);
  if (!byPart) cache.set(source, byPart = new Map());
  let material = byPart.get(part);
  // Colours are read again on every bake: a pooled rig is recoloured in place (its materials' `color` set per look), and a
  // stand-in keeping its first colour would photograph every later look in the first one's clothes.
  if (material) return refreshCapture(material, source, part);
  const tinted = part >= PART.TINT && part <= PART.TINT_C;
  const map = source.map ?? null, alphaMap = source.alphaMap ?? null;
  map?.updateMatrix?.();
  alphaMap?.updateMatrix?.();
  // Glass and other see-through parts read as dark tinted panes from afar (the dim cabin behind a reflective sheet): opaque
  // here, darkened and glossy, cut only where nearly invisible.
  const glass = isGlass(source);
  const cut = source.alphaTest > 0 ? source.alphaTest : glass ? 0.05 : 0.2;
  const base = captureBase(source, part, new THREE.Color());
  const rough = glass ? 0.12 : source.roughness ?? 0.6;
  material = new THREE.ShaderMaterial({
    name: `capture:${source.name ?? ''}`,
    glslVersion: THREE.GLSL3,
    vertexShader, fragmentShader,
    uniforms: {
      diffuse: { value: base },
      opacity: { value: source.transparent ? Math.max(source.opacity ?? 1, 0.85) : 1 },
      map: { value: map }, mapTransform: { value: map?.matrix ?? new THREE.Matrix3() },
      alphaMap: { value: alphaMap }, alphaMapTransform: { value: alphaMap?.matrix ?? new THREE.Matrix3() },
      captureClass: { value: part }, captureRough: { value: rough }, captureCut: { value: cut }, captureFrame: frame,
    },
    side: source.side ?? THREE.FrontSide,
    vertexColors: Boolean(source.vertexColors),
  });
  // The renderer derives USE_MAP / USE_ALPHAMAP (and their uv varyings) from these properties.
  material.map = map;
  material.alphaMap = alphaMap;
  byPart.set(part, material);
  return material;
}

/**
 * Swaps every visible mesh material under `root` for its capture stand-in, runs `draw()`, and restores the originals.
 * `classify(material, mesh)` returns a PART class (default PLAIN); returning null hides that material's part.
 * `frameMatrix` rotates world normals into the impostor's frame (default: the inverse of root's world rotation).
 */
export function withCaptureMaterials(root, { classify = () => PART.PLAIN, frameMatrix } = {}, draw) {
  root.updateMatrixWorld(true);
  frame.value.setFromMatrix4(frameMatrix ?? new THREE.Matrix4().extractRotation(root.matrixWorld).invert());
  const swapped = [];
  const hidden = material => !material || material.visible === false || material.colorWrite === false;
  root.traverse(object => {
    if (!object.isMesh || !object.material) return;
    const original = object.material;
    const list = Array.isArray(original) ? original : [original];
    const replaced = list.map(material => {
      if (hidden(material)) return null;
      const part = classify(material, object);
      return part === null ? null : captureMaterial(material, part ?? PART.PLAIN);
    });
    swapped.push({ object, original, visible: object.visible });
    if (replaced.every(material => material === null)) { object.visible = false; return; }
    // A hidden group of a multi-material mesh draws nothing: an invisible clone of the first stand-in.
    const nothing = replaced.find(Boolean).clone();
    nothing.visible = false;
    object.material = Array.isArray(original) ? replaced.map(material => material ?? nothing) : replaced[0];
  });
  try {
    return draw();
  } finally {
    for (const { object, original, visible } of swapped) { object.material = original; object.visible = visible; }
  }
}

/**
 * Links the capture programs of `root` (as `withCaptureMaterials` with these options would draw it into an atlas) without
 * waiting for them: three's compileAsync, which with KHR_parallel_shader_compile links off the main thread. A bake started
 * after the promise resolves draws at once; one started before waits (tens to hundreds of ms per new program) on the frame.
 */
export function compileCapture(renderer, root, options = {}) {
  const old = renderer.getRenderTarget();
  // Programs are keyed by the target they draw into (colour space, tone mapping): compile against an atlas-like target.
  const target = createAtlasTarget(1, 1, 'capture compile');
  const camera = new THREE.OrthographicCamera();
  renderer.setRenderTarget(target);
  try {
    return Promise.resolve(withCaptureMaterials(root, options, () => {
      // compile() walks hidden meshes too: a hidden part would link its scene material against the atlas for nothing.
      // (withCaptureMaterials puts every mesh's own material back afterwards.)
      root.traverse(object => { if (object.isMesh && !object.visible) object.material = null; });
      return renderer.compileAsync(root, camera);
    })).finally(() => target.dispose());
  } finally {
    renderer.setRenderTarget(old);
  }
}

/**
 * A two-target RGBA8 atlas: textures[0] albedo (mipmapped, linear), textures[1] normal + part class + roughness (nearest, no
 * mips: averaging packed bytes, or normals with the empty background, gives garbage that lit far impostors pale). `mask` adds
 * textures[2], the paint and lamp mask (mipmapped, linear; see the capture shader).
 */
export function createAtlasTarget(width, height, name = 'impostor atlas', { mask = false } = {}) {
  const target = new THREE.WebGLRenderTarget(width, height, { count: mask ? 3 : 2, depthBuffer: true, generateMipmaps: false,
    type: THREE.UnsignedByteType });
  const [albedo, normal, paint] = target.textures;
  if (paint) {
    paint.name = `${name} mask`;
    paint.minFilter = THREE.LinearMipmapLinearFilter;
    paint.magFilter = THREE.LinearFilter;
    paint.colorSpace = THREE.NoColorSpace;
  }
  albedo.name = `${name} albedo`;
  albedo.minFilter = THREE.LinearMipmapLinearFilter;
  albedo.magFilter = THREE.LinearFilter;
  albedo.colorSpace = THREE.NoColorSpace;
  normal.name = `${name} normal`;
  normal.minFilter = THREE.NearestFilter;
  normal.magFilter = THREE.NearestFilter;
  normal.colorSpace = THREE.NoColorSpace;
  for (const texture of target.textures) texture.generateMipmaps = false;
  return target;
}

/** Bytes an atlas target holds on the GPU (RGBA8: the albedo and the mask with full mip chains, the normal without). */
export const atlasBytes = (width, height, mask = false) => Math.round(width * height * 4 * (4 / 3 * (mask ? 2 : 1) + 1));

/**
 * Renders into `target` with the renderer state saved and restored. `views(render)` calls `render(object, camera, x, y, w, h,
 * before)` per tile (pixels, origin bottom-left; `before()`, if given, runs just before that tile is drawn, e.g. to pose the
 * object); `clear` clears each tile first. Mipmaps are rebuilt once, after the last view.
 */
export function renderTiles(renderer, target, views, { clear = true } = {}) {
  const old = {
    target: renderer.getRenderTarget(), scissorTest: renderer.getScissorTest(), clearAlpha: renderer.getClearAlpha(),
    clearColor: renderer.getClearColor(new THREE.Color()), viewport: renderer.getViewport(new THREE.Vector4()),
    scissor: renderer.getScissor(new THREE.Vector4()), pixelRatio: renderer.getPixelRatio(), autoClear: renderer.autoClear,
    shadowAuto: renderer.shadowMap.autoUpdate, xr: renderer.xr?.enabled,
  };
  const tiles = [];
  views((object, camera, x, y, w, h, before) => tiles.push({ object, camera, x, y, w, h, before }));
  try {
    if (renderer.xr) renderer.xr.enabled = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.setPixelRatio(1);
    renderer.setRenderTarget(target);
    renderer.setScissorTest(true);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;
    tiles.forEach(({ object, camera, x, y, w, h, before }, i) => {
      const last = i === tiles.length - 1;
      before?.();
      for (const texture of target.textures) texture.generateMipmaps = last;
      renderer.setViewport(x, y, w, h);
      renderer.setScissor(x, y, w, h);
      if (clear) renderer.clear(true, true, false);
      renderer.render(object, camera);
    });
  } finally {
    for (const texture of target.textures) texture.generateMipmaps = false;
    renderer.setRenderTarget(old.target);
    renderer.setScissorTest(old.scissorTest);
    renderer.setViewport(old.viewport);
    renderer.setScissor(old.scissor);
    renderer.setClearColor(old.clearColor, old.clearAlpha);
    renderer.setPixelRatio(old.pixelRatio);
    renderer.autoClear = old.autoClear;
    renderer.shadowMap.autoUpdate = old.shadowAuto;
    if (renderer.xr) renderer.xr.enabled = old.xr;
  }
  return tiles.length;
}

/** GLSL: a 4x4 ordered dither threshold in [0, 1) for a fragment coordinate (cross-fades without sorting or blending). */
export const DITHER_GLSL = /* glsl */`
float impostorDither(vec2 p) {
  ivec2 i = ivec2(mod(floor(p), 4.0));
  int k = i.x + i.y * 4;
  float m[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
  return (m[k] + 0.5) / 16.0;
}`;
