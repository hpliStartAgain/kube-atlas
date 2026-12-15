// SPDX-License-Identifier: MIT
const PATHS = {
  search: ['M10.5 3a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15M16 16l5 5'],
  sun: [
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 1v2m0 18v2M1 12h2m18 0h2M4.2 4.2l1.4 1.4m12.8 12.8 1.4 1.4M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  ],
  moon: ['M20.8 13A8.8 8.8 0 0 1 11 3.2a9 9 0 1 0 9.8 9.8Z'],
  github: [
    'M9 19c-4.5 1.4-4.5-2.4-6.3-2.7M15 22v-3.5c0-1 .1-1.6-.5-2.2 3.4-.4 7-1.7 7-7.5a5.7 5.7 0 0 0-1.5-4c.2-.5.7-2.2-.2-4-1.3-.4-4.3 1.5-4.3 1.5a15 15 0 0 0-7 0S5.5.4 4.2.8c-.9 1.8-.4 3.5-.2 4a5.7 5.7 0 0 0-1.5 4c0 5.8 3.6 7.1 7 7.5-.6.6-.5 1.2-.5 2.2V22',
  ],
  play: ['m7 4 14 8-14 8Z'],
  close: ['m6 6 12 12M18 6 6 18'],
  check: ['m5 12 4 4L19 6'],
  layers: ['m12 2 10 5-10 5L2 7Zm-10 10 10 5 10-5M2 17l10 5 10-5'],
  diagram: ['M4 5h6v6H4zM14 13h6v6h-6zM7 11v6h7M10 8h7v5'],
  terminal: ['m5 7 4 5-4 5M12 17h7'],
  right: ['M4 12h16m-6-6 6 6-6 6'],
  left: ['M20 12H4m6-6-6 6 6 6'],
  external: ['M8 5H5v14h14v-3M12 5h7v7m0-7L9 15'],
  refresh: ['M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1'],
  down: ['M12 4v14m-6-6 6 6 6-6'],
};
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24',
    width: 18,
    height: 18,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.7,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    focusable: 'false',
    class: 'ui-icon',
  }))
    svg.setAttribute(key, value);
  for (const d of PATHS[name] ?? PATHS.right) {
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
