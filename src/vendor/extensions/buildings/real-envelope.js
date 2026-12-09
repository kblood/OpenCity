// Builds the exterior shell of a real-profile building FROM its facade spec, so the massing a player walks past and the
// bays R7-4's renderer reads can never disagree: every opening, pane and door below is a bay of a face row.
import { DOORS, WINDOWS } from './real-scale.js';
import { C, leaf } from './real-parts.js';

const GLAZED = new Set(['window', 'storefront', 'curtain', 'ribbon', 'balcony']);
const DEFAULT_GLAZING = {
  window: { inset: 0.8, sill: 0.9, head: 2.3 }, storefront: { inset: 0.04, sill: 0.45, head: 3.2 }, curtain: { inset: 0.02, sill: 0.9, head: 3.5 },
  ribbon: { inset: 0.02, sill: 0.9, head: 3.5 }, balcony: { inset: 0.3, sill: 0.0, head: 2.1 },
};

/** The sill and head of a glazed bay, filled from the defaults for its kind (heights from the storey base). */
export const glazingOf = b => ({ ...DEFAULT_GLAZING[b.kind], ...b.glazing });

/**
 * Walls, openings, panes, door leaves and mullions for every face row. `opts`: wall colour, `thick`, the light id the
 * lit panes glow with, `random` (which panes are lit), `lit` the fraction of glazed bays lit at night, `frame` colour,
 * `doorExtra(bay)` extra door options (lock, business, property). Returns the doors it made.
 */
export function envelope(s, id, faces, { wall, thick = 0.25, light = null, random = null, lit = 0.45, frame = C.FRAME, doorExtra = () => ({}), litBand = 0.42, backing = null } = {}) {
  const made = [];
  for (const f of faces) {
    const [ox, , oz] = f.origin, ux = Math.round(Math.cos(f.yaw)), uz = -Math.round(Math.sin(f.yaw)), nx = Math.round(Math.sin(f.yaw)), nz = Math.round(Math.cos(f.yaw));
    const pos = (t, y, out = 0) => [ox + ux * t + nx * out, y, oz + uz * t + nz * out];
    const alongX = Math.abs(ux) === 1;
    const paneSize = (w, h) => alongX ? [w, h, 0.05] : [0.05, h, w];
    const trimSize = (w, h) => alongX ? [w, h, 0.12] : [0.12, h, w];
    for (const r of f.rows) for (let k = 0; k < r.repeat; k++) {
      const h = r.y1 - r.y0, base = r.y0 + k * h;
      const holes = [], leaves = [];
      if (backing && r.id !== 'ground' && r.bays.some(b => GLAZED.has(b.kind))) {   // the room's back wall seen through the glass (R7-4 replaces it with interior cards)
        const depth = thick / 2 + backing.depth, c = pos(f.length / 2, base + h / 2, -depth);
        s.trim(c, alongX ? [f.length - 0.2, h, 0.1] : [0.1, h, f.length - 0.2], backing.color);
      }
      // Runs of ribbon and curtain bays make ONE opening (the mullions are the facade renderer's, not geometry).
      const bays = [];
      for (const b of r.bays) {
        const last = bays[bays.length - 1];
        if ((b.kind === 'ribbon' || b.kind === 'curtain') && last && last.kind === b.kind && last.to === b.from && !last.door) bays[bays.length - 1] = { ...last, to: b.to, width: last.width + b.width, merged: (last.merged ?? 1) + 1 };
        else bays.push(b);
      }
      for (const b of bays) {
        if (b.kind === 'blank' || b.kind === 'spandrel') continue;
        if (GLAZED.has(b.kind)) {
          const g = glazingOf(b);
          holes.push({ from: b.from + g.inset, to: b.to - g.inset, bottom: g.sill, top: Math.min(g.head, h - 0.05), b, g });
        } else if (b.kind === 'entrance' || b.kind === 'lobby') {
          const dw = DOORS[b.use ?? 'personal'].size, top = Math.min(b.glazing?.head ?? Math.max(dw[1] + 0.3, 2.6), h - 0.05);
          if (b.door) holes.push({ from: b.from, to: b.to, bottom: 0, top, b, door: true });
          else leaves.push({ b, dw });
        } else if (b.kind === 'garage-door' || b.kind === 'loading-door') {
          const dw = b.size ?? DOORS[b.use ?? 'garageDouble'].size;
          if (b.door) holes.push({ from: b.from + (b.width - dw[0]) / 2, to: b.to - (b.width - dw[0]) / 2, bottom: 0, top: dw[1], b, door: true });
          else leaves.push({ b, dw });
        } else if (b.kind === 'open' || b.kind === 'louvre' || b.kind === 'screen') {
          holes.push({ from: b.from + (b.pier ?? 0), to: b.to - (b.pier ?? 0), bottom: b.sill ?? 1.0, top: h - (b.beam ?? 0.5), b, open: true });
        }
      }
      const q = (ww, hh, dd) => (alongX ? [ww, hh, dd] : [dd, hh, ww]);
      // A downlight over an entrance and the pool it throws on the ground in front (ground-floor entrances with a light group only).
      const entranceGlow = (b, mid, dh) => {
        if (!light || base !== 0 || b.light === false || !(b.kind === 'entrance' || b.kind === 'lobby') || b.use === 'residential') return;
        const y = Math.min(dh + 0.34, h - 0.3);
        s.trim(pos(mid, y, thick / 2 + 0.12), q(0.4, 0.12, 0.22), C.DARK_METAL);
        s.lit(pos(mid, y - 0.075, thick / 2 + 0.12), q(0.3, 0.02, 0.14), C.LENS, light, { level: 0.9 });
        s.pool(pos(mid, 0.03, thick / 2 + 1.4), alongX ? [1.8, 1.4] : [1.4, 1.8], C.WARM, light, { level: 0.4 });
      };
      // Entrance glass that glows from inside at night like the shopfronts (a pane, so it tints by day and warms by night).
      const lite = light && base === 0 ? (tag, t, y, ww, hh, out) => s.pane(`${id}:${f.id}-${tag}-${b0.from}`, pos(t, y, thick / 2 + out), paneSize(ww, hh), { smashable: false, light, level: litBand * 1.1 }) : null;
      let b0 = null;
      for (const { b, dw } of leaves) {   // a door that is only a picture of one (exterior tier): a flat leaf on the wall
        const mid = (b.from + b.to) / 2, w = Math.min(dw[0], b.width - 0.05);
        s.trim(pos(mid, base + (b.raise ?? 0) + dw[1] / 2, thick / 2), trimSize(w, dw[1]), b.color ?? '#5b6670');
        s.trim(pos(mid, base + (b.raise ?? 0) + dw[1] + 0.05, thick / 2 + 0.01), trimSize(w + 0.2, 0.1), '#e9e5da');
        b0 = b;
        leafDetail(s, (t, y, out) => pos(t, y, thick / 2 + out), alongX, mid, w, base + (b.raise ?? 0), dw[1], b, frame, lite);
        entranceGlow(b, mid, dw[1]);
      }
      s.wall(ox, oz, ox + ux * f.length, oz + uz * f.length, base, h, thick, wall, holes.map(({ from, to, bottom, top }) => ({ from, to, bottom, top })), { facade: 'wall' });
      for (const o of holes) {
        const { b } = o, w = o.to - o.from, mid = (o.from + o.to) / 2, ph = o.top - o.bottom;
        const glow = light ? (b.glow ? true : (random ? random() < lit : true)) : false;
        const paneExtra = glow ? { light, level: litBand * (0.7 + (random ? random() * 0.6 : 0.3)) } : {};
        if (o.open) { if (b.kind !== 'open') s.detail(pos(mid, base + (o.bottom + o.top) / 2, 0), trimSize(w - 0.1, ph - 0.1), '#8d949a'); continue; }
        if (o.door) {
          const row = DOORS[b.use ?? (b.kind === 'entrance' || b.kind === 'lobby' ? 'personal' : 'garageDouble')];
          const dwid = Math.min(row.size[0], w), dl = mid - dwid / 2, dr = mid + dwid / 2;
          if (b.kind === 'entrance' || b.kind === 'lobby') {
            if (dl - o.from > 0.1) s.pane(`${id}:${f.id}-${r.id}-${b.from}-l`, pos((o.from + dl) / 2, base + o.top / 2, 0), paneSize(dl - o.from - 0.04, o.top - 0.04), paneExtra);
            if (o.to - dr > 0.1) s.pane(`${id}:${f.id}-${r.id}-${b.from}-r`, pos((dr + o.to) / 2, base + o.top / 2, 0), paneSize(o.to - dr - 0.04, o.top - 0.04), paneExtra);
            if (o.top - row.size[1] > 0.15) s.pane(`${id}:${f.id}-${r.id}-${b.from}-t`, pos(mid, base + (row.size[1] + o.top) / 2, 0), paneSize(dwid, o.top - row.size[1] - 0.04), paneExtra);
          }
          if (b.kind === 'entrance' || b.kind === 'lobby') {   // frame: jambs and head round the leaf pair
            for (const x of [dl - 0.03, dr + 0.03]) s.trim(pos(x, base + row.size[1] / 2, thick / 2 - 0.04), trimSize(0.06, row.size[1]), frame);
            s.trim(pos(mid, base + row.size[1] + 0.03, thick / 2 - 0.04), trimSize(dwid + 0.12, 0.06), frame);
            // Vertical pull bars on the leaf stiles (one for a single leaf, a pair for a double), with a kick plate and a mid rail so the glass leaf reads as a door.
            for (const hx of dwid > 1.4 ? [mid - 0.14, mid + 0.14] : [dr - 0.14]) s.trim(pos(hx, base + 1.05, thick / 2 + 0.07), trimSize(0.035, 0.6), '#d7dbde');
            s.trim(pos(mid, base + 0.13, thick / 2 + 0.01), trimSize(dwid - 0.12, 0.26), frame);
            s.trim(pos(mid, base + row.size[1] - 0.14, thick / 2 + 0.01), trimSize(dwid - 0.12, 0.1), frame);
          }
          if (light && base === 0 && (b.kind === 'entrance' || b.kind === 'lobby')) {   // interior glow seen through the door glass
            s.lit(pos(mid, base + row.size[1] / 2, -0.12), alongX ? [dwid - 0.1, row.size[1] - 0.1, 0.02] : [0.02, row.size[1] - 0.1, dwid - 0.1], '#cfc4ac', light, { level: 0.3 });   // a lit surface behind the glass leaf (not a collider)
            entranceGlow(b, mid, row.size[1]);
          }
          if (b.door) made.push(leaf(s, b.door, b.use ?? (b.kind === 'garage-door' ? 'garageDouble' : 'personal'), pos(mid, base, 0), { yaw: f.yaw, ...(b.doorKind ? { kind: b.doorKind } : {}), ...doorExtra(b) }));
          continue;
        }
        const n = (b.kind === 'ribbon' || b.kind === 'curtain') && b.merged && b.paneGroup ? Math.ceil(b.merged / b.paneGroup) : 1;
        // The room behind each pane, for R7-4's interior-mapped glass: one bay wide, a storey tall, the pane's bottom edge above its floor.
        const room = b.card ? { card: b.card, room: [Math.round(b.width / (b.merged ?? 1) * 1000) / 1000, Math.round(h * 1000) / 1000, Math.round((o.bottom + 0.04) * 1000) / 1000] } : null;
        for (let i = 0; i < n; i++) {
          const pw = w / n, g = light ? (b.glow ? true : (random ? random() < lit : true)) : false;
          const px = n > 1 ? { ...(g ? { light, level: litBand * (0.7 + (random ? random() * 0.6 : 0.3)) } : {}) } : paneExtra;
          s.pane(`${id}:${f.id}-${r.id}-${k}-${b.from}${n > 1 ? `-${i}` : ''}`, pos(o.from + pw * (i + 0.5), base + o.bottom + ph / 2, 0), paneSize(pw - 0.08, ph - 0.08), room ? { ...px, facade: room } : px);
        }
        if (b.kind === 'storefront' || b.kind === 'curtain') {
          s.trim(pos(o.from, base + o.bottom + ph / 2, 0), trimSize(0.08, ph), frame);
          s.trim(pos(o.to, base + o.bottom + ph / 2, 0), trimSize(0.08, ph), frame);
        } else {
          s.trim(pos(mid, base + o.bottom - 0.04, thick / 2), trimSize(w + 0.2, 0.08), '#e9e5da');   // sill
          s.trim(pos(o.from, base + o.bottom + ph / 2, thick / 2 - 0.04), trimSize(0.06, ph), frame); s.trim(pos(o.to, base + o.bottom + ph / 2, thick / 2 - 0.04), trimSize(0.06, ph), frame);
          if (b.kind === 'window') {   // head and a centre mullion, so a window reads as a framed unit
            s.trim(pos(mid, base + o.top + 0.04, thick / 2 - 0.04), trimSize(w + 0.12, 0.08), frame);
            if (w > 1.5) s.trim(pos(mid, base + o.bottom + ph / 2, thick / 2 - 0.04), trimSize(0.05, ph), frame);
          }
        }
        if ((b.kind === 'ribbon' || b.kind === 'curtain') && b.mull && b.merged) for (let i = 1; i < b.merged; i++) s.trim(pos(o.from + w * i / b.merged, base + o.bottom + ph / 2, 0.02), trimSize(0.07, ph), frame);
        if (b.kind === 'balcony') {
          const depth = b.balcony ?? 1.6;
          s.box(pos(mid, base - 0.1, depth / 2), alongX ? [w + 0.8, 0.2, depth] : [depth, 0.2, w + 0.8], '#d8d3c6');
          const L = w + 0.8; // rail front and ends
          s.trim(pos(mid, base + 0.3, depth), trimSize(L, 0.5), '#b9bfc2');
          s.trim(pos(mid, base + 1.05, depth), trimSize(L, 0.05), '#7f8c94');
          for (let i = 0; i <= 4; i++) s.trim(pos(mid - L / 2 + L * i / 4, base + 0.6, depth), trimSize(0.05, 1.0), '#7f8c94');
        }
      }
    }
  }
  return made;
}

/**
 * The parts that make a flat door leaf read as a door: a frame (jambs and head), then by type glazed leaves with a kick
 * plate, a centre stile and push bars (lobby, storefront, slider), panel lines (garage and dock doors) or a handle (the rest).
 * `at(t, y, out)` gives the position along the face at height y, `out` metres in front of the wall's mid-plane.
 */
function leafDetail(s, at, alongX, mid, w, y0, dh, b, frame, lite = null) {
  const sz = (ww, hh, dd = 0.03) => alongX ? [ww, hh, dd] : [dd, hh, ww];
  const F = 0.075, front = 0.075;   // just proud of the leaf's face (the leaf is 0.12 deep, centred on the mid-plane)
  const kind = b.use ?? 'personal';
  const sectional = kind === 'garageDouble' || kind === 'garageSingle' || kind === 'loading' || kind === 'lockup';
  const glazed = b.glass ?? ['lobby', 'slider', 'storefront'].includes(kind);
  const metal = glazed || sectional ? frame : '#e9e5da';
  for (const sgn of [-1, 1]) s.trim(at(mid + sgn * (w / 2 - 0.045), y0 + dh / 2, front + 0.01), sz(0.09, dh, 0.05), metal);   // jambs
  s.trim(at(mid, y0 + dh - 0.06, front + 0.01), sz(w, 0.12, 0.05), metal);                                                  // head
  if (kind === 'loading') return;   // dock doors take their slats from shutterGlow
  if (sectional) {   // four panel rows: dark joints, the window row in the second panel of a garage door
    const rows = 4;
    for (let i = 1; i < rows; i++) s.trim(at(mid, y0 + dh * i / rows, front), sz(w - 0.18, 0.035), '#6f777d');
    if (kind.startsWith('garage')) for (let i = 0; i < 4; i++) s.trim(at(mid + (i - 1.5) * (w - 0.4) / 4, y0 + dh * 0.62, front), sz((w - 0.4) / 4 - 0.12, 0.2), '#26343b');
    return;
  }
  if (kind === 'residential' && b.sidelights) {   // entry door: a lit glass lite in the leaf, sidelights and a transom on the wall either side and above
    const side = (b.width - w) / 2;
    if (lite) {
      lite('door-lite', mid, y0 + 1.5, 0.3, 0.9, front + 0.02);
      if (side >= 0.3) for (const sgn of [-1, 1]) lite(`side${sgn}`, mid + sgn * (w / 2 + side / 2), y0 + dh / 2 + 0.1, side - 0.14, dh - 0.4, 0.03);
      lite('transom', mid, y0 + dh + 0.3, b.width - 0.14, 0.4, 0.03);
    }
    for (const sgn of [-1, 1]) s.trim(at(mid + sgn * (w / 2 + side / 2), y0 + dh / 2 + 0.1, 0.04), sz(side - 0.02, dh - 0.3, 0.02), '#e9e5da');
    s.trim(at(mid, y0 + dh + 0.3, 0.04), sz(b.width - 0.02, 0.5, 0.02), '#e9e5da');
  }
  if (!glazed) {   // solid leaf: a lever handle and a deadbolt, a recessed panel
    const hx = mid + (w / 2 - 0.16);
    s.trim(at(hx, y0 + 1.0, front), sz(0.12, 0.04, 0.07), '#c9ced2'); s.trim(at(hx, y0 + 1.2, front), sz(0.05, 0.05, 0.05), '#c9ced2');
    s.trim(at(mid, y0 + dh * 0.62, front), sz(w * 0.6, dh * 0.34, 0.02), shade(b.color));
    return;
  }
  const double = w > 1.4, lw = double ? w / 2 : w;
  for (let i = 0; i < (double ? 2 : 1); i++) {
    const cx = double ? mid + (i - 0.5) * lw : mid;
    if (lite) lite(`lite${i}`, cx, y0 + dh / 2 - 0.1, lw - 0.2, dh - 0.45, front + 0.02);
    else s.trim(at(cx, y0 + dh / 2 - 0.1, front), sz(lw - 0.2, dh - 0.45, 0.02), '#34525e');                                      // glass lite
    s.trim(at(cx, y0 + 0.14, front + 0.005), sz(lw - 0.1, 0.28, 0.04), frame);                                                // kick plate
    s.trim(at(cx, y0 + dh - 0.2, front + 0.005), sz(lw - 0.1, 0.16, 0.04), frame);                                            // top rail
    for (const sgn of [-1, 1]) s.trim(at(cx + sgn * (lw / 2 - 0.05), y0 + dh / 2, front + 0.005), sz(0.1, dh - 0.1, 0.04), frame);   // stiles
    const px = double ? mid + (i ? 1 : -1) * 0.2 : mid + w / 2 - 0.25;                                                          // push bars by the meeting stile
    s.trim(at(px, y0 + 1.05, front + 0.06), sz(0.035, 0.7, 0.04), '#d7dbde');
  }
}

const shade = hex => {
  const n = parseInt((hex ?? '#5b6670').slice(1), 16), k = 0.82;
  return '#' + [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => Math.round(v * k).toString(16).padStart(2, '0')).join('');
};

/** Floor slabs between storeys and a roof slab with a parapet, over a box footprint. `levels` are the slab tops (y). */
export function floors(s, [x0, x1, zb, zf], levels, color = C.CONCRETE, { holes = [], inset = 0.1, slab = 0.3 } = {}) {
  for (const y of levels) s.slab(x0 + inset, x1 - inset, zb + inset, zf - inset, y, slab, color, holes);
}

export function roofEdge(s, [x0, x1, zb, zf], y, parapet, color, thickness = 0.25) {
  s.slab(x0 - 0.1, x1 + 0.1, zb - 0.1, zf + 0.1, y + 0.3, 0.3, C.CONCRETE, [], { facade: 'roof' });
  for (const [a, b, c, e] of [[x0, zb, x1, zb], [x0, zf, x1, zf], [x0, zb, x0, zf], [x1, zb, x1, zf]]) s.rail(a, b, c, e, y + 0.3, parapet, color, thickness);
}
