// B10 interface: one modal dialog for counters, tills, ATMs and the drive-thru board, and a small HUD (stamina, buffs, bag, fuel).
// The look comes from the economy's shop-dialog styles; the rules all live in the GameSystems business kit (`biz`).
import { createPrompt } from '../../vendor/extensions/onboarding/index.js';

const dollars = amount => '$' + Math.round(amount).toLocaleString('en-US');

const REASONS = {
  closed: 'Closed right now.', robbed: 'The shop is shut after the robbery.', cash: 'Not enough cash.', 'sold-out': 'Sold out.', 'bag-full': 'Your bag is full.',
  'not-hungry': 'You are not hungry.', 'not-sold': 'They do not sell that.', funds: 'Not enough in the bank.', limit: 'Over the withdrawal limit.',
  amount: 'Enter a positive whole dollar amount.', none: 'You have none of that.', 'till-empty': 'The till cannot cover that.', worthless: 'They will not take that.',
  preparing: 'Your order is still being made.', empty: 'Add something first.', 'not-ordering': 'Pull up to the board first.', full: 'The destination is full.',
  'not-edible': 'You cannot eat that.', qty: 'Pick a quantity.',
};
export const say = result => result.ok ? '' : REASONS[result.reason] ?? `Cannot do that (${result.reason}).`;

function effectText(item) {
  const e = item.effects ?? {};
  const bits = [];
  if (e.health) bits.push(`+${e.health} health`);
  if (e.armor) bits.push(`+${e.armor} armor`);
  if (e.stamina) bits.push(`+${e.stamina} stamina`);
  for (const buff of e.buffs ?? []) bits.push(buff.replace(/_/g, ' '));
  return bits.join(' · ') || (item.kind === 'goods' ? 'Goods' : item.kind);
}

const STYLE = `
.biz-hud{position:absolute;left:calc(14px * var(--hud-scale,1));bottom:calc(14px * var(--hud-scale,1));display:flex;flex-direction:column;gap:4px;
  font:600 calc(12px * var(--hud-scale,1))/1.2 system-ui,sans-serif;color:#f1ece0;pointer-events:none;z-index:5;text-shadow:0 1px 2px #000a}
.biz-hud .bar{width:calc(120px * var(--hud-scale,1));height:calc(7px * var(--hud-scale,1));background:#0007;border-radius:4px;overflow:hidden}
.biz-hud .bar i{display:block;height:100%;background:#86d3a6;transition:width .2s}
.biz-hud .bar.low i{background:#e7a15d}
.biz-hud .chips{display:flex;gap:4px;flex-wrap:wrap}
.biz-hud .chip{padding:1px 6px;border-radius:9px;background:#1d3a35cc}
.biz-hud .chip.bad{background:#5a2a24cc}
.biz-hud .fuel{color:#ffd98a}
.biz-prompt{position:absolute;left:50%;bottom:calc(150px * var(--hud-scale,1));transform:translateX(-50%);padding:5px 12px;border-radius:5px;background:#0a0f14cc;
  color:#f6f1e3;font:600 calc(14px * var(--hud-scale,1))/1.3 system-ui,sans-serif;pointer-events:none;z-index:5;white-space:pre-line;text-align:center}
.biz-prompt:empty{display:none}
.shop-dialog .biz-status{font-size:.85em;opacity:.8;margin:0 0 6px}
.shop-dialog .biz-split{display:flex;gap:6px;flex-wrap:wrap}
.shop-dialog .biz-list{margin:6px 0;padding:0;list-style:none;font-size:.9em;opacity:.9}
`;

export function createBusinessUI({ parent, biz, wallet, pause, onClose = () => {} }) {
  const style = document.createElement('style');
  style.textContent = STYLE;
  const dialog = document.createElement('dialog');
  dialog.className = 'shop-dialog biz-dialog';
  dialog.setAttribute('aria-labelledby', 'biz-heading');
  const hud = document.createElement('div');
  hud.className = 'biz-hud';
  const prompt = document.createElement('div');
  prompt.className = 'biz-prompt';
  parent.append(style, dialog, hud, prompt);
  const promptView = createPrompt(prompt);
  const stamina = Object.assign(document.createElement('div'), { className: 'bar' });
  const staminaFill = document.createElement('i');
  stamina.append(staminaFill);
  const chips = Object.assign(document.createElement('div'), { className: 'chips' });
  const fuelLine = Object.assign(document.createElement('div'), { className: 'fuel' });
  hud.append(stamina, chips, fuelLine);

  let spec = null, amount = '50', lastCommand, lastAt = -Infinity, revision = 0;

  function element(tag, label, to = dialog) {
    const node = document.createElement(tag);
    node.textContent = label;
    to.append(node);
    return node;
  }
  function button(to, id, label, callback, disabled = false) {
    const node = element('button', label, to);
    node.type = 'button';
    node.dataset.command = id;
    node.disabled = disabled;
    const version = revision;
    node.addEventListener('click', event => {
      const now = performance.now();
      if (!dialog.open || version !== revision || event.detail > 1 || id === lastCommand && now - lastAt < 300) return;
      lastCommand = id;
      lastAt = now;
      const field = dialog.querySelector('input');
      if (field) amount = field.value;
      render(callback() ?? '', id);
    });
    return node;
  }
  function offer(id, label, description, price, callback, disabled, extraButtons = []) {
    const row = element('div', '');
    row.className = 'shop-offer';
    const info = element('div', '', row);
    element('strong', label, info);
    element('small', description, info);
    const group = element('div', '', row);
    group.className = 'biz-split';
    for (const extra of extraButtons) button(group, extra.id, extra.label, extra.run, extra.disabled);
    const buy = button(group, id, price === null ? 'Sell' : dollars(price), callback, disabled);
    buy.setAttribute('aria-label', label + (price === null ? '' : ' · ' + dollars(price)));
    return buy;
  }
  function amountField() {
    const label = element('label', 'Amount ($)');
    const input = element('input', '', label);
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = 1;
    input.step = 1;
    input.value = amount;
  }
  const wholeAmount = () => { const n = Number(amount); return Number.isSafeInteger(n) && n > 0 ? n : 0; };

  function header(title, status) {
    element('h2', title).id = 'biz-heading';
    element('p', `Cash ${dollars(wallet.cash)}  ·  Bank ${dollars(wallet.bank)}`).className = 'shop-balances';
    if (status) element('p', status).className = 'biz-status';
  }

  function renderShop(statusLine) {
    const b = biz.get(spec.id), status = biz.status(spec.id);
    header(b.name, statusLine ?? `${status.hours}${status.open ? '' : ' · ' + status.state}`);
    if (!status.open) {
      element('p', status.state === 'robbed' ? 'The counter is shut. The shop reopens when the police have gone.' : `Closed. Opens in ${status.opensIn.toFixed(1)} h.`);
      return;
    }
    for (const item of biz.menu(spec.id)) {
      const edible = item.kind === 'food' || item.kind === 'drink' || item.kind === 'medicine';
      offer(item.id, item.name, `${effectText(item)} · ${item.stock} left`, item.price,
        () => { const r = biz.buy(spec.id, item.id, 1); return r.ok ? `Bought ${item.name}.` : say(r); }, item.stock < 1,
        edible ? [{ id: item.id + '-eat', label: item.kind === 'medicine' ? 'Use now' : item.kind === 'drink' ? 'Drink now' : 'Eat now', run: () => { const r = biz.buy(spec.id, item.id, 1, { consume: true }); return r.ok ? `${item.name}. Ahh.` : say(r); }, disabled: item.stock < 1 }] : []);
    }
  }
  function renderBank() {
    const b = biz.get(spec.id), atm = spec.atm;
    header(atm ? 'Quay Credit ATM' : b.name, atm ? `Daily limit left ${dollars(biz.bank.atmLeft)}` : 'Teller');
    amountField();
    const row = element('div', '');
    row.className = 'shop-actions';
    button(row, 'deposit', 'Deposit', () => { const r = biz.bank.deposit(wholeAmount(), { where: atm ? 'atm' : 'counter' }); return r.ok ? `Deposited ${dollars(r.amount)}.` : say(r); });
    button(row, 'withdraw', 'Withdraw', () => { const r = biz.bank.withdraw(wholeAmount(), { atm, where: atm ? 'atm' : 'counter' }); return r.ok ? `Withdrew ${dollars(r.amount)}${r.fee ? ` (fee ${dollars(r.fee)})` : ''}.` : say(r); });
    const list = element('ul', '');
    list.className = 'biz-list';
    for (const line of biz.bank.statement().slice(0, 5)) element('li', `${line.kind} ${dollars(line.amount)} · balance ${dollars(line.balance)}`, list);
  }
  function renderPawn() {
    const b = biz.get(spec.id);
    header(b.name, 'We buy anything, no questions');
    const bag = biz.carry.list();
    if (!bag.length) element('p', 'Your bag is empty. Bring something to sell.');
    for (const entry of bag) {
      const quote = biz.pawnQuote(spec.id, entry.id, { stolen: true });
      offer('sell-' + entry.id, `${entry.name ?? entry.id} ×${entry.qty}`, quote ? 'Offer for one' : 'Not interested', null,
        () => { const r = biz.sell(spec.id, entry.id, 1); return r.ok ? `Sold for ${dollars(r.paid)}.` : say(r); }, !quote);
    }
  }
  function renderDriveThru() {
    const b = biz.get(spec.id), dt = b.driveThru;
    header(b.name + ' · Drive-thru', dt.phase === 'ordering' ? 'Welcome! What can I get you?' : `Order ${dt.phase}`);
    if (dt.phase === 'ordering') {
      for (const item of biz.menu(spec.id)) {
        offer(item.id, item.name, `${effectText(item)}`, item.price, () => { const r = dt.add(item.id, 1); return r.ok ? `Added ${item.name}.` : say(r); }, item.stock < 1);
      }
      const list = element('ul', '');
      list.className = 'biz-list';
      for (const line of dt.cart) element('li', `${line.qty} × ${line.name}`, list);
      element('p', `Total ${dollars(dt.total)}`).className = 'shop-balances';
      const row = element('div', '');
      row.className = 'shop-actions';
      button(row, 'place', 'Place order', () => { const r = dt.place(); if (!r.ok) return say(r); close(); onClose({ placed: true }); return ''; });
      button(row, 'cancel', 'Never mind', () => { dt.cancel(); close(); return ''; });
    }
  }

  function render(status = '', focus) {
    if (!spec) return;
    revision++;
    dialog.replaceChildren();
    ({ shop: renderShop, bank: renderBank, pawn: renderPawn, 'drive-thru': renderDriveThru })[spec.kind]();
    if (!dialog.open && !spec) return;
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
  function close() {
    if (dialog.open) dialog.close();
    spec = null;
    pause(false);
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('keydown', event => {
    if (event.repeat && ['Enter', ' '].includes(event.key) && event.target.tagName === 'BUTTON') event.preventDefault();
  });

  let hudKey = '';
  return {
    get open() { return dialog.open; },
    get spec() { return spec; },
    /** spec: { kind: 'shop' | 'bank' | 'pawn' | 'drive-thru', id, atm? } */
    show(next) {
      spec = next;
      amount = '50';
      lastCommand = undefined;
      render();
      dialog.showModal();
      pause(true);
    },
    close,
    setPrompt(text) { promptView.set(text || null); },
    /** `fuel`: null or { litres, cost, perL } while a pump runs. */
    updateHud({ vitals, bag, fuel }) {
      const key = JSON.stringify([Math.round(vitals.stamina), vitals.buffs.map(b => b.id), bag, fuel && [Math.round(fuel.litres * 10), fuel.cost | 0]]);
      if (key === hudKey) return;
      hudKey = key;
      staminaFill.style.width = Math.round(vitals.stamina) + '%';
      stamina.classList.toggle('low', vitals.stamina < 25);
      stamina.title = `Stamina ${Math.round(vitals.stamina)}`;
      chips.replaceChildren(...vitals.buffs.map(buff => Object.assign(document.createElement('span'), { className: 'chip' + (buff.bad ? ' bad' : ''),
        textContent: `${buff.name ?? buff.id.replace(/_/g, ' ')} ${Math.ceil(buff.left)}s` })),
      ...(bag ? [Object.assign(document.createElement('span'), { className: 'chip', textContent: bag })] : []));
      fuelLine.textContent = fuel ? `Fuelling ${fuel.litres.toFixed(1)} L · ${dollars(fuel.cost)}` : '';
    },
    dispose() { dialog.remove(); hud.remove(); prompt.remove(); style.remove(); },
  };
}
