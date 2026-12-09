// Dev aid: list welded triangle islands of one mesh node so split rules can name them.
import { readFileSync } from 'node:fs';
import { parseGlb, readAccessor } from './glb.mjs';

const [file, nodeName, matFilter] = process.argv.slice(2);
const doc = parseGlb(readFileSync(file));
const { json } = doc;
const parentOf = new Map();
json.nodes.forEach((n, i) => (n.children || []).forEach(c => parentOf.set(c, i)));
const idx = json.nodes.findIndex(n => n.name === nodeName);
const node = json.nodes[idx];
const chain = []; for (let i = idx; i !== undefined; i = parentOf.get(i)) chain.push(json.nodes[i]);
const world = p => {
  let v = [...p];
  for (const n of chain) {
    const s = n.scale || [1, 1, 1];
    v = v.map((x, i) => x * s[i]);
    if (n.rotation) {
      const [qx, qy, qz, qw] = n.rotation;
      const [x, y, z] = v;
      const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
      v = [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
    }
    const t = n.translation || [0, 0, 0];
    v = v.map((x, i) => x + t[i]);
  }
  return v;
};
const f = x => x.toFixed(2);
for (const [pi, prim] of json.meshes[node.mesh].primitives.entries()) {
  const mat = json.materials[prim.material]?.name;
  if (matFilter && mat !== matFilter) continue;
  const pos = readAccessor(doc, prim.attributes.POSITION).data;
  const ind = readAccessor(doc, prim.indices).data;
  const weld = new Map(); const ids = new Int32Array(pos.length / 3);
  for (let i = 0; i < ids.length; i++) {
    const k = [0, 1, 2].map(c => Math.round(pos[i * 3 + c] * 2000)).join(',');
    if (!weld.has(k)) weld.set(k, weld.size);
    ids[i] = weld.get(k);
  }
  const parent = Array.from({ length: weld.size }, (_, i) => i);
  const find = a => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
  for (let t = 0; t < ind.length; t += 3) { const a = find(ids[ind[t]]); for (const o of [1, 2]) parent[find(ids[ind[t + o]])] = a; }
  const comps = new Map();
  for (let t = 0; t < ind.length; t += 3) {
    const r = find(ids[ind[t]]);
    let c = comps.get(r); if (!c) comps.set(r, c = { tris: 0, min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9] });
    c.tris++;
    for (let o = 0; o < 3; o++) {
      const w = world([pos[ind[t + o] * 3], pos[ind[t + o] * 3 + 1], pos[ind[t + o] * 3 + 2]]);
      for (let a = 0; a < 3; a++) { c.min[a] = Math.min(c.min[a], w[a]); c.max[a] = Math.max(c.max[a], w[a]); }
    }
  }
  console.log(`-- prim ${pi} ${mat}: ${ind.length / 3}t, ${comps.size} islands`);
  [...comps.values()].sort((a, b) => b.tris - a.tris).slice(0, 60).forEach(c =>
    console.log(`  ${String(c.tris).padStart(6)}t  x[${f(c.min[0])},${f(c.max[0])}] y[${f(c.min[1])},${f(c.max[1])}] z[${f(c.min[2])},${f(c.max[2])}]`));
}
