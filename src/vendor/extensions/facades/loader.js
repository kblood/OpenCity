// Loads the facade atlas (export/facades, built by tools/facades/build_atlas.py and tools/facades/pack_rooms.py) into
// three.js texture arrays: one layer per material, room card or shop sign, mipmapped, anisotropic.
//
// Strips are WebP images with the layers stacked top to bottom, each layer already stored bottom-up (v = 0 is its bottom
// row), so a strip uploads as a DataArrayTexture without a flip. KTX2 hook: pass `decode` to supply the layers some
// other way (a KTX2 transcoder once R4-3 lands); it receives the url and must resolve to { data, width, height }.
const bytesOf = texture => {
  const { width, height, depth } = texture.image;
  const channels = texture.userData?.channels ?? 4;
  return Math.round(width * height * depth * channels * (texture.generateMipmaps ? 4 / 3 : 1));
};

/** Decodes an image URL to RGBA bytes in the browser (createImageBitmap + a 2D canvas). Opaque images only. */
export async function decodeImage(url, { fetch = globalThis.fetch } = {}) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`facades: ${url} answered ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(bitmap.width, bitmap.height)
    : Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  return { data: new Uint8Array(data.buffer), width: canvas.width, height: canvas.height };
}

/**
 * A texture array from one decoded strip of `layers` layers, each `width` x `width / aspect` (square by default).
 * `red: true` keeps only the red channel (a one-byte mask, such as the sign lettering).
 */
export function arrayTexture(THREE, { data, width, height }, layers, { srgb = false, repeat = true, anisotropy = 8, aspect = 1, red = false } = {}) {
  const layerHeight = width / aspect;
  if (height !== layerHeight * layers) throw new Error(`facades: strip is ${width}x${height}, expected ${layers} layers of ${width}x${layerHeight}`);
  let pixels = data;
  if (red) {
    pixels = new Uint8Array(width * height);
    for (let i = 0; i < pixels.length; i++) pixels[i] = data[i * 4];
  }
  const texture = new THREE.DataArrayTexture(pixels, width, layerHeight, layers);
  texture.format = red ? THREE.RedFormat : THREE.RGBAFormat;
  if (red) texture.unpackAlignment = 1;
  texture.userData.channels = red ? 1 : 4;
  texture.type = THREE.UnsignedByteType;
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.wrapS = texture.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
}

/** One-texel stand-ins used until the atlas has loaded (or if it never does): mid grey, flat, a dim room. */
export function fallbackTextures(THREE, { layers, rooms }) {
  const fill = (count, rgba) => {
    const data = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) data.set(rgba, i * 4);
    const texture = new THREE.DataArrayTexture(data, 1, 1, count);
    texture.needsUpdate = true;
    return texture;
  };
  const albedo = fill(layers, [188, 188, 188, 255]);
  albedo.colorSpace = THREE.SRGBColorSpace;
  // No lettering until the sign atlas arrives: the shader draws plain fascia panels (fcSign.x = 0).
  return { albedo, normal: fill(layers, [128, 128, 230, 255]), rooms: fill(rooms, [70, 62, 54, 255]), signs: fill(1, [0, 0, 0, 255]),
    fallback: true };
}

/**
 * Loads the material strips at `materialSize`, the room strip at `roomSize` and the sign lettering at `signSize`.
 * @returns {Promise<{manifest: object, rooms: object|null, signs: object[]|null, textures: {albedo, normal, rooms, signs}, bytes: number}>}
 */
export async function loadFacadeAtlas({ THREE, baseUrl, materialSize = 512, roomSize = 512, signSize = 512, anisotropy = 8,
  fetch = globalThis.fetch, decode = url => decodeImage(url, { fetch }) }) {
  const base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
  const json = async name => {
    const response = await fetch(base + name);
    if (!response.ok) throw new Error(`facades: ${base + name} answered ${response.status}`);
    return response.json();
  };
  const manifest = await json('manifest.json');
  const layers = manifest.layers.length;
  const pick = (sizes, wanted) => sizes.includes(wanted) ? wanted : sizes.reduce((best, size) => Math.abs(size - wanted) < Math.abs(best - wanted) ? size : best);
  const size = pick(manifest.sizes, materialSize);
  const [albedo, normal] = await Promise.all([
    decode(`${base}materials-${size}-albedo.webp`).then(image => arrayTexture(THREE, image, layers, { srgb: true, anisotropy })),
    decode(`${base}materials-${size}-normal.webp`).then(image => arrayTexture(THREE, image, layers, { anisotropy })),
  ]);
  let rooms = null, roomTexture = null;
  if (manifest.rooms?.length) {
    rooms = manifest.rooms;
    const roomSizeUsed = pick(manifest.roomSizes ?? [roomSize], roomSize);
    roomTexture = arrayTexture(THREE, await decode(`${base}rooms-${roomSizeUsed}.webp`), rooms.length,
      { srgb: true, repeat: false, anisotropy: Math.min(anisotropy, 4) });
  }
  let signs = null, signTexture = null;
  if (manifest.signs?.length) {
    signs = manifest.signs;
    const signSizeUsed = pick(manifest.signSizes ?? [signSize], signSize);
    signTexture = arrayTexture(THREE, await decode(`${base}signs-${signSizeUsed}.webp`), signs.length,
      { repeat: false, anisotropy: Math.min(anisotropy, 8), aspect: manifest.signAspect ?? 8, red: true });
  }
  const textures = { albedo, normal, rooms: roomTexture, signs: signTexture };
  const bytes = Object.values(textures).filter(Boolean).reduce((sum, texture) => sum + bytesOf(texture), 0);
  return { manifest, rooms, signs, textures, bytes, size };
}

export { bytesOf as textureBytes };
