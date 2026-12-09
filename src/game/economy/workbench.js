// The Workbench tab of Latch & Lead: pick an owned firearm, see it in the orbit preview, buy, mount and remove parts per
// slot, compare a part's effect before fitting it, and choose a finish. Purchases go through the shop's receipt; the
// arsenal records ownership, rebuilds the weapon's stats and re-dresses the held model on every change.
import { STAT_LABELS, deltaLabel, ownedFirearms, partsBySlot, swapped } from './store-logic.js';

const swatchOf = finish => Object.values(finish.roles ?? {})[0]?.color ?? '#6d7478';

/**
 * @param parent the dialog (or panel) the bench is appended to
 * @param element, button the shop's DOM helpers (button commands are debounced and range-checked by the shop)
 * @param bench { weapon, preview, createPreview } the shop's workbench session; the preview outlives re-renders
 */
export function renderWorkbench({ parent, element, button, arsenal, bench, receipt, dollars }) {
  const firearms = ownedFirearms(arsenal);
  if (!firearms.length) {
    element('p', 'You do not own a firearm to work on.', parent);
    return;
  }
  if (!firearms.includes(bench.weapon)) bench.weapon = firearms.includes(arsenal.equipped('sidearm')) ? arsenal.equipped('sidearm') : firearms[0];
  const id = bench.weapon;
  const weapon = arsenal.index.weapon(id);

  const root = element('section', '', parent);
  root.className = 'bench';
  root.dataset.weapon = id;
  root.dataset.build = JSON.stringify(arsenal.attachments(id));
  root.dataset.finish = arsenal.finish(id);

  const picker = element('div', '', root);
  picker.className = 'bench-picker';
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', 'Weapon');
  for (const owned of firearms) {
    const choice = button(picker, 'bench-' + owned, arsenal.index.weapon(owned).name, () => { bench.weapon = owned; return ''; });
    choice.setAttribute('aria-pressed', String(owned === id));
    if (owned === id) choice.classList.add('selected');
  }

  const body = element('div', '', root);
  body.className = 'bench-body';
  const view = element('div', '', body);
  view.className = 'bench-view';
  const stage = element('div', '', view);
  stage.className = 'bench-stage';
  const preview = bench.ensurePreview();
  if (preview) {
    stage.append(preview.canvas);
    stage.dataset.state = 'loading';
    const build = arsenal.attachments(id), finish = arsenal.finish(id);
    const signature = `${id}|${JSON.stringify(build)}|${finish}`;
    preview.show(id, build, finish, arsenal.profile(id).magazineStretch ?? 1).then(shown => {
      if (shown && stage.isConnected) { stage.dataset.state = 'ready'; stage.dataset.shown = signature; }
    }, error => {
      console.warn('[workbench] preview', error);
      if (stage.isConnected) stage.dataset.state = 'error';
    });
  } else element('p', 'Preview unavailable on this device.', stage);
  const tools = element('div', '', view);
  tools.className = 'bench-tools';
  element('small', 'Drag to orbit · scroll to zoom · arrows rotate', tools);
  button(tools, 'bench-fit', 'Reset view', () => { preview?.fit(); return ''; });

  const stats = element('div', '', view);
  stats.className = 'bench-stats';
  stats.setAttribute('role', 'group');
  stats.setAttribute('aria-label', 'Weapon statistics');
  const caption = element('p', '', stats);
  caption.className = 'bench-caption';
  const grid = element('div', '', stats);
  grid.className = 'bench-bars';

  function paint(label, result) {
    caption.textContent = label;
    grid.replaceChildren();
    if (!result.bars) return;
    for (const [key, text] of Object.entries(STAT_LABELS)) {
      const row = element('div', '', grid);
      row.className = 'bench-bar';
      row.dataset.stat = key;
      element('span', text, row);
      const meter = element('div', '', row);
      meter.className = 'bar';
      meter.setAttribute('role', 'meter');
      meter.setAttribute('aria-valuemin', '0');
      meter.setAttribute('aria-valuemax', '100');
      meter.setAttribute('aria-valuenow', String(Math.round(result.bars[key] * 100)));
      meter.setAttribute('aria-label', text);
      const fill = element('i', '', meter);
      fill.style.width = Math.round(result.bars[key] * 100) + '%';
      const change = deltaLabel(result.deltas?.[key] ?? 0);
      const delta = element('span', change, row);
      delta.className = 'delta' + (change ? (result.deltas[key] > 0 ? ' up' : ' down') : '');
      delta.dataset.delta = change;
    }
  }
  const current = () => arsenal.preview(id, arsenal.attachments(id));
  paint('Current build', current());

  const side = element('div', '', body);
  side.className = 'bench-side';
  for (const { slot, label, parts } of partsBySlot(arsenal.parts(id))) {
    const group = element('section', '', side);
    group.className = 'bench-slot';
    group.dataset.slot = slot;
    element('h3', label, group);
    for (const part of parts) {
      const row = element('div', '', group);
      row.className = 'shop-offer bench-part' + (part.mounted ? ' mounted' : '');
      row.dataset.part = part.id;
      const info = element('div', '', row);
      element('strong', part.name, info);
      element('small', part.description, info);
      const state = part.mounted ? 'Remove' : part.owned ? 'Mount' : dollars(part.value);
      const act = button(row, 'part-' + part.id, state, () => {
        const now = arsenal.parts(id).find(candidate => candidate.id === part.id);
        if (!now) return 'This part does not fit.';
        if (now.mounted) return arsenal.unmount(id, now.slot) ? `${now.name} removed.` : 'Nothing to remove.';
        if (now.owned) return arsenal.mount(id, now.id) ? `${now.name} mounted.` : 'This part cannot be mounted.';
        const paid = receipt(now.value, () => arsenal.addPart(id, now.id) && arsenal.mount(id, now.id), 'This part does not fit.');
        return paid.startsWith('Paid') ? `${paid} ${now.name} mounted.` : paid;
      });
      act.setAttribute('aria-label', `${part.name} · ${part.mounted ? 'mounted, remove' : part.owned ? 'owned, mount' : dollars(part.value)}`);
      const show = () => paint((part.mounted ? 'If removed: ' : 'If fitted: ') + part.name, arsenal.preview(id, swapped(arsenal.attachments(id), part)));
      const reset = () => paint('Current build', current());
      act.addEventListener('pointerenter', show);
      act.addEventListener('pointerleave', reset);
      act.addEventListener('focus', () => { if (act.matches(':focus-visible')) show(); });
      act.addEventListener('blur', reset);
    }
  }
  if (!side.children.length) element('p', weapon.name + ' takes no attachments.', side);

  const finishes = arsenal.finishes(id);
  if (finishes.length) {
    const group = element('section', '', side);
    group.className = 'bench-slot bench-finishes';
    group.dataset.slot = 'finish';
    element('h3', 'Finish', group);
    for (const finish of finishes) {
      const row = element('div', '', group);
      row.className = 'shop-offer bench-finish' + (finish.selected ? ' mounted' : '');
      row.dataset.finish = finish.id;
      const info = element('div', '', row);
      const name = element('strong', finish.name, info);
      name.style.setProperty('--swatch', swatchOf(finish));
      name.classList.add('shop-paint');
      const label = finish.selected ? 'Selected' : finish.owned ? 'Select' : dollars(finish.value);
      const act = button(row, 'finish-' + finish.id, label, () => {
        const now = arsenal.finishes(id).find(candidate => candidate.id === finish.id);
        if (!now) return 'That finish does not fit this weapon.';
        if (now.owned) return arsenal.setFinish(id, now.id) ? `${now.name} selected.` : 'Could not select the finish.';
        const paid = receipt(now.value, () => arsenal.addFinish(id, now.id) && arsenal.setFinish(id, now.id), 'That finish does not fit this weapon.');
        return paid.startsWith('Paid') ? `${paid} ${now.name} applied.` : paid;
      }, finish.selected);
      act.setAttribute('aria-label', `${finish.name} · ${finish.selected ? 'selected' : finish.owned ? 'owned, select' : dollars(finish.value)}`);
    }
  }
}
