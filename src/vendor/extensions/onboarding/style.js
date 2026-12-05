// Default look for the onboarding pieces. Injected once per document; every colour is a custom property with a fallback, so a game
// themes it from its own stylesheet (set the --onboarding-* properties on an ancestor) instead of editing this file.
const CSS = `
.onboarding-sheet{width:min(960px,94vw);max-height:92dvh;overflow:auto;padding:clamp(14px,2.6vw,26px);border:1px solid var(--onboarding-rule,#5f7479);
 border-radius:6px;background:var(--onboarding-panel,#172328);color:var(--onboarding-text,#eef3ee);font:15px/1.4 system-ui,sans-serif}
.onboarding-sheet::backdrop{background:#050a0dcc}
.onboarding-sheet header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:6px}
.onboarding-sheet h2{margin:0;font-size:1.35rem;letter-spacing:-.01em}
.onboarding-sheet .onboarding-close{color:inherit;background:transparent;border:1px solid var(--onboarding-rule,#5f7479);border-radius:4px;padding:6px 12px;font:inherit;cursor:pointer}
.onboarding-sheet .onboarding-close:focus-visible{outline:2px solid var(--onboarding-accent,#f0c77e);outline-offset:2px}
.onboarding-intro,.onboarding-footer{margin:4px 0 12px;color:var(--onboarding-muted,#bfcbc6)}
.onboarding-footer{margin:14px 0 0}
.onboarding-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(270px,100%),1fr));gap:12px}
.onboarding-grid section{padding:10px 12px 12px;border:1px solid var(--onboarding-rule,#5f7479);border-left:3px solid var(--onboarding-accent,#f0c77e);background:#ffffff08}
.onboarding-grid h3{margin:0 0 8px;font-size:.72rem;font-weight:750;letter-spacing:.12em;text-transform:uppercase;color:var(--onboarding-muted,#bfcbc6)}
.onboarding-grid dl{display:grid;grid-template-columns:max-content 1fr;gap:5px 12px;margin:0;align-items:baseline}
.onboarding-grid dt{white-space:nowrap;text-align:right}
.onboarding-grid dd{margin:0}
.onboarding-grid p{margin:8px 0 0;font-size:.85rem;color:var(--onboarding-muted,#bfcbc6)}
.onboarding-sheet kbd,.onboarding-hint kbd{display:inline-block;min-width:1.7em;padding:1px 6px;border:1px solid var(--onboarding-rule,#5f7479);border-bottom-width:2px;
 border-radius:4px;background:#0c1417;color:var(--onboarding-accent,#f0c77e);font:700 .8rem/1.35 ui-monospace,Consolas,monospace;text-align:center}
.onboarding-hint{position:absolute;left:50%;top:clamp(70px,13vh,130px);transform:translateX(-50%);width:min(520px,calc(100% - 24px));padding:10px 14px 11px;
 border:1px solid var(--onboarding-rule,#5f7479);border-left:3px solid var(--onboarding-accent,#f0c77e);background:var(--onboarding-panel,#172328ee);
 color:var(--onboarding-text,#eef3ee);font:15px/1.45 system-ui,sans-serif;pointer-events:none;z-index:2}
.onboarding-hint .onboarding-step{display:block;margin-bottom:3px;font-size:.68rem;font-weight:750;letter-spacing:.12em;text-transform:uppercase;color:var(--onboarding-muted,#bfcbc6)}
.onboarding-hint .onboarding-keys{display:block;margin-top:6px;font-size:.8rem;color:var(--onboarding-muted,#bfcbc6)}
`;

export function ensureStyle(document) {
  if (document.getElementById('onboarding-style')) return;
  const style = document.createElement('style');
  style.id = 'onboarding-style';
  style.textContent = CSS;
  document.head.append(style);
}
