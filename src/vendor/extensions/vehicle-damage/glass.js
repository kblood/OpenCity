export function createCrackedGlassMap(THREE) {
  const size = 64;
  const pixels = new Uint8Array(size * size * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) pixels.set([182, 207, 219, 104], offset);
  const center = [31, 29];
  const spokes = Array.from({ length: 10 }, (_, i) => {
    const angle = i * Math.PI / 5 + Math.sin(i * 19) * 0.18;
    const length = 22 + (i * 17) % 18;
    return [center[0] + Math.cos(angle) * length, center[1] + Math.sin(angle) * length];
  });
  const segments = spokes.map(end => [center, end]);
  for (const fraction of [0.26, 0.49, 0.74]) {
    const ring = spokes.map(([x, y], i) => {
      const t = fraction + Math.sin(i * 7) * 0.075;
      return [center[0] + (x - center[0]) * t, center[1] + (y - center[1]) * t];
    });
    ring.forEach((point, i) => {
      if ((i + Math.floor(fraction * 10)) % 4) segments.push([point, ring[(i + 1) % ring.length]]);
    });
  }
  for (const [[ax, ay], [bx, by]] of segments) {
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) * 2));
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(ax + (bx - ax) * i / steps);
      const y = Math.round(ay + (by - ay) * i / steps);
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const offset = (y * size + x) * 4;
      pixels.set([245, 252, 255, 255], offset);
    }
  }
  const texture = new THREE.DataTexture(pixels, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export function projectGlassUV(THREE, geometry) {
  geometry.computeBoundingBox();
  const minimum = geometry.boundingBox.min.toArray();
  const span = geometry.boundingBox.max.toArray().map((value, i) => value - minimum[i]);
  const [u, v] = [0, 1, 2].sort((a, b) => span[b] - span[a]);
  const position = geometry.attributes.position;
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    uv[i * 2] = (position.getComponent(i, u) - minimum[u]) / Math.max(1e-6, span[u]);
    uv[i * 2 + 1] = (position.getComponent(i, v) - minimum[v]) / Math.max(1e-6, span[v]);
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
