// MEM-1: take a V8 heap snapshot over CDP and summarise it without DevTools: bytes by constructor, and the largest
// array-buffer backing stores with a short retainer path, so a memory regression names its owner.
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

export async function summariseHeapSnapshot(file, { top = 40, depth = 8 } = {}) {
  const snapshot = JSON.parse(await readFile(file, 'utf8'));
  const { meta } = snapshot.snapshot;
  const nf = meta.node_fields, ef = meta.edge_fields;
  const N = nf.length, E = ef.length;
  const nodeTypes = meta.node_types[0], edgeTypes = meta.edge_types[0];
  const iType = nf.indexOf('type'), iName = nf.indexOf('name'), iSize = nf.indexOf('self_size'), iEdges = nf.indexOf('edge_count');
  const eType = ef.indexOf('type'), eName = ef.indexOf('name_or_index'), eTo = ef.indexOf('to_node');
  const { nodes, edges, strings } = snapshot;
  const count = nodes.length / N;
  const firstEdge = new Uint32Array(count + 1);
  for (let i = 0; i < count; i++) firstEdge[i + 1] = firstEdge[i] + nodes[i * N + iEdges] * E;
  // Reverse edges, skipping weak ones, so each node can name what keeps it alive.
  const retainer = new Int32Array(count).fill(-1), retainerEdge = new Int32Array(count).fill(-1);
  for (let i = 0; i < count; i++) {
    for (let e = firstEdge[i]; e < firstEdge[i + 1]; e += E) {
      const type = edgeTypes[edges[e + eType]];
      if (type === 'weak' || type === 'shortcut') continue;
      const to = edges[e + eTo] / N;
      if (retainer[to] === -1 || nodeTypes[nodes[retainer[to] * N + iType]] === 'hidden') { retainer[to] = i; retainerEdge[to] = e; }
    }
  }
  const label = i => {
    const type = nodeTypes[nodes[i * N + iType]];
    const name = strings[nodes[i * N + iName]];
    if (type === 'object' || type === 'native' || type === 'closure') return name;
    return /string|number|array|regexp|code/.test(type) ? type : `${type}:${String(name).slice(0, 40)}`;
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
    for (let step = 0, node = i; step < depth && retainer[node] !== -1; step++) {
      const edge = retainerEdge[node], type = edgeTypes[edges[edge + eType]];
      const name = type === 'element' || type === 'hidden' ? '[]' : strings[edges[edge + eName]];
      node = retainer[node];
      out.push(`${label(node)}.${name}`);
    }
    return out.join(' <- ');
  };
  const largest = [];
  for (let i = 0; i < count; i++) {
    const size = nodes[i * N + iSize];
    if (size < 262144) continue;
    largest.push({ i, size });
  }
  largest.sort((a, b) => b.size - a.size);
  // Group the big buffers by their retainer path, so 200 copies of one thing read as one row.
  const groups = new Map();
  for (const { i, size } of largest) {
    const key = path(i);
    const row = groups.get(key) ?? { path: key, node: label(i), count: 0, mb: 0 };
    row.count++; row.mb += size / 1048576; groups.set(key, row);
  }
  return {
    totalMb: mb(total), nodes: count,
    byConstructor: [...byName.values()].sort((a, b) => b.bytes - a.bytes).slice(0, top).map(row => ({ name: row.name, count: row.count, mb: mb(row.bytes) })),
    largestBuffers: [...groups.values()].sort((a, b) => b.mb - a.mb).slice(0, top).map(row => ({ ...row, mb: Math.round(row.mb * 10) / 10 })),
  };
}
