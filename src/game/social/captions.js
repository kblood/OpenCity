// V2 social layer: small captions for what people say (accessibility; Settings > Subtitles, or ?captions=off).
// At most `max` lines, newest at the bottom; each line fades out shortly after its bark ends. One DOM node per line, reused.
const STYLE = `
.social-captions{position:absolute;left:50%;bottom:calc(118px * var(--hud-scale,1));transform:translateX(-50%);
  display:flex;flex-direction:column;align-items:center;gap:3px;pointer-events:none;z-index:6;max-width:min(92vw,640px)}
.social-captions p{margin:0;padding:3px 10px;border-radius:4px;background:rgba(8,10,14,.62);color:#f3f1ea;
  font:500 calc(14px * var(--hud-scale,1))/1.3 system-ui,sans-serif;text-align:center;opacity:1;transition:opacity .35s}
.social-captions p.fade{opacity:0}
.social-captions b{font-weight:650;color:#ffd98a;margin-right:.35em}
.social-captions p.self b{color:#9fd6ff}
`;

export function createCaptions(parent, { max = 3, linger = 0.9 } = {}) {
  if (!parent || typeof document === 'undefined') return { show() {}, end() {}, clear() {}, step() {}, lines: () => [], dispose() {} };
  const style = document.createElement('style');
  style.textContent = STYLE;
  const root = document.createElement('div');
  root.className = 'social-captions';
  root.setAttribute('aria-live', 'polite');
  parent.append(style, root);
  const lines = [];   // { id, node, until }

  // Sit just above the visible key-hint bar, which is taller in a car than on foot. Measured once per new line (a single
  // layout read per bark, never per frame); the CSS bottom is the fallback when no bar is shown.
  function place() {
    const box = parent.getBoundingClientRect();
    let top = Infinity;
    for (const bar of parent.querySelectorAll('.bindings')) {
      if (bar.hidden || !bar.offsetParent) continue;
      top = Math.min(top, bar.getBoundingClientRect().top);
    }
    root.style.bottom = Number.isFinite(top) && top > box.top ? `${Math.round(box.bottom - top + 8)}px` : '';
  }

  function remove(line) {
    line.node.remove();
    lines.splice(lines.indexOf(line), 1);
  }
  return {
    /** Show a line for bark `id`: speaker label, text. `self` marks the player's own lines. */
    show(id, speaker, text, now, self = false) {
      if (!text) return;
      while (lines.length >= max) remove(lines[0]);
      const node = document.createElement('p');
      if (self) node.className = 'self';
      const who = document.createElement('b');
      who.textContent = speaker + ':';
      node.append(who, document.createTextNode(text));
      root.append(node);
      if (lines.length === 0) place();
      lines.push({ id, node, until: Infinity, text, speaker });
    },
    /** The bark ended: let its line linger, then fade. */
    end(id, now) { for (const line of lines) if (line.id === id) line.until = now + linger; },
    step(now) {
      for (const line of [...lines]) {
        if (now >= line.until + 0.4) remove(line);
        else if (now >= line.until) line.node.classList.add('fade');
      }
    },
    lines: () => lines.map(({ speaker, text }) => ({ speaker, text })),
    clear() { for (const line of [...lines]) remove(line); },
    dispose() { root.remove(); style.remove(); lines.length = 0; },
  };
}
