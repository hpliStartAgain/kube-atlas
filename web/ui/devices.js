// SPDX-License-Identifier: MIT
// Original isometric geometry: a shared base, rounded plates and fixed materials.
// The host owns labels, focus and evidence; devices have no behavioral state.
const NS = 'http://www.w3.org/2000/svg';
let serial = 0;
const geometry = (() => {
  const rep = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('');
  let defs = '';
  function gradient(id, stops, xy = 'x1="0" y1="0" x2="1" y2="1"') {
    defs +=
      '<linearGradient id="' +
      id +
      '" ' +
      xy +
      '>' +
      stops
        .split(' ')
        .map((c, i, a) => '<stop offset="' + i / (a.length - 1) + '" stop-color="#' + c + '"/>')
        .join('') +
      '</linearGradient>';
  }
  const themes = {
    base: ['7585a0 414e65 273144', '3c4962 243045', '283245 161e31', '9baabd'],
    steel: ['f5f8ff dbe6f5 95a6c2', 'bac8e8 7286a7', '8b9ebf 536583', 'ffffff'],
    ivory: ['ffffff e4eafa b1c2e9', 'e2ebfc a8bad7', '9cafd1 798fb3', 'ffffff'],
    blue: ['d3eeff 8bb1ff 5379ff', '9ebaff 4468f5', '4d6ff9 203bb3', 'd9eaff'],
    amethyst: ['e5dcff b9a4ff 8672f9', 'b9a7fd 8468e9', '6957d2 423690', 'efe7ff'],
    ink: ['354663 1d273b 11182b', '1d2a41 0c1323', '111b31 080d1a', '4f657f'],
    water: ['cffcf4 6ae5d9 30b5b0', '56d4c1 1a9f9b', '1baba5 136973', 'ddfffe'],
  };
  for (const [n, v] of Object.entries(themes)) v.slice(0, 3).forEach((cols, i) => gradient(n + i, cols));
  gradient('beam', 'e4f4ff 7896ff 2e54ff', 'x1="0" y1="0" x2="0" y2="1"');
  function plate(r, y, h, theme = 'base', inner = '', o = 1) {
    const base = themes[theme],
      s = r * 0.51,
      rr = Math.min(10, r / 6),
      t = (n) => Math.round(n * 100) / 100,
      w = t(r - rr),
      a = t(0.51 * rr),
      u = t(s - a),
      b = t(s),
      f = (n) => 'url(#' + theme + n + ')';
    const face =
      'M-' +
      w +
      ' -' +
      a +
      ' L-' +
      rr +
      ' -' +
      u +
      ' Q0 -' +
      t(b + a) +
      ' ' +
      rr +
      ' -' +
      u +
      ' L' +
      w +
      ' -' +
      a +
      ' Q' +
      t(r + rr) +
      ' 0 ' +
      w +
      ' ' +
      a +
      ' L' +
      rr +
      ' ' +
      u +
      ' Q0 ' +
      t(b + a) +
      ' -' +
      rr +
      ' ' +
      u +
      ' L-' +
      w +
      ' ' +
      a +
      ' Q-' +
      t(r + rr) +
      ' 0 -' +
      w +
      ' -' +
      a +
      ' Z';
    return (
      '<g transform="translate(0 ' +
      y +
      ')" opacity="' +
      o +
      '"><path fill="' +
      f(2) +
      '" d="M-' +
      r +
      ' 0H' +
      r +
      'v' +
      h +
      'q0 ' +
      t(a * 0.6) +
      ' -' +
      rr +
      ' ' +
      a +
      'L' +
      rr +
      ' ' +
      t(u + h) +
      'Q0 ' +
      t(b + a + h) +
      ' -' +
      rr +
      ' ' +
      t(u + h) +
      ' L-' +
      w +
      ' ' +
      t(a + h) +
      'q-' +
      rr +
      ' -' +
      t(a * 0.53) +
      ' -' +
      rr +
      ' -' +
      a +
      'Z"/><path fill="' +
      f(1) +
      '" d="M-' +
      r +
      ' 0H0V' +
      t(b + h) +
      'Q-' +
      t(rr * 0.5) +
      ' ' +
      t(b + h) +
      ' -' +
      rr +
      ' ' +
      t(u + h) +
      ' L-' +
      w +
      ' ' +
      t(a + h) +
      'q-' +
      rr +
      ' -' +
      t(a * 0.53) +
      ' -' +
      rr +
      ' -' +
      a +
      'Z"/><path d="M0 ' +
      b +
      'v' +
      h +
      '" stroke="#fff" opacity=".2"/><path d="' +
      face +
      '" fill="' +
      f(0) +
      '" stroke="#' +
      base[3] +
      '" stroke-width="1.1" stroke-linejoin="round"/>' +
      inner +
      '</g>'
    );
  }
  const dots = (x, y, n, color = '#b3f5cf') =>
    '<g transform="matrix(1 .51 0 1 ' +
    x +
    ' ' +
    y +
    ')">' +
    rep(
      n,
      (i) =>
        '<rect x="' +
        i * 6 +
        '" width="3.5" height="3.5" rx="1" fill="' +
        (i % 4 === 3 ? '#697797' : color) +
        '"/>'
    ) +
    '</g>';
  const vents = (x, y, n, h, stroke = '#243253', gap = 4) =>
    '<g transform="matrix(1 -.51 0 1 ' +
    x +
    ' ' +
    y +
    ')" stroke-width="2.4" stroke="' +
    stroke +
    '" stroke-linecap="round">' +
    rep(n, (i) => '<path d="M' + i * gap + ' 0 v' + h + '"/>') +
    '</g>';
  const plane = (r, dy = 0) => 'matrix(' + r + ' ' + r * 0.51 + ' -' + r + ' ' + r * 0.51 + ' 0 ' + dy + ')';
  const foot = (r, t = 'base', light = 'blue') =>
    '<ellipse cx="0" cy="10" rx="' +
    r * 1.1 +
    '" ry="' +
    0.51 * r +
    '" filter="url(#blur)" opacity=".5" fill="#040913"/>' +
    plate(
      r,
      0,
      10,
      'ink',
      dots(-r * 0.77, r * 0.15, 3, '#7aafff') + vents(r * 0.25, r * 0.44, 5, 2, '#394961')
    ) +
    plate(r, -5, 4, t) +
    plate(r * 0.92, -10, 5, 'ink') +
    plate(r * 0.86, -13, 3, light);
  const wheel =
    '<g fill="none" stroke="currentColor" stroke-width="4.4"><circle r="23"/><circle r="5.3" fill="currentColor"/>' +
    rep(
      7,
      (i) =>
        '<g transform="rotate(' +
        i * (360 / 7) +
        ')"><path d="M0 -5 V-31" stroke-linecap="round"/><circle cy="-32" r="2.6" fill="currentColor" stroke="none"/></g>'
    ) +
    '</g>';
  const pods =
    foot(76) +
    plate(60, -28, 14, 'steel', dots(-48, 11, 2, '#19294a') + vents(15, 27, 9, 6, '#4f617e')) +
    plate(57, -33, 5, 'ink') +
    plate(
      56,
      -66,
      32,
      'ivory',
      vents(12, 30, 8, 20, '#52688d', 5) +
        '<g transform="matrix(1 .51 0 1 -42 17)"><rect width="31" height="15" rx="3" fill="#ecf3ff"/><rect width="8" height="8" x="4" y="3.5" rx="2" class="led" fill="#6785dd"/><path d="M16 6h11 m-11 4h9" stroke="#8193ad" stroke-width="2"/></g>'
    ) +
    '<g transform="' +
    plane(1, -66) +
    '" fill="none" stroke="#677daa" stroke-width="2.7"><path d="M-12 -8L0 -15L12 -8V7L0 15L-12 7Z M-12 -8L0 0L12 -8 M0 0V15"/><path opacity=".4" d="M-20 -16v-4h4 M16 -20h4v4M20 16v4h-4M-16 20h-4v-4"/></g>';
  const client =
    foot(80, 'base', 'water') +
    plate(68, -25, 11, 'steel', dots(-55, 11, 3, '#43516c')) +
    '<g transform="matrix(1 .51 0 1 -45 -102)"><path fill="#647aa3" stroke="#c0cce6" stroke-width="1" d="M0 4 L15 -8 H95Q100 -8 100 -2V43L87 53H0Z"/><rect x="-3" y="-3" width="93" height="59" rx="6" fill="#c2cfe8" stroke="#f4f8ff" stroke-width="1.3"/><rect width="87" height="53" rx="4" fill="#16243d"/><path d="M12 15L23 24L12 33 M29 33h13" stroke="#99ffdf" fill="none" stroke-linejoin="round" stroke-width="4"/><circle class="led" cx="79" cy="7" r="2.2" fill="#78e2d5"/></g><g transform="matrix(.94 .48 -.94 .48 -41 -46)">' +
    rep(4, (i) =>
      rep(12, (j) => '<rect x="' + j * 5 + '" y="' + i * 5 + '" width="4" height="4" fill="#556989" rx=".7"/>')
    ) +
    '</g>';
  const slice =
    foot(62, 'base', 'amethyst') +
    rep(3, (i) => plate(51, -20 - i * 10, 5, i === 2 ? 'amethyst' : 'steel')) +
    '<g transform="' +
    plane(1, -40) +
    '" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round">' +
    rep(3, (i) => '<path d="M-13 ' + (-10 + i * 10) + 'h1 m7 0h19"/>') +
    '</g>';
  const svc =
    foot(109) +
    plate(92, -33, 20, 'steel', vents(28, 39, 10, 9, '#324669', 5) + dots(-72, 17, 4, '#315cab')) +
    plate(89, -39, 6, 'ink') +
    plate(85, -59, 20, 'blue', dots(-63, 16, 5, '#d0fbff') + vents(37, 29, 7, 10, '#2b47bc', 5)) +
    '<path d="M-71 -60v-46l71 -32l71 32v46L0 -24Z" fill="url(#beam)" opacity=".22"/>' +
    rep(
      13,
      (i) =>
        '<path d="M' +
        (-58 + i * 9.6) +
        ' ' +
        (-24 - Math.abs(-58 + i * 9.6) * 0.51) +
        ' v-' +
        (35 + (i % 4) * 6) +
        '" stroke="#79baff" opacity=".25"/>'
    ) +
    '<g class="rotor">' +
    plate(86, -90, 10, 'blue') +
    plate(88, -104, 14, 'blue', dots(-71, 13, 3, '#dfefff')) +
    '<g transform="translate(0 -104) scale(1.28 .70)" color="#ffffff">' +
    wheel +
    '</g></g>';
  const chip =
    foot(105) +
    plate(94, -22, 12, 'steel', dots(-73, 15, 4, '#496286') + vents(28, 38, 10, 6, '#536381')) +
    plate(84, -29, 6, 'ink') +
    '<g transform="' +
    plane(1, -30) +
    '" fill="#edcb83">' +
    rep(
      4,
      (i) =>
        '<g transform="rotate(' +
        i * 90 +
        ')">' +
        rep(12, (k) => '<rect x="' + (-32 + k * 5.6) + '" y="32" width="2.8" height="8" rx=".6"/>') +
        '</g>'
    ) +
    '</g>' +
    plate(60, -47, 16, 'blue', dots(-44, 13, 4, '#fff')) +
    plate(57, -56, 9, 'base') +
    plate(52, -62, 6, 'ink') +
    '<g transform="' +
    plane(1, -63) +
    '" fill="#adcaff">' +
    rep(4, (i) =>
      rep(
        4,
        (j) =>
          '<rect x="' +
          (-18 + i * 9.5) +
          '" y="' +
          (-18 + j * 9.5) +
          '" width="7" height="7" rx="1.6" fill="' +
          ['#90a8ff', '#8ce3ee', '#6790e8', '#799bea'][(i + j * 2) % 4] +
          '"/>'
      )
    ) +
    '</g>';
  const dial =
    foot(75, 'base', 'water') +
    plate(63, -31, 17, 'steel', vents(22, 26, 6, 9, '#586698')) +
    plate(56, -39, 8, 'ink') +
    '<g transform="translate(0 -41) scale(1 .68)"><circle r="30" fill="#192f41" stroke="#65dbc9" stroke-width="2"/>' +
    rep(
      12,
      (i) => '<path d="M0 -32v6" transform="rotate(' + i * 30 + ')" stroke="#93d7cf" stroke-width="2.1"/>'
    ) +
    '<path d="M-14 -13L0 0L15 -8" fill="none" stroke="white" stroke-width="3.5" stroke-linecap="round"/><circle fill="#aafbe2" r="4.5"/></g>';
  const threads =
    foot(80, 'base', 'amethyst') +
    plate(67, -28, 16, 'steel', vents(22, 25, 6, 9, '#586698')) +
    rep(
      3,
      (i) =>
        '<g transform="translate(' +
        (-25 + i * 25) +
        ' ' +
        (-38 + i * 14) +
        ')">' +
        plate(20, -15, 16, 'amethyst', dots(-16, 8, 2, '#d2dbfa')) +
        plate(20, -19, 4, 'ink') +
        plate(20, -33, 14, 'amethyst') +
        '</g>'
    );
  const block1 =
    foot(61, 'base', 'blue') +
    plate(48, -39, 26, 'blue', vents(11, 25, 7, 14, '#3650b6')) +
    '<g transform="' +
    plane(1, -39) +
    '" fill="#fff">' +
    rep(
      4,
      (i) =>
        '<rect x="' +
        (-14 + (i % 2) * 16) +
        '" y="' +
        (-14 + Math.floor(i / 2) * 16) +
        '" width="12" height="12" rx="3"/>'
    ) +
    '</g>';
  const directory =
    foot(61, 'base', 'amethyst') +
    plate(47, -37, 22, 'amethyst', vents(12, 24, 6, 10, '#5c52b9')) +
    '<g transform="' +
    plane(1, -37) +
    '" fill="#fff"><path d="M-14 -11h12l3 4h14v19h-29z"/></g>';
  const engine =
    foot(86, 'base', 'water') +
    plate(71, -27, 14, 'steel', dots(-58, 12, 3, '#485686')) +
    plate(68, -32, 6, 'ink') +
    plate(63, -65, 31, 'water', vents(17, 29, 9, 20, '#15656c')) +
    plate(61, -72, 7, 'water') +
    '<g transform="' +
    plane(1, -72) +
    '" fill="white" stroke="white" stroke-width="4" stroke-linejoin="round"><path d="M-10 -17L19 0L-10 17Z"/></g>';
  const disk =
    foot(77, 'base', 'blue') +
    rep(
      3,
      (i) =>
        '<g transform="translate(0 ' +
        (-21 - i * 20) +
        ')"><path d="M-44 -1h88v14Q44 35 0 35T-44 13Z" fill="url(#steel1)"/><ellipse rx="44" ry="22" fill="url(#ivory0)" stroke="#eef3ff"/><ellipse rx="34" ry="16" fill="url(#base0)"/><ellipse rx="12" ry="6" fill="#f4faff"/><path d="M-33 18l6 2" stroke="#4c6bf7" stroke-width="3" stroke-linecap="round"/></g>'
    );
  const network =
    foot(79, 'base', 'water') +
    plate(
      68,
      -37,
      24,
      'steel',
      '<g transform="matrix(1 .51 0 1 -55 11)">' +
        rep(
          4,
          (i) =>
            '<rect x="' +
            i * 12 +
            '" width="10" height="11" rx="2" fill="#192838"/><path d="M' +
            (i * 12 + 2) +
            ' 8h6" stroke="#89f4d2" stroke-width="2"/>'
        ) +
        '</g>' +
        vents(16, 31, 9, 12, '#526990', 4)
    ) +
    '<g transform="' +
    plane(1, -38) +
    '" stroke="#4b6082" stroke-linecap="round" fill="none" stroke-width="3.4"><path d="M-17 -8H17l-8 -7 M17 8H-17l8 7"/></g>';
  const registry =
    foot(82, 'base', 'amethyst') +
    rep(3, (i) =>
      plate(
        59,
        -27 - i * 18,
        16,
        i === 2 ? 'amethyst' : 'steel',
        vents(16, 25, 8, 6, '#44577e', 4) + dots(-43, 12, 3, '#e5eeff')
      )
    ) +
    '<g transform="' +
    plane(1, -63) +
    '" fill="none" stroke="#fff" stroke-width="3"><path d="M0 -14L15 -6V8L0 15L-15 8V-6Z M0 15V0L15 -6 M0 0L-15 -6"/></g>';
  const memory =
    foot(80, 'base', 'water') +
    plate(67, -24, 10, 'steel') +
    rep(
      3,
      (i) =>
        '<g transform="matrix(1 .51 0 1 ' +
        (-53 + i * 15) +
        ' ' +
        (-65 - i * 7) +
        ')"><path d="M0 0h80v33H0Z" stroke="#8bf6df" fill="url(#water2)" stroke-width="1.5"/><path d="M6 29h67" stroke="#f6db9b" stroke-width="3" stroke-dasharray="2.5 1.2"/>' +
        rep(
          5,
          (k) =>
            '<rect x="' +
            (6 + k * 14) +
            '" y="6" width="11" height="16" rx="1.5" fill="#182a3b"/><path d="M' +
            (8 + k * 14) +
            ' 18h5" stroke="#556f83" stroke-width="1.5"/>'
        ) +
        '</g>'
    );
  const control =
    foot(80, 'base', 'blue') +
    plate(64, -34, 20, 'base', dots(-46, 14, 5, '#9affee')) +
    plate(59, -48, 10, 'blue') +
    '<g transform="' +
    plane(0.96, -49) +
    '" fill="none" stroke="white" stroke-width="3.4"><path d="M-16 -16V16M0 -16V16M16 -16V16"/><g fill="#fff"><circle cx="-16" cy="-8" r="4"/><circle cx="0" cy="9" r="4"/><circle cx="16" cy="-2" r="4"/></g></g>';
  const art = {
    terminal: client,
    layers: slice,
    chip,
    pod: pods,
    service: svc,
    threads,
    disk,
    network,
    clock: dial,
    folder: directory,
    bundle: block1,
    engine,
    registry,
    control,
    memory,
  };

  return {
    art,
    defs:
      defs +
      '<filter id="blur" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="9"/></filter>',
  };
})();
export const deviceKinds = Object.freeze(Object.keys(geometry.art));

export function device(kind, key = kind) {
  if (!Object.hasOwn(geometry.art, kind)) throw new RangeError('Unknown device kind');
  const prefix = `atlas-device-${String(key)
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 60)}-${++serial}-`;
  const body = geometry.art[kind];
  const refs = new Set([...body.matchAll(/url\(#([^)]+)\)/g)].map((match) => match[1]));
  const definitions = [
    ...geometry.defs.matchAll(/<(linearGradient|filter)\b[^>]*id="([^"]+)"[^>]*>[\s\S]*?<\/\1>/g),
  ]
    .filter((match) => refs.has(match[2]))
    .map((match) => match[0])
    .join('');
  const markup = `<defs>${definitions}</defs>${body}`
    .replace(/id="([^"]+)"/g, (_, id) => `id="${prefix}${id}"`)
    .replace(/url\(#([^)]+)\)/g, (_, id) => `url(#${prefix}${id})`);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '-125 -165 250 250');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('atlas-device');
  svg.dataset.kind = kind;
  // This markup is entirely static geometry with a sanitized local identifier.
  svg.innerHTML = markup;
  return svg;
}
