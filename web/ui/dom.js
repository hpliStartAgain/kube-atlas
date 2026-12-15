// SPDX-License-Identifier: MIT
import { icon } from './icons.js';
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function')
      node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'value') node.value = value;
    else if (key === 'checked') node.checked = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity))
    if (child !== null && child !== undefined && child !== false)
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  if (Object.hasOwn(attrs, 'value')) node.value = attrs.value;
  return node;
}
export function button(label, fn, cls = 'button', attrs = {}) {
  if (typeof label === 'string') {
    const suffix = label.match(/ (→|↗|↻|↓)$/),
      prefix = label.startsWith('← ');
    if (suffix || prefix) {
      const names = { '→': 'right', '↗': 'external', '↻': 'refresh', '↓': 'down' };
      return el(
        'button',
        { type: 'button', class: cls, onclick: fn, 'aria-label': label, ...attrs },
        prefix ? icon('left') : null,
        el('span', {}, prefix ? label.slice(2) : label.slice(0, -2)),
        suffix ? icon(names[suffix[1]]) : null
      );
    }
  }
  return el('button', { type: 'button', class: cls, onclick: fn, ...attrs }, label);
}
export const link = (label, href, cls = '', attrs = {}) => el('a', { href, class: cls, ...attrs }, label);
export function download(name, value, type = 'application/json;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([value], { type }));
  const a = link(name, url);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function copy(value) {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {}
  }
  const area = el('textarea', { class: 'copy-buffer', readonly: true, value, 'aria-label': '复制内容' });
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {}
  area.remove();
  return ok;
}
export function showDialog(title, content, actions = []) {
  const previous = document.activeElement;
  let composing = false;
  const returnFocus = () => {
    if (previous?.isConnected) previous.focus({ preventScroll: true });
  };
  const dialog = el('dialog', { class: 'dialog', 'aria-label': title });
  const close = () => {
    if (dialog.open) dialog.close();
  };
  dialog.append(
    el('div', { class: 'dialog-heading' }, el('h2', {}, title), button('关闭', close, 'text-button')),
    ...content.filter((child) => child !== null && child !== undefined && child !== false),
    el(
      'div',
      { class: 'dialog-actions' },
      actions.map((a) => button(a.label, () => a.run(close), a.primary ? 'button primary' : 'button'))
    )
  );
  dialog.addEventListener(
    'close',
    () => {
      dialog.remove();
      returnFocus();
    },
    { once: true }
  );
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing && !composing && event.keyCode !== 229) {
      event.preventDefault();
      close();
    }
  });
  dialog.addEventListener('compositionstart', () => {
    composing = true;
  });
  dialog.addEventListener('compositionend', () => {
    composing = false;
  });
  dialog.addEventListener('cancel', (event) => {
    if (composing) event.preventDefault();
  });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, close };
}
