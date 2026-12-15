// SPDX-License-Identifier: MIT
const PATHS = {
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
