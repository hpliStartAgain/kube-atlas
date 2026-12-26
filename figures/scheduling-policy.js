// scheduling-policy：往三个可用区里放 Pod，每放一个前算一次差；关掉一个区以后会怎样。
import { frame, css, txt } from './_kit.js';

export const init = () => ({ c: [2, 3, 2], off: false, max: 1, last: -1, wait: 0 });
// 放到第 i 个区以后，比最少的区多几个
export const skew = (s, i) => s.c[i] + 1 - Math.min(...s.c);
export const can = (s, i) => !(s.off && i === 2) && skew(s, i) <= s.max;
export function put(s) {
  const ok = [0, 1, 2].filter((i) => can(s, i));
  if (!ok.length) { s.wait++; s.last = -1; return -1; }
  const i = ok.reduce((a, b) => (s.c[b] < s.c[a] ? b : a)); s.c[i]++; s.last = i; return i;
}
const TOP = 7;

export default function mount(host, ctx = {}) {
  css('scheduling-policy', '');
  let s = init();
  const HELLO = '7 份，三个区 2、3、2。下面写着再放一个会比最少的区多几个。';
  const f = frame(host, 'scheduling-policy', { label: '三个可用区里的 Pod 个数与 maxSkew', render: () => draw(), onSay: ctx.onSay });
  const sg = f.seg('maxSkew', [['1', '1'], ['2', '2']], '1', (v) => { s.max = +v; f.say(v === '1' ? '最多只许比最少的区多 1 个。' : '放宽到 2，最多可以比最少的区多 2 个。'); flush(); draw(); });
  // 有等着的，条件一变就再试
  function flush() { let n = 0; while (s.wait && [0, 1, 2].some((i) => can(s, i))) { s.wait--; put(s); n++; } return n; }
  const bP = f.btn('放一个', () => {
    const before = [...s.c], m = Math.min(...before), i = put(s);
    f.say(i < 0 ? `三个区都不行。这一个没有去处，先等着。` : `放进 zone-${i + 1}，${before[i]} 加 1 减 ${m}，等于 ${before[i] + 1 - m}，没有超过 ${s.max}。`); draw(i);
  });
  const bO = f.btn('关掉 zone-3', () => {
    s.off = !s.off;
    if (s.off) f.say('zone-3 不再接收，但算最少的时候，它照样算在里面。');
    else { const n = flush(); f.say(n ? `zone-3 重新打开，等着的 ${n} 个有了去处。` : 'zone-3 重新打开。'); }
    draw(s.off ? undefined : s.last);
  });
  const b0 = f.btn('重来', () => { const m = s.max; s = init(); s.max = m; f.say(HELLO); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, g = N ? 10 : 24, w = (W - 2 - 2 * g) / 3, y0 = 34, ph = 20, H = TOP * ph + 10;
    const m = Math.min(...s.c);
    let o = txt(1, 20, '每个区里的 notes', 'h') + txt(W - 1, 20, s.wait ? `等着 ${s.wait} 个` : `一共 ${s.c.reduce((a, b) => a + b)} 个`, 't', { a: 'end', f: s.wait ? 'var(--bad)' : 'var(--ink)', w: 600 });
    s.c.forEach((n, i) => {
      const x = 1 + i * (w + g), off = s.off && i === 2, k = skew(s, i), ok = can(s, i);
      o += `<rect x="${x}" y="${y0}" width="${w}" height="${H}" fill="${off ? 'transparent' : 'var(--sea)'}" stroke="${off ? 'var(--bad)' : 'var(--ink-3)'}"${off ? ' stroke-dasharray="5 4"' : ''}/>`;
      for (let j = 0; j < n; j++) { const nw = hot === i && j === n - 1; o += `<rect${nw ? ' data-new' : ''} x="${x + 8}" y="${y0 + H - 6 - (j + 1) * ph}" width="${w - 16}" height="${ph - 4}" fill="${nw ? 'var(--route)' : 'var(--route-wash)'}" stroke="var(--route)"/>`; }
      o += txt(x + w / 2, y0 + H + 22, `zone-${i + 1}：${n} 个`, 't', { a: 'middle', f: 'var(--ink)', w: 600, z: N ? 13 : 14 });
      o += txt(x + w / 2, y0 + H + 44, off ? '关着' : `${n}+1−${m} = ${k}`, 'm', { a: 'middle' });
      o += txt(x + w / 2, y0 + H + 64, ok ? '可以放' : '不能放', 't', { a: 'middle', f: ok ? 'var(--ok)' : 'var(--bad)', w: 600 });
    });
    // 最少的那条线
    const ym = y0 + H - 6 - m * ph - 1;
    o += `<line x1="1" x2="${W - 1}" y1="${ym}" y2="${ym}" stroke="var(--warn)" stroke-width="1.5" stroke-dasharray="6 4"/>`;
    f.draw(o, y0 + H + 74);
    if (hot >= 0) { const e = f.svg.querySelector('[data-new]'); if (e) f.anim(e, [{ transform: `translateY(${-(H - s.c[hot] * ph)}px)`, opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 500 }); }
    bP.set({ disabled: Math.max(...s.c) >= TOP || s.wait >= 3 }); bO.set({ text: s.off ? '打开 zone-3' : '关掉 zone-3' });
  }
  void sg; void b0; draw(); f.say(HELLO);
  return { update() {}, destroy: () => f.destroy() };
}
