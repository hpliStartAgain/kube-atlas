// cluster 课机制图的共用部分：框架、控件、SVG 片段与动画。顶层不碰 DOM，计算模块可在 Node 中导入。
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => MAP[c]);
export const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
// 估算文字宽度：中文按字号，其余按 0.6 字号；等宽字体传 mono=true。
export const tw = (s, px = 13, mono) => [...String(s)].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e80 ? px : px * (mono ? 0.6 : 0.56)), 0);
// 按宽度折行（估算），返回行数组。
export function wrap(s, w, px = 13, mono) {
  const out = [];
  let cur = '';
  for (const ch of String(s)) {
    if (tw(cur + ch, px, mono) > w && cur) { out.push(cur); cur = ch.trim() ? ch : ''; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const at = (a) => (a ? ' ' + a : '');
export const T = (x, y, s, cls = '', a = '') => `<text x="${x}" y="${y}"${cls ? ` class="${cls}"` : ''}${at(a)}>${esc(s)}</text>`;
export const R = (x, y, w, h, fill = 'none', stroke = 'none', a = '') =>
  `<rect x="${x}" y="${y}" width="${Math.max(0, w)}" height="${Math.max(0, h)}" fill="${fill}" stroke="${stroke}"${at(a)}/>`;
export const L = (x1, y1, x2, y2, stroke = 'var(--rule)', a = '') => `<path d="M${x1} ${y1}L${x2} ${y2}" stroke="${stroke}"${at(a)}/>`;
export const P = (d, stroke = 'none', fill = 'none', a = '') => `<path d="${d}" stroke="${stroke}" fill="${fill}"${at(a)}/>`;
export const C = (x, y, r, fill, stroke = 'none', a = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" stroke="${stroke}"${at(a)}/>`;
// 可点的 SVG 元素：键盘 Tab 可达，Enter/空格触发。
export const act = (key, label, inner, pressed) =>
  `<g data-k="${esc(key)}" tabindex="0" role="button" aria-label="${esc(label)}"${pressed == null ? '' : ` aria-pressed="${!!pressed}"`}>${inner}</g>`;
export const HATCH = 'url(#kc-h)';
const DEFS = `<defs><pattern id="kc-h" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V7" stroke="var(--ink-3)" stroke-width="1.3" opacity=".55"/></pattern></defs>`;

const BASE = `.fig-kc{color:var(--ink)}
.fig-kc-svg{width:100%;height:auto;display:block;overflow:visible;font-family:var(--sans)}
.fig-kc-svg text{fill:var(--ink);font-size:13px}
.fig-kc-svg .t2{fill:var(--ink-2)}.fig-kc-svg .t3{fill:var(--ink-3)}.fig-kc-svg .m{font-family:var(--mono)}
.fig-kc-svg .h{font-family:var(--serif);font-weight:600;font-size:16px}.fig-kc-svg .b{font-weight:600}
.fig-kc-svg .r{fill:var(--route)}.fig-kc-svg .ok{fill:var(--ok)}.fig-kc-svg .bad{fill:var(--bad)}.fig-kc-svg .warn{fill:var(--warn)}
.fig-kc-svg .e{text-anchor:end}.fig-kc-svg .c{text-anchor:middle}
.fig-kc-svg [data-k]{cursor:pointer}.fig-kc-svg [data-k]:focus{outline:none}
.fig-kc-svg [data-k]:hover .hit{stroke:var(--route)}
.fig-kc-svg [data-k]:focus-visible .hit{stroke:var(--route);stroke-width:2.5}
.fig-kc-ctl{display:flex;flex-wrap:wrap;gap:12px 28px;align-items:center;margin-top:16px;font-size:14px;color:var(--ink-2)}
.fig-kc-ctl:empty{display:none}
.fig-kc-say{display:flex;justify-content:space-between;gap:32px;align-items:center;min-height:72px;margin-top:8px}
.fig-kc-say p{margin:0;font-size:17px;line-height:1.7;max-width:40em;color:var(--ink)}
.fig-kc-acts{display:flex;gap:10px;flex-wrap:wrap;flex-shrink:0}.fig-kc-acts:empty{display:none}
.fig-kc button{font:inherit;font-size:15px;color:var(--ink);background:var(--sea);border:1px solid var(--ink-3);padding:9px 16px;border-radius:3px;min-height:44px;cursor:pointer;line-height:1.3}
.fig-kc button:hover{border-color:var(--route)}
.fig-kc button:disabled{opacity:.4;cursor:default;border-color:var(--rule)}
.fig-kc button[aria-pressed=true]{border-color:var(--route);background:var(--route-wash);position:relative}
.fig-kc-seg{display:flex;align-items:center;flex-wrap:wrap;row-gap:6px}
.fig-kc-seg>span{margin-right:8px}
.fig-kc-seg button{min-height:40px;padding:6px 12px;font-size:14px;border-radius:0;margin-left:-1px}
.fig-kc-seg span+button{border-radius:3px 0 0 3px;margin-left:0}.fig-kc-seg button:last-child{border-radius:0 3px 3px 0}
.fig-kc-rg{display:flex;align-items:center;gap:10px}.fig-kc-rg span,.fig-kc-seg span{white-space:nowrap}
.fig-kc-rg input{accent-color:var(--route);width:190px;min-height:32px}
.fig-kc-rg output{font:500 14px var(--mono);color:var(--ink);min-width:5.5em}
.fig-kc-n .fig-kc-say{flex-direction:column;align-items:flex-start;gap:12px}
.fig-kc-n .fig-kc-say p{font-size:16px}
.fig-kc-n .fig-kc-ctl{gap:10px 18px}.fig-kc-n .fig-kc-rg{width:100%}.fig-kc-n .fig-kc-rg input{width:auto;flex:1;min-width:0}
.fig-kc-n .fig-kc-svg text{font-size:12px}.fig-kc-n .fig-kc-svg .h{font-size:15px}`;

export function style(id, css) {
  if (typeof document === 'undefined' || document.querySelector(`style[data-fig="${id}"]`)) return;
  const s = document.createElement('style');
  s.dataset.fig = id;
  s.textContent = css;
  document.head.append(s);
}

// 建立图框：svg、控件行、说明与按钮。render 在宽度变化时重画。
export function frame(host, id, css, render, ctx = {}) {
  style('kc', BASE);
  if (css) style(id, css);
  const root = document.createElement('div');
  root.className = `fig-kc fig-${id}`;
  root.innerHTML = `<svg class="fig-kc-svg" role="group"></svg><div class="fig-kc-ctl"></div><div class="fig-kc-say"><p aria-live="polite"></p><div class="fig-kc-acts"></div></div>`;
  host.append(root);
  const svg = root.firstChild, ctl = root.children[1], p = root.querySelector('p'), acts = root.querySelector('.fig-kc-acts');
  const hand = {}, timers = new Set();
  let lastW = 0, dead = false;
  const W = () => (lastW = Math.round(root.clientWidth || host.clientWidth || 1056));
  const fire = (e) => {
    const g = e.target.closest && e.target.closest('[data-k]');
    if (!g || !svg.contains(g)) return;
    const [k, ...a] = g.dataset.k.split(':');
    if (hand[k]) hand[k](a.join(':'), g);
  };
  svg.addEventListener('click', fire);
  svg.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fire(e);
    }
  });
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const w = Math.round(root.clientWidth);
    if (w && w !== lastW && !dead) render();
  }) : null;
  ro && ro.observe(root);
  const k = {
    root, svg, ctl, acts, W,
    narrow: () => lastW < 600,
    on: (key, fn) => (hand[key] = fn),
    paint(w, h, body, label) {
      const f = document.activeElement, fk = f && svg.contains(f) && f.dataset && f.dataset.k;
      root.classList.toggle('fig-kc-n', w < 600);
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      if (label) svg.setAttribute('aria-label', label);
      svg.innerHTML = DEFS + body;
      if (fk) {
        const g = [...svg.querySelectorAll('[data-k]')].find((x) => x.dataset.k === fk);
        (g || svg.querySelector('[data-k]'))?.focus({ preventScroll: true });
      }
    },
    say(t, user = true) {
      p.textContent = t;
      if (user && ctx.onSay) ctx.onSay(t);
    },
    btn(label, fn, parent = acts) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      // 按完变成不可用时，焦点交给下一个可用按钮，键盘用户不掉回页首。
      const keep = () => {
        if (!b.disabled || dead || root.contains(document.activeElement) && document.activeElement !== b) return;
        const all = [...root.querySelectorAll('button:not(:disabled)')];
        (all.find((x) => b.compareDocumentPosition(x) & 4) || all[0])?.focus({ preventScroll: true });
      };
      b.onclick = (e) => { fn(e); keep(); setTimeout(keep, 0); };
      parent.append(b);
      return b;
    },
    // 一组互斥选项；返回 set(v) 用于同步显示。
    seg(label, opts, value, fn) {
      const g = document.createElement('div');
      g.className = 'fig-kc-seg';
      g.setAttribute('role', 'group');
      g.setAttribute('aria-label', label);
      g.innerHTML = `<span>${esc(label)}</span>`;
      const bs = opts.map(([v, t]) => {
        const b = k.btn(t, () => fn(v), g);
        b.dataset.v = v;
        return b;
      });
      const set = (v) => bs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === String(v))));
      set(value);
      ctl.append(g);
      return { set, el: g };
    },
    range(label, o, fn) {
      const w = document.createElement('label');
      w.className = 'fig-kc-rg';
      w.innerHTML = `<span>${esc(label)}</span><input type="range" min="${o.min}" max="${o.max}" step="${o.step || 1}" value="${o.value}"><output></output>`;
      const i = w.querySelector('input'), out = w.querySelector('output');
      i.oninput = () => fn(+i.value);
      ctl.append(w);
      return { input: i, out: (t) => (out.textContent = t), set: (v) => (i.value = v) };
    },
    // 依次执行若干步；减少动态时立即跑完。
    seq(steps, ms, done) {
      k.stop();
      if (reduced()) {
        steps.forEach((f) => f());
        done && done();
        return;
      }
      steps.forEach((f, i) => {
        const t = setTimeout(() => {
          timers.delete(t);
          if (!dead) f();
          if (i === steps.length - 1 && done && !dead) done();
        }, i * ms);
        timers.add(t);
      });
      if (!steps.length && done) done();
    },
    busy: () => timers.size > 0,
    stop() {
      timers.forEach(clearTimeout);
      timers.clear();
    },
    destroy() {
      dead = true;
      k.stop();
      ro && ro.disconnect();
      root.remove();
    },
  };
  return k;
}

// 箭头尖：在 (x,y) 指向 dir 方向（r/l/u/d）。
export const tip = (x, y, dir = 'r', c = 'var(--route)', s = 6) => {
  const d = { r: [-s, -s / 1.6, -s, s / 1.6], l: [s, -s / 1.6, s, s / 1.6], d: [-s / 1.6, -s, s / 1.6, -s], u: [-s / 1.6, s, s / 1.6, s] }[dir];
  return `<path d="M${x} ${y}L${x + d[0]} ${y + d[1]}L${x + d[2]} ${y + d[3]}Z" fill="${c}"/>`;
};
