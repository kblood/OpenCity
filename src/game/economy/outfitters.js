// C16: the clothes store (Thread & Tack) and the barber (Brass Comb). Walk in, press the shop key: the player steps onto the
// fitting spot facing the mirror, the game pauses and this module renders the scene through a mirror camera beside a side
// panel (a bottom sheet on narrow screens). Everything tried on is worn at once; Buy pays for the new items and barber work
// (wardrobe-catalog.js quote), Leave without buying puts the visit's look back. Owned items are free to wear again.
// The barber takes a hat or helmet off for the visit (so the cut shows in the mirror) and hands it back on the way out.
import * as THREE from 'three';
import { fittingRooms } from './locations.js';
import {
  ACCESSORIES, ACCESSORY_COLORS, BARBER_DEPARTMENTS, DEPARTMENTS, FACIAL_HAIR_LABELS, FACIAL_HAIR_STYLES, GARMENT_COLORS,
  GARMENTS, HAIR_DYES, HAIR_STYLES, MAKEUP_SHADES, OUTFITTERS,
} from '../people/wardrobe-catalog.js';

const dollars = amount => '$' + amount.toLocaleString('en-US');
const SHOPS = { outfitter: OUTFITTERS.clothes, barber: OUTFITTERS.barber };
// Mirror framing: distance from the subject (metres), extra eye height, half the height and width that must fit.
const FRAMES = { body: { distance: 3.3, lift: 0.08, halfHeight: 1.02, halfWidth: 0.5 }, head: { distance: 1.05, lift: 0.02, halfHeight: 0.21, halfWidth: 0.2 } };

export function mountOutfitters({ parent, renderer, scene, player, look, locations, vehicles, combat, life, host, wallet, pause, key }) {
  const rooms = { outfitter: locations.outfitter, barber: locations.barber };
  const dialog = document.createElement('dialog');
  dialog.className = 'outfitter-dialog';
  dialog.setAttribute('aria-labelledby', 'outfitter-heading');
  parent.append(dialog);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 300);
  camera.name = 'Outfitter mirror';
  const target = new THREE.Vector3(), aimAt = new THREE.Vector3(), head = new THREE.Vector3();
  let shop = null, tab = null, entry = null, raf = 0, last, busy = false, status = '', revision = 0;
  let view = null;           // smoothed { distance, lift, halfHeight, halfWidth }
  let doffed = [];           // [slot, id]: headwear the barber took off for this visit

  function localOf(place) {
    const [ox, oy, oz] = rooms[place], at = vehicles.target;
    return { x: at.x - ox, y: at.y - oy, z: at.z - oz };
  }
  function nearby() {
    if (!look || vehicles.driving || vehicles.carjack || combat.aiming) return null;
    for (const place of ['outfitter', 'barber']) {
      if (!rooms[place]) continue;
      const room = fittingRooms[place], p = localOf(place);
      if (Math.abs(p.y) < 1.4 && Math.abs(p.x) < room.halfWidth && p.z > room.from && p.z < room.to) return place;
    }
    return null;
  }
  const wardrobe = () => look.wardrobe;
  const focus = () => shop === 'barber' ? 'head' : DEPARTMENTS.find(d => d.slot === tab)?.focus ?? 'body';

  // ---- labels -----------------------------------------------------------------------------------------------------
  const garmentLabel = id => player.character.clothing.catalog?.items.find(item => item.id === id)?.label?.en ?? id;
  const accessoryLabel = id => look.accessories.items[id]?.label ?? id;
  const hairLabel = id => player.character.hairStyles?.find(style => style.id === id)?.label?.en ?? id;
  function lineLabel(line) {
    switch (line.kind) {
      case 'garment': return garmentLabel(line.id);
      case 'accessory': return accessoryLabel(line.id);
      case 'haircut': return `Haircut · ${hairLabel(line.id)}`;
      case 'headShave': return 'Head shave';
      case 'dye': return 'Hair colour';
      case 'beard': return `Beard · ${FACIAL_HAIR_LABELS[line.id]}`;
      case 'shave': return 'Shave';
      case 'beardDye': return 'Beard colour';
      case 'makeup': return `Makeup · ${MAKEUP_SHADES[line.id].label}`;
      default: return line.kind;
    }
  }

  // ---- mirror -----------------------------------------------------------------------------------------------------
  function aim(dt) {
    const character = player.character, feet = player.visual;
    (character.headBone ?? character.humanoid?.bones?.head)?.getWorldPosition(head);
    const goal = FRAMES[focus()];
    const k = view ? 1 - Math.exp(-7 * dt) : 1;
    view ??= { ...goal };
    for (const name of Object.keys(goal)) view[name] += (goal[name] - view[name]) * k;
    const height = Math.max(1.2, head.y - feet.y + 0.13);
    // Blend between the body centre and the face as the framing moves between them.
    const t = THREE.MathUtils.clamp((FRAMES.body.distance - view.distance) / (FRAMES.body.distance - FRAMES.head.distance), 0, 1);
    aimAt.set(feet.x, feet.y + height * 0.52, feet.z).lerp(target.set(head.x, head.y + 0.03, head.z), t);
    const [, , oz] = rooms[shop];
    camera.position.set(aimAt.x, aimAt.y + view.lift, aimAt.z + view.distance);
    camera.lookAt(aimAt);
    // The free part of the screen: left of the side panel, or above the bottom sheet.
    const canvas = renderer.domElement, frame = canvas.getBoundingClientRect(), panel = dialog.getBoundingClientRect();
    const W = Math.max(1, frame.width), H = Math.max(1, frame.height);
    let freeW = W, freeH = H;
    if (panel.width && panel.width < W * 0.8) freeW = THREE.MathUtils.clamp(panel.left - frame.left, W * 0.25, W);
    else if (panel.height) freeH = THREE.MathUtils.clamp(panel.top - frame.top, H * 0.25, H);
    const aspect = W / H;
    const tan = Math.max(view.halfHeight / view.distance / (freeH / H), view.halfWidth / view.distance / (aspect * freeW / W)) * 1.08;
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(tan));
    camera.aspect = aspect;
    // Behind the back wall (the mirror) everything nearer than the wall is clipped, so the camera sees through it.
    camera.near = Math.max(0.05, camera.position.z - oz - 1.62);
    camera.setViewOffset(W, H, W / 2 - freeW / 2, H / 2 - freeH / 2, W, H);
    camera.updateProjectionMatrix();
  }
  function frameMirror(now) {
    raf = requestAnimationFrame(frameMirror);
    if (document.hidden) return;
    const dt = last === undefined ? 1 / 60 : Math.min(0.1, (now - last) / 1000);
    last = now;
    player.renderPose(1, dt, true);
    aim(dt);
    renderer.render(scene, camera);
  }
  function startMirror() {
    cancelAnimationFrame(raf);
    last = undefined;
    view = null;
    raf = requestAnimationFrame(frameMirror);
  }
  function stopMirror() {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  // ---- panel ------------------------------------------------------------------------------------------------------
  function element(tag, text, into = dialog, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    into.append(node);
    return node;
  }
  function button(into, label, run, { pressed, disabled, swatch, className } = {}) {
    const node = element('button', label, into, className);
    node.type = 'button';
    if (pressed !== undefined) node.setAttribute('aria-pressed', String(pressed));
    node.disabled = Boolean(disabled) || busy;
    if (swatch) { node.style.setProperty('--swatch', swatch); node.classList.add('outfitter-swatch'); node.title = label; node.setAttribute('aria-label', label); node.textContent = ''; }
    const version = revision;
    node.addEventListener('click', event => {
      if (event.detail > 1 || version !== revision || busy) return;
      act(run, label);
    });
    return node;
  }
  /** Runs a try-on or purchase; the panel shows "Fitting" while garments or hair load. */
  async function act(run, label) {
    busy = true;
    status = 'Fitting…';
    render(label);
    try {
      const message = await look.serial(run);
      status = typeof message === 'string' ? message : '';
    } catch (error) {
      status = `That did not work: ${error.message}`;
    } finally {
      busy = false;
      if (shop) render(label);
    }
  }
  function swatches(into, colors, current, apply) {
    const row = element('div', '', into, 'outfitter-swatches');
    for (const [name, hex] of colors) button(row, name, () => apply(hex), { swatch: hex, pressed: current?.toLowerCase() === hex });
  }

  const GARMENT_SLOTS = ['top', 'outer', 'bottom', 'shoes'];
  function itemsFor(slot) {
    const sold = GARMENT_SLOTS.includes(slot) ? GARMENTS : ACCESSORIES;
    return Object.keys(sold).filter(id => sold[id].slot === slot);
  }
  function renderStore(list) {
    const w = wardrobe(), worn = w.worn[tab] ?? null, owned = look.owned;
    const garment = GARMENT_SLOTS.includes(tab);
    button(list, 'None', () => w.set(tab, null), { pressed: worn === null, className: 'outfitter-item' });
    for (const id of itemsFor(tab)) {
      const price = (GARMENTS[id] ?? ACCESSORIES[id]).price;
      const node = button(list, garment ? garmentLabel(id) : accessoryLabel(id), () => w.set(tab, id),
        { pressed: worn === id, className: 'outfitter-item', disabled: !garment && !look.accessoriesLoaded });
      element('small', owned.has(id) ? 'Owned' : dollars(price), node);
    }
    if (!worn) return;
    if (garment) {
      const item = player.character.clothing.catalog?.items.find(it => it.id === worn);
      const colors = player.character.clothing.colorOf?.(worn) ?? {};
      element('h3', 'Colour', list);
      swatches(list, GARMENT_COLORS, colors.primary, hex => w.setColor(tab, 'primary', hex));
      if (item?.colors?.secondary) {
        element('h3', 'Trim', list);
        swatches(list, GARMENT_COLORS, colors.secondary, hex => w.setColor(tab, 'secondary', hex));
      }
    } else if (look.accessories.items[worn]?.colorable) {
      const current = w.capture().accessories[tab]?.color;
      element('h3', 'Colour', list);
      swatches(list, ACCESSORY_COLORS, current, hex => w.setColor(tab, 'primary', hex));
    }
    if (w.hidden.includes(tab)) element('p', 'Hidden under the helmet.', list, 'outfitter-note');
  }
  function renderBarber(list) {
    const w = wardrobe(), now = w.capture();
    if (tab === 'hair') {
      button(list, 'Shaved', () => w.set('hair', null), { pressed: now.hair.style === null, className: 'outfitter-item' });
      for (const id of HAIR_STYLES) button(list, hairLabel(id), () => w.set('hair', id), { pressed: now.hair.style === id, className: 'outfitter-item' });
    } else if (tab === 'dye') {
      if (!now.hair.style) element('p', 'Nothing to colour: pick a haircut first.', list, 'outfitter-note');
      else swatches(list, HAIR_DYES, now.hair.color, hex => w.setHairColor(hex));
    } else if (tab === 'beard') {
      button(list, 'Clean-shaven', () => w.setFacialHair(null), { pressed: now.facialHair.style === null, className: 'outfitter-item' });
      for (const id of FACIAL_HAIR_STYLES) {
        button(list, FACIAL_HAIR_LABELS[id], () => w.setFacialHair(id, now.facialHair.color), { pressed: now.facialHair.style === id, className: 'outfitter-item' });
      }
      if (now.facialHair.style) {
        element('h3', 'Colour', list);
        swatches(list, HAIR_DYES, now.facialHair.color ?? now.hair.color, hex => w.setFacialHair(now.facialHair.style, hex));
      }
    } else {
      for (const [region, { label, amount, shades }] of Object.entries(MAKEUP_SHADES)) {
        element('h3', label, list);
        const row = element('div', '', list, 'outfitter-swatches');
        button(row, 'None', () => w.setMakeup({ [region]: { amount: 0 } }), { pressed: !now.makeup[region], className: 'outfitter-none' });
        for (const [name, hex] of shades) {
          button(row, `${label}: ${name}`, () => w.setMakeup({ [region]: { color: hex, amount } }),
            { swatch: hex, pressed: now.makeup[region]?.color === hex });
        }
      }
    }
  }
  function render(focusLabel) {
    revision++;
    const info = SHOPS[shop];
    dialog.replaceChildren();
    element('h2', info.name).id = 'outfitter-heading';
    element('p', `Cash ${dollars(wallet.cash)}`, dialog, 'shop-balances');
    const tabs = element('div', '', dialog, 'outfitter-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const dept of shop === 'barber' ? BARBER_DEPARTMENTS : DEPARTMENTS) {
      const id = dept.slot ?? dept.id;
      const node = button(tabs, dept.label, () => { tab = id; status = ''; }, { className: 'outfitter-tab' });
      node.setAttribute('role', 'tab');
      node.setAttribute('aria-selected', String(tab === id));
    }
    const list = element('div', '', dialog, 'outfitter-list');
    if (shop === 'barber') renderBarber(list); else renderStore(list);

    const bill = look.quote(entry);
    const basket = element('div', '', dialog, 'outfitter-basket');
    if (!bill.lines.length) element('p', 'Nothing new to pay for.', basket);
    for (const line of bill.lines) {
      const row = element('p', '', basket);
      element('span', lineLabel(line), row);
      element('span', dollars(line.price), row);
    }
    const actions = element('div', '', dialog, 'shop-actions');
    button(actions, bill.total ? `Buy · ${dollars(bill.total)}` : 'Buy', buy, { disabled: !bill.total || wallet.cash < bill.total });
    button(actions, 'Undo changes', () => wardrobe().apply(entry).then(() => ''), { disabled: !bill.lines.length && !changed() });
    button(actions, 'Leave', leave);
    if (bill.total > wallet.cash) element('p', `You need ${dollars(bill.total - wallet.cash)} more.`, dialog, 'outfitter-note');
    const feedback = element('p', status, dialog, 'shop-feedback');
    feedback.setAttribute('role', 'status');
    if (focusLabel) [...dialog.querySelectorAll('button')].find(node => (node.title || node.textContent) === focusLabel && !node.disabled)?.focus();
  }
  const changed = () => JSON.stringify(wardrobe().capture()) !== JSON.stringify(entry);

  function buy() {
    if (life.wanted.stars) return 'Come back when the police have stood down.';
    const bill = look.quote(entry);
    if (!bill.total) return 'Nothing to pay for.';
    if (wallet.cash < bill.total) return `Not enough cash: ${dollars(bill.total)} needed.`;
    wallet.spend(bill.total);
    look.own(bill.owns);
    entry = wardrobe().capture();
    host.emit('wardrobe:purchase', { shop, total: bill.total, items: bill.owns, look: entry });
    return `Paid ${dollars(bill.total)}. Looking sharp.`;
  }
  async function leave() {
    // Leaving without paying puts the visit's (or last purchase's) look back.
    if (changed()) await wardrobe().apply(entry);
    close();
    return '';
  }
  function close() {
    stopMirror();
    if (dialog.open) dialog.close();
    host.emit('wardrobe:close', { shop });
    shop = null;
    const back = doffed;
    doffed = [];
    if (back.length) {
      look.serial(async () => { for (const [slot, id] of back) await wardrobe().set(slot, id); })
        .catch(error => console.warn('wardrobe: could not put the hat back:', error));
    }
    pause(false);
  }
  async function open(place) {
    shop = place;
    tab = place === 'barber' ? 'hair' : 'top';
    status = '';
    pause(true);
    const [ox, oy, oz] = rooms[place], [sx, , sz] = fittingRooms[place].spot;
    player.teleport({ position: [ox + sx, oy, oz + sz], yaw: 0 });
    player.afterStep();          // grounded now, so the idle plays while the game is paused
    for (const node of parent.querySelectorAll('.wallet-prompt')) node.textContent = '';
    dialog.replaceChildren();
    element('h2', SHOPS[place].name).id = 'outfitter-heading';
    element('p', 'One moment…', dialog, 'shop-feedback');
    dialog.showModal();
    startMirror();
    try { await look.loadAccessories(); }
    catch (error) { status = 'The accessory shelves are empty today.'; console.warn('accessories:', error); }
    if (shop !== place) return;
    if (place === 'barber') {
      const worn = wardrobe().capture().accessories;
      doffed = ['hat', 'helmet'].filter(slot => worn[slot]?.id).map(slot => [slot, worn[slot].id]);
      if (doffed.length) await look.serial(async () => { for (const [slot] of doffed) await wardrobe().set(slot, null); });
      if (shop !== place) return;
    }
    entry = wardrobe().capture();
    host.emit('wardrobe:open', { shop: place });
    render();
  }

  dialog.addEventListener('cancel', event => { event.preventDefault(); if (!busy) act(leave, 'Leave'); });
  return {
    get open() { return shop !== null; },
    get prompt() {
      const place = shop ? null : nearby();
      if (!place) return '';
      return life.wanted.stars ? `${SHOPS[place].name} · closed while you are wanted` : `${key()} · ${place === 'barber' ? 'Get a haircut' : 'Try on clothes'} · ${SHOPS[place].name}`;
    },
    action(code) {
      if (code !== 'KeyJ' || shop) return false;
      const place = nearby();
      if (!place || life.wanted.stars) return false;
      open(place);
      return true;
    },
    publishLocations() {
      for (const [place, kind] of [['outfitter', 'outfitter'], ['barber', 'barber']]) {
        if (rooms[place]) host.emit('map:marker', { id: SHOPS[place].id, position: rooms[place], kind });
      }
    },
    blips() {
      return Object.entries(rooms).filter(([, at]) => at).map(([place, [x, , z]]) => ({ id: SHOPS[place].id, kind: place, x, z }));
    },
    dispose() {
      stopMirror();
      dialog.remove();
    },
  };
}
