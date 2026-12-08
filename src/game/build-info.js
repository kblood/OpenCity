// R5: which build is this. The numbers come from tools/build-info.mjs through Vite's `define` at build time.
/* global __OPENCITY_BUILD__ */
export const build = typeof __OPENCITY_BUILD__ === 'undefined'
  ? { milestone: 'dev', branch: '', sha: 'unknown', date: '', title: '', whatsNew: [] }
  : __OPENCITY_BUILD__;

/** "0.2 · 3f3d43c · 2026-12-05" (a dev build reads "dev · 3f3d43c"). */
export function buildLabel(info = build) {
  return [info.milestone, info.sha, info.date].filter(Boolean).join(' · ');
}

/** The small label element: "0.2 · 3f3d43c · 2026-12-05". */
export function buildLabelElement(doc = document, info = build) {
  const label = doc.createElement('small');
  label.className = 'build-label';
  label.textContent = buildLabel(info);
  label.title = info.branch ? `${info.branch} · ${buildLabel(info)}` : buildLabel(info);
  return label;
}

/** A small line under the OpenCity masthead. */
export function mountBuildLabel(doc = document, info = build) {
  const host = doc.querySelector('.masthead');
  if (!host) return null;
  const label = buildLabelElement(doc, info);
  label.id = 'build-label';
  host.append(label);
  return label;
}

/** The footer of the pause menu: the label and, when docs/milestones/<ver>.md has a list, "What's new". */
export function buildInfoSection(doc = document, info = build) {
  const footer = doc.createElement('footer');
  footer.className = 'build-info';
  const line = doc.createElement('p');
  line.textContent = `OpenCity ${buildLabel(info)}`;
  footer.append(line);
  if (info.whatsNew.length) {
    const details = doc.createElement('details');
    const summary = doc.createElement('summary');
    summary.textContent = info.title ? `What's new · ${info.title}` : "What's new";
    const list = doc.createElement('ul');
    for (const item of info.whatsNew) {
      const entry = doc.createElement('li');
      entry.dataset.done = String(item.done !== false);
      entry.textContent = (item.done === false ? '○ ' : '') + (item.id ? `${item.id} · ` : '') + item.text;
      list.append(entry);
    }
    details.append(summary, list);
    footer.append(details);
  }
  return footer;
}
