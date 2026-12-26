// user-ns：里面的编号先查换算表，内核只认换算后的那个。有没有 User Namespace，走到门外的结果完全不同。
import { frame, css, txt } from './_kit.js';

export const BASE = 100000, SIZE = 65536;
// 里面的编号对应宿主机的几号；null 表示表里没有
export const outside = (uid, ns) => (!ns ? uid : uid < SIZE ? BASE + uid : null);
export const OPS = ['改容器里 root 的文件', '改宿主机上 root 的文件', '给自己挂载一个目录', '改系统时间'];
// 容器里默认的 14 份能力（没有 User Namespace 时），或者自己空间里的全套（有的时候）
export function can(op, uid, ns) {
  if (uid !== 0) return false;
  return [true, !ns, ns, false][op];
}
const WHY = {
  0: ['文件归它', '文件归它'],
  1: ['主人是 0，来的也是 0', '主人是 0，来的是 100000'],
  2: ['挂载表归宿主机，能力被削掉了', '挂载表归自己的空间'],
  3: ['没有 sys_time', '时间永远归初始空间'],
};

export default function mount(host, ctx = {}) {
  css('user-ns', '');
  let uid = 0, ns = false;
  const f = frame(host, 'user-ns', { label: '容器里的用户编号与宿主机编号的换算', render: draw, onSay: ctx.onSay });
  f.seg('User Namespace', [[false, '没有'], [true, '有']], false, (v) => { ns = v; talk(); draw(true); });
  f.seg('里面的用户', [[0, '0'], [1000, '1000'], [70000, '70000']], 0, (v) => { uid = v; talk(); draw(true); });
  function talk() {
    const o = outside(uid, ns);
    if (o === null) f.say('换算表只写了 65536 个编号，70000 查不到对应，切换到它、或者把文件送给它，都会得到 Invalid argument。');
    else if (!ns) f.say(uid === 0 ? '里外是同一个 0。能力少了一些，可是只要逃出来，宿主机上 root 的文件它照样能改。' : `里外都是 ${uid}，一个普通用户。`);
    else f.say(uid === 0 ? '里面的 0 号，在宿主机上是 100000 号，一个没有任何文件的陌生人。它的能力只对归自己空间管的东西有效。' : `里面的 ${uid} 号，在宿主机上是 ${o} 号。`);
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, o1 = outside(uid, ns), bw = N ? W * 0.34 : W * 0.27, bh = 78, y = 30, xr = W - bw - 1;
    let o = txt(1, 16, '容器里', 'h') + txt(xr, 16, '宿主机，也是内核记的', 'h', N ? { z: 13 } : {});
    if (N) o = txt(1, 16, '容器里', 'h') + txt(xr, 16, '内核记的', 'h');
    const card = (x, big, small, c) => `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" fill="${c.f}" stroke="${c.s}" stroke-width="1.5"/>` + txt(x + bw / 2, y + 36, big, 'm', { a: 'middle', z: N ? 17 : 21, w: 600, f: c.t || 'var(--ink)' }) + txt(x + bw / 2, y + 60, small, 't', { a: 'middle' });
    o += card(1, String(uid), uid === 0 ? 'root' : '普通用户', { f: 'var(--shoal-2)', s: 'var(--ink-2)' });
    o += `<g data-out>${o1 === null ? card(xr, '无', '查不到对应', { f: f.hatch, s: 'var(--bad)', t: 'var(--bad)' }) : card(xr, String(o1), o1 === 0 ? 'root' : '普通用户', { f: o1 === 0 ? 'var(--route-wash)' : 'var(--land)', s: o1 === 0 ? 'var(--route)' : 'var(--land-line)' })}</g>`;
    const mx = (bw + xr) / 2 + 1;
    o += `<path d="M${bw + 8} ${y + bh / 2}H${xr - 10}" stroke="${o1 === null ? 'var(--bad)' : 'var(--route)'}" stroke-width="2" fill="none" marker-end="${f.arrow(o1 === null ? 'bad' : 'route')}"/>`;
    o += txt(mx, y + bh / 2 - 12, ns ? (N ? '+100000' : 'uid_map：0 100000 65536') : '不换算', ns ? 'm' : 't', { a: 'middle', z: N ? 12 : 13 });
    const y0 = y + bh + 38;
    OPS.forEach((t, i) => {
      const yy = y0 + i * (N ? 46 : 30), ok = can(i, uid, ns);
      o += `<circle cx="7" cy="${yy - 5}" r="5" fill="${ok ? 'var(--ok)' : 'none'}" stroke="${ok ? 'var(--ok)' : 'var(--ink-3)'}" stroke-width="1.5"/>` + txt(22, yy, t, 't', { f: 'var(--ink)' });
      o += txt(N ? W : 230, yy, ok ? '可以' : '被拒绝', 't', { a: N ? 'end' : 'start', f: ok ? 'var(--ok)' : 'var(--bad)' });
      o += txt(N ? 22 : 310, N ? yy + 19 : yy, uid === 0 ? WHY[i][ns ? 1 : 0] : '不是 root，没有这份能力', 's');
    });
    f.draw(o, y0 + OPS.length * (N ? 46 : 30) - 14);
    if (hot) f.anim(f.svg.querySelector('[data-out]'), [{ opacity: 0, transform: 'translateX(-24px)' }, { opacity: 1, transform: 'none' }], { duration: 380 });
  }
  draw();
  talk();
  return { update() {}, destroy: () => f.destroy() };
}
