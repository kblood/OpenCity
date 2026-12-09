// The on-screen card for a hint sequence: "TIP 2 OF 7" over the tip's text, with an optional footer line of key caps
// ("F1 all controls · Backspace skip tips"). It only touches the DOM when the step changes.
import { keyCaps } from './keys.js';
import { ensureStyle } from './style.js';

export function createHintCard({ document, parent, footer = [] } = {}) {
  ensureStyle(document);
  const card = document.createElement('aside');
  card.className = 'onboarding-hint';
  card.setAttribute('role', 'status');
  card.setAttribute('aria-live', 'polite');
  card.hidden = true;
  parent.append(card);
  let shown = null;

  function line(items) {
    const span = document.createElement('span');
    span.className = 'onboarding-keys';
    items.forEach(({ keys, action }, i) => {
      if (i) span.append(' · ');
      span.append(keyCaps(document, keys), ' ', action);
    });
    return span;
  }

  return {
    element: card,
    /** Show `step` (from createHintSequence) as tip `index` of `total`; `null` hides the card. */
    show(step, index = 0, total = 0) {
      const id = step ? `${step.id}:${index}:${total}` : null;
      if (id === shown) return;
      shown = id;
      card.hidden = !step;
      if (!step) { card.replaceChildren(); return; }
      const count = document.createElement('span');
      count.className = 'onboarding-step';
      count.textContent = total ? `Tip ${index + 1} of ${total}` : 'Tip';
      const text = document.createElement('span');
      // A step's keys are separate keys (W A S D) unless it says otherwise (joiner: ' + ' for a chord).
      text.append(...(step.keys?.length ? [keyCaps(document, step.keys, step.joiner ?? ' '), ' '] : []), step.text);
      card.replaceChildren(count, text, ...(footer.length ? [line(footer)] : []));
    },
    setFooter(items) { footer = items; shown = null; },
    dispose() { card.remove(); },
  };
}
