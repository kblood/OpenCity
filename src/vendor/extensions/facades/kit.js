// Facade params for the building kit's real-size descriptors (extensions/buildings, R7-3: a `facade` spec, shell boxes
// whose openings are real geometry, and glass panes). Engine-free: the host packs the results onto its own batches.
//
// - Wall pieces (boxes the envelope marks `facade: 'wall'`, or solid boxes in the spec's wall colour) take the style's
//   material in world space, so the piers, sills and lintels of a wall split round its openings line up as one surface.
// - Roof slabs (`facade: 'roof'`) take the roof layer.
// - Panes with a room card take the interior-mapped pane scheme, unless a real interior stands behind them: shops and
//   lobbies of enterable buildings are modelled rooms, so their glass stays see-through.
import { CARD_KIND, STYLES } from './materials.js';
import { FLAGS, facadeSpec } from './params.js';

/** Room depth per kind (metres behind the glass), what the parallax interior is drawn at. */
const DEPTH = { apartment: 4.5, office: 5.5, hotel: 5, shop: 7.5, storage: 8, lobby: 7, garage: 7, dark: 4.5 };
/** Room cards that are real, walk-in interiors in an enterable building (their glass shows the actual room). */
const MODELLED = new Set(['shop', 'lobby']);
/** Width of one open-plan office room seen through a run of tinted glass (metres). */
const OPEN_PLAN = 6;

const hash01 = text => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return ((h >>> 0) % 100000) / 100000;
};

/**
 * Base params for a real-size building's walls from its facade spec: the style's layer, texture only (the openings are
 * geometry), mapped in world space, the roof layer on top faces.
 * @param {object} spec the descriptor's `facade` (buildings/real-facade.js facadeSpec)
 * @param {{seed?: number, wear?: number}} [options]
 */
export function kitFacade(spec, { seed = 0, wear = 0.45 } = {}) {
  const style = STYLES[spec?.style] ?? STYLES.stucco;
  const roof = spec?.roof?.kind === 'pitched' || spec?.roof?.kind === 'gable' || spec?.roof?.kind === 'hip' ? 'roof-tile' : 'membrane';
  return facadeSpec({ layer: style.layer, scheme: 'none', seed, flags: FLAGS.worldUV, roof, wear, trim: 0.85, room: null });
}

/**
 * Params for one glass pane, or null when it should stay see-through (no card, card 'none', or a modelled interior).
 * Reads `pane.facade` = { card, room: [width, height, sill] } (real-envelope.js writes it): the room the pane looks into
 * and where the pane's bottom edge sits above that room's floor.
 * @param {object} pane a descriptor glass item
 * @param {{enterable?: string, seed?: number, siteSeed?: number, layer?: string, frameMetal?: boolean, lit?: number}} [options]
 *   siteSeed: shared by every office pane of a building, so a run of glass looks into the same open-plan rooms
 */
export function kitPane(pane, { enterable = 'exterior', seed, siteSeed, layer = 'stucco', frameMetal = true, lit = 0.45 } = {}) {
  const info = pane?.facade;
  const kind = info ? CARD_KIND[info.card] : null;
  if (!kind) return null;
  if (enterable !== 'exterior' && MODELLED.has(kind)) return null;
  const [width, height, sill] = info.room ?? [pane.size[0], 3, 0.9];
  // Office glass is tinted and looks into open-plan floors: one 6 m room across several bays, not a cell per mullion.
  const office = kind === 'office';
  const flags = (frameMetal ? FLAGS.frameMetal : 0) | (office ? FLAGS.openPlan | FLAGS.tinted : 0);
  return facadeSpec({
    layer, scheme: 'pane', seed: seed ?? (office && siteSeed !== undefined ? siteSeed : hash01(String(pane.id ?? pane.at))), flags,
    bay: Math.min(office ? Math.max(width, OPEN_PLAN) : Math.max(width, 0.5), 40), storey: Math.min(Math.max(height, 1), 12), ground: Math.min(Math.max(sill, 0), 12),
    parapet: DEPTH[kind] ?? 5, lit, room: kind, roof: null, wear: 0.3, trim: 0.85,
  });
}

/**
 * Params for a whole placed descriptor: one entry (or null) per `boxes` item and per `glass` item, in order.
 * Descriptors without a facade spec (the legacy B9 shells) get nothing here; a host maps those itself.
 */
export function kitSite(site, { wear = 0.45 } = {}) {
  const spec = site?.facade;
  if (!spec) return { boxes: (site?.boxes ?? []).map(() => null), panes: (site?.glass ?? []).map(() => null) };
  const seed = hash01(String(site.id ?? site.name ?? 'site'));
  const wall = kitFacade(spec, { seed, wear });
  const roof = facadeSpec({ ...wall, layer: wall.roof ?? 'membrane', roof: wall.roof });
  const wallColour = spec.palette?.wall?.toLowerCase();
  const boxes = site.boxes.map(box => {
    if (box.hidden) return null;
    if (box.facade === 'roof') return roof;
    if (box.facade === 'wall' || (box.solid && wallColour && box.color?.toLowerCase() === wallColour)) return wall;
    return null;
  });
  const lit = spec.night?.lit ?? 0.45;
  const panes = site.glass.map(pane => kitPane(pane, { enterable: site.enterable, layer: wall.layer, lit, siteSeed: seed }));
  return { boxes, panes };
}
