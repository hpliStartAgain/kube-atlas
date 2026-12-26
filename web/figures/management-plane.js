// management-plane：管理面写要求，下游自己来取、比、改、报；管理面断电以后，下游照手里那张接着比。份数、标题与时刻取自实测。
import { frame, css, txt } from './_kit.js';

const C = (paper, have, ready) => ({ paper, have, ready });
const S = (btn, at, east, west, a, b, say, more = {}) => ({ btn, at, want: [east, west], down: [a, b], say, ...more });
const E2 = [2, 'east'], E3 = [3, 'east-2027'], EB = [2, 'east-back'], W2 = [2, 'west'], W3 = [3, 'west-2027'];
export const STEPS = [
  S('', '11:52:28', E2, W2, C(null, 0, ''), C(null, 0, ''), '管理面写下两张纸条，一张给 east，一张给 west。下游现在什么都没有。点按钮，让下游来取。', { wrote: [0, 1] }),
  S('下游来取', '11:52:34', E2, W2, C(E2, 2, '2/2'), C(W2, 2, '2/2'), '两个代理各自出来，把自己那张抄回去，照着建出 2 份，再把结果报上去。管理面没有连过谁。', { fetch: [0, 1] }),
  S('改 east 的要求', '11:53:07', E3, W2, C(E2, 2, '2/2'), C(W2, 2, '2/2'), '管理面把 east 改成 3 份，这时只有纸条变了。east 手里还是旧的那张，还没有来取。', { wrote: [0] }),
  S('east 来取', '11:53:12', E3, W2, C(E3, 3, '3/3'), C(W2, 2, '2/2'), 'east 取到新的，补成 3 份。west 的要求没有变，还是 2 份。先看 east 好不好，再动 west。', { fetch: [0] }),
  S('再改 west', '11:53:23', E3, W3, C(E3, 3, '3/3'), C(W3, 3, '3/3'), 'east 没有问题，west 也改成 3 份。它自己来取，自己补上。', { fetch: [1], wrote: [1] }),
  S('有人缩成 1 份', '11:53:40', E3, W3, C(E3, 1, '3/3'), C(W3, 3, '3/3'), '有人登到 east 上动了手。纸条没有变，真的只剩 1 份。管理面还不知道，它看到的是上一次报的。', { hand: true }),
  S('代理再比一次', '11:53:45', E3, W3, C(E3, 3, '3/3'), C(W3, 3, '3/3'), '代理每 5 秒比一次，看出少了 2 份，补回来。', { fix: true }),
  S('管理面断电', '11:54:21', E3, W3, C(E3, 3, ''), C(W3, 3, ''), '管理面断电，取不到，也报不上去了。下游手里那张还在，Pod 一个也没有少。', { off: true }),
  S('又有人缩成 1 份', '11:54:43', E3, W3, C(E3, 1, ''), C(W3, 3, ''), '这时又有人把 east 缩成 1 份。管理面不在，谁来改回去？', { off: true, hand: true }),
  S('代理再比一次', '11:54:52', E3, W3, C(E3, 3, ''), C(W3, 3, ''), '还是 east 自己的代理。它照着手里那张比，补回 3 份，从头到尾没有用到管理面。', { off: true, fix: true }),
  S('通电，改要求', '11:55:52', EB, W3, C(E3, 3, '3/3'), C(W3, 3, '3/3'), '管理面回来了，状态又能报上去。现在给 east 写一张新的，改成 2 份。', { wrote: [0] }),
  S('east 来取', '11:55:55', EB, W3, C(EB, 2, '2/2'), C(W3, 3, '3/3'), '3 秒以后，east 取到新的一张，照着换成 2 份。', { fetch: [0] }),
];
// 代理做的事：拿手里那张和真的比，差几份。没有纸条就没有东西可比。
export const gap = (c) => (c.paper ? c.paper[0] - c.have : null);

export default function mount(host, ctx = {}) {
  css('management-plane', '');
  let i = 0;
  const f = frame(host, 'management-plane', { label: '管理面与两个下游集群：要求怎样被取走，份数怎样被改回', render: () => draw(), onSay: ctx.onSay });
  const go = (n, move) => { i = n; f.say(STEPS[i].say); draw(move); };
  const bN = f.btn(STEPS[1].btn, () => { if (i < STEPS.length - 1) go(i + 1, true); });
  const bB = f.btn('退一步', () => { if (i > 0) go(i - 1); });
  const bR = f.btn('重来', () => go(0));

  function draw(move) {
    const N = !f.wide, W = f.W, s = STEPS[i], gp = N ? 8 : 24, cw = (W - gp - 2) / 2, pw = N ? cw - 16 : 170, ph = 50;
    const hy = 28, hh = N ? 122 : 100, cy = hy + hh + 74, ch = N ? 180 : 122, X = (k) => 1 + k * (cw + gp), px = (k) => X(k) + (N ? 8 : 16);
    const paper = (x, y, p, tag, hot) => `<g ${tag}><rect x="${x}" y="${y}" width="${pw}" height="${ph}" fill="${hot ? 'var(--route-wash)' : 'transparent'}" stroke="${hot ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="${hot ? 2 : 1.2}"/>` + txt(x + 10, y + 21, `${p[0]} 份`, 't', { f: 'var(--ink)', w: 600, z: 15 }) + txt(x + 10, y + 40, p[1], 's') + '</g>';
    let o = txt(1, 16, '管理面 hub', 't', { f: 'var(--ink)', w: 600, z: 14 }) + txt(W - 1, 16, s.at, 'm', { a: 'end' });
    o += `<rect data-hub x="1" y="${hy}" width="${W - 2}" height="${hh}" fill="${s.off ? f.hatch : 'var(--sea)'}" ${s.off ? 'opacity=".35" ' : ''}stroke="${s.off ? 'var(--bad)' : 'var(--rule)'}"/>`;
    if (s.off) o += txt(W / 2, hy + hh / 2 + 6, '断电', 'h', { a: 'middle', f: 'var(--bad)' });
    [0, 1].forEach((k) => {
      const name = ['east', 'west'][k], c = s.down[k], g = gap(c), x = X(k), p = px(k), xl = p + (N ? 22 : pw / 2), bad = g > 0 && c.have > 0;
      if (!s.off) {
        o += txt(p, hy + 20, `给 ${name} 的要求`, 't') + paper(p, hy + 28, s.want[k], `data-want="${k}"`, (s.wrote || []).includes(k));
        o += txt(N ? p : p + pw + 18, N ? hy + 104 : hy + 58, c.ready ? `报上来：就绪 ${c.ready}` : '还没有报过', 't', { f: c.ready ? 'var(--ink)' : 'var(--ink-3)' });
      }
      // 下游到管理面的连接：总是从下往上建
      const y1 = cy - 2, y0 = hy + hh + 3, ym = (y0 + y1) / 2;
      o += s.off ? `<path d="M${xl} ${y1}V${ym + 14}M${xl} ${ym - 14}V${y0}" stroke="var(--ink-3)" stroke-dasharray="4 4"/><path d="M${xl - 7} ${ym - 7}l14 14m0 -14l-14 14" stroke="var(--bad)" stroke-width="2.2"/>` : `<line x1="${xl}" x2="${xl}" y1="${y1}" y2="${y0}" stroke="var(--route)" stroke-width="1.6" marker-end="${f.arrow('route')}"/>`;
      o += txt(xl + 16, ym + 5, s.off ? '连不上' : N ? '每 5 秒来取' : '每 5 秒来取一次', 't', { f: s.off ? 'var(--bad)' : 'var(--ink-2)' });
      // 下游集群
      o += `<rect x="${x}" y="${cy}" width="${cw}" height="${ch}" fill="var(--sea)" stroke="var(--rule)"/>` + txt(p, cy + 21, `下游 ${name}`, 't', { f: 'var(--ink)', w: 600, z: 14 });
      const py = cy + (N ? 32 : 56), use = !!s.fix && !k;
      if (N) o += txt(p + pw, cy + 21, '手里这张', 't', { a: 'end', z: 12.5 }); else o += txt(p, cy + 48, '代理手里这张', 't');
      o += c.paper ? paper(p, py, c.paper, `data-paper="${k}"`, use) : `<rect x="${p}" y="${py}" width="${pw}" height="${ph}" fill="none" stroke="var(--ink-3)" stroke-dasharray="3 4"/>` + txt(p + 10, py + 30, '手里还没有', 't', { f: 'var(--ink-3)' });
      const gx = N ? p : p + pw + 34, ty = N ? py + 74 : cy + 48, gy = N ? ty + 14 : py, n = 3, sp = N ? 5 : 10, w = N ? (cw - 16 - 2 * sp) / 3 : Math.min(84, (x + cw - 16 - gx - 2 * sp) / 3), gh = N ? 42 : ph;
      o += txt(gx, ty, c.paper ? `要 ${c.paper[0]} 份，有 ${c.have} 份` : '一份也没有', 't', { f: bad ? 'var(--warn)' : 'var(--ink)', w: bad ? 600 : 400 });
      for (let j = 0; j < n; j++) {
        const on = j < c.have, miss = !on && c.paper && j < c.paper[0], xc = gx + j * (w + sp);
        if (on || miss) o += `<g data-pod="${k}-${j}"><rect x="${xc}" y="${gy}" width="${w}" height="${gh}" fill="transparent" stroke="var(--${on ? 'ok' : 'warn'})" stroke-width="1.6"${on ? '' : ' stroke-dasharray="4 4"'}/>` + txt(xc + w / 2, gy + gh / 2 + 5, on ? 'notes' : '少了', 't', { a: 'middle', f: on ? 'var(--ink)' : 'var(--warn)', z: 12.5 }) + '</g>';
      }
      if (use) o += `<path data-loop d="${N ? `M${p + pw - 26} ${py + ph + 3}V${gy - 4}` : `M${p + pw + 4} ${py + ph / 2}H${gx - 5}`}" fill="none" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;
      // 路上的东西：先上去一个点，再下来一张纸，平时看不见
      if ((s.fetch || []).includes(k)) o += `<circle data-ask="${k}" cx="${xl}" cy="${y1}" r="6" fill="var(--route)" opacity="0"/><g data-fly="${k}" opacity="0">${paper(p, py, s.want[k], '', true)}</g>`;
    });
    f.draw(o, cy + ch + 2);
    if (move) {
      const q = (a) => f.svg.querySelector(a), up = hy + 28 - (cy + (N ? 32 : 56)), from = STEPS[i - 1];
      const fade = (el, at, ms = 1700) => f.anim(el, [{ opacity: 0 }, { opacity: 0, offset: at }, { opacity: 1 }], { duration: ms });
      if (s.off !== from.off) fade(q('[data-hub]'), 0, 600);
      (s.wrote || []).forEach((k) => fade(q(`[data-want="${k}"]`), .1, 700));
      (s.fetch || []).forEach((k) => {
        f.anim(q(`[data-ask="${k}"]`), [{ opacity: 1, transform: 'none' }, { opacity: 1, transform: 'translateY(-70px)', offset: .95 }, { opacity: 0, transform: 'translateY(-70px)' }], { duration: 650 });
        f.anim(q(`[data-fly="${k}"]`), [{ opacity: 0, transform: `translateY(${up}px)` }, { opacity: 0, transform: `translateY(${up}px)`, offset: .36 }, { opacity: 1, transform: `translateY(${up}px)`, offset: .4 }, { opacity: 1, transform: 'none', offset: .97 }, { opacity: 0, transform: 'none' }], { duration: 1700, easing: 'ease-in-out' });
        if (q(`[data-paper="${k}"]`)) fade(q(`[data-paper="${k}"]`), .92);
      });
      if (s.fix) fade(q('[data-loop]'), .1, 700);
      [0, 1].forEach((k) => {
        const a = from.down[k].have, b = s.down[k].have, late = (s.fetch || []).includes(k);
        for (let j = Math.min(a, b); j < Math.max(a, b); j++) { const el = q(`[data-pod="${k}-${j}"]`); if (el) fade(el, late ? .8 : .4, late ? 2300 : 1300); }
      });
    }
    const last = i >= STEPS.length - 1;
    bN.set({ text: last ? '已是最后一步' : STEPS[i + 1].btn, disabled: last }); bB.set({ disabled: !i }); bR.set({ disabled: !i });
  }
  draw(); f.say(STEPS[0].say);
  return { update() {}, destroy: () => f.destroy() };
}
