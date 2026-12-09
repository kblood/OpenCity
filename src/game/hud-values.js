export function setHudText(element, value) {
  const text = String(value);
  const node = element.firstChild;
  if (node?.nodeType === Node.TEXT_NODE && !node.nextSibling) {
    if (node.data !== text) node.data = text;
  } else if (element.textContent !== text) element.textContent = text;
}

export function setHudHidden(element, hidden) {
  if (element.hidden !== hidden) element.hidden = hidden;
}
