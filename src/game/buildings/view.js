// B9 building view. The shells already ride the city's mass batch (sites.js); this draws what the batch cannot.
// Per site (one group, streamed by distance):
//   - interior details (one instanced draw, cut at the tier's detail radius; covered floors and wall linings sort first
//     and stay drawn past it, so an opening keeps reading as a room). Details are lit as indoors: direct light is
//     scaled down, so a floor under a slab looks the same on a tier without shadow maps as on one with them. A detail
//     inside a cell that names a light group also takes a fill from that group at night (its level times darkness, in
//     the shader), so a lit shop seen through clear glass shows its stock;
//   - lit panels and glass (one draw each). Per-instance light levels live in an instanced attribute, so a light group
//     changes one attribute range and never a material or a program;
//   - signs (one draw from a city-wide atlas);
//   - light pools: the soft disc each downlight throws on the floor below it, one additive decal draw on the same light
//     levels, so a lit garage, forecourt or deck reads lit at night without a single real light.
// Doors are one global instanced draw whose matrices move only while a door moves.
// Every material exists at boot and is warmed with the city (A7): nothing compiles while playing, and lights switch by
// intensity, never by visibility.
import * as THREE from 'three';
import { TIER_RULES, layoutAtlas, paintAtlas } from '../../vendor/extensions/buildings/index.js';
import { kitSite } from '../../vendor/extensions/facades/kit.js';

const TIERS = { MINIMAL: 'minimal', LOW: 'low', MEDIUM: 'mid', HIGH: 'high' };
const tierRules = name => TIER_RULES[TIERS[name] ?? name] ?? TIER_RULES.mid;

/** Standard material whose emissive comes from the instance colour (or the map) times a per-instance level. */
function levelMaterial(options, { gain = 2.2, fromMap = false, uvRects = false, glowColor = null } = {}) {
  const material = new THREE.MeshStandardMaterial(options);
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float aLevel;\nvarying float vLevel;${uvRects ? '\nattribute vec4 aRect;' : ''}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLevel = aLevel;')
      .replace('#include <uv_vertex>', uvRects ? '#include <uv_vertex>\nvMapUv = aRect.xy + uv * aRect.zw;' : '#include <uv_vertex>');
    // A sign's atlas paints the panel half transparent and the lettering opaque: the alpha is a glow mask, so a lit
    // sign glows mostly in its lettering and keeps its contrast at night (the material is opaque, so nothing shows through).
    // The glow also scales with the colour's brightness (its largest channel), so dark lettering on a light panel stays
    // dark: the panel glows like a light box under it instead of washing the letters out to grey.
    // Glass glows in one warm interior colour (`glowColor`), whatever its daytime tint: dark by day, lit rooms by night.
    const warm = glowColor && new THREE.Color(glowColor);
    const glow = warm ? `vec3(${warm.r.toFixed(4)}, ${warm.g.toFixed(4)}, ${warm.b.toFixed(4)})`
      : fromMap ? 'diffuseColor.rgb * mix(0.45, 1.0, clamp(diffuseColor.a * 2.0 - 1.0, 0.0, 1.0))'
        + ' * smoothstep(0.04, 0.35, max(max(diffuseColor.r, diffuseColor.g), diffuseColor.b))' : 'vColor.rgb';
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vLevel;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance = ${glow} * vLevel * ${gain.toFixed(2)};`);
  };
  material.customProgramCacheKey = () => `b9-level-${gain}-${fromMap}-${uvRects}-${glowColor}`;
  return material;
}

/**
 * Indoor furnishing: direct light (the sun, mostly) scaled by `direct`, so interiors match across shadow tiers.
 * Faces that point down (ceilings, soffits, a canopy's underside) take the hemisphere's neutral side light instead of
 * its ground colour: under a roof that light is bounce off a lit floor, and the city's brown ground tint would turn a
 * white ceiling into wood.
 */
function indoorMaterial(options, direct = 0.22, fill = 0.42) {
  const material = new THREE.MeshStandardMaterial(options);
  const dark = { value: 0 };
  material.userData.dark = dark;
  material.onBeforeCompile = shader => {
    shader.uniforms.uDark = dark;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aLevel;\nvarying float vFill;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFill = aLevel;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vFill;\nuniform float uDark;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vFill * uDark * ${fill.toFixed(2)};`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>
reflectedLight.directDiffuse *= ${direct.toFixed(2)};
reflectedLight.directSpecular *= ${direct.toFixed(2)};
#if defined( RE_IndirectDiffuse ) && ( NUM_HEMI_LIGHTS > 0 )
for ( int i = 0; i < NUM_HEMI_LIGHTS; i ++ ) {
  if ( dot( geometryNormal, hemisphereLights[ i ].direction ) < -0.1 ) {
    vec3 side = 0.5 * ( hemisphereLights[ i ].skyColor + hemisphereLights[ i ].groundColor );
    irradiance += vec3( dot( side, vec3( 0.2126, 0.7152, 0.0722 ) ) ) - getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal );
  }
}
#endif`);
  };
  material.customProgramCacheKey = () => `b9-indoor-${direct}-soffit-fill-${fill}`;
  return material;
}

/** A roller door's slats: light bands with a dark groove, repeated up the leaf (the instance colour tints them). */
function slatTexture(slats = 14) {
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(4, 32)
    : Object.assign(document.createElement('canvas'), { width: 4, height: 32 });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 4, 32);
  ctx.fillStyle = '#c9cbcc'; ctx.fillRect(0, 22, 4, 6);
  ctx.fillStyle = '#7c8083'; ctx.fillRect(0, 28, 4, 4);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1, slats);
  return map;
}

/**
 * Additive floor decal: a radial falloff map times the instance colour times the per-instance level. Unlit, fogless and
 * depth-tested without writing depth, so it costs one fill pass on the pixels it covers.
 */
function poolMaterial(gain = 0.9) {
  const size = 64;
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size)
    : Object.assign(document.createElement('canvas'), { width: size, height: size });
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  // A smooth, wide falloff, so neighbouring pools blend into one even wash instead of hot spots.
  for (const [stop, v] of [[0, 1], [0.2, 0.86], [0.4, 0.6], [0.6, 0.32], [0.8, 0.11], [1, 0]]) {
    const c = Math.round(v * 255);
    gradient.addColorStop(stop, `rgb(${c},${c},${c})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const map = new THREE.CanvasTexture(canvas);
  const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    fog: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aLevel;\nvarying float vLevel;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLevel = aLevel;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vLevel;')
      .replace('#include <alphamap_fragment>', `diffuseColor.rgb *= vLevel * ${gain.toFixed(2)};\n#include <alphamap_fragment>`);
  };
  material.customProgramCacheKey = () => `b9-pool-${gain}`;
  return material;
}

function instanced(geometry, material, items, name, { level = false, rects = null, cast = false } = {}) {
  if (!items.length) return null;
  const mesh = new THREE.InstancedMesh(geometry, material, items.length);
  const transform = new THREE.Object3D(), tint = new THREE.Color();
  items.forEach((item, i) => {
    transform.position.fromArray(item.at);
    transform.rotation.set(item.pitch ?? 0, item.yaw ?? 0, 0, 'YXZ');
    transform.scale.fromArray(item.size);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
    if (!rects) mesh.setColorAt(i, tint.set(item.color ?? '#ffffff'));
  });
  if (level) mesh.geometry = geometry.clone(), mesh.geometry.setAttribute('aLevel', new THREE.InstancedBufferAttribute(new Float32Array(items.length), 1));
  if (rects) mesh.geometry.setAttribute('aRect', new THREE.InstancedBufferAttribute(rects, 4));
  mesh.name = name;
  mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

/**
 * `facades` (R7-4, optional): the city's facade runtime. Panes of real-size descriptors that look into a room nobody can
 * enter (an upstairs flat, an office floor) are drawn opaque with an interior-mapped room behind the glass, one extra
 * draw per site; see-through glass stays for modelled interiors.
 */
/** The sign atlas width: legacy's few dozen faces fit 2048; the real city's 257 distinct faces need 4096 (about 41 px/m) (see R7-6b). */
export const signAtlasWidth = signs => (signs.length > 200 ? 4096 : 2048);

export function createBuildingsView({ parent, sites, tier = 'MEDIUM', facades = null }) {
  const root = new THREE.Group();
  root.name = 'B9 buildings';
  parent.add(root);
  const box = new THREE.BoxGeometry(1, 1, 1);
  const plane = new THREE.PlaneGeometry(1, 1);
  const materials = {
    detail: indoorMaterial({ roughness: 0.82 }),
    lit: levelMaterial({ roughness: 0.6 }, { gain: 2.4 }),
    glass: levelMaterial({ roughness: 0.08, metalness: 0.35, transparent: true, opacity: 0.42, depthWrite: false }, { gain: 1.7, glowColor: '#ffd9a8' }),
    sign: levelMaterial({ roughness: 0.55, map: null }, { gain: 1.7, fromMap: true, uvRects: true }),
    door: new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.2 }),
    roller: new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.3, map: slatTexture() }),
    glassDoor: new THREE.MeshStandardMaterial({ roughness: 0.08, metalness: 0.3, transparent: true, opacity: 0.38, depthWrite: false }),
    pool: poolMaterial(),
    windows: facades ? facades.patch(new THREE.MeshStandardMaterial({ roughness: 0.12, metalness: 0 })) : null,
  };

  // One atlas for every sign in the city, painted once at boot. 2048 wide: the city's 49 faces need about 0.93 Mpx at
  // 96 px/m (B9-2), and a 1024-wide shelf clamped the longest names (squeezed lettering). If the city outgrows it, the
  // kit lowers the density rather than leaving a panel blank.
  const allSigns = sites.flatMap(site => site.signs);
  // R7-6b: the real city has 177 distinct faces; at 2048 wide 75 of them were left out and drew black boards. 4096 x 1024 fits all.
  const atlas = layoutAtlas(allSigns, { width: signAtlasWidth(allSigns), maxHeight: 1024 });
  if (atlas.pixelsPerMetre < 96) console.warn(`[buildings] sign atlas full: ${atlas.pixelsPerMetre.toFixed(0)} px/m, ${atlas.overflow.length} faces left out`);
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(atlas.width, atlas.height)
    : Object.assign(document.createElement('canvas'), { width: atlas.width, height: atlas.height });
  paintAtlas(canvas.getContext('2d'), atlas);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  materials.sign.map = texture;
  const signKey = sign => `${sign.style}|${sign.background}|${sign.color}|${sign.text}|${Math.round(sign.size[0] / sign.size[1] * 4)}`;

  // Light group → [{ mesh, index, share }] so a level change touches exactly its instances.
  const groupInstances = new Map();
  const bind = (mesh, items) => items.forEach((item, index) => {
    if (!item.light) return;
    let list = groupInstances.get(item.light);
    if (!list) groupInstances.set(item.light, list = []);
    list.push({ mesh, index, share: item.level ?? 1 });
  });

  // The light group of the lit cell a point stands in (cells carry the lot's yaw), for the details' night fill.
  const cellLight = (cells, [x, y, z]) => cells.find(cell => {
    const c = Math.cos(cell.yaw ?? 0), s = Math.sin(cell.yaw ?? 0), dx = x - cell.center[0], dz = z - cell.center[2];
    return Math.abs(dx * c - dz * s) <= cell.size[0] / 2 + 0.05 && Math.abs(dx * s + dz * c) <= cell.size[2] / 2 + 0.05
      && Math.abs(y - cell.center[1]) <= cell.size[1] / 2 + 0.05;
  })?.light ?? null;

  const views = sites.map(site => {
    const group = new THREE.Group();
    group.name = `B9 ${site.id}`;
    // Covered floors and linings first: past the detail radius the batch draws only those.
    const lit = (site.cells ?? []).filter(cell => cell.light);
    const sorted = [...site.details.filter(item => item.cover), ...site.details.filter(item => !item.cover)]
      .map(item => ({ ...item, light: lit.length ? cellLight(lit, item.at) : null, level: 1 }));
    const covered = site.details.filter(item => item.cover).length;
    const detail = instanced(box, materials.detail, sorted, `${site.id} details`, { cast: false, level: true });
    const panels = instanced(box, materials.lit, site.lit, `${site.id} lit`, { level: true });
    const paneSpecs = facades && site.facade ? kitSite(site).panes : site.glass.map(() => null);
    const clear = site.glass.filter((pane, i) => !paneSpecs[i]);
    const mapped = site.glass.filter((pane, i) => paneSpecs[i]);
    const glass = instanced(box, materials.glass, clear, `${site.id} glass`, { level: true });
    const windows = mapped.length ? instanced(box.clone(), materials.windows, mapped, `${site.id} windows`, { cast: false }) : null;
    if (windows) facades.attach(windows, paneSpecs.filter(Boolean));
    // Signs: a plane on the sign's street face, its atlas rectangle per instance.
    const faces = site.signs.map(sign => {
      const out = [0, 0, sign.size[2] / 2 + 0.006];
      const c = Math.cos(sign.yaw), s = Math.sin(sign.yaw);
      return { at: [sign.at[0] + out[2] * s, sign.at[1], sign.at[2] + out[2] * c], size: [sign.size[0], sign.size[1], 1], yaw: sign.yaw,
        light: sign.light, level: 1 };
    });
    const rects = new Float32Array(site.signs.length * 4);
    site.signs.forEach((sign, i) => {
      const uv = atlas.entries.get(signKey(sign))?.uv ?? [0, 0, 0, 0];
      rects.set([uv[0], uv[1], uv[2] - uv[0], uv[3] - uv[1]], i * 4);
    });
    const signs = instanced(plane, materials.sign, faces, `${site.id} signs`, { level: true, rects });
    // Pools: a plane per light ([across, along] in plane space): laid flat facing up on a floor, facing down on a
    // ceiling, upright on a wall (facing the pool's yaw, `along` running up the wall).
    const discs = (site.pools ?? []).map(pool => ({ ...pool, size: [pool.size[0], pool.size[2], 1],
      pitch: pool.surface === 'wall' ? 0 : pool.surface === 'ceiling' ? Math.PI / 2 : -Math.PI / 2 }));
    const pools = instanced(plane, materials.pool, discs, `${site.id} pools`, { level: true });
    if (pools) pools.receiveShadow = false;
    for (const mesh of [detail, panels, glass, windows, signs, pools]) if (mesh) group.add(mesh);
    if (detail) bind(detail, sorted);
    if (panels) bind(panels, site.lit);
    if (glass) bind(glass, clear);
    if (signs) bind(signs, faces);
    if (pools) bind(pools, discs);
    // Unlit signs still read by day: their level floor is 0 and the map carries the colour; lit ones glow at night.
    root.add(group);
    const [minX, minZ] = site.bounds.min, [maxX, maxZ] = site.bounds.max;
    return { site, group, detail, covered, lit: panels, glass, windows, signs, pools, bounds: { minX, minZ, maxX, maxZ }, height: site.height };
  });

  // Doors: three global batches (slatted rollers, glass sliders, solid leaves). Each leaf is an instance; matrices are
  // rewritten only when a door moves.
  const batchOf = door => door.kind === 'roller' ? 'roller' : door.glass ? 'glassDoor' : 'door';
  const leaves = [];
  for (const site of sites) for (const door of site.doors) {
    const count = door.kind === 'slide' ? door.leaves ?? 2 : 1;
    for (let k = 0; k < count; k++) leaves.push({ door, k, count, batch: batchOf(door) });
  }
  const doorMeshes = {};
  for (const name of ['door', 'roller', 'glassDoor']) {
    const own = leaves.filter(leaf => leaf.batch === name);
    own.forEach((leaf, slot) => { leaf.slot = slot; });
    doorMeshes[name] = own.length ? new THREE.InstancedMesh(box, materials[name], own.length) : null;
  }
  const doorGroup = new THREE.Group();
  doorGroup.name = 'B9 doors';
  root.add(doorGroup);
  const doorIndex = new Map();
  const transform = new THREE.Object3D(), tint = new THREE.Color(), offset = new THREE.Vector3();
  function placeLeaf(i, openness) {
    const { door, k, count, batch, slot } = leaves[i];
    const [w, h, d] = door.size;
    transform.rotation.set(0, door.yaw ?? 0, 0);
    if (door.kind === 'roller') {
      const left = Math.max(0.04, 1 - openness);
      offset.set(0, h / 2 * (1 - left), 0).applyEuler(transform.rotation);
      transform.position.fromArray(door.at).add(offset);
      transform.scale.set(w, h * left, d);
    } else if (door.kind === 'slide') {
      const leaf = w / count, side = count === 1 ? 1 : (k === 0 ? -1 : 1);
      const x = count === 1 ? -leaf * openness * 0.95 : side * (leaf / 2 + leaf * openness * 0.92);
      offset.set(x, 0, 0).applyEuler(transform.rotation);
      transform.position.fromArray(door.at).add(offset);
      transform.scale.set(leaf, h, d);
    } else {
      // Hinge on the leaf's edge (door.hinge -1 left, 1 right), opening outwards by openAngle.
      const hinge = door.hinge ?? -1, angle = -hinge * openness * (door.openAngle ?? 1.75);
      const pivot = new THREE.Vector3(hinge * w / 2, 0, 0).applyEuler(transform.rotation);
      transform.rotation.set(0, (door.yaw ?? 0) + angle, 0);
      offset.set(-hinge * w / 2, 0, 0).applyEuler(transform.rotation);
      transform.position.fromArray(door.at).add(pivot).add(offset);
      transform.scale.set(w, h, d);
    }
    transform.updateMatrix();
    doorMeshes[batch].setMatrixAt(slot, transform.matrix);
  }
  leaves.forEach((leaf, i) => {
    const list = doorIndex.get(leaf.door.id) ?? [];
    list.push(i);
    doorIndex.set(leaf.door.id, list);
    doorMeshes[leaf.batch].setColorAt(leaf.slot, tint.set(leaf.door.color ?? '#7d878c'));
    placeLeaf(i, 0);
  });
  for (const [name, mesh] of Object.entries(doorMeshes)) {
    if (!mesh) continue;
    mesh.name = `B9 doors (${name})`;
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
    mesh.castShadow = name !== 'glassDoor';
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    doorGroup.add(mesh);
  }

  let rules = tierRules(tier), distance = 260;
  const focus = { x: Infinity, z: Infinity };
  const dirtyLevels = new Set();

  function updateVisibility(x, z, force = false) {
    if (!force && Math.hypot(x - focus.x, z - focus.z) < 2) return false;
    focus.x = x; focus.z = z;
    let changed = false;
    for (const view of views) {
      const { minX, minZ, maxX, maxZ } = view.bounds;
      const d = Math.hypot(Math.max(minX - x, 0, x - maxX), Math.max(minZ - z, 0, z - maxZ));
      const show = d <= distance;
      changed ||= view.group.visible !== show;
      view.group.visible = show;
      if (view.detail) {
        view.detail.count = d <= rules.detailRadius ? view.site.details.length : view.covered;
        view.detail.visible = show && view.detail.count > 0;
      }
      if (view.signs) view.signs.visible = show && d <= rules.signRadius;
      if (view.glass) view.glass.visible = show && rules.panes;
    }
    return changed;
  }

  return {
    root,
    views,
    atlas,
    /** Tier name (MINIMAL…HIGH) and the city's draw distance. */
    setQuality(name, drawDistance, x, z) {
      rules = tierRules(name);
      distance = drawDistance ?? distance;
      updateVisibility(x ?? focus.x, z ?? focus.z, true);
    },
    updateVisibility,
    /** A light group's level (0…1). Writes its instances' attribute; uploads happen once per frame in `flush`. */
    setLevel(id, level) {
      for (const { mesh, index, share } of groupInstances.get(id) ?? []) {
        mesh.geometry.attributes.aLevel.array[index] = level * share;
        dirtyLevels.add(mesh);
      }
    },
    /** Darkness (0 day … 1 night) for the interiors' night fill: one uniform, no upload. */
    setDark(dark) { materials.detail.userData.dark.value = dark; },
    setDoor(id, openness) {
      for (const i of doorIndex.get(id) ?? []) {
        placeLeaf(i, openness);
        doorMeshes[leaves[i].batch].instanceMatrix.needsUpdate = true;
      }
    },
    /** Uploads changed light levels. Returns true when something visible changed. */
    flush() {
      if (!dirtyLevels.size) return false;
      for (const mesh of dirtyLevels) mesh.geometry.attributes.aLevel.needsUpdate = true;
      dirtyLevels.clear();
      return true;
    },
    get warmRoots() { return [...views.map(view => view.group), doorGroup]; },
    stats() {
      let draws = Object.values(doorMeshes).filter(Boolean).length;
      for (const view of views) if (view.group.visible) for (const mesh of [view.detail, view.lit, view.glass, view.windows, view.signs, view.pools]) if (mesh?.visible) draws++;
      return { sites: views.length, visible: views.filter(view => view.group.visible).length, draws, doors: leaves.length,
        atlas: `${atlas.width}x${atlas.height}`, signFaces: atlas.entries.size };
    },
    dispose() {
      root.removeFromParent();
      root.traverse(object => { if (object.isInstancedMesh) { object.dispose(); if (object.geometry !== box && object.geometry !== plane) object.geometry.dispose(); } });
      box.dispose(); plane.dispose(); texture.dispose(); materials.pool.map.dispose(); materials.roller.map.dispose();
      for (const material of Object.values(materials)) material?.dispose();
    },
  };
}
