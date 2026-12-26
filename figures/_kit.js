// 机制图共用件：外框、说明句、按钮、分段选择、滑杆、SVG 文本与动效。
// 只在 frame() 里碰 DOM，模块顶层可在 Node 中导入，便于测试各图的计算部分。
// 接口保持小而稳定：frame / css / esc / txt / reduced。

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const reduced = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// 每个模块注入一次自己的样式，id 用课程 id。
export function css(id, text) {
  if (typeof document === 'undefined' || document.getElementById('fig-css-' + id)) return;
  const s = document.createElement('style');
  s.id = 'fig-css-' + id;
  s.textContent = text;
  document.head.append(s);
}

// SVG 文本。k：h 标题 / t 说明 / m 等宽读数 / s 小号等宽。o：a 对齐，f 填色，w 字重，z 字号，x 额外属性。
export function txt(x, y, s, k = 't', o = {}) {
  const st = [o.f && `fill:${o.f}`, o.w && `font-weight:${o.w}`, o.z && `font-size:${o.z}px`].filter(Boolean).join(';');
  return `<text class="fig-kit-${k}" x="${x}" y="${y}"${o.a ? ` text-anchor="${o.a}"` : ''}${st ? ` style="${st}"` : ''}${o.x ? ' ' + o.x : ''}>${esc(s)}</text>`;
}

const BASE = `
.fig-kit{position:relative;color:var(--ink)}
.fig-kit svg{width:100%;height:auto;display:block;overflow:visible;-webkit-user-select:none;user-select:none}
.fig-kit-say{display:flex;flex-wrap:wrap;justify-content:space-between;gap:14px 32px;align-items:center;min-height:72px;margin-top:10px}
.fig-kit-say p{margin:0;font-size:17px;line-height:1.65;max-width:36em;flex:1 1 22em}
.fig-kit-acts{display:flex;gap:10px 14px;flex-wrap:wrap;justify-content:flex-end;align-items:center;flex:1 1 auto}
.fig-kit-acts button{border:1px solid var(--ink-3);padding:9px 16px;border-radius:3px;min-height:44px;background:var(--sea);color:var(--ink);line-height:1.3}
.fig-kit-acts button:hover:not(:disabled){border-color:var(--route)}
.fig-kit-acts button:disabled{opacity:.4;cursor:default;border-color:var(--rule)}
.fig-kit-seg{display:inline-flex;align-items:center;gap:8px}
.fig-kit-seg>span,.fig-kit-rng>span{font-size:13px;color:var(--ink-2);white-space:nowrap}
.fig-kit-seg>div{display:inline-flex}
.fig-kit-acts .fig-kit-seg button{border-radius:0;margin-left:-1px;padding:8px 12px;min-height:40px}
.fig-kit-acts .fig-kit-seg button:first-child{border-radius:3px 0 0 3px;margin-left:0}
.fig-kit-acts .fig-kit-seg button:last-child{border-radius:0 3px 3px 0}
.fig-kit-acts .fig-kit-seg button[aria-pressed=true]{background:var(--route-wash);border-color:var(--route);color:var(--ink);position:relative}
.fig-kit-rng{display:inline-flex;align-items:center;gap:10px;min-height:44px}
.fig-kit-rng input{width:180px;accent-color:var(--route)}
.fig-kit-rng output{font:14px var(--mono);color:var(--ink);min-width:5.5em}
.fig-kit-h{font:600 16px var(--serif);fill:var(--ink)}
.fig-kit-t{font:13px var(--sans);fill:var(--ink-2)}
.fig-kit-m{font:13px var(--mono);fill:var(--ink)}
.fig-kit-s{font:12px var(--mono);fill:var(--ink-2)}
.fig-kit-m,.fig-kit-s{white-space:pre}
.fig-kit-hit{cursor:pointer;outline:none}
.fig-kit-hit:focus-visible .fk-f{stroke:var(--route);stroke-width:2.5}
.fig-kit-hit:hover .fk-f{stroke:var(--route)}
.fig-kit.is-narrow .fig-kit-say{flex-direction:column;align-items:stretch;gap:12px}
.fig-kit.is-narrow .fig-kit-say p{font-size:16px;flex:none}
.fig-kit.is-narrow .fig-kit-acts{justify-content:flex-start}
.fig-kit.is-narrow .fig-kit-rng input{width:auto;flex:1}
.fig-kit.is-narrow .fig-kit-rng{display:flex;width:100%}
`;

let uid = 0;

// frame(host, id, {label, tap, render}) → f
//   f.W 当前画布宽（= 容器像素宽，上限 1056），f.wide 是否用宽排版（≥ 960，再窄就用竖排，免得字挤在一起）。
//   f.draw(markup, H) 重画 SVG 并恢复焦点；带 data-k 的元素点击或回车时调用 tap(k)。
//   f.hit(k, label, inner, pressed) 生成可聚焦的热点；内部带 class="fk-f" 的图形获得焦点描边。
//   f.btn / f.seg / f.range 放进说明句右侧的操作区，只建一次，之后用返回对象的 set 更新。
//   f.say(text) 更新说明句并转给 ctx.onSay。f.anim / f.seq 在减少动态时直接给结果。
export function frame(host, id, opt = {}) {
  css('_kit', BASE);
  const n = ++uid;
  const root = document.createElement('div');
  root.className = `fig-kit fig-${id}`;
  root.innerHTML = `<svg role="group" aria-label="${esc(opt.label || '')}"></svg><div class="fig-kit-say"><p aria-live="polite"></p><div class="fig-kit-acts"></div></div>`;
  host.append(root);
  const svg = root.firstChild, p = root.querySelector('p'), acts = root.querySelector('.fig-kit-acts');
  let timers = [], alive = true, lastW = 0;
  const defs = `<defs><pattern id="fk-h${n}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="var(--ink-3)" stroke-width="1.2"/></pattern>${['route', 'ink-3', 'bad', 'ok']
    .map((c) => `<marker id="fk-a${n}-${c}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1L10 5L0 9z" fill="var(--${c})"/></marker>`)
    .join('')}</defs>`;
  const f = {
    root, svg, W: 1056, wide: true,
    hatch: `url(#fk-h${n})`,
    arrow: (c = 'route') => `url(#fk-a${n}-${c})`,
    measure() {
      const w = Math.round(root.clientWidth || host.clientWidth || 1056);
      f.W = Math.max(300, Math.min(1056, w));
      f.wide = f.W >= 960;
      root.classList.toggle('is-narrow', !f.wide);
      return f.W;
    },
    draw(markup, H) {
      const a = document.activeElement, k = a && svg.contains(a) ? a.getAttribute('data-k') : null;
      svg.setAttribute('viewBox', `0 0 ${f.W} ${H}`);
      svg.innerHTML = defs + markup;
      if (k) svg.querySelector(`[data-k="${CSS.escape(k)}"]`)?.focus();
    },
    hit: (k, label, inner, pressed) =>
      `<g class="fig-kit-hit" data-k="${esc(k)}" tabindex="0" role="button" aria-label="${esc(label)}"${pressed == null ? '' : ` aria-pressed="${!!pressed}"`}>${inner}</g>`,
    say(t) {
      if (p.textContent !== t) p.textContent = t;
      opt.onSay?.(t);
    },
    btn(text, on) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.onclick = () => on();
      acts.append(b);
      return { el: b, set(o) { if ('disabled' in o) b.disabled = !!o.disabled; if (o.text) b.textContent = o.text; } };
    },
    seg(label, options, value, on) {
      const w = document.createElement('div');
      w.className = 'fig-kit-seg';
      w.setAttribute('role', 'group');
      w.setAttribute('aria-label', label);
      w.innerHTML = `<span>${esc(label)}</span><div></div>`;
      const bs = options.map(([v, t]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = t;
        b.onclick = () => { set(v); on(v); };
        w.lastChild.append(b);
        return [v, b];
      });
      const set = (v) => bs.forEach(([x, b]) => b.setAttribute('aria-pressed', String(x === v)));
      set(value);
      acts.append(w);
      return { el: w, set, disable: (d) => bs.forEach(([, b]) => (b.disabled = !!d)) };
    },
    range(label, o, on) {
      const w = document.createElement('label');
      w.className = 'fig-kit-rng';
      w.innerHTML = `<span>${esc(label)}</span><input type="range" min="${o.min}" max="${o.max}" step="${o.step || 1}" value="${o.value}"><output></output>`;
      const i = w.querySelector('input'), out = w.querySelector('output');
      const show = () => (out.textContent = o.fmt ? o.fmt(+i.value) : i.value);
      i.oninput = () => { show(); on(+i.value); };
      show();
      acts.append(w);
      return { el: w, input: i, set(v) { i.value = v; show(); } };
    },
    anim(el, frames, o = {}) {
      if (!el || reduced() || !el.animate) return;
      el.animate(frames, { duration: 600, easing: 'cubic-bezier(.2,.7,.2,1)', ...o });
    },
    // 依次执行 steps[i]()，间隔 ms；减少动态时同步跑完。返回取消函数。
    seq(steps, ms = 520) {
      f.stop();
      if (reduced()) { steps.forEach((s) => s()); return; }
      steps.forEach((s, i) => timers.push(setTimeout(() => alive && s(), i * ms)));
    },
    stop() { timers.forEach(clearTimeout); timers = []; },
    destroy() {
      alive = false;
      f.stop();
      ro?.disconnect();
      root.remove();
    },
  };
  svg.addEventListener('click', (e) => {
    const g = e.target.closest?.('[data-k]');
    if (g && svg.contains(g)) opt.tap?.(g.getAttribute('data-k'));
  });
  svg.addEventListener('keydown', (e) => {
    const g = e.target.closest?.('[data-k]');
    if (g && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      opt.tap?.(g.getAttribute('data-k'));
    }
  });
  const ro = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
        if (!alive) return;
        const w = f.measure();
        if (w !== lastW) { lastW = w; opt.render?.(); }
      })
    : null;
  ro?.observe(root);
  lastW = f.measure();
  return f;
}
