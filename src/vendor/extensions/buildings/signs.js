// Sign atlas: every sign face of every building packed into one texture, so a host draws all signs of a site (or the
// city) in one batch. `layoutAtlas` is pure; `paintAtlas` draws into any Canvas2D-like context the host provides
// (an OffscreenCanvas, a DOM canvas, node-canvas), so this file never touches the DOM itself.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const signKey = sign => `${sign.style}|${sign.background}|${sign.color}|${sign.text}|${Math.round(sign.size[0] / sign.size[1] * 4)}`;

/**
 * Shelf-packs unique sign faces. Returns { width, height, entries: Map<key, { x, y, w, h, uv }>, overflow: [key],
 * pixelsPerMetre }. `uv` is [u0, v0, u1, v1] for a texture uploaded with flipY (three.js CanvasTexture default).
 * When the faces do not fit at `pixelsPerMetre`, the density (and the row limits with it) steps down by a tenth until
 * they do, down to `minPixelsPerMetre`: a softer sign beats a blank panel. `overflow` lists only faces that still did
 * not fit at the floor, and `pixelsPerMetre` is the density used, so a host can log when its atlas is too small.
 */
export function layoutAtlas(signs, { width = 1024, maxHeight = 1024, pixelsPerMetre = 96, minRow = 24, maxRow = 96, padding = 4,
  minPixelsPerMetre = 32 } = {}) {
  const unique = new Map();
  for (const sign of signs) {
    const key = signKey(sign);
    if (!unique.has(key)) unique.set(key, sign);
  }
  let density = pixelsPerMetre, atlas;
  for (;;) {
    atlas = pack(unique, { width, maxHeight, padding, density, minRow: minRow * density / pixelsPerMetre, maxRow: maxRow * density / pixelsPerMetre });
    if (!atlas.overflow.length || density <= minPixelsPerMetre) return atlas;
    density = Math.max(minPixelsPerMetre, density * 0.9);
  }
}

function pack(unique, { width, maxHeight, padding, density, minRow, maxRow }) {
  const items = [...unique.entries()].map(([key, sign]) => {
    const h = Math.round(clamp(sign.size[1] * density, minRow, maxRow));
    const w = Math.round(clamp(h * sign.size[0] / sign.size[1], h * 0.5, width - padding * 2));
    return { key, sign, w, h };
  }).sort((a, b) => b.h - a.h || a.key.localeCompare(b.key));
  const entries = new Map(), overflow = [];
  let x = padding, y = padding, row = 0;
  for (const item of items) {
    if (x + item.w + padding > width) { x = padding; y += row + padding; row = 0; }
    if (y + item.h + padding > maxHeight) { overflow.push(item.key); continue; }
    entries.set(item.key, { x, y, w: item.w, h: item.h, sign: item.sign });
    x += item.w + padding; row = Math.max(row, item.h);
  }
  let height = 1;
  while (height < y + row + padding) height *= 2;
  for (const entry of entries.values()) {
    entry.uv = [entry.x / width, 1 - (entry.y + entry.h) / height, (entry.x + entry.w) / width, 1 - entry.y / height];
  }
  return { width, height, entries, overflow, pixelsPerMetre: density };
}

/**
 * Paints a laid-out atlas. `font` is a CSS family list; styles: 'box' (panel and border), 'neon' (glow), 'glyph'.
 * The panel is painted at `panelAlpha` and the lettering opaque, so a host can use the alpha as a glow mask: a lit sign
 * then glows mostly in its lettering and keeps its contrast at night. Hosts that ignore alpha see the same colours.
 */
export function paintAtlas(ctx, atlas, { font = '"Trebuchet MS", "Segoe UI", Arial, sans-serif', panelAlpha = 0.5 } = {}) {
  ctx.clearRect(0, 0, atlas.width, atlas.height);
  for (const { x, y, w, h, sign } of atlas.entries.values()) {
    ctx.save();
    ctx.globalAlpha = panelAlpha;
    ctx.fillStyle = sign.background;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 1;
    if (sign.style === 'box') {
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = Math.max(1, h * 0.05);
      ctx.strokeRect(x + ctx.lineWidth, y + ctx.lineWidth, w - ctx.lineWidth * 2, h - ctx.lineWidth * 2);
    }
    const weight = sign.style === 'glyph' ? '900' : sign.style === 'box' ? '800' : '700';
    let size = h * (sign.style === 'glyph' ? 0.82 : sign.style === 'box' ? 0.64 : 0.58);
    ctx.font = `${weight} ${size}px ${font}`;
    const fit = w * 0.9;
    const measured = ctx.measureText(sign.text).width;
    if (measured > fit) { size *= fit / measured; ctx.font = `${weight} ${size}px ${font}`; }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = sign.color;
    // Neon: no baked halo (it would show by day). The host's glow mask lights the tube lettering at night.
    ctx.fillText(sign.text, x + w / 2, y + h / 2 + size * 0.04);
    ctx.restore();
  }
  return atlas;
}
