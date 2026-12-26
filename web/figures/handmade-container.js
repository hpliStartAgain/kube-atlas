// handmade-container：box 的次序。每走一步，孩子身上有一样东西从「宿主机的」换成「自己的」。
import { frame, css, txt } from './_kit.js';

export const ROWS = [['prog', '在运行'], ['cg', '用量上限'], ['pid', '进程编号'], ['host', '主机名'], ['mnt', '挂载表'], ['root', '根目录'], ['cap', '能力'], ['net', '网络']];
export const STEPS = [
  { btn: '', who: '父', set: {}, say: '刚敲下命令，只有 box 自己在宿主机上运行，孩子还没有出生。' },
  { btn: '建 cgroup，写好上限', who: '父', set: { cg: '组已建好，还没有人' }, say: '父亲先把组建好。孩子还没出生，组里是空的。' },
  { btn: 'clone，生下孩子', who: '父', set: { prog: 'box 的代码', pid: '1', host: 'node-1 的副本', mnt: '复制来的一份', root: '宿主机的 /', cap: '41 份' }, say: '孩子带着新的 Namespace 出生，停在起跑线上等一个字节。' },
  { btn: '放进 cgroup，放行', who: '父', set: { cg: '50 MB，0.5 个 CPU，100 个任务' }, say: '父亲把编号写进 cgroup.procs，再往管道里写一个字节。从现在起用掉的都记在这个组上。' },
  { btn: '改主机名', who: '孩', set: { host: 'notes-a' }, say: '主机名换掉了，宿主机的不受影响。' },
  { btn: '挂载改成私有', who: '孩', set: { mnt: '自己的，不再外传' }, say: '先断开和宿主机的关系，后面挂什么都不会漏出去。' },
  { btn: '叠 OverlayFS，挂 /proc 和 /dev', who: '孩', set: { mnt: '多了 overlay、proc、tmpfs' }, say: '新的根目录准备好了，它这时还在宿主机的目录树里，所以要赶在换根之前。' },
  { btn: 'pivot_root，卸掉旧根', who: '孩', set: { root: 'Alpine', mnt: '只剩三行' }, say: '脚下换了一棵树，宿主机的文件再也走不到。' },
  { btn: '收走特权', who: '孩', set: { cap: '边界削到 14 份' }, say: '前面每一步都要特权，所以放到最后才收。手里的能力要等 exec 时才重新计算。' },
  { btn: 'exec notes', who: '孩', set: { prog: 'notes', cap: '14 份' }, say: '房间布置完毕，孩子变成 notes。只剩网络还和宿主机共用，两个 notes 仍会抢 8080。' },
];
export function state(k) { const s = { net: '宿主机的' }; for (let i = 0; i <= k; i++) Object.assign(s, STEPS[i].set); return s; }

export default function mount(host, ctx = {}) {
  css('handmade-container', '');
  let k = 0;
  const f = frame(host, 'handmade-container', { label: '布置一个容器的十个时刻', render: draw, onSay: ctx.onSay });
  const next = f.btn('', () => { if (k < STEPS.length - 1) k++; f.say(STEPS[k].say); draw(true); });
  const again = f.btn('重来', () => { k = 0; f.say(STEPS[0].say); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, st = state(k), cur = STEPS[k];
    // 进度：父亲做的在上，孩子做的在下
    const n = STEPS.length - 1, x0 = N ? 40 : 60, dx = (W - x0 - 14) / (n - 1), yp = 24, yc = 62;
    let o = txt(1, yp + 5, '父亲', 't', { f: 'var(--ink)' }) + txt(1, yc + 5, '孩子', 't', { f: 'var(--ink)' });
    const px = (i) => x0 + (i - 1) * dx, py = (i) => (STEPS[i].who === '父' ? yp : yc);
    for (let i = 1; i < n; i++) o += `<line x1="${px(i)}" y1="${py(i)}" x2="${px(i + 1)}" y2="${py(i + 1)}" stroke="${i < k ? 'var(--route)' : 'var(--rule)'}" stroke-width="2"/>`;
    for (let i = 1; i <= n; i++) o += `<circle cx="${px(i)}" cy="${py(i)}" r="${i === k ? 9 : 6}" fill="${i <= k ? 'var(--route)' : 'var(--sea)'}" stroke="${i <= k ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="1.5"/>`;
    // 孩子身上的八样东西
    const y0 = 104, rh = N ? 32 : 34, cols = N ? 1 : 2, cw = N ? W : (W - 20) / 2;
    ROWS.forEach(([id, name], i) => {
      const x = N ? 1 : 1 + (i % 2) * (cw + 20), y = y0 + (N ? i : Math.floor(i / 2)) * (rh + 6), v = st[id], isNew = k > 0 && cur.set[id] !== undefined;
      const born = k >= 2 || id === 'cg', own = v && !/宿主机的|副本|复制|41 份|box 的代码|还没有人/.test(v);
      o += `<g${isNew && hot ? ' data-new' : ''}><rect x="${x}" y="${y}" width="${cw - 2}" height="${rh}" fill="${isNew ? 'var(--route-wash)' : own && born ? 'var(--shoal-2)' : 'none'}" stroke="${isNew ? 'var(--route)' : own && born ? 'var(--ink-2)' : 'var(--rule)'}" stroke-width="${isNew ? 2 : 1}"/>`;
      o += txt(x + 12, y + rh / 2 + 5, name, 't') + txt(x + (N ? 84 : 96), y + rh / 2 + 5, born && v ? v : '还没有', 't', { f: !born || !v ? 'var(--ink-3)' : own || isNew ? 'var(--ink)' : 'var(--ink-2)' }) + '</g>';
    });
    f.draw(o, y0 + Math.ceil(ROWS.length / cols) * (rh + 6));
    if (hot) f.svg.querySelectorAll('[data-new]').forEach((e) => f.anim(e, [{ opacity: 0.2 }, { opacity: 1 }], { duration: 450 }));
    const last = k === n;
    next.set({ text: last ? '到这里为止' : STEPS[k + 1].btn, disabled: last });
    again.set({ disabled: k === 0 });
  }
  draw();
  f.say(STEPS[0].say);
  return { update() {}, destroy: () => f.destroy() };
}
