// root-switch：chroot 只挪根指针，pivot_root 把旧根从挂载表里拿掉。两种办法各走一遍逃逸程序。
import { frame, css, txt } from './_kit.js';

// 每一步的目录树。d 缩进层级；root / cwd 是进程的两个指针；mnt 表示它是挂载表里独立的一行
const H = (o) => ({ id: 'host', name: '宿主机的 /', sub: 'RHEL 9.6', d: 0, mnt: true, ...o });
const A = (o) => ({ id: 'alpine', name: 'alpine', sub: 'Alpine 3.22', d: 1, ...o });
const X = (o) => ({ id: 'x', name: 'x', sub: '逃逸程序建的', d: 2, ...o });
export const FLOW = {
  chroot: [
    { btn: '', t: [H({ root: 1 }), A({ cwd: 1 })], say: '开始时，根指针指着宿主机的 /，当前目录在 alpine 里。' },
    { btn: 'chroot alpine', t: [H(), A({ root: 1, cwd: 1 })], say: 'chroot 只把根指针挪到 alpine。上面那棵树原封不动地留在挂载表里。' },
    { btn: '逃逸：建 x，chroot x', t: [H(), A({ cwd: 1 }), X({ root: 1 })], say: '根往下挪了一层，当前目录没有跟着动。现在它站在了自己的根外面。' },
    { btn: '一路 cd ..', t: [H({ cwd: 1 }), A(), X({ root: 1 })], say: '往上走的时候，只有踩到自己的根才会被拦。这条路上没有它的根，一直走到了宿主机的 /。' },
    { btn: 'chroot .', t: [H({ root: 1, cwd: 1, bad: 1 }), A(), X()], say: '把根设在这里，就回到了宿主机。读到的是 RHEL 9.6。' },
  ],
  pivot: [
    { btn: '', t: [H({ root: 1 }), A({ cwd: 1 })], say: '同样的起点，这次先有一张自己的挂载表，在里面动手不影响宿主机。' },
    { btn: '把 alpine 挂到自己身上', t: [H({ root: 1 }), A({ cwd: 1, mnt: true })], say: 'alpine 在挂载表里有了自己的一行，pivot_root 才搬得动它。' },
    { btn: 'pivot_root . old', t: [A({ d: 0, root: 1, cwd: 1, mnt: true, name: 'alpine，现在是 /' }), H({ d: 1, name: '宿主机的树，在 /old' })], say: '两个挂载对调。alpine 转到最上面，旧根接在 /old 下面，这时还走得过去。' },
    { btn: 'umount -l /old', t: [A({ d: 0, root: 1, cwd: 1, mnt: true, name: 'alpine，现在是 /' }), H({ d: 1, name: '宿主机的树', gone: 1 })], say: '旧根从这张表里消失了。宿主机自己的表里，它还好好的。' },
    { btn: '再运行逃逸程序', t: [A({ d: 0, root: 1, cwd: 1, mnt: true, name: 'alpine，现在是 /', ok: 1 }), X({ d: 1 }), H({ d: 1, name: '宿主机的树', gone: 1 })], say: '它照样能一路走到顶，可顶端就是 alpine。读到的是 Alpine 3.22。' },
  ],
};
export const escaped = (mode) => !!FLOW[mode].at(-1).t.find((n) => n.id === 'host' && n.root);

export default function mount(host, ctx = {}) {
  css('root-switch', '');
  let mode = 'chroot', k = 0;
  const f = frame(host, 'root-switch', { label: '换根前后，进程能走到哪里', render: draw, onSay: ctx.onSay });
  const seg = f.seg('办法', [['chroot', 'chroot'], ['pivot', 'pivot_root']], mode, (v) => { mode = v; k = 0; f.say(FLOW[mode][0].say); draw(); });
  const next = f.btn('', () => { if (k < FLOW[mode].length - 1) k++; f.say(FLOW[mode][k].say); draw(true); });
  const again = f.btn('重来', () => { k = 0; f.say(FLOW[mode][0].say); draw(); });
  void seg;

  function draw(hot) {
    const N = !f.wide, W = f.W, st = FLOW[mode][k], rh = N ? 78 : 74, top = 34, ind = N ? 18 : 48, bw = N ? 178 : 360;
    let o = txt(0, 16, '这个进程的挂载表里有什么', 't') + (N ? '' : txt(W, 16, '登记表上的两个指针', 't', { a: 'end' }));
    const rows = 3;
    st.t.forEach((n, i) => {
      const x = n.d * ind, y = top + i * rh, h = 54, c = n.bad ? 'var(--bad)' : n.ok ? 'var(--ok)' : n.root ? 'var(--route)' : 'var(--ink-3)';
      if (n.d && !n.gone) {
        const pi = st.t.slice(0, i).reduce((a, m, j) => (m.d < n.d ? j : a), 0);
        o += `<path d="M${x - ind / 2 - 2} ${top + pi * rh + 54}V${y + 27}H${x}" fill="none" stroke="var(--ink-3)"/>`;
      }
      o += `<rect x="${x + 1}" y="${y}" width="${bw}" height="${h}" fill="${n.gone ? 'none' : n.root ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${c}" stroke-width="${n.root ? 2 : 1.2}"${n.gone ? ' stroke-dasharray="4 5" opacity=".55"' : ''}/>`;
      o += txt(x + 13, y + 23, n.name, 't', { f: n.gone ? 'var(--ink-3)' : 'var(--ink)', z: N ? 13 : 15, w: 600 }) + txt(x + 13, y + 43, n.gone ? '已经不在这张表里' : n.sub, 't', { f: n.gone ? 'var(--ink-3)' : undefined });
      if (!N && !n.gone) o += txt(x + bw - 12, y + 23, n.mnt ? '挂载表里单独一行' : '一个普通目录', 't', { a: 'end' });
      const tags = [n.root && '根目录', n.cwd && '当前目录'].filter(Boolean);
      tags.forEach((t, j) => {
        const tw = N ? 74 : 92, tx = W - tw - 1, ty = N ? y + j * 29 : y + 14, xx = N ? tx : W - (tags.length - j) * (tw + 10) + 9;
        if (!j) o += `<path d="M${(N ? tx : W - tags.length * (tw + 10) + 9) - 3} ${y + 27}H${x + bw + 6}" stroke="var(--route)" stroke-width="1.6" marker-end="${f.arrow()}"/>`;
        o += `<rect x="${xx}" y="${ty}" width="${tw}" height="25" fill="var(--sea)" stroke="var(--route)"/>` + txt(xx + tw / 2, ty + 17, t, 't', { a: 'middle', f: 'var(--ink)', z: N ? 12.5 : 13 });
      });
    });
    f.draw(o, top + rows * rh - 10);
    if (hot) f.anim(f.svg, [{ opacity: 0.35 }, { opacity: 1 }], { duration: 380 });
    const last = k === FLOW[mode].length - 1;
    next.set({ text: last ? '到这里为止' : FLOW[mode][k + 1].btn, disabled: last });
    again.set({ disabled: k === 0 });
  }
  draw();
  f.say(FLOW.chroot[0].say);
  return { update() {}, destroy: () => f.destroy() };
}
