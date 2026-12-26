// SPDX-License-Identifier: MIT
// 由 tests/ui_figures.py 注入课程页：在页面里真正的图上点控件，每一步之后量图。
(() => {
  const TOL = 2;            // 画布边界容差，像素
  const animate = Element.prototype.animate, later = window.setTimeout, cancel = window.clearTimeout;
  let moves = [], timers = [], watching = false, broke = [];
  // 只接管图在点击过程中发出的动画和定时器，让每一步都能立刻量到，不必真等。
  Element.prototype.animate = function (...a) { const m = animate.apply(this, a); if (watching) { m.pause(); moves.push([this, m]); } return m; };
  window.setTimeout = (fn, ms = 0, ...a) => { if (!watching) return later(fn, ms, ...a); const t = { fn: () => fn(...a), ms, id: -1 - timers.length - Math.floor(Math.random() * 1e9) }; timers.push(t); return t.id; };
  window.clearTimeout = (id) => { timers = timers.filter((t) => t.id !== id); if (!(id < 0)) cancel(id); };
  addEventListener('error', (e) => broke.push(e.message));
  addEventListener('unhandledrejection', (e) => broke.push(String(e.reason)));

  const squash = (s) => s.replace(/\s+/g, ' ').trim();
  const shape = (s) => squash(s).replace(/\d+(\.\d+)?/g, '#').split(' ').filter((w, i, l) => l.indexOf(w) === i).sort().join(' ');   // 同一类问题只报一次，数字或个数不同不算新的
  const name = (e) => { const d = [...e.attributes].find((a) => a.name.startsWith('data-')); return e.tagName + (d ? `[${d.name}${d.value ? '=' + d.value : ''}]` : '') + (e.textContent.trim() ? `「${squash(e.textContent).slice(0, 24)}」` : ''); };
  const seen = (e) => { for (let n = e; n && n.tagName !== 'svg'; n = n.parentElement) { const c = getComputedStyle(n); if (+c.opacity < 0.05 || c.display === 'none' || c.visibility === 'hidden') return false; } return true; };
  // 字框上下留有行距，按字面收一圈再比
  const ink = (e) => { const r = e.getBoundingClientRect(), p = r.height * 0.2; return { l: r.left, r: r.right, t: r.top + p, b: r.bottom - p, w: r.width }; };
  const outside = (r, box) => Math.max(box.left - r.l, r.r - box.right, box.top - r.t, r.b - box.bottom);
  // 图外面还有一圈留白。图形和动画越过画布、没越过这圈留白时，读者看不出问题；文字按画布算
  const roomy = (box) => { const p = probe.host.getBoundingClientRect(); return { left: Math.min(box.left, Math.max(0, p.left)), right: Math.max(box.right, Math.min(innerWidth, p.right)), top: Math.min(box.top, p.top), bottom: box.bottom + 8 }; };
  const rect = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width }; };

  const probe = window.figureProbe = {
    async mount(id, host, ctx) {
      const m = await import(new URL(`figures/${id}.js?v=5`, document.baseURI).href);
      probe.fresh = () => { probe.live?.destroy?.(); host.replaceChildren(); moves = []; timers = []; broke = []; probe.live = m.default(host, { ...ctx, onSay() {} }); };
      probe.host = host; probe.fresh();
      await document.fonts.ready;
    },
    // 当前能用的控件：[编号, 名字]。编号在同一种状态下稳定，用来重放。
    controls() {
      const out = [];
      probe.host.querySelectorAll('button:not(:disabled), input[type=range]:not(:disabled), svg [data-k]').forEach((e) => {
        if (!e.getClientRects().length) return; // 图把用不上的按钮藏起来了
        const kind = e.tagName === 'INPUT' ? 'range' : e.closest('svg') ? 'svg' : 'button', group = e.parentElement.closest('.fig [role=group]')?.getAttribute('aria-label');
        const label = kind === 'svg' ? `图上「${e.getAttribute('aria-label') || e.getAttribute('data-k')}」` : kind === 'range' ? `滑杆 ${squash(e.parentElement.querySelector('span')?.textContent || '')}` : (group ? group + '：' : '') + squash(e.textContent);
        out.push({ e, kind, label });
      });
      return out;
    },
    // 控件中心点得到吗：被别的东西盖住，读者就用不了
    covered(c) {
      if (c.kind === 'svg') return false;
      c.e.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = c.e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !(hit && (c.e.contains(hit) || hit.contains(c.e) && hit.tagName === 'LABEL'));
    },
    act(c, value) {
      watching = true;
      try {
        if (c.kind === 'range') { c.e.value = value; c.e.dispatchEvent(new Event('input', { bubbles: true })); }
        else c.e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      } finally { watching = false; }
    },
    // 量一次：先看每段动画经过的位置，再看落定后的画面。hold 是要停住截图的那条问题。
    look(hold) {
      const found = [], svg = probe.host.querySelector('svg'), add = (kind, text, e, more = {}) => found.push({ kind, text, key: `${kind}|${shape(text)}`, ...more, e });
      if (!svg) { add('没有画出来', '找不到 svg', probe.host); return found; }
      const box = svg.getBoundingClientRect(), room = roomy(box);
      for (const [e, m] of moves) {
        if (!e.isConnected) continue;
        const { delay, duration } = m.effect.getTiming(), at = new Set([0, 0.25, 0.5, 0.75, 1, ...m.effect.getKeyframes().map((k) => k.computedOffset)]);
        m.effect.updateTiming({ easing: 'linear' });
        for (const o of [...at].sort()) {
          m.currentTime = delay + Math.min(o * duration, duration - 0.01);
          if (!seen(e)) continue;
          const far = outside(rect(e), room);
          if (far > TOL) { add('动画跑出画布', name(e), e, { px: Math.round(far), when: o }); if (hold === found.at(-1).key) return found; break; }
        }
        m.cancel();
      }
      moves = [];
      const raw = svg.outerHTML + probe.host.textContent, junk = raw.match(/.{0,24}(NaN|undefined|\[object |Infinity).{0,24}/);
      if (junk) add('算出了坏值', junk[0], svg);
      for (const e of svg.querySelectorAll('*')) for (const a of ['width', 'height', 'r', 'rx', 'ry']) if (parseFloat(e.getAttribute(a)) < 0) add('负尺寸', `${name(e)} ${a}=${e.getAttribute(a)}`, e);
      const words = [...svg.querySelectorAll('text')].filter((e) => !e.closest('defs') && e.textContent.trim() && seen(e)).map((e) => ({ e, s: squash(e.textContent), ...ink(e) })).filter((t) => t.w > 0);
      const frames = [...svg.querySelectorAll('rect')].filter((e) => !e.closest('defs') && seen(e)).map((e) => ({ e, ...rect(e) })).filter((r) => r.w > 24 && r.b - r.t > 12 && r.b - r.t < 2 * r.w); // 竖长条是标时刻的色带，不是装字的框
      words.forEach((a, i) => {
        // 字写在哪个框里：中心点落在其中的最小的框
        const x = (a.l + a.r) / 2, y = (a.t + a.b) / 2, own = frames.filter((r) => x > r.l && x < r.r && y > r.t && y < r.b).sort((p, q) => p.w * (p.b - p.t) - q.w * (q.b - q.t))[0];
        const spill = own ? Math.max(own.l - a.l, a.r - own.r) : 0;
        if (spill > TOL && outside(a, box) <= TOL) add('文字撑出方框', a.s, a.e, { px: Math.round(spill), other: own.e });
        const far = outside(a, box);
        if (far > TOL) add('文字越出画布', a.s, a.e, { px: Math.round(far) });
        for (const b of words.slice(i + 1)) {
          const w = Math.min(a.r, b.r) - Math.max(a.l, b.l), h = Math.min(a.b, b.b) - Math.max(a.t, b.t);
          if (w > TOL && h > TOL) add('文字重叠', `${a.s} × ${b.s}`, a.e, { px: Math.round(w), other: b.e });
        }
      });
      for (const e of svg.querySelectorAll('rect,circle,ellipse,path,line,polygon,polyline')) {
        if (e.closest('defs') || !seen(e)) continue;
        const far = outside(rect(e), room);
        if (far > TOL) add('图形越出画布', name(e), e, { px: Math.round(far) });
      }
      if (document.documentElement.scrollWidth > innerWidth) add('页面横向溢出', `${document.documentElement.scrollWidth - innerWidth}px`, probe.host);
      broke.splice(0).forEach((m) => add('脚本错误', m, svg));
      return found;
    },
    // 做完一步并量：连同图自己排的后续步骤，一直量到停下。
    settle(hold) {
      const found = probe.look(hold);
      if (hold && found.some((f) => f.key === hold)) return found;
      for (let n = 0; timers.length && n < 60; n++) {
        timers.sort((a, b) => a.ms - b.ms);
        const t = timers.shift();
        watching = true;
        try { t.fn(); } catch (e) { broke.push(String(e)); } finally { watching = false; }
        found.push(...probe.look(hold));
        if (hold && found.some((f) => f.key === hold)) break;
      }
      return found;
    },
    // 固定种子走一遍。没用过的控件一出现就先点它。然后前一半求全：眼前有没点过的就点它，都点过了就沿走过的路去最近一处还有没点过的画面。
    // 后一半求深：随机连点，少按「重来」，看数字和队列攒大以后会不会撑破画面。
    walk(seed, clicks) {
      let r = seed; const dice = (n) => { r = (Math.imul(r, 1664525) + 1013904223) >>> 0; return Math.floor((r / 2 ** 32) * n); };
      const map = new Map(), used = new Set(), all = new Set(), path = [], out = new Map();
      const keep = (list) => list.forEach((f) => { const old = out.get(f.key); if (old) old.times++; else out.set(f.key, { key: f.key, kind: f.kind, text: f.text, px: f.px, when: f.when, times: 1, path: path.slice() }); });
      const spots = (e) => { const lo = +e.min, st = +e.step || 1, n = Math.round((+e.max - lo) / st), k = Math.min(n, 8); return Array.from({ length: k + 1 }, (_, i) => lo + Math.round((i * n) / k) * st); };
      const here = () => {
        const list = probe.controls().flatMap((c) => (c.kind === 'range' ? spots(c.e).map((v) => ({ ...c, value: v })) : [c]));
        const key = probe.host.innerHTML.replace(/fk-[ah]\d+/g, '');
        if (!map.has(key)) map.set(key, list.map(() => null)); // 每个动作通向哪个画面，null 是还没点过
        return { list, key };
      };
      // 去最近的、还有没点过的画面，第一步该点哪个
      const toward = (from) => {
        const queue = [[from, -1]], been = new Set([from]);
        for (const [key, first] of queue) for (const [i, next] of (map.get(key) || []).entries()) {
          if (next === null) return first < 0 ? i : first;
          if (!been.has(next)) { been.add(next); queue.push([next, first < 0 ? i : first]); }
        }
        return -1;
      };
      probe.fresh(); keep(probe.settle());
      let done = 0;
      for (; done < clicks; done++) {
        const { list, key } = here(); if (!list.length) break;
        list.forEach((c) => all.add(c.label));
        const fresh = list.findIndex((c) => !used.has(c.label)), plan = fresh >= 0 ? fresh : done < clicks / 2 ? toward(key) : -1, onward = list.flatMap((c, n) => (/重来|重置|复位/.test(c.label) ? [] : [n]));
        const i = plan >= 0 && plan < list.length ? plan : onward.length && dice(40) ? onward[dice(onward.length)] : dice(list.length), c = list[i];
        path.push([c.label, c.value]);
        if (!used.has(c.label) && probe.covered(c)) keep([{ kind: '控件被盖住', text: c.label, key: `控件被盖住|${c.label}` }]);
        used.add(c.label);
        probe.act(c, c.value);
        keep(probe.settle());
        map.get(key)[i] = here().key;
      }
      const left = [...map.values()].flat().filter((x) => x === null).length;
      return { clicks: done, states: map.size, left, unused: [...all].filter((x) => !used.has(x)), found: [...out.values()] };
    },
    // 从头重放。序号对不上（控件变了）就算没复现。
    replay(path, key, hold) {
      probe.fresh();
      let last = probe.settle(hold ? key : undefined);
      if (last.some((f) => f.key === key)) return path.length === 0 || hold ? last.find((f) => f.key === key) : 'early';
      for (const [label, value] of path) {
        const c = probe.controls().find((x) => x.label === label);
        if (!c) return null;
        probe.act(c, value); last = probe.settle(hold ? key : undefined);
        if (last.some((f) => f.key === key)) return last.find((f) => f.key === key);
      }
      return null;
    },
    // 删掉无关的点击，留下最短的复现步骤；限时四秒，来不及就给出当时最短的
    shrink(path, key) {
      const stop = performance.now() + 4000;
      if (!probe.replay(path, key)) return null;
      if (probe.replay([], key)) return [];
      for (let before = Infinity; path.length < before;) {
        before = path.length;
        for (let size = Math.ceil(path.length / 2); size >= 1; size = size > 8 ? Math.ceil(size / 2) : size - 1) {
          for (let i = 0; i < path.length && performance.now() < stop;) { const less = [...path.slice(0, i), ...path.slice(i + size)]; if (probe.replay(less, key)) path = less; else i += size; }
        }
      }
      return path;
    },
    // 停在出问题的那一刻，把相关元素框出来，返回截图范围
    pose(path, key) {
      document.querySelectorAll('.figure-probe-mark').forEach((e) => e.remove());
      const f = probe.replay(path, key, true); if (!f || f === 'early') return null;
      probe.host.scrollIntoView({ block: 'start', behavior: 'instant' }); scrollBy({ top: -130, behavior: 'instant' });
      const boxes = [f.e, f.other].filter(Boolean).map((e) => e.getBoundingClientRect()), host = probe.host.getBoundingClientRect();
      for (const b of boxes) { const d = document.createElement('div'); d.className = 'figure-probe-mark'; d.style.cssText = `position:absolute;z-index:9999;pointer-events:none;border:2px solid #f0f;left:${b.left + scrollX - 3}px;top:${b.top + scrollY - 3}px;width:${b.width + 2}px;height:${b.height + 2}px`; document.body.append(d); }
      const t = Math.min(host.top, ...boxes.map((b) => b.top)) - 12, b = Math.max(host.bottom, ...boxes.map((x) => x.bottom)) + 12;
      return { x: 0, y: Math.max(0, t + scrollY), width: innerWidth, height: Math.min(2400, b - t) };
    },
  };
})();
