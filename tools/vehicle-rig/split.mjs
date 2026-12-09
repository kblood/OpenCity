// Splits damage-relevant parts (bumpers, individual glass panes, individual lamps) out of the
// grouped meshes of a vehicle GLB. Geometry, UVs, materials and every untouched node are kept;
// only the index and vertex data of the affected primitives is re-packed.
import { parseGlb, readAccessor, writeGlb } from './glb.mjs';
import { clipTriangles } from './clip.mjs';

const ATTR_TYPE = { 1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4' };
const WELD = 4000;

// Parents of cut nodes must be pure translations; the cut nodes themselves may rotate.
function translationOf(node) {
  const q = node.rotation ?? [0, 0, 0, 1], s = node.scale ?? [1, 1, 1];
  if (node.matrix || Math.abs(q[0]) + Math.abs(q[1]) + Math.abs(q[2]) > 1e-6 || s.some(v => Math.abs(v - 1) > 1e-6)) {
    throw new Error(`Node ${node.name} has rotation or scale; the splitter supports translation only`);
  }
  return node.translation ?? [0, 0, 0];
}

function rotateBy([qx, qy, qz, qw], x, y, z) {
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
}

// Node-local attributes -> the node's parent space (translation + rotation, scale must be 1).
function toParentSpace(attributes, node) {
  const q = node.rotation ?? [0, 0, 0, 1], t = node.translation ?? [0, 0, 0];
  if (node.scale?.some(v => Math.abs(v - 1) > 1e-6) || node.matrix) throw new Error(`Node ${node.name} is scaled`);
  const moved = {};
  for (const [name, attribute] of Object.entries(attributes)) {
    if (!['POSITION', 'NORMAL', 'TANGENT'].includes(name)) { moved[name] = attribute; continue; }
    const data = Float32Array.from(attribute.data);
    for (let i = 0; i < data.length; i += attribute.width) {
      const v = rotateBy(q, data[i], data[i + 1], data[i + 2]);
      for (let c = 0; c < 3; c++) data[i + c] = v[c] + (name === 'POSITION' ? t[c] : 0);
    }
    moved[name] = { ...attribute, data };
  }
  return moved;
}

const bounds = () => ({ min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9] });
function grow(box, x, y, z) {
  const p = [x, y, z];
  for (let a = 0; a < 3; a++) { box.min[a] = Math.min(box.min[a], p[a]); box.max[a] = Math.max(box.max[a], p[a]); }
}

// Per-triangle and per-island (welded vertices) boxes in the cut node's parent space.
function describe(positions, indices, offset) {
  const ids = new Int32Array(positions.length / 3), weld = new Map();
  for (let i = 0; i < ids.length; i++) {
    const key = `${Math.round(positions[i * 3] * WELD)},${Math.round(positions[i * 3 + 1] * WELD)},${Math.round(positions[i * 3 + 2] * WELD)}`;
    if (!weld.has(key)) weld.set(key, weld.size);
    ids[i] = weld.get(key);
  }
  const parent = Int32Array.from({ length: weld.size }, (_, i) => i);
  const find = a => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
  for (let t = 0; t < indices.length; t += 3) {
    const a = find(ids[indices[t]]);
    parent[find(ids[indices[t + 1]])] = a;
    parent[find(ids[indices[t + 2]])] = a;
  }
  const islands = new Map(), triangles = [], triIsland = [];
  for (let t = 0; t < indices.length; t += 3) {
    const tri = { ...bounds(), tris: 1 };
    const key = find(ids[indices[t]]);
    let island = islands.get(key);
    if (!island) islands.set(key, island = { ...bounds(), tris: 0 });
    for (let o = 0; o < 3; o++) {
      const i = indices[t + o] * 3;
      const x = positions[i] + offset[0], y = positions[i + 1] + offset[1], z = positions[i + 2] + offset[2];
      grow(tri, x, y, z);
      grow(island, x, y, z);
    }
    island.tris++;
    tri.island = island;
    triangles.push(tri);
    triIsland.push(island);
  }
  for (const info of [...triangles, ...islands.values()]) info.center = info.min.map((v, i) => (v + info.max[i]) / 2);
  return { triangles, triIsland };
}

// Re-pack the chosen triangles of a primitive into compact vertex arrays.
function subset(source, triangleList) {
  const map = new Map(), order = [];
  const indices = new Uint32Array(triangleList.length * 3);
  triangleList.forEach((tri, k) => {
    for (let o = 0; o < 3; o++) {
      const old = source.indices[tri * 3 + o];
      let index = map.get(old);
      if (index === undefined) { index = order.length; map.set(old, index); order.push(old); }
      indices[k * 3 + o] = index;
    }
  });
  const attributes = {};
  for (const [name, { data, width, componentType, normalized }] of Object.entries(source.attributes)) {
    const out = new data.constructor(order.length * width);
    order.forEach((old, i) => { for (let c = 0; c < width; c++) out[i * width + c] = data[old * width + c]; });
    attributes[name] = { data: out, width, componentType, normalized };
  }
  return { attributes, indices, count: order.length };
}

function attributeAccessor(name, { data, width, componentType, normalized }) {
  const accessor = { data, type: ATTR_TYPE[width], componentType, normalized, target: 34962 };
  if (name === 'POSITION') {
    const box = bounds();
    for (let i = 0; i < data.length; i += 3) grow(box, data[i], data[i + 1], data[i + 2]);
    accessor.min = box.min;
    accessor.max = box.max;
  }
  return accessor;
}

function indexAccessor(indices, vertexCount) {
  const data = vertexCount < 65535 ? Uint16Array.from(indices) : indices;
  return { data, type: 'SCALAR', componentType: data instanceof Uint16Array ? 5123 : 5125, target: 34963 };
}

/**
 * rules: [{ from, by: 'triangle' | 'island', materials?, test(box, material) => groupName | null,
 *           parent?, pivot? }]
 * `box` is { min, max, center, tris } in the source node's parent space (same as car space for
 * every model, because the parents are translation-free body nodes).
 */
export function splitVehicle(buffer, rules) {
  const doc = parseGlb(buffer);
  const { json } = doc;
  const byName = name => json.nodes.findIndex(n => n.name === name);
  const parentOf = new Map();
  json.nodes.forEach((n, i) => (n.children ?? []).forEach(c => parentOf.set(c, i)));
  const meshUse = new Map();
  json.nodes.forEach(n => n.mesh !== undefined && meshUse.set(n.mesh, (meshUse.get(n.mesh) ?? 0) + 1));
  const report = { groups: {}, removedNodes: [] };

  const edits = [];
  for (const rule of rules) {
    const nodeIndex = byName(rule.from);
    if (nodeIndex < 0 || json.nodes[nodeIndex].mesh === undefined) continue;
    const node = json.nodes[nodeIndex];
    if (meshUse.get(node.mesh) > 1) throw new Error(`Mesh of ${rule.from} is shared by several nodes`);
    const parent = parentOf.get(nodeIndex);
    const parentOffset = parent === undefined ? [0, 0, 0] : translationOf(json.nodes[parent]);
    const world = parentOffset;
    for (const primitive of json.meshes[node.mesh].primitives) {
      if (primitive.mode !== undefined && primitive.mode !== 4) continue;
      const material = json.materials[primitive.material]?.name;
      if (rule.materials && !rule.materials.includes(material)) continue;
      if (rule.accept && !rule.accept(material)) continue;
      let attributes = {};
      for (const [name, index] of Object.entries(primitive.attributes)) attributes[name] = readAccessor(doc, index);
      let indices = readAccessor(doc, primitive.indices).data;
      if (rule.regions) {
        // Regions are convex plane sets in car space; clip in the primitive's local space so no
        // triangle straddles a bumper boundary.
        const shift = world.map((v, i) => v + (node.translation?.[i] ?? 0));
        if (node.rotation) throw new Error(`Node ${node.name} is rotated; region rules need an unrotated node`);
        for (const { planes } of rule.regions) {
          const local = planes.map(({ n, d }) => ({ n, d: d - (n[0] * shift[0] + n[1] * shift[1] + n[2] * shift[2]) }));
          ({ attributes, indices } = clipTriangles(attributes, indices, local));
        }
      }
      const moved = toParentSpace(attributes, node);
      const info = describe(moved.POSITION.data, indices, world);
      const picks = new Map();
      for (let t = 0; t < info.triangles.length; t++) {
        const group = rule.test(rule.by === 'island' ? info.triIsland[t] : info.triangles[t], material);
        if (!group) continue;
        if (!picks.has(group)) picks.set(group, []);
        picks.get(group).push(t);
      }
      if (picks.size) edits.push({ rule, nodeIndex, node, primitive, material, attributes, moved, indices, picks, parent, world });
    }
  }

  // Shrink the sources first, collecting the picked geometry.
  const groups = new Map();
  const removed = new Set();
  for (const edit of edits) {
    const chosen = new Set();
    for (const [name, tris] of edit.picks) {
      if (!groups.has(name)) groups.set(name, { pieces: [], rule: edit.rule, parent: edit.rule.parent ? byName(edit.rule.parent) : edit.parent });
      groups.get(name).pieces.push({ edit, source: subset({ attributes: edit.moved, indices: edit.indices }, tris) });
      tris.forEach(t => chosen.add(t));
    }
    const keep = [];
    for (let t = 0; t < edit.indices.length / 3; t++) if (!chosen.has(t)) keep.push(t);
    if (!keep.length) { edit.drop = true; continue; }
    const rest = subset(edit, keep);
    for (const [name, attribute] of Object.entries(rest.attributes)) edit.primitive.attributes[name] = attributeAccessor(name, attribute);
    edit.primitive.indices = indexAccessor(rest.indices, rest.count);
  }
  for (const edit of edits) {
    const mesh = json.meshes[edit.node.mesh];
    mesh.primitives = mesh.primitives.filter(p => !edits.some(e => e.drop && e.primitive === p));
    if (!mesh.primitives.length && !removed.has(edit.nodeIndex)) {
      removed.add(edit.nodeIndex);
      report.removedNodes.push(edit.node.name);
    }
  }

  for (const [name, entry] of groups) {
    const box = bounds();
    for (const { edit, source } of entry.pieces) {
      const pos = source.attributes.POSITION.data;
      for (let i = 0; i < pos.length; i += 3) grow(box, pos[i] + edit.world[0], pos[i + 1] + edit.world[1], pos[i + 2] + edit.world[2]);
    }
    box.center = box.min.map((v, i) => (v + box.max[i]) / 2);
    const pivot = (entry.rule.pivot ? entry.rule.pivot(box, name) : box.center).map(v => +v.toFixed(5));
    const parentOffset = entry.parent === undefined || entry.parent < 0 ? [0, 0, 0] : translationOf(json.nodes[entry.parent]);

    // One primitive per material (and attribute layout) keeps the draw-call count of the source.
    const batches = new Map();
    for (const piece of entry.pieces) {
      const key = `${piece.edit.primitive.material}|${Object.keys(piece.source.attributes)}`;
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(piece);
    }
    const primitives = [];
    for (const pieces of batches.values()) {
      const total = pieces.reduce((n, p) => n + p.source.count, 0);
      const primitive = { attributes: {}, material: pieces[0].edit.primitive.material, mode: 4 };
      for (const attrName of Object.keys(pieces[0].source.attributes)) {
        const first = pieces[0].source.attributes[attrName];
        const data = new first.data.constructor(total * first.width);
        let at = 0;
        for (const { edit, source } of pieces) {
          const part = source.attributes[attrName].data;
          data.set(part, at);
          if (attrName === 'POSITION') {
            // Re-base to the group's pivot, expressed relative to the group node's parent.
            const shift = edit.world.map((v, i) => v - pivot[i]);
            for (let i = 0; i < part.length; i += 3) for (let a = 0; a < 3; a++) data[at + i + a] += shift[a];
          }
          at += part.length;
        }
        primitive.attributes[attrName] = attributeAccessor(attrName, { ...first, data });
      }
      const indices = new Uint32Array(pieces.reduce((n, p) => n + p.source.indices.length, 0));
      let at = 0, base = 0;
      for (const { source } of pieces) {
        for (let i = 0; i < source.indices.length; i++) indices[at++] = source.indices[i] + base;
        base += source.count;
      }
      primitive.indices = indexAccessor(indices, total);
      primitives.push(primitive);
    }
    json.meshes.push({ name, primitives });
    const node = {
      name, mesh: json.meshes.length - 1,
      translation: pivot.map((v, i) => +(v - parentOffset[i]).toFixed(5)),
      extras: { opencity_split: true },
    };
    // Group vertices were shifted to world-from-pivot above, so the node sits at pivot (parent space).
    json.nodes.push(node);
    const index = json.nodes.length - 1;
    if (entry.parent === undefined || entry.parent < 0) json.scenes[json.scene ?? 0].nodes.push(index);
    else (json.nodes[entry.parent].children ??= []).push(index);
    report.groups[name] = {
      tris: primitives.reduce((n, p) => n + p.indices.data.length / 3, 0), node: node.translation,
      min: box.min.map(v => +v.toFixed(3)), max: box.max.map(v => +v.toFixed(3)),
    };
  }

  if (removed.size) {
    for (const index of removed) {
      const parent = parentOf.get(index);
      if (parent !== undefined) json.nodes[parent].children = json.nodes[parent].children.filter(c => c !== index);
      else for (const scene of json.scenes) scene.nodes = scene.nodes.filter(c => c !== index);
    }
    const remap = new Map(), kept = [];
    json.nodes.forEach((n, i) => { if (!removed.has(i)) { remap.set(i, kept.length); kept.push(n); } });
    for (const n of kept) if (n.children) n.children = n.children.map(c => remap.get(c));
    for (const scene of json.scenes) scene.nodes = scene.nodes.map(c => remap.get(c));
    for (const animation of json.animations ?? []) {
      animation.channels = animation.channels.filter(ch => !removed.has(ch.target.node))
        .map(ch => ({ ...ch, target: { ...ch.target, node: remap.get(ch.target.node) } }));
    }
    json.nodes = kept;
  }
  return { buffer: writeGlb(doc), report };
}
