// MEM-1: take a V8 heap snapshot over CDP and summarise it without DevTools: bytes by constructor, and the owners of the
// array-buffer backing stores (the bulk of a WebGL game's heap) by retainer path, so a memory regression names its owner.
// The snapshot is parsed from a Buffer rather than one JSON string, so a 1 GB+ snapshot (the real world) still loads.
import { createWriteStream } from 'node:fs';
import { readFile } from 'node:fs/promises';

export async function takeHeapSnapshot(cdp, file) {
  const stream = createWriteStream(file);
  const onChunk = ({ chunk }) => stream.write(chunk);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false, captureNumericValue: false });
  cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
  await new Promise(resolve => stream.end(resolve));
}

// ---- parsing a .heapsnapshot Buffer ------------------------------------------------------------------------------
function numbersAt(buf, key, length) {
  let at = buf.indexOf(`"${key}":[`);
  if (at < 0) return new Float64Array(0);
  const out = new Float64Array(length); let n = 0;
  at += key.length + 4;
  let value = 0, inNumber = false;
  for (; at < buf.length; at++) {
    const c = buf[at];
    if (c >= 48 && c <= 57) { value = value * 10 + (c - 48); inNumber = true; }
    else { if (inNumber) out[n++] = value; value = 0; inNumber = false; if (c === 93) break; }
  }
  return n === length ? out : out.subarray(0, n);
}
function stringsAt(buf) {
  let at = buf.lastIndexOf('"strings":[');
  at += 11;
  const out = [];
  for (; at < buf.length; at++) {
    const c = buf[at];
    if (c === 93) break;
    if (c !== 34) continue;
    let end = at + 1;
    while (buf[end] !== 34) end += buf[end] === 92 ? 2 : 1;
    out.push(JSON.parse(buf.toString('utf8', at, end + 1)));
    at = end;
  }
  return out;
}
export function parseHeapSnapshot(buf) {
  const head = buf.toString('utf8', 0, buf.indexOf('"nodes":[')).replace(/,\s*$/, '') + '}';
  const { snapshot } = JSON.parse(head);
  return { snapshot, nodes: numbersAt(buf, 'nodes', snapshot.node_count * snapshot.meta.node_fields.length),
    edges: numbersAt(buf, 'edges', snapshot.edge_count * snapshot.meta.edge_fields.length), strings: stringsAt(buf) };
}

// Which retainer explains a node best: a named property over an array slot over a closure context over V8 internals.
const EDGE_RANK = { property: 4, element: 3, context: 2, internal: 1, hidden: 0 };

export async function summariseHeapSnapshot(file, { top = 40, depth = 8 } = {}) {
  const snapshot = parseHeapSnapshot(await readFile(file));
  const { meta } = snapshot.snapshot;
  const nf = meta.node_fields, ef = meta.edge_fields;
  const N = nf.length, E = ef.length;
  const nodeTypes = meta.node_types[0], edgeTypes = meta.edge_types[0];
  const iType = nf.indexOf('type'), iName = nf.indexOf('name'), iSize = nf.indexOf('self_size'), iEdges = nf.indexOf('edge_count');
  const eType = ef.indexOf('type'), eName = ef.indexOf('name_or_index'), eTo = ef.indexOf('to_node');
  const { nodes, edges, strings } = snapshot;
  const count = nodes.length / N;
  const firstEdge = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) firstEdge[i + 1] = firstEdge[i] + nodes[i * N + iEdges] * E;
  const retainer = new Int32Array(count).fill(-1), retainerEdge = new Float64Array(count).fill(-1), rank = new Int8Array(count).fill(-1);
  for (let i = 0; i < count; i++) {
    for (let e = firstEdge[i]; e < firstEdge[i + 1]; e += E) {
      const type = edgeTypes[edges[e + eType]];
      // A typed array's internal `buffer` edge is the real owner of its ArrayBuffer; Blink's own ArrayBuffer-to-ArrayBuffer
      // element edges are bookkeeping and would hide it.
      let r = type === 'internal' && strings[edges[e + eName]] === 'buffer' ? 5 : EDGE_RANK[type];
      if (r === undefined || strings[nodes[i * N + iName]] === 'ArrayBuffer' && type === 'element') continue; // weak, shortcut
      const to = edges[e + eTo] / N;
      if (r > rank[to]) { retainer[to] = i; retainerEdge[to] = e; rank[to] = r; }
    }
  }
  const label = i => {
    const type = nodeTypes[nodes[i * N + iType]];
    const name = strings[nodes[i * N + iName]];
    if (type === 'object' || type === 'native' || type === 'closure') return String(name).replace(/ @\d+/, '');
    return /string|number|array|regexp|code/.test(type) ? type : `${type}:${String(name).replace(/ @\d+/, '').slice(0, 40)}`;
  };
  const byName = new Map();
  let total = 0;
  for (let i = 0; i < count; i++) {
    const size = nodes[i * N + iSize]; total += size;
    const key = label(i);
    const row = byName.get(key) ?? { name: key, count: 0, bytes: 0 };
    row.count++; row.bytes += size; byName.set(key, row);
  }
  const mb = bytes => Math.round(bytes / 1048576 * 10) / 10;
  const path = i => {
    const out = [];
    const seen = new Set();
    for (let step = 0, node = i; step < depth && retainer[node] !== -1 && !seen.has(node); step++) {
      seen.add(node);
      const edge = retainerEdge[node], type = edgeTypes[edges[edge + eType]];
      const name = type === 'element' || type === 'hidden' ? '[]' : strings[edges[edge + eName]];
      node = retainer[node];
      out.push(`${label(node)}.${name}`);
    }
    return out.join(' <- ');
  };
  // Every array-buffer backing store, grouped by its retainer path (so 200 copies of one thing read as one row).
  const groups = new Map();
  let bufferBytes = 0;
  for (let i = 0; i < count; i++) {
    if (strings[nodes[i * N + iName]] !== 'system / JSArrayBufferData') continue;
    const size = nodes[i * N + iSize];
    bufferBytes += size;
    const key = path(i);
    const row = groups.get(key) ?? { path: key, count: 0, mb: 0 };
    row.count++; row.mb += size / 1048576; groups.set(key, row);
  }
  return {
    totalMb: mb(total), nodes: count, bufferMb: mb(bufferBytes),
    byConstructor: [...byName.values()].sort((a, b) => b.bytes - a.bytes).slice(0, top).map(row => ({ name: row.name, count: row.count, mb: mb(row.bytes) })),
    buffers: [...groups.values()].sort((a, b) => b.mb - a.mb).slice(0, top * 2).map(row => ({ ...row, mb: Math.round(row.mb * 10) / 10 })),
  };
}
