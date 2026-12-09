import { vehicleModel } from '../vehicles/catalog.js';
import { PRICES } from './model.js';
import {
  ammoOffer, clockLabel, closedMessage, ownedFirearms, TABS, throwableOffer, weaponOffer, weaponsForTab,
} from './store-logic.js';
import { createWorkbenchPreview } from './workbench-preview.js';
import { renderWorkbench } from './workbench.js';

const REPAIR = 90, CAR_PRICE = 240, SALE_PRICE = 140;
const FOR_SALE = { modelId: 'mote_hatch', paint: '#527587' };
const paintColors = [
  ['Sea glass', '#34776d'], ['Dune', '#b49565'], ['Mulberry', '#81475e'], ['Slate', '#4b596a'],
];
const dollars = amount => '$' + amount.toLocaleString('en-US');
const near = (at, [x, y, z], radius) => Math.abs(at.y - y) < 1.4 && (at.x - x) ** 2 + (at.z - z) ** 2 < radius ** 2;
const counter = (at, [x, y, z], width, front, back) =>
  Math.abs(at.y - y) < 1.4 && Math.abs(at.x - x) < width && at.z > z + front && at.z < z + back;
const names = {
  market: 'Wren Corner Market', armory: 'Latch & Lead', atm: 'Quay Credit',
  garage: 'Slant Motor Works', home: 'Wren Flat Garage',
};

export function mountShops({ parent, locations, vehicles, combat, life, host, wallet, pause, key, marketClosed, hour = () => 12 }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'shop-dialog';
  dialog.setAttribute('aria-labelledby', 'shop-heading');
  parent.append(dialog);
  let mode, amount, revision = 0, lastCommand, lastAt = -Infinity, tab = 'sidearm';
  // The workbench's viewer owns a WebGL context: created when the Workbench tab shows, disposed when it hides or the shop closes.
  const bench = {
    weapon: null, preview: null, failed: false,
    ensurePreview() {
      if (!bench.preview && !bench.failed) {
        try { bench.preview = createWorkbenchPreview(); } catch (error) { bench.failed = true; console.warn('[shops] workbench preview', error); }
      }
      return bench.preview;
    },
    dispose() { bench.preview?.dispose(); bench.preview = null; },
  };
  const armoryClosed = () => closedMessage({ stars: life.wanted.stars, hour: hour() });

  function inHomeBay(car) {
    if (!car || car.destroyed) return false;
    const [x, y, z] = car.position, [qx, qy] = car.quaternion;
    return counter({ x, y, z }, locations.homeBay, 1.3, -1.65, 1.65) &&
      Math.abs(1 - 2 * (qx ** 2 + qy ** 2)) >= Math.cos(Math.PI / 5);
  }

  function nearby() {
    const at = vehicles.target;
    if (vehicles.driving) {
      if (!vehicles.canService()) return null;
      if (near(at, locations.respray, 2.8)) return 'garage';
      if (inHomeBay(vehicles.current)) return 'home';
      return null;
    }
    if (combat.aiming || vehicles.carjack) return null;
    if (counter(at, locations.store, 2.18, -1.95, -.33)) return 'market';
    if (counter(at, locations.armory, 2.95, -2.35, .63)) return 'armory';
    if (locations.atms.some(atm => near(at, atm, 1.75) && at.z < atm[2] + .24)) return 'atm';
    return near(at, locations.homeDesk, 2) ? 'home' : null;
  }

  function receipt(cost, apply, refusal) {
    if (wallet.cash < cost) return 'Insufficient cash.';
    if (apply() === false) return refusal;
    wallet.spend(cost);
    return 'Paid ' + dollars(cost) + '.';
  }

  function safeToTrade() { return !life.wanted.stars; }
  function submit(id, callback, event, version) {
    const now = performance.now();
    if (!dialog.open || version !== revision || event.detail > 1 || id === lastCommand && now - lastAt < 400) return;
    lastCommand = id;
    lastAt = now;
    const input = dialog.querySelector('input');
    if (input) amount = input.value;
    const response = nearby() !== mode ? 'Move back into range to use this service.' :
      mode === 'armory' && armoryClosed() ? armoryClosed() : callback();
    if (dialog.open) render(response, id);
  }
  function close() {
    bench.dispose();
    dialog.close();
    pause(false);
  }
  function render(status = '', focus) {
    const version = ++revision;
    function element(tag, label, parent = dialog) {
      const node = document.createElement(tag);
      node.textContent = label;
      parent.append(node);
      return node;
    }
    function button(parent, id, label, callback, disabled = false) {
      const node = element('button', label, parent);
      node.type = 'button';
      node.dataset.command = id;
      node.disabled = disabled;
      node.addEventListener('click', event => submit(id, callback, event, version));
      return node;
    }
    const offer = (id, label, description, price, callback, disabled, text = dollars(price), into = dialog) => {
      const row = element('div', '', into);
      row.className = 'shop-offer';
      const info = element('div', '', row);
      element('strong', label, info);
      element('small', description, info);
      const buy = button(row, id, text, callback, disabled);
      buy.setAttribute('aria-label', label + ' · ' + dollars(price));
      return buy;
    };
    function armory() {
      const closed = armoryClosed();
      if (closed) {
        element('p', closed).className = 'shop-closed';
        return;
      }
      const tablist = element('div', '');
      tablist.className = 'shop-tabs';
      tablist.setAttribute('role', 'tablist');
      tablist.setAttribute('aria-label', 'Latch & Lead departments');
      for (const entry of TABS) {
        const node = button(tablist, 'tab-' + entry.id, entry.label, () => { tab = entry.id; return ''; });
        node.setAttribute('role', 'tab');
        node.setAttribute('aria-selected', String(entry.id === tab));
        node.tabIndex = entry.id === tab ? 0 : -1;
        if (entry.id === tab) node.classList.add('selected');
      }
      const panel = element('div', '');
      panel.className = 'shop-panel' + (tab === 'workbench' ? ' shop-bench' : '');
      panel.dataset.tab = tab;
      panel.setAttribute('role', 'tabpanel');
      const rows = (id, label, description, price, callback, disabled, text) =>
        offer(id, label, description, price, callback, disabled, text, panel);
      if (tab === 'workbench') {
        renderWorkbench({ parent: panel, element, button, arsenal: combat.arsenal, bench, receipt, dollars });
      } else if (tab === 'ammo') {
        const owned = ownedFirearms(combat.arsenal);
        if (!owned.length) element('p', 'Buy a firearm to stock ammunition for it.', panel);
        for (const id of owned) {
          const { name, box, reserve, reserveMax, quote } = ammoOffer(combat.arsenal, id);
          const note = quote?.partial ? ` \u00b7 top-up of ${quote.rounds}` : quote ? '' : ' \u00b7 No room for a box';
          rows(id + '-ammo', `${name} ammunition`, `${box.name} \u00b7 ${reserve}/${reserveMax} reserve \u00b7 box of ${box.rounds}${note}`,
            quote?.price ?? box.value, () => {
              const now = ammoOffer(combat.arsenal, id).quote;
              if (!now) return 'No room in reserve.';
              return receipt(now.price, () => combat.arsenal.receive(id, now.rounds) > 0, 'No room in reserve.');
            }, !quote);
        }
      } else if (tab === 'throwable') {
        for (const weapon of weaponsForTab(tab)) {
          const sale = throwableOffer(combat.arsenal, weapon);
          rows(weapon.id, weapon.name, sale.owned ? `${sale.description} \u00b7 carrying ${sale.count}/${sale.max}` : sale.description,
            sale.price, () => {
              const now = throwableOffer(combat.arsenal, weapon);
              if (!now.owned) return receipt(now.price, () => combat.shop.grantWeapon(weapon.id), 'You already own this item.');
              return now.full ? 'You cannot carry more.' : receipt(now.price, () => combat.arsenal.receive(weapon.id, 1) === 1, 'You cannot carry more.');
            }, sale.full, sale.full ? 'Full' : undefined);
        }
      } else {
        for (const weapon of weaponsForTab(tab)) {
          const sale = weaponOffer(combat.arsenal, weapon);
          rows(sale.id, sale.name, sale.description, sale.price,
            () => receipt(sale.price, () => combat.shop.grantWeapon(sale.id), 'You already own this weapon.'),
            sale.owned, sale.owned ? 'Owned' : undefined);
        }
      }
    }
    dialog.replaceChildren();
    dialog.classList.toggle('shop-wide', mode === 'armory');
    if (!(mode === 'armory' && tab === 'workbench' && !armoryClosed())) bench.dispose();
    element('h2', names[mode]).id = 'shop-heading';
    element('p', `Cash ${dollars(wallet.cash)}  ·  Bank ${dollars(wallet.bank)}` +
      (mode === 'armory' ? `  ·  ${clockLabel(hour())}` : '')).className = 'shop-balances';

    if (mode === 'atm') {
      const label = element('label', 'Amount ($)');
      const input = element('input', '', label);
      input.type = 'number';
      input.inputMode = 'numeric';
      input.min = 1;
      input.step = 1;
      input.value = amount;
      const row = element('div', '');
      row.className = 'shop-actions';
      for (const [direction, source, title] of [['deposit', 'cash', 'Deposit'], ['withdraw', 'bank', 'Withdraw']]) {
        button(row, direction, title, () => {
          const value = Number(amount);
          if (!Number.isSafeInteger(value) || value <= 0) return 'Enter a positive whole dollar amount.';
          if (value > wallet[source]) return 'Insufficient ' + (source === 'cash' ? 'cash.' : 'bank funds.');
          return wallet.transfer(direction, value) ? `${title} complete · ${dollars(value)}.` : 'The destination balance is full.';
        });
      }
    } else if (mode === 'market') {
      if (!safeToTrade() || marketClosed()) element('p', 'The market counter is closed.');
      else for (const [id, label, units, price] of [['health', 'First-aid kit', 45, 50], ['armor', 'Protective vest', 25, 70]]) {
        const full = () => combat.shop[id] >= combat.shop[id + 'Max'];
        offer(id, label, `Restore up to ${units} ${id} now · ${Math.ceil(combat.shop[id])}/${combat.shop[id + 'Max']}`, price,
          () => full() ? `Your ${id} is full.` : receipt(price, () => combat.shop.useAid(id, units)), full());
      }
    } else if (mode === 'armory') {
      armory();
    } else if (mode === 'garage') {
      const police = life.policeSee(vehicles.target);
      if (police) element('p', 'Police can see this garage. Lose them before using the bay.');
      offer('repair', 'Repair', vehicles.needsRepair() ? 'Restore body, engine and tyres' : 'Vehicle is in good condition', REPAIR,
        () => receipt(REPAIR, () => vehicles.repair(), 'Stop the vehicle in the bay.'), police || !vehicles.needsRepair());
      for (const [label, paint] of paintColors) {
        const choice = offer(paint, label, vehicles.currentPaint === paint ? 'Current finish' : 'Respray', PRICES.respray,
          () => respray(paint), police || paint === vehicles.currentPaint);
        choice.style.setProperty('--swatch', paint);
        choice.classList.add('shop-paint');
      }
    } else {
      const owned = vehicles.combatCar(vehicles.ownedId);
      const claimable = !owned && vehicles.driving;
      if (owned) {
        const name = vehicleModel(owned.modelId).label;
        const atHome = inHomeBay(owned);
        element('p', `${name} · ${atHome ? 'At Wren Flat' : 'Away from Wren Flat'}`);
        if (vehicles.current?.id === owned.id) {
          button(dialog, 'park', 'Park and get out', () => {
            if (!vehicles.toggle()) return 'Wait for the car to settle and check that an exit is clear.';
            close();
            return '';
          });
        } else if (atHome && !vehicles.driving) {
          button(dialog, 'sell', 'Sell car · ' + dollars(SALE_PRICE), () => {
            if (!safeToTrade()) return 'Come back when the police have stood down.';
            const refusal = vehicles.sellOwned();
            if (refusal) return refusal;
            wallet.credit(SALE_PRICE);
            return 'Car sold for ' + dollars(SALE_PRICE) + '.';
          });
        }
      } else if (claimable) {
        button(dialog, 'claim', 'Register this car · Free', () => {
          if (!safeToTrade()) return 'Come back when the police have stood down.';
          return vehicles.claimCurrent() ? 'Car registered. Use the bay to park it.' : 'This vehicle cannot be registered.';
        });
      } else {
        offer('buy-car', 'Mote Hatch', 'Used car · Delivered to this bay', CAR_PRICE, () => {
          if (!safeToTrade()) return 'Come back when the police have stood down.';
          return receipt(CAR_PRICE, () => vehicles.buyCar(locations.homeBay, FOR_SALE), 'The bay is blocked.');
        });
      }
    }
    const feedback = element('p', status);
    feedback.className = 'shop-feedback';
    feedback.setAttribute('role', 'status');
    const done = element('button', 'Back to city');
    done.addEventListener('click', close);
    if (focus && dialog.open) {
      const previous = [...dialog.querySelectorAll('button')].find(node => node.dataset.command === focus && !node.disabled);
      (previous ?? done).focus();
    }
  }

  function respray(paint) {
    if (nearby() !== 'garage') return 'Stop in the garage bay.';
    if (life.policeSee(vehicles.target)) return 'Police can see this garage.';
    return receipt(PRICES.respray, () => vehicles.respray(paint), 'Choose a different finish.');
  }

  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('keydown', event => {
    if (event.repeat && ['Enter', ' '].includes(event.key) && event.target.tagName === 'BUTTON') event.preventDefault();
    // Arrow keys move between the department tabs.
    if (event.target.getAttribute?.('role') !== 'tab' || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...dialog.querySelectorAll('[role="tab"]')], at = tabs.indexOf(event.target);
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: tabs.length - 1 }[event.key];
    event.preventDefault();
    tabs[(next + tabs.length) % tabs.length].click();
  });
  return {
    publishLocations() {
      host.emit('map:marker', { id: 'latch-lead', position: locations.armory, kind: 'armory' });
      host.emit('map:marker', { id: 'wren-garage', position: locations.homeBay, kind: 'home-garage' });
      locations.atms.forEach((position, i) => host.emit('map:marker', { id: 'quay-atm-' + i, position, kind: 'atm' }));
    },
    get prompt() {
      const place = nearby();
      if (!place) return '';
      const verb = { garage: 'Repair or respray', atm: 'Use ATM', home: 'Garage' }[place] ?? 'Shop';
      return `${key()} · ${verb} · ${names[place]}`;
    },
    action(code) {
      if (code !== 'KeyJ') return false;
      const place = nearby();
      if (!place) return false;
      mode = place;
      amount = '50';
      tab = 'sidearm';
      bench.weapon = null;
      bench.failed = false;
      lastCommand = undefined;
      render();
      dialog.showModal();
      pause(true);
      return true;
    },
    respray,
    dispose() { bench.dispose(); dialog.remove(); },
  };
}
