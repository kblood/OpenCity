// World layout editor and viewer: loads a world-layout document (or an unversioned macro file plus a grid), draws it
// in world metres, edits vertices and items, validates live and exports JSON. No dependencies beyond the kit.
import { SCHEMA, migrate, compileLayout, validateLayout, sampleAreas, findPortals, shapesOf, cmpSection } from './index.js';

const NS = 'http://www.w3.org/2000/svg';
const $ = id => document.getElementById(id);
const svg = $('svg');
const PALETTE = ['#d1495b', '#ef8a3a', '#e9c46a', '#a7c957', '#52b788', '#2a9d8f', '#4895ef', '#5e60ce', '#9d4edd', '#b5838d', '#6c757d', '#e76f51'];
const ROAD = { highway: ['#f2a03d', 5], causeway: ['#f6c25a', 4], arterial: ['#fffaf0', 3], rural: ['#f4e3b2', 2.5], local: ['#f8f3e6', 2], alley: ['#eee', 1.5], dirt: ['#7a5a2a', 1.5] };
const LAYERS = { land: true, water: true, districts: true, roads: true, rail: true, pois: true, grid: false, portals: false, labels: true };

let doc = null, L = null, selected = null, view = { x: 0, z: 0, w: 1000, h: 1000 }, undo = [], cached = { portals: null };
const sectionColor = id => doc.sections.find(s => s.id === id)?.color ?? PALETTE[doc.sections.findIndex(s => s.id === id) % PALETTE.length];

// ---------- loading ----------
async function loadText(text, name = 'layout') {
  const raw = JSON.parse(text);
  const grid = JSON.parse($('grid').value || 'null');
  doc = raw.schema === SCHEMA ? raw : migrate(raw, { grid });
  undo = []; selected = null;
  fit();
  rebuild();
  status(`loaded ${name}: ${doc.districts.length} districts, ${doc.roads.length} roads, ${doc.sections.length} sections`);
}
$('file').onchange = async e => { const f = e.target.files[0]; if (f) await loadText(await f.text(), f.name); };
$('load').onclick = async () => { const url = $('src').value.trim(); if (url) await loadText(await (await fetch(url)).text(), url); };
$('export').onclick = () => {
  const blob = new Blob([JSON.stringify(doc, null, 1)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'world-layout.json' });
  a.click(); URL.revokeObjectURL(a.href);
};

// ---------- view ----------
function fit() {
  const b = doc.bounds, r = svg.clientWidth / Math.max(1, svg.clientHeight);
  let w = b.maxX - b.minX, h = b.maxZ - b.minZ;
  if (w / h > r) h = w / r; else w = h * r;
  view = { x: (b.minX + b.maxX - w) / 2, z: (b.minZ + b.maxZ - h) / 2, w, h };
}
const scale = () => svg.clientWidth / view.w; // px per metre
function applyView() {
  svg.setAttribute('viewBox', `${view.x} ${view.z} ${view.w} ${view.h}`);
  svg.style.setProperty('--px', `${1 / scale()}`);
  for (const t of svg.querySelectorAll('text')) t.setAttribute('font-size', (+t.dataset.size || 12) / scale());
  for (const c of svg.querySelectorAll('circle[data-r]')) c.setAttribute('r', +c.dataset.r / scale());
}
function toWorld(ev) {
  const r = svg.getBoundingClientRect();
  return [view.x + (ev.clientX - r.left) / r.width * view.w, view.z + (ev.clientY - r.top) / r.height * view.h];
}
svg.addEventListener('wheel', ev => {
  ev.preventDefault();
  const [wx, wz] = toWorld(ev), k = Math.exp(ev.deltaY * 0.0015);
  view = { x: wx - (wx - view.x) * k, z: wz - (wz - view.z) * k, w: view.w * k, h: view.h * k };
  applyView();
}, { passive: false });

let drag = null;
svg.addEventListener('pointerdown', ev => {
  const t = ev.target;
  if (t.dataset.vertex !== undefined) {
    const idx = +t.dataset.vertex, pts = points(selected);
    if (ev.altKey) { if (pts.length > (selected.kind === 'district' || selected.closedShape ? 3 : 2)) { push(); pts.splice(idx, 1); rebuild(); } return; }
    push(); drag = { kind: 'vertex', idx }; svg.setPointerCapture(ev.pointerId); return;
  }
  if (t.dataset.mid !== undefined) {
    push(); const idx = +t.dataset.mid, pts = points(selected);
    pts.splice(idx + 1, 0, toWorld(ev).map(Math.round)); rebuild(); return;
  }
  if (t.dataset.ref) {
    select(t.dataset.ref);
    if (ev.shiftKey && selected.item.at) { push(); drag = { kind: 'point' }; svg.setPointerCapture(ev.pointerId); }
    return;
  }
  drag = { kind: 'pan', start: [ev.clientX, ev.clientY], view: { ...view } };
  svg.classList.add('panning'); svg.setPointerCapture(ev.pointerId);
});
svg.addEventListener('pointermove', ev => {
  const [wx, wz] = toWorld(ev);
  status(`x ${wx.toFixed(0)}  z ${wz.toFixed(0)}  ${L ? `section ${L.sectionAt(wx, wz) ?? '-'}  district ${L.districtAt(wx, wz)?.id ?? '-'}  tile ${L.grid.tileOf(wx, wz)}  h ${L.heightAt(wx, wz).toFixed(0)} m` : ''}`);
  if (!drag) return;
  if (drag.kind === 'pan') {
    const k = view.w / svg.clientWidth;
    view.x = drag.view.x - (ev.clientX - drag.start[0]) * k; view.z = drag.view.z - (ev.clientY - drag.start[1]) * k;
    applyView();
  } else if (drag.kind === 'vertex') {
    points(selected)[drag.idx] = [Math.round(wx), Math.round(wz)]; draw();
  } else if (drag.kind === 'point') {
    selected.item.at = [Math.round(wx), Math.round(wz)]; draw();
  }
});
svg.addEventListener('pointerup', () => {
  if (drag && drag.kind !== 'pan') rebuild();
  drag = null; svg.classList.remove('panning');
});
window.addEventListener('keydown', ev => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key === 'z' && document.activeElement !== $('props')) { ev.preventDefault(); popUndo(); }
});
window.addEventListener('resize', () => doc && applyView());

// ---------- selection and editing ----------
const COLLECTIONS = ['districts', 'roads', 'rail', 'land', 'water', 'pois'];
function refOf(col, i) { return `${col}:${i}`; }
function select(ref) {
  const [col, i] = ref.split(':');
  const item = doc[col][+i];
  selected = { ref, col, index: +i, item, kind: col === 'districts' ? 'district' : col, closedShape: !!item.poly };
  $('props').value = JSON.stringify(item, null, 1);
  $('selinfo').textContent = `${col} · ${item.id ?? item.name ?? i}${item.section ? ` · ${item.section}` : ''}`;
  draw();
}
function points(sel) { const it = sel?.item; return it ? it.poly ?? it.line ?? null : null; }
function push() { undo.push(JSON.stringify(doc)); if (undo.length > 100) undo.shift(); }
function popUndo() {
  const last = undo.pop(); if (!last) return;
  doc = JSON.parse(last);
  if (selected) { const it = doc[selected.col]?.[selected.index]; if (it) select(selected.ref); else selected = null; }
  rebuild();
}
$('undo').onclick = popUndo;
$('apply').onclick = () => {
  if (!selected) return;
  try { const v = JSON.parse($('props').value); push(); doc[selected.col][selected.index] = v; select(selected.ref); rebuild(); }
  catch (e) { status(`JSON error: ${e.message}`); }
};
$('del').onclick = () => {
  if (!selected) return; push(); doc[selected.col].splice(selected.index, 1); selected = null; $('props').value = ''; rebuild();
};

// ---------- drawing ----------
function el(name, attrs = {}, parent = svg) {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) e.setAttribute(k, v);
  parent.appendChild(e);
  return e;
}
const d = (pts, closed) => 'M' + pts.map(p => `${p[0]} ${p[1]}`).join(' L') + (closed ? ' Z' : '');
function draw() {
  svg.replaceChildren();
  if (!doc) return;
  const b = doc.bounds;
  el('rect', { x: b.minX, y: b.minZ, width: b.maxX - b.minX, height: b.maxZ - b.minZ, fill: 'none', stroke: '#fff', 'stroke-dasharray': '6 4', class: 'ns' });
  if (LAYERS.land) doc.land.forEach((l, i) => shapesOf(l).forEach(p => el('path', { d: d(p, true), fill: '#eadcb2', stroke: '#e9d7a2', class: 'ns', 'data-ref': refOf('land', i) })));
  if (LAYERS.districts) doc.districts.forEach((x, i) => el('path', {
    d: d(x.poly, true), fill: $('colorBy').value === 'section' ? sectionColor(x.section) : PALETTE[i % PALETTE.length],
    'fill-opacity': 0.55, stroke: '#fff', 'stroke-width': 1, class: 'ns', 'data-ref': refOf('districts', i),
  }));
  if (LAYERS.water) doc.water.forEach((w, i) => {
    const ref = refOf('water', i);
    if (w.line) for (let k = 0; k + 1 < w.line.length; k++) el('path', { d: d([w.line[k], w.line[k + 1]]), stroke: '#5ea8c0', 'stroke-width': w.widths?.[k] ?? w.width ?? 20, fill: 'none', 'stroke-linecap': 'round', 'data-ref': ref });
    else if (w.lines) w.lines.forEach(l => el('path', { d: d(l), stroke: '#6a9fa4', 'stroke-width': w.width ?? 10, fill: 'none', 'data-ref': ref }));
    else shapesOf(w).forEach(p => el('path', { d: d(p, true), fill: w.kind === 'flats' ? '#8fd6d2' : ['bay', 'harbour'].includes(w.kind) ? '#6db3c6' : '#68aec4', 'fill-opacity': ['sea', 'ocean'].includes(w.kind) ? 0 : 0.9, stroke: '#4f97b0', class: 'ns', 'data-ref': ref }));
  });
  if (LAYERS.grid) {
    const g = L.grid, [i0, j0, i1, j1] = g.cellsIn([b.minX, b.minZ, b.maxX, b.maxZ]);
    for (let i = i0; i <= i1 + 1; i++) { const x = g.cellBounds(i, 0)[0]; el('line', { x1: x, y1: b.minZ, x2: x, y2: b.maxZ, stroke: '#000', 'stroke-opacity': 0.15, class: 'ns' }); }
    for (let j = j0; j <= j1 + 1; j++) { const z = g.cellBounds(0, j)[1]; el('line', { x1: b.minX, y1: z, x2: b.maxX, y2: z, stroke: '#000', 'stroke-opacity': 0.15, class: 'ns' }); }
  }
  if (LAYERS.roads) {
    const order = ['dirt', 'alley', 'local', 'rural', 'arterial', 'causeway', 'highway'];
    doc.roads.map((r, i) => [r, i]).sort((a, c) => order.indexOf(a[0].class) - order.indexOf(c[0].class)).forEach(([r, i]) => {
      const [color, w] = ROAD[r.class] ?? ['#fff', 2];
      el('path', { d: d(r.line, r.closed), stroke: '#5a4a3a', 'stroke-width': w + 1.5, fill: 'none', class: 'ns', 'stroke-linejoin': 'round' });
      el('path', { d: d(r.line, r.closed), stroke: color, 'stroke-width': w, fill: 'none', class: 'ns', 'stroke-linejoin': 'round', 'stroke-dasharray': r.class === 'dirt' ? '4 3' : null, 'data-ref': refOf('roads', i) });
    });
  }
  if (LAYERS.rail) doc.rail.forEach((r, i) => {
    for (const l of [r.line, ...(r.branch ? [r.branch] : [])]) el('path', { d: d(l, r.closed), stroke: r.color ?? '#2b2b2b', 'stroke-width': 2.5, fill: 'none', class: 'ns', 'stroke-dasharray': r.kind === 'metro' ? null : '6 3', 'data-ref': refOf('rail', i) });
  });
  if (LAYERS.pois) {
    doc.pois.forEach((p, i) => el('circle', { cx: p.at[0], cy: p.at[1], 'data-r': 4, r: 4 / scale(), fill: p.kind === 'landmark' ? '#8a1f2d' : '#333', stroke: '#fff', 'stroke-width': 1, class: 'ns', 'data-ref': refOf('pois', i) }));
    for (const s of doc.stations ?? []) el('circle', { cx: s.at[0], cy: s.at[1], 'data-r': 3.5, r: 3.5 / scale(), fill: '#fff', stroke: '#222', 'stroke-width': 1.5, class: 'ns' });
  }
  if (LAYERS.portals) for (const p of cached.portals ?? []) el('circle', { cx: p.at[0], cy: p.at[1], 'data-r': 5, r: 5 / scale(), fill: 'none', stroke: '#ff006e', 'stroke-width': 2, class: 'ns' });
  if (LAYERS.labels) for (const x of doc.districts) {
    const [x0, z0, x1, z1] = x.poly.reduce((a, p) => [Math.min(a[0], p[0]), Math.min(a[1], p[1]), Math.max(a[2], p[0]), Math.max(a[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
    const t = el('text', { x: (x0 + x1) / 2, y: (z0 + z1) / 2, 'text-anchor': 'middle', fill: '#111', 'paint-order': 'stroke', stroke: '#fff', 'stroke-width': 3, class: 'ns', 'pointer-events': 'none', 'data-size': 12 });
    t.textContent = `${x.name ?? x.id} · ${x.section}`;
  }
  if (selected) {
    const sel = svg.querySelector(`[data-ref="${selected.ref}"]`);
    sel?.classList.add('sel');
    const pts = points(selected);
    if (pts) {
      const closed = !!selected.item.poly || selected.item.closed;
      pts.forEach((p, i) => {
        const q = pts[i + 1] ?? (closed ? pts[0] : null);
        if (q) el('circle', { cx: (p[0] + q[0]) / 2, cy: (p[1] + q[1]) / 2, 'data-r': 3.5, r: 3.5 / scale(), class: 'mid', 'data-mid': i });
      });
      pts.forEach((p, i) => el('circle', { cx: p[0], cy: p[1], 'data-r': 5, r: 5 / scale(), class: 'handle', 'data-vertex': i }));
    }
  }
  applyView();
}

// ---------- validation and stats ----------
let pending = 0;
function rebuild() {
  try { L = compileLayout(doc); } catch (e) { status(e.message); return; }
  cached.portals = LAYERS.portals ? findPortals(L) : null;
  draw();
  clearTimeout(pending);
  pending = setTimeout(report, 120);
}
function report() {
  const r = validateLayout(L, { coverage: $('cov').checked });
  const ul = $('issues'); ul.replaceChildren();
  const add = (cls, text) => { const li = document.createElement('li'); li.className = cls; li.textContent = text; ul.appendChild(li); };
  if (r.ok) add('', `OK · ${r.warnings.length} warning(s)`);
  r.errors.forEach(e => add('err', e));
  r.warnings.slice(0, 60).forEach(w => add('warn', w));
  const areas = sampleAreas(L, { step: 96 });
  const t = $('sections'); t.replaceChildren();
  const tr = cells => { const row = document.createElement('tr'); cells.forEach(([html, cls]) => { const td = document.createElement('td'); td.innerHTML = html; if (cls) td.className = cls; row.appendChild(td); }); t.appendChild(row); };
  tr([['section'], ['land km²', 'n'], ['districts', 'n'], ['gap p95', 'n']]);
  for (const s of [...doc.sections].sort((a, c) => cmpSection(a.id, c.id))) {
    const cov = r.stats.coverage?.[s.id];
    tr([[`<span class="swatch" style="background:${sectionColor(s.id)}"></span>${s.id} ${s.name ?? ''}`], [(areas.section[s.id] ?? 0).toFixed(1), 'n'],
      [String(doc.districts.filter(x => x.section === s.id).length), 'n'], [cov ? `${cov.p95} m` : '–', 'n']]);
  }
  tr([['<b>total land</b>'], [areas.landKm2.toFixed(1), 'n'], [''], ['']]);
}
$('cov').onchange = () => L && report();
$('colorBy').onchange = draw;

// layer toggles
for (const k of Object.keys(LAYERS)) {
  const lab = document.createElement('label');
  lab.innerHTML = `<input type="checkbox" ${LAYERS[k] ? 'checked' : ''}> ${k}`;
  lab.firstChild.onchange = e => { LAYERS[k] = e.target.checked; if (k === 'portals') rebuild(); else draw(); };
  $('layers').appendChild(lab);
}
function status(text) { $('status').textContent = text; }

// ?src=<url> loads on start; ?grid=<json> overrides the grid for unversioned files
const params = new URLSearchParams(location.search);
if (params.get('grid')) $('grid').value = params.get('grid');
if (params.get('src')) { $('src').value = params.get('src'); $('load').click(); }
window.worldLayoutEditor = { get doc() { return doc; }, get layout() { return L; }, select, rebuild, COLLECTIONS };
