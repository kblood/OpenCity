// The three.js side of shelter.js: every glass pane, lit panel, stop flag and timetable of every stop in one instanced draw. The
// opaque frame (posts, roof, bench, pole) is plain boxes the host already batches; this draws only what a box cannot: glass that
// mirrors the sky, a network map and adverts that light up at night, the stop's flag with its name and line badges. Only the panes
// within `range` of the eye are uploaded (a few stops at most), so the draw vanishes where there is no stop near.
// NOT exported from index.js (the transit index stays engine-free): import './shelter-view.js'.
//
//   const view = createShelterPanes({ THREE, parent: scene });
//   view.add(busStopFurniture(stop, { lines }).panes);                // once per stop
//   view.update({ x, z }, { night });                                  // each frame (cheap: rebuilds only when the eye moves on)
const CELL_W = 128, CELL_H = 176, COLUMNS = 8;
const KIND = { glass: 0, map: 1, advert: 2, flag: 3, timetable: 4 };

/** The default drawings. Original and generic: a schematic network map, plain shapes for adverts, a flag with line badges. */
export const SHELTER_ART = {
  map(g, w, h, seed) {
    g.fillStyle = '#f3f1ea'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#1d2a3a'; g.fillRect(0, 0, w, h * 0.12);
    g.fillStyle = '#ffffff'; g.font = `bold ${Math.round(h * 0.07)}px Arial, sans-serif`; g.textBaseline = 'middle';
    g.fillText('Network', w * 0.06, h * 0.06);
    const random = mulberry(seed * 7919 + 3);
    const colours = ['#d23c3c', '#2f6fd0', '#2c9a52', '#e0a21b', '#8a4fc0'];
    g.lineWidth = Math.max(2, w * 0.03); g.lineCap = 'round'; g.lineJoin = 'round';
    for (let line = 0; line < 4; line++) {
      g.strokeStyle = colours[line % colours.length];
      g.beginPath();
      let x = w * (0.1 + random() * 0.2), y = h * (0.2 + random() * 0.7);
      g.moveTo(x, y);
      for (let k = 0; k < 4; k++) {
        const horizontal = (k + line) % 2 === 0;
        if (horizontal) x = Math.min(w * 0.92, x + w * (0.15 + random() * 0.25)); else y = Math.max(h * 0.18, Math.min(h * 0.94, y + h * (random() - 0.5) * 0.5));
        g.lineTo(x, y);
      }
      g.stroke();
    }
    g.fillStyle = '#ffffff'; g.strokeStyle = '#1d2a3a'; g.lineWidth = 2;
    for (let i = 0; i < 9; i++) { g.beginPath(); g.arc(w * (0.12 + random() * 0.78), h * (0.2 + random() * 0.72), w * 0.025, 0, Math.PI * 2); g.fill(); g.stroke(); }
  },
  advert(g, w, h, seed) {
    const random = mulberry(seed * 104729 + 11);
    const palettes = [['#f2e6d0', '#c8452c', '#23303d'], ['#20304a', '#f0c24b', '#f5f1e8'], ['#e7efe9', '#2f7d5b', '#1d2b25'], ['#f6d9d4', '#7b2f4a', '#2a1d23'],
      ['#dfe8f3', '#2f6fd0', '#16202c'], ['#262626', '#e86a33', '#f2f2f2']];
    const [paper, accent, ink] = palettes[seed % palettes.length];
    g.fillStyle = paper; g.fillRect(0, 0, w, h);
    g.fillStyle = accent;
    const shape = seed % 3;
    if (shape === 0) { g.beginPath(); g.arc(w * 0.5, h * 0.4, w * 0.3, 0, Math.PI * 2); g.fill(); }
    else if (shape === 1) { g.fillRect(w * 0.12, h * 0.16, w * 0.76, h * 0.44); }
    else { g.beginPath(); g.moveTo(w * 0.15, h * 0.62); g.lineTo(w * 0.5, h * 0.12); g.lineTo(w * 0.85, h * 0.62); g.closePath(); g.fill(); }
    g.fillStyle = ink;
    for (let i = 0; i < 3; i++) g.fillRect(w * 0.12, h * (0.7 + i * 0.07), w * (0.76 - random() * 0.3 * i), h * 0.035);
  },
  flag(g, w, h, { stop = '', lines = [] } = {}) {
    g.fillStyle = '#f4f4ef'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#1d4f8f'; g.fillRect(0, 0, w, h * 0.3);
    // the generic bus symbol: a rounded rectangle with two wheels
    g.fillStyle = '#ffffff';
    const bx = w * 0.3, by = h * 0.06, bw = w * 0.4, bh = h * 0.16;
    g.fillRect(bx, by, bw, bh * 0.8);
    g.beginPath(); g.arc(bx + bw * 0.22, by + bh * 0.85, bh * 0.15, 0, Math.PI * 2); g.arc(bx + bw * 0.78, by + bh * 0.85, bh * 0.15, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#1d4f8f'; g.fillRect(bx + bw * 0.08, by + bh * 0.12, bw * 0.84, bh * 0.3);
    g.fillStyle = '#16202c';
    fitText(g, stop, w * 0.5, h * 0.4, w * 0.9, Math.round(h * 0.1), 'center');
    const size = w * 0.36, gap = w * 0.06;
    const count = Math.min(4, lines.length);
    lines.slice(0, 4).forEach((line, i) => {
      const col = i % 2, row = Math.floor(i / 2);
      const x = w / 2 + (col - (count > 1 ? 0.5 : 0)) * (size + gap) - size / 2, y = h * 0.52 + row * (size * 0.62 + gap);
      g.fillStyle = line.color; g.fillRect(x, y, size, size * 0.62);
      g.fillStyle = '#ffffff';
      fitText(g, line.id, x + size / 2, y + size * 0.31, size * 0.86, Math.round(size * 0.42), 'center');
    });
  },
  timetable(g, w, h) {
    g.fillStyle = '#fbfbf7'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#1d4f8f'; g.fillRect(0, 0, w, h * 0.1);
    g.fillStyle = '#5a6068';
    for (let i = 0; i < 14; i++) g.fillRect(w * 0.08, h * (0.16 + i * 0.058), w * (i % 3 ? 0.84 : 0.6), h * 0.022);
  },
};

function fitText(g, text, x, y, maxWidth, size, align = 'left') {
  g.font = `bold ${size}px "Arial Narrow", Arial, sans-serif`;
  const measured = g.measureText(String(text)).width;
  const scale = measured > maxWidth ? maxWidth / measured : 1;
  g.save();
  g.textAlign = align; g.textBaseline = 'middle';
  g.translate(x, y); g.scale(scale, 1);
  g.fillText(String(text), 0, 0);
  g.restore();
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param options.THREE   the three.js module.
 * @param options.parent  where the mesh goes.
 * @param options.range   panes farther than this from the eye are not drawn (m).
 * @param options.art     drawings: { map(g, w, h, seed), advert(g, w, h, seed), flag(g, w, h, row), timetable(g, w, h) }.
 * @param options.capacity panes uploaded at once.
 */
export function createShelterPanes({ THREE, parent, range = 170, art = SHELTER_ART, capacity = 256, adverts = 6, maps = 2 } = {}) {
  const panes = [];
  const cells = new Map(); // key -> cell index
  const drawings = [];
  let canvas = null, context = null, rowsAllocated = 0;
  const texture = new THREE.Texture();
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.generateMipmaps = true;
  const atlas = { value: texture }, atlasSize = { value: new THREE.Vector2(COLUMNS, 1) }, lights = { value: new THREE.Vector2(0, 1) };

  const draw = index => {
    const { kind, payload } = drawings[index];
    context.save();
    context.translate((index % COLUMNS) * CELL_W, Math.floor(index / COLUMNS) * CELL_H);
    context.beginPath(); context.rect(0, 0, CELL_W, CELL_H); context.clip();
    art[kind]?.(context, CELL_W, CELL_H, payload);
    context.restore();
  };
  const paint = () => {
    if (typeof document === 'undefined') return;
    const rows = Math.max(1, Math.ceil(drawings.length / COLUMNS));
    if (!canvas || rows > rowsAllocated) {
      rowsAllocated = Math.max(rows, rowsAllocated * 2, 2);
      canvas ??= document.createElement('canvas');
      canvas.width = COLUMNS * CELL_W;
      canvas.height = rowsAllocated * CELL_H;
      context = canvas.getContext('2d');
      if (!context) return;
      drawings.forEach((_, i) => draw(i));
      texture.dispose();
      texture.image = canvas;
    }
    atlasSize.value.set(COLUMNS, rowsAllocated);
    texture.needsUpdate = true;
  };
  const cellOf = (kind, payload, key) => {
    if (cells.has(key)) return cells.get(key);
    const index = drawings.length;
    drawings.push({ kind, payload });
    cells.set(key, index);
    if (context && Math.ceil(drawings.length / COLUMNS) <= rowsAllocated) { draw(index); texture.needsUpdate = true; }
    else dirty = true;
    return index;
  };
  let dirty = false;

  const geometry = new THREE.PlaneGeometry(1, 1);
  const cell = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2); // (kind, atlas cell)
  cell.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('paneCell', cell);
  const material = new THREE.MeshStandardMaterial({ name: 'Shelter panes', color: '#ffffff', roughness: 0.12, metalness: 0, transparent: true, depthWrite: false });
  material.forceSinglePass = true;
  material.customProgramCacheKey = () => 'transit-shelter-panes';
  material.onBeforeCompile = shader => {
    shader.uniforms.paneAtlas = atlas;
    shader.uniforms.paneAtlasSize = atlasSize;
    shader.uniforms.paneLights = lights;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 paneCell;\nuniform vec2 paneAtlasSize;\nvarying vec2 vPaneUv;\nvarying vec2 vPaneMetres;\nvarying float vPaneKind;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vPaneKind = paneCell.x;
        vec2 paneOrigin = vec2(mod(paneCell.y, paneAtlasSize.x), floor(paneCell.y / paneAtlasSize.x));
        vPaneUv = vec2((paneOrigin.x + uv.x) / paneAtlasSize.x, 1.0 - (paneOrigin.y + 1.0 - uv.y) / paneAtlasSize.y);
        vPaneMetres = uv * vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D paneAtlas;\nuniform vec2 paneLights;\nvarying vec2 vPaneUv;\nvarying vec2 vPaneMetres;\nvarying float vPaneKind;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        if (vPaneKind < 0.5) {
          // toughened glass with a manifestation band at eye height: a row of white frit dots (3.5 cm pitch) so the pane reads as
          // glass to a walker; far away the dots average out instead of shimmering
          vec2 m = vPaneMetres;
          float band = step(1.16, m.y) * step(m.y, 1.4);
          float dots = step(length(fract(m / 0.035) - 0.5), 0.32);
          float fade = clamp(fwidth(m.x) / 0.035, 0.0, 1.0);
          float frit = band * mix(dots, 0.32, fade);
          diffuseColor = vec4(mix(vec3(0.6, 0.7, 0.72), vec3(0.93), frit), mix(0.22, 0.88, frit));
        }
        else diffuseColor = vec4(paneArt * 0.92, 1.0);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        if (vPaneKind > 0.5) roughnessFactor = 0.55;`)
      .replace('vec3 totalEmissiveRadiance = emissive;', `vec3 totalEmissiveRadiance = emissive;
        vec3 paneArt = texture2D(paneAtlas, vPaneUv).rgb; // declared here: the emissive line comes before color_fragment
        // the map and the advert are back-lit (a little by day, fully at night); the timetable shares the pole's lamp
        if (vPaneKind > 0.5 && vPaneKind < 2.5) totalEmissiveRadiance += paneArt * (0.18 + paneLights.x * 1.1);
        else if (vPaneKind > 3.5) totalEmissiveRadiance += paneArt * paneLights.x * 0.35;`)
      .replace('#include <opaque_fragment>', `
        // glass mirrors the sky at a grazing angle (a little Fresnel), the rest stays as lit
        if (vPaneKind < 0.5) {
          float facing = abs(dot(normalize(normal), normalize(vViewPosition)));
          float fresnel = pow(1.0 - facing, 3.0);
          outgoingLight = mix(outgoingLight, vec3(0.55, 0.64, 0.72) * paneLights.y, fresnel * 0.7);
          diffuseColor.a = max(diffuseColor.a, mix(diffuseColor.a, 0.6, fresnel));
        }
        #include <opaque_fragment>`);
  };
  material.side = THREE.FrontSide;
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = 'Shelter panes';
  mesh.count = 0;
  mesh.visible = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.renderOrder = 1;
  parent?.add(mesh);

  const matrix = new THREE.Matrix4(), quaternion = new THREE.Quaternion(), position = new THREE.Vector3(), scale = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  let lastX = Infinity, lastZ = Infinity, uploaded = [];
  let serial = 0;

  return {
    mesh,
    get count() { return panes.length; },
    get drawn() { return mesh.visible ? mesh.count : 0; },
    /** Adds panes ({ x, y, z, width, height, yaw, kind, row }); `y` is the pane centre. */
    add(list, { y = 0 } = {}) {
      for (const pane of list) {
        const kind = KIND[pane.kind] ?? 0;
        let index = 0;
        const n = serial++;
        if (pane.kind === 'map') index = cellOf('map', n % maps, `map:${n % maps}`);
        else if (pane.kind === 'advert') index = cellOf('advert', n % adverts, `advert:${n % adverts}`);
        else if (pane.kind === 'flag') index = cellOf('flag', pane.row, `flag:${pane.row?.stop}:${(pane.row?.lines ?? []).map(line => line.id).join(',')}`);
        else if (pane.kind === 'timetable') index = cellOf('timetable', null, 'timetable');
        panes.push({ ...pane, y: pane.y + y, kindIndex: kind, cell: index });
      }
      if (dirty || !canvas) { dirty = false; paint(); }
      lastX = Infinity;
    },
    clear() { panes.length = 0; uploaded = []; mesh.count = 0; mesh.visible = false; lastX = Infinity; },
    /** Night (0..1) lights the panels; `sky` (0..1) how bright the glass's reflection is. Re-selects panes near `eye`. */
    update(eye, { night = 0, sky = 1 } = {}) {
      lights.value.set(Math.max(0, Math.min(1, Number(night) || 0)), sky);
      if (!eye) return;
      if (Math.hypot(eye.x - lastX, eye.z - lastZ) < range * 0.15) return;
      lastX = eye.x; lastZ = eye.z;
      uploaded = panes.filter(pane => Math.hypot(pane.x - eye.x, pane.z - eye.z) < range).slice(0, capacity);
      uploaded.forEach((pane, i) => {
        position.set(pane.x, pane.y, pane.z);
        quaternion.setFromAxisAngle(up, pane.yaw);
        scale.set(pane.width, pane.height, 1);
        mesh.setMatrixAt(i, matrix.compose(position, quaternion, scale));
        cell.array[i * 2] = pane.kindIndex;
        cell.array[i * 2 + 1] = pane.cell;
      });
      mesh.count = uploaded.length;
      mesh.visible = uploaded.length > 0;
      mesh.instanceMatrix.needsUpdate = true;
      cell.needsUpdate = true;
      if (uploaded.length) mesh.computeBoundingSphere();
    },
    dispose() { mesh.removeFromParent(); geometry.dispose(); material.dispose(); texture.dispose(); },
  };
}
