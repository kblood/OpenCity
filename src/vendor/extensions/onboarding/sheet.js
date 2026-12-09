// The controls sheet: a full list of a game's controls, grouped (On foot, Driving, ...), in a modal dialog that a key opens and
// closes and a pause menu can open too. The game supplies the rows, so remapped keys show as remapped.
//
//   const sheet = createControlsSheet({ document, title: 'Controls', sections, closeKeys: ['F1', 'Tab', 'Escape'],
//     onOpen() { pauseGame(); }, onClose() { resumeGame(); } });
//   sheet.toggle();  sheet.setSections(next);  sheet.dispose();
//
// sections: [{ title: 'On foot', rows: [{ keys: ['W', 'A', 'S', 'D'], action: 'Walk', joiner?: ' ' }, ...], note?: '...' }]
// Theming: the sheet reads --onboarding-accent, --onboarding-panel, --onboarding-text, --onboarding-muted and --onboarding-rule from
// any ancestor, so it can match the game's HUD without touching this file.
import { keyCaps } from './keys.js';
import { ensureStyle } from './style.js';

/** The section cards of a controls list, for a pause-menu page that shows the same list inline (wrap them in .onboarding-grid). */
export function sectionCards(document, list) {
  return list.map(section => {
    const card = document.createElement('section');
    const name = document.createElement('h3');
    name.textContent = section.title;
    const rows = document.createElement('dl');
    for (const row of section.rows) {
      const keys = document.createElement('dt');
      keys.append(keyCaps(document, row.keys, row.joiner ?? ' '));
      const action = document.createElement('dd');
      action.textContent = row.action;
      rows.append(keys, action);
    }
    card.append(name, rows);
    if (section.note) {
      const note = document.createElement('p');
      note.textContent = section.note;
      card.append(note);
    }
    return card;
  });
}

export function createControlsSheet({ document, parent = document.body, title = 'Controls', intro = '', sections = [], footer = '',
  closeKeys = ['Escape'], className = 'onboarding-sheet', onOpen, onClose } = {}) {
  ensureStyle(document);
  const dialog = document.createElement('dialog');
  dialog.className = className;
  dialog.setAttribute('aria-labelledby', `${className}-title`);
  const header = document.createElement('header');
  const heading = document.createElement('h2');
  heading.id = `${className}-title`;
  heading.textContent = title;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'onboarding-close';
  close.textContent = 'Close';
  header.append(heading, close);
  const lead = document.createElement('p');
  lead.className = 'onboarding-intro';
  const grid = document.createElement('div');
  grid.className = 'onboarding-grid';
  const foot = document.createElement('p');
  foot.className = 'onboarding-footer';
  dialog.append(header, lead, grid, foot);
  parent.append(dialog);
  let openedAt = -Infinity;

  function render(list) { grid.replaceChildren(...sectionCards(document, list)); }
  function setText(node, text) { node.textContent = text; node.hidden = !text; }
  setText(lead, intro);
  setText(foot, footer);
  render(sections);

  function show() {
    if (dialog.open) return;
    openedAt = performance.now();
    dialog.showModal();
    close.focus();
    onOpen?.();
  }
  function hide() {
    if (!dialog.open) return;
    dialog.close();
    onClose?.();
  }
  close.addEventListener('click', hide);
  dialog.addEventListener('cancel', event => { event.preventDefault(); hide(); });
  dialog.addEventListener('keydown', event => {
    // The key that opened the sheet can repeat into it; ignore the first moment.
    if (!closeKeys.includes(event.code) && !closeKeys.includes(event.key)) return;
    event.preventDefault();
    if (event.repeat || performance.now() - openedAt < 150) return;
    hide();
  });
  dialog.addEventListener('click', event => { if (event.target === dialog) hide(); });

  return {
    element: dialog,
    get open() { return dialog.open; },
    show, hide,
    toggle() { if (dialog.open) hide(); else show(); },
    setSections(next) { render(next); },
    setIntro(text) { setText(lead, text); },
    setFooter(text) { setText(foot, text); },
    dispose() { if (dialog.open) dialog.close(); dialog.remove(); },
  };
}
