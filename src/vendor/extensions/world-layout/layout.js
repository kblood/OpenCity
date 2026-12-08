// A compiled, query-ready layout: point tests for land, inland water, districts and sections, terrain height, and the
// grid. Compiling is cheap (no rasterisation); every query is a pure function of the document.
import { SCHEMA, migrate } from './schema.js';
import { createGrid } from './grid.js';
import { bbox, polygonTest, polylineDistance, segmentDistance, shapesOf } from './geometry.js';

export const INLAND_WATER_KINDS = ['lake', 'quarry', 'marsh', 'reservoir', 'harbour', 'pond'];

/**
 * @param {object} doc a world-layout document (any version `migrate` knows)
 * @param {{ grid?: object, seed?: number, inlandKinds?: string[] }} [opts] passed to migrate for unversioned documents
 */
export function compileLayout(doc, opts = {}) {
  const layout = doc.schema === SCHEMA ? doc : migrate(doc, opts);
  const grid = createGrid(layout.grid);
  const inlandKinds = new Set(opts.inlandKinds ?? INLAND_WATER_KINDS);

  const land = layout.land.flatMap(l => shapesOf(l).map(poly => ({ id: l.id, kind: l.kind, poly, test: polygonTest(poly) })));
  const waterAreas = layout.water.filter(w => inlandKinds.has(w.kind)).flatMap(w => shapesOf(w).map(poly => ({ id: w.id, kind: w.kind, poly, test: polygonTest(poly) })));
  // Linear water (rivers, canals, sloughs) as segments with a half width and a padded bounding box.
  const waterLines = [];
  for (const w of layout.water) {
    const lines = w.line ? [[w.line, w.widths ?? null]] : w.lines ? w.lines.map(l => [l, null]) : [];
    for (const [line, widths] of lines) {
      for (let i = 0; i + 1 < line.length; i++) {
        const half = (widths?.[i] ?? w.width ?? 0) / 2;
        const [x0, z0, x1, z1] = bbox([line[i], line[i + 1]]);
        waterLines.push({ id: w.id, kind: w.kind, a: line[i], b: line[i + 1], half, box: [x0 - half, z0 - half, x1 + half, z1 + half] });
      }
    }
  }
  const districts = layout.districts.map(d => ({ d, test: polygonTest(d.poly), box: bbox(d.poly) }));
  const sectionIds = new Set(layout.sections.map(s => s.id));
  const hills = layout.terrain?.hills ?? [];

  const isLand = (x, z) => land.some(s => s.test(x, z));
  const inlandWaterAt = (x, z) => waterAreas.find(t => t.test(x, z))?.id ??
    waterLines.find(s => x >= s.box[0] && x <= s.box[2] && z >= s.box[1] && z <= s.box[3] && s.half > 0 && segmentDistance(x, z, s.a, s.b) <= s.half)?.id ?? null;
  const districtAt = (x, z) => districts.find(t => t.test(x, z))?.d ?? null;
  /** The district containing a point, else the one whose outline is nearest (for points on seams and in water). */
  const nearestDistrict = (x, z) => {
    const inside = districtAt(x, z);
    if (inside) return inside;
    let best = null, bd = Infinity;
    for (const t of districts) {
      const [x0, z0, x1, z1] = t.box;
      const boxGap = Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(z0 - z, 0, z - z1));
      if (boxGap >= bd) continue;
      const dist = polylineDistance(x, z, t.d.poly, true);
      if (dist < bd) { bd = dist; best = t.d; }
    }
    return best;
  };
  const sectionAt = (x, z) => nearestDistrict(x, z)?.section ?? null;
  /** Height above sea level from the authored hills (smooth domes: h * (1 - (d/r)^2)), max of overlapping hills. */
  const heightAt = (x, z) => {
    let h = 0;
    for (const hill of hills) {
      const d2 = ((x - hill.at[0]) ** 2 + (z - hill.at[1]) ** 2) / hill.radius ** 2;
      if (d2 < 1) h = Math.max(h, hill.height * (1 - d2));
    }
    return h;
  };
  /** Section that owns a tile: the one at the tile centre. Each tile has exactly one owner. */
  const tileOwner = (i, j) => sectionAt(...grid.tileCenter(i, j));

  return {
    doc: layout, grid, land, waterAreas, waterLines, sectionIds,
    isLand, inlandWaterAt, districtAt, nearestDistrict, sectionAt, heightAt, tileOwner,
    section: id => layout.sections.find(s => s.id === id) ?? null,
  };
}
