// Minimal glTF 2.0 binary reader/writer used by the vehicle rig splitter.
// It only understands what the OpenCity vehicle GLBs use: one BIN chunk, byte-aligned
// accessors (no sparse), triangle-list primitives and mesh-only bufferViews.
const COMPONENT = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

export function parseGlb(buffer) {
  if (buffer.readUInt32LE(0) !== 0x46546c67) throw new Error('Not a GLB');
  let offset = 12, json = null, bin = null;
  while (offset < buffer.length) {
    const length = buffer.readUInt32LE(offset), type = buffer.readUInt32LE(offset + 4);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 0x4e4f534a) json = JSON.parse(body.toString('utf8'));
    else if (type === 0x004e4942) bin = Buffer.from(body);
    offset += 8 + length;
  }
  return { json, bin };
}

export function readAccessor(doc, index) {
  const { json, bin } = doc;
  const a = json.accessors[index];
  if (a.sparse) throw new Error('Sparse accessors are not supported');
  const [Type, size] = COMPONENT[a.componentType];
  const width = WIDTH[a.type];
  const view = json.bufferViews[a.bufferView];
  const stride = view.byteStride || width * size;
  const start = (view.byteOffset || 0) + (a.byteOffset || 0);
  const out = new Type(a.count * width);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const getter = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[a.componentType];
  for (let i = 0; i < a.count; i++) for (let c = 0; c < width; c++) out[i * width + c] = dv[getter](start + i * stride + c * size, true);
  return { data: out, width, componentType: a.componentType, type: a.type, normalized: !!a.normalized };
}

// Rebuild BIN so only data reachable from accessors, images and other bufferView users stays.
// New accessors are described as { data: TypedArray, type, componentType, normalized?, target?, min?, max? }.
export function writeGlb(doc, pending) {
  const { json } = doc;
  const chunks = [];
  let length = 0;
  const push = (bytes, align = 4) => {
    const pad = (align - (length % align)) % align;
    if (pad) { chunks.push(Buffer.alloc(pad)); length += pad; }
    const at = length;
    chunks.push(bytes); length += bytes.length;
    return at;
  };
  const oldViews = json.bufferViews;
  const oldAccessors = json.accessors;
  const newViews = [];
  const newAccessors = [];
  const accessorMap = new Map();
  const viewFor = (bytes, target) => {
    const byteOffset = push(bytes);
    newViews.push({ buffer: 0, byteOffset, byteLength: bytes.length, ...(target ? { target } : {}) });
    return newViews.length - 1;
  };
  const targets = new Map();
  for (const mesh of json.meshes) for (const p of mesh.primitives) {
    for (const index of Object.values(p.attributes)) targets.set(index, 34962);
    if (p.indices !== undefined) targets.set(p.indices, 34963);
  }
  const remap = old => {
    if (accessorMap.has(old)) return accessorMap.get(old);
    let acc;
    if (typeof old === 'object') {
      const { data, type, componentType, normalized, min, max } = old;
      const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      acc = { bufferView: viewFor(bytes, old.target), componentType, count: data.length / WIDTH[type], type };
      if (normalized) acc.normalized = true;
      if (min) acc.min = min;
      if (max) acc.max = max;
    } else {
      const a = oldAccessors[old];
      const view = oldViews[a.bufferView];
      const [, size] = COMPONENT[a.componentType];
      const width = WIDTH[a.type];
      const stride = view.byteStride || width * size;
      // Re-pack to a tightly strided copy so shared interleaved views stay valid.
      const packed = Buffer.alloc(a.count * width * size);
      const base = (view.byteOffset || 0) + (a.byteOffset || 0);
      for (let i = 0; i < a.count; i++) doc.bin.copy(packed, i * width * size, base + i * stride, base + i * stride + width * size);
      acc = { ...a, bufferView: viewFor(packed, view.target ?? targets.get(old)) };
      delete acc.byteOffset;
    }
    newAccessors.push(acc);
    accessorMap.set(old, newAccessors.length - 1);
    return newAccessors.length - 1;
  };
  const touch = key => (key === undefined ? key : remap(key));
  for (const mesh of json.meshes) for (const p of mesh.primitives) {
    for (const name of Object.keys(p.attributes)) p.attributes[name] = touch(p.attributes[name]);
    if (p.indices !== undefined) p.indices = touch(p.indices);
    for (const target of p.targets || []) for (const name of Object.keys(target)) target[name] = touch(target[name]);
  }
  for (const anim of json.animations || []) for (const s of anim.samplers) { s.input = touch(s.input); s.output = touch(s.output); }
  for (const skin of json.skins || []) if (skin.inverseBindMatrices !== undefined) skin.inverseBindMatrices = touch(skin.inverseBindMatrices);
  for (const image of json.images || []) {
    if (image.bufferView === undefined) continue;
    const v = oldViews[image.bufferView];
    image.bufferView = viewFor(doc.bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength));
  }
  json.accessors = newAccessors;
  json.bufferViews = newViews;
  json.buffers = [{ byteLength: 0 }];
  const binPad = (4 - (length % 4)) % 4;
  if (binPad) { chunks.push(Buffer.alloc(binPad)); length += binPad; }
  json.buffers[0].byteLength = length;
  const jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jsonChunk.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jh, jsonChunk, bh, ...chunks]);
}
