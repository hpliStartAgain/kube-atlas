// SPDX-License-Identifier: MIT
import { icon } from './icons.js';

// This preference belongs to the site's base path, independently of learning data.
const key = `kube-atlas:appearance:v1:${new URL('.', location.href).pathname}`;
const root = document.documentElement;
const toggle = document.getElementById('theme-toggle');
const meta = document.querySelector('meta[name="theme-color"]');
function paint(theme) {
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  if (meta) meta.content = theme === 'light' ? '#f7f6f0' : '#0d1015';
  if (toggle) {
    const label = theme === 'dark' ? '切换到亮色' : '切换到暗色';
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    toggle.setAttribute('aria-pressed', String(theme === 'light'));
    toggle.replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon'));
  }
}
paint(root.dataset.theme === 'light' ? 'light' : 'dark');
toggle?.addEventListener('click', () => {
  const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  paint(theme);
  try {
    localStorage.setItem(key, theme);
  } catch {
    /* The current page keeps its preference in memory. */
  }
});
for (const [id, name] of [
  ['search-open', 'search'],
  ['source-link', 'github'],
]) {
  const control = document.getElementById(id);
  if (!control) continue;
  const target = control.querySelector('.search-icon, .source-icon');
  target?.replaceChildren(icon(name));
}

const menu = document.getElementById('mobile-nav-toggle');
const header = document.querySelector('.site-header');
const nav = document.getElementById('primary-navigation');
function closeMenu() {
  header?.removeAttribute('data-navigation-open');
  menu?.setAttribute('aria-expanded', 'false');
  menu?.setAttribute('aria-label', '展开导航');
}
document.getElementById('search-open')?.addEventListener('click', closeMenu);
menu?.addEventListener('click', () => {
  const open = menu.getAttribute('aria-expanded') !== 'true';
  header?.toggleAttribute('data-navigation-open', open);
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? '收起导航' : '展开导航');
});
nav?.addEventListener('click', (event) => {
  if (event.target.closest('a')) closeMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menu?.getAttribute('aria-expanded') === 'true') {
    closeMenu();
    menu.focus({ preventScroll: true });
  }
});
document.addEventListener('pointerdown', (event) => {
  if (header && !header.contains(event.target)) closeMenu();
});
