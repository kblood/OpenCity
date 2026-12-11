// Key caps and key rows: the small pieces every on-screen control hint is made of.
//
//   keyCaps(document, ['Shift', 'F'])          -> a fragment "<kbd>Shift</kbd> + <kbd>F</kbd>"
//   const row = createKeyRow(element);          row.set([{ keys: ['W', 'A', 'S', 'D'], action: 'Move' }, ...])
//   const prompt = createPrompt(element);       prompt.set({ keys: ['F'], action: 'Steal car (pull the driver out)' }) / set(null)
//   splitPrompt('J · Quay Credit ATM')          -> { keys: ['J'], action: 'Quay Credit ATM' } (games that already build
//                                                  "KEY · text" strings can render them as caps without rewriting them)
//
// Rows and prompts rebuild their DOM only when the content changes, so calling `set` every frame costs one string compare.

const SEPARATOR = ' · ';
// A key label: a letter, digit, punctuation key, F-key, or a named key such as Shift, Space, Tab, Esc, LMB, RMB.
const KEY_LABEL = /^(?:[A-Z0-9.,/;'`[\]\\-]|F\d{1,2}|Shift|Space|Tab|Esc|Enter|Ctrl|Alt|Backspace|LMB|RMB|MMB|Wheel|[↑↓←→])$/;

export function keyCaps(document, keys, joiner = ' + ') {
  const fragment = document.createDocumentFragment();
  const list = Array.isArray(keys) ? keys : [keys];
  list.forEach((key, i) => {
    if (i) fragment.append(joiner);
    const cap = document.createElement('kbd');
    cap.textContent = key;
    fragment.append(cap);
  });
  return fragment;
}

/** "J · Quay Credit" -> { keys: ['J'], action: 'Quay Credit' }; a text without a leading key label is { keys: [], action }. */
export function splitPrompt(text) {
  const value = String(text ?? '');
  const at = value.indexOf(SEPARATOR);
  if (at > 0) {
    const head = value.slice(0, at).trim();
    const keys = head.split(/\s*\+\s*/);
    if (keys.every(key => KEY_LABEL.test(key))) return { keys, action: value.slice(at + SEPARATOR.length) };
  }
  return { keys: [], action: value };
}

const signature = items => JSON.stringify(items);

/** A row of "[keys] action" chips in `element`. `joiner` goes between the caps of one chip (W A S D, Shift + F). */
export function createKeyRow(element, { itemClass = 'key-item', joiner = ' ' } = {}) {
  const document = element.ownerDocument;
  let last = null;
  return {
    set(items) {
      const next = signature(items ?? []);
      if (next === last) return false;
      last = next;
      element.replaceChildren(...(items ?? []).map(({ keys, action, joiner: own }) => {
        const item = document.createElement('span');
        item.className = itemClass;
        item.append(keyCaps(document, keys, own ?? joiner), ' ', action);
        return item;
      }));
      element.hidden = !(items ?? []).length;
      return true;
    },
    clear() { this.set([]); },
  };
}

/** One context prompt ("[F] Steal car") in `element`; `set(null)` hides it. Accepts { keys, action } or a "KEY · text" string. */
export function createPrompt(element, { joiner = ' + ' } = {}) {
  const document = element.ownerDocument;
  let last = null;
  return {
    set(prompt) {
      const value = typeof prompt === 'string' ? (prompt ? splitPrompt(prompt) : null) : prompt;
      const next = value ? signature(value) : '';
      // Also redraw when something else emptied the element (a game clearing every prompt when a menu opens).
      if (next === last && (!next || element.firstChild)) return false;
      last = next;
      if (!value) { element.replaceChildren(); element.hidden = true; return true; }
      const parts = [];
      if (value.keys?.length) parts.push(keyCaps(document, value.keys, joiner), ' ');
      parts.push(value.action);
      element.replaceChildren(...parts);
      element.hidden = false;
      return true;
    },
  };
}
