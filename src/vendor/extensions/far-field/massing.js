// Far-field massing: one box per building volume, with the facade numbers that make it read as that building from a
// distance (wall layer, window rhythm, storey height, lit share at night). Engine-free; runtime.js packs the result into
// instanced batches per macro cell.
//
// A mass is `{ x, z, y0, y1, width, depth, yaw, color, facade, kind, group }`:
//   x, z       centre of the footprint (world metres), y0 / y1 bottom and top
//   width      along the box's local x after `yaw`, depth along its local z
//   facade     a facades-kit spec (params.js facadeSpec) or null for plain shading
//   kind       'box' (default) or 'gable' (a pitched roof prism sitting on y0, ridge along local x, y1 = ridge)
//   group      'city' (hidden inside the near field, see runtime.js) or 'region' (always drawn)
import { CARD_KIND, STYLES } from '../facades/materials.js';
import { facadeSpec } from '../facades/params.js';

export const MACRO_CELL = 768;

const GLAZED = new Set(['window', 'storefront', 'curtain', 'ribbon', 'balcony']);
const WINDOW_LIKE = new Set(['window', 'balcony']);

/** Integer macro-cell index of a world coordinate. */
export const cellIndex = (value, size = MACRO_CELL) => Math.floor(value / size);
/** "i:j" key of the macro cell holding (x, z). */
export const cellKey = (x, z, size = MACRO_CELL) => `${cellIndex(x, size)}:${cellIndex(z, size)}`;

/** Groups items with `x`/`z` into Map<cellKey, item[]>. */
export function groupByCell(items, size = MACRO_CELL) {
  const cells = new Map();
  for (const item of items) {
    const key = cellKey(item.x, item.z, size);
    let list = cells.get(key);
    if (!list) cells.set(key, list = []);
    list.push(item);
  }
  return cells;
}

/** A small seeded generator (mulberry32). */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a of a string, 0..1. */
export function hash01(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000003) / 1000003;
}

// --- R7-3 descriptors -------------------------------------------------------------------------------------------------

/** Vertical span a face row set covers: from the lowest row base to the top of the highest repeated storey. */
function rowSpan(rows) {
  let lo = Infinity, hi = -Infinity;
  for (const r of rows) {
    lo = Math.min(lo, r.y0);
    hi = Math.max(hi, r.y0 + (r.y1 - r.y0) * Math.max(1, r.repeat ?? 1));
  }
  return [lo, hi];
}

/** The volume prefix of a face id: 'shaft-street' -> 'shaft', 'street' -> ''. */
const volumeOf = id => {
  const cut = String(id).lastIndexOf('-');
  return cut < 0 ? '' : String(id).slice(0, cut);
};

/**
 * The far facade of one volume from its face rows: the most common glazed bay sets the scheme, window size and room; the
 * repeated row sets the storey height; the first row the ground storey.
 */
export function volumeFacade(spec, faces, { seed = 0, wear = 0.5 } = {}) {
  const style = STYLES[spec?.style] ?? STYLES.stucco;
  const counts = new Map();
  let typical = null, ground = null, bayWidth = 0, bays = 0, card = null, glazing = null;
  for (const face of faces) {
    for (const row of face.rows) {
      const h = row.y1 - row.y0;
      if ((row.repeat ?? 1) > 1 && (!typical || row.repeat > typical.repeat)) typical = { h, repeat: row.repeat };
      if (row.y0 <= 0.01 && (!ground || h > ground)) ground = h;
      for (const bay of row.bays) {
        if (!GLAZED.has(bay.kind)) continue;
        counts.set(bay.kind, (counts.get(bay.kind) ?? 0) + bay.width);
        if (row.y0 > 0.01 || faces.length === 1 || !glazing) {
          bayWidth += bay.width;
          bays++;
          if (bay.glazing) glazing = bay.glazing;
          if (bay.card && bay.card !== 'none') card = bay.card;
        }
      }
    }
  }
  let kind = null, best = 0;
  for (const [k, w] of counts) if (w > best) { best = w; kind = k; }
  const scheme = kind === 'curtain' ? 'curtain' : kind === 'ribbon' ? 'ribbon' : WINDOW_LIKE.has(kind) ? 'punched'
    : kind === 'storefront' ? 'punched' : style.scheme === 'industrial' ? 'industrial' : style.scheme === 'curtain' ? 'curtain' : 'none';
  const storey = Math.min(12, Math.max(2.6, typical?.h ?? ground ?? 3.2));
  const bay = Math.min(12, Math.max(1.2, bays ? bayWidth / bays : 3.2));
  const inset = glazing?.inset ?? (scheme === 'punched' ? bay * 0.25 : 0.02);
  const winWidth = Math.max(0.6, Math.min(bay, scheme === 'curtain' ? bay : bay - 2 * inset));
  const sill = scheme === 'curtain' ? 0 : Math.min(storey - 0.6, glazing?.sill ?? 0.9);
  const head = scheme === 'curtain' ? storey : Math.min(storey - 0.1, Math.max(sill + 0.5, glazing?.head ?? storey - 0.7));
  const night = spec?.night?.windowLit;
  const lit = night ? Math.max(...Object.values(night).filter(Number.isFinite), 0) : 0.4;
  const room = CARD_KIND[card] ?? (scheme === 'curtain' || scheme === 'ribbon' ? 'office' : 'apartment');
  const pitched = ['gable', 'hip', 'pitched'].includes(spec?.roof?.kind);
  return facadeSpec({
    layer: style.layer, scheme, seed: seed % 1, bay, storey, ground: Math.min(12, ground && ground > storey * 1.15 ? ground : storey),
    parapet: Math.min(3, spec?.roof?.parapet ?? 0.9), window: { width: winWidth, sill, head }, lit: Math.min(1, Math.max(0, lit)),
    room, roof: pitched ? 'roof-tile' : 'membrane', wear, trim: 0.85,
  });
}

/**
 * Volumes of a placed R7-3 descriptor (extensions/buildings): its facade faces grouped by volume ('podium-*', 'shaft-*', or
 * the plain street/east/back/west set), each as an axis-aligned box over the face lines, with a far facade. A descriptor
 * without a facade spec falls back to `boxVolumes` over its solid boxes.
 */
export function descriptorVolumes(site, { group = 'city', inset = 0, wear = 0.5 } = {}) {
  const spec = site?.facade;
  if (!spec?.faces?.length) return boxVolumes(site?.boxes ?? [], { group, inset, color: null, seed: hash01(String(site?.id ?? '')) });
  const byVolume = new Map();
  for (const face of spec.faces) {
    const key = volumeOf(face.id);
    if (!byVolume.has(key)) byVolume.set(key, []);
    byVolume.get(key).push(face);
  }
  const seed = hash01(String(site.id ?? site.name ?? 'site'));
  const color = spec.palette?.wall ?? '#d8d2c4';
  const base = site.lot?.y ?? 0;
  const out = [];
  for (const [key, faces] of byVolume) {
    // The volume's own frame: the first face's yaw, folded to a quarter turn, so a lot at an angle gets an oriented box (an
    // axis-aligned box round a turned building would stick out of it at the corners).
    // (Descriptor yaws are rounded to a milliradian: within that of a quarter turn is axis-aligned.)
    let yaw = ((faces[0].yaw % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    if (yaw < 2e-3 || Math.PI / 2 - yaw < 2e-3) yaw = 0;
    const cu = Math.cos(yaw), su = -Math.sin(yaw); // local x in world (x, z)
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; // local u and v
    for (const f of faces) {
      const [ox, , oz] = f.origin;
      const ux = Math.cos(f.yaw), uz = -Math.sin(f.yaw);
      for (const [px, pz] of [[ox, oz], [ox + ux * f.length, oz + uz * f.length]]) {
        const u = px * cu + pz * su, v = -px * su + pz * cu;
        x0 = Math.min(x0, u); x1 = Math.max(x1, u); z0 = Math.min(z0, v); z1 = Math.max(z1, v);
      }
    }
    // A volume drawn by one or two faces (a wing against its neighbour) spans no depth from its lines alone: give it the
    // smallest building depth instead of a sliver.
    if (x1 - x0 < 2) { x0 -= 4; x1 += 4; }
    if (z1 - z0 < 2) { z0 -= 4; z1 += 4; }
    const cu0 = (x0 + x1) / 2, cv0 = (z0 + z1) / 2;
    const cx = cu0 * cu - cv0 * su, cz = cu0 * su + cv0 * cu;
    const [lo, hi] = rowSpan(faces.flatMap(f => f.rows));
    if (!(hi > lo + 0.5)) continue;
    const pitched = ['gable', 'hip', 'pitched'].includes(spec.roof?.kind);
    const y0 = base + lo, y1 = base + hi;
    const facade = volumeFacade(spec, faces, { seed: (seed + hash01(key) * 0.37) % 1, wear });
    const width = x1 - x0, depth = z1 - z0;
    out.push(mass({ x: cx, z: cz, y0, y1, width, depth, yaw, color, facade, group }, inset));
    if (pitched) {
      const rise = Math.min(spec.roof.rise ?? 2.4, Math.min(width, depth) * 0.45);
      const alongX = width >= depth; // the ridge runs along the long side
      out.push({
        // No eave overhang beyond the walls when inset (a proxy inside a near roof must not stick out of it).
        x: cx, z: cz, y0: y1 - inset - 0.02, y1: y1 + rise - 2 * inset, width: (alongX ? width : depth) + (inset > 0 ? -2 * inset : 0.6),
        depth: (alongX ? depth : width) + (inset > 0 ? -2 * inset : 0.6), yaw: alongX ? yaw : yaw + Math.PI / 2, color: spec.palette?.roof ?? '#7d5a4a',
        facade: facadeSpec({ layer: 'siding', scheme: 'none', seed: facade.seed, roof: 'roof-tile', room: null, wear: 0.4 }),
        kind: 'gable', group,
      });
    }
  }
  return out;
}

/** Shrinks a mass by `inset` on its sides and top (a far proxy sits just inside the near building it stands for). */
export function mass(item, inset = 0) {
  const m = { yaw: 0, kind: 'box', group: 'city', facade: null, color: '#cfc8ba', ...item };
  if (inset > 0) {
    m.width = Math.max(0.5, m.width - 2 * inset);
    m.depth = Math.max(0.5, m.depth - 2 * inset);
    m.y1 = Math.max(m.y0 + 0.2, m.y1 - inset);
  }
  return m;
}

/**
 * The fallback for boxes without a facade spec (legacy shells, sheds): the bounding box of the solid, building-sized boxes,
 * topped at the 85th-percentile box top so a mast or sign does not lift the whole mass.
 */
export function boxVolumes(boxes, { group = 'city', inset = 0, minHeight = 2.4, minArea = 6, color = null, seed = 0, facade = null } = {}) {
  const solid = boxes.filter(b => b.solid !== false && !b.hidden && (b.size?.[1] ?? b.height) >= 1.2);
  const big = solid.filter(b => {
    const [w, h, d] = b.size ?? [b.width, b.height, b.depth];
    return w * d >= minArea || (h >= minHeight && Math.max(w, d) >= 3);
  });
  if (!big.length) return [];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity;
  const tops = [];
  let tint = color;
  for (const b of big) {
    const [x, y, z] = b.at ?? [b.x, b.y, b.z];
    const [w, h, d] = b.size ?? [b.width, b.height, b.depth];
    const turned = Math.abs(Math.sin(b.yaw ?? 0)) > 0.7;
    const hw = (turned ? d : w) / 2, hd = (turned ? w : d) / 2;
    x0 = Math.min(x0, x - hw); x1 = Math.max(x1, x + hw); z0 = Math.min(z0, z - hd); z1 = Math.max(z1, z + hd);
    y0 = Math.min(y0, y - h / 2);
    tops.push(y + h / 2);
    if (!tint && w * h >= 8) tint = b.color;
  }
  tops.sort((a, b) => a - b);
  const y1 = tops[Math.min(tops.length - 1, Math.floor(tops.length * 0.85))];
  if (y1 - y0 < minHeight) return [];
  return [mass({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, y0, y1, width: x1 - x0, depth: z1 - z0, color: tint ?? '#cfc8ba',
    facade: facade ?? facadeSpec({ layer: 'concrete', scheme: 'none', seed, room: null, roof: 'membrane', wear: 0.55 }), group }, inset)];
}
