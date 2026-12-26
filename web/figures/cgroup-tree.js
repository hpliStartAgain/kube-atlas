// cgroup-tree：建组、进组、生孩子、分小组、设限。用量层层往上加，限制从上往下管。
import { frame, css, txt } from './_kit.js';

// where：每个进程在哪个组；mb：各进程用的内存（示意）
export const STEPS = [
  { btn: '', groups: ['root'], where: { sshd: 'root', notes: 'root' }, say: '一开始所有进程都在树根，谁用了多少混在一起，说不清。' },
  { btn: 'mkdir notes', groups: ['root', 'notes'], where: { sshd: 'root', notes: 'root' }, say: '建一个目录就是建一个组。里面还没有人，账面是 0。' },
  { btn: '把 notes 写进 cgroup.procs', groups: ['root', 'notes'], where: { sshd: 'root', notes: 'notes' }, say: 'notes 进了组，从现在起它用掉的资源记在这个组上，同时也算进上级。' },
  { btn: 'notes 生一个孩子', groups: ['root', 'notes'], where: { sshd: 'root', notes: 'notes', child: 'notes' }, say: '没有人登记过这个孩子，它一出生就继承了父亲的组。用量跟着涨。' },
  { btn: '分成 web 和 job 两个小组', groups: ['root', 'notes', 'web', 'job'], where: { sshd: 'root', notes: 'web', child: 'job' }, say: '进程都搬到最末一级的小组里，notes 这一级只做合计。' },
  { btn: '给 notes 设上限 50 MB', groups: ['root', 'notes', 'web', 'job'], where: { sshd: 'root', notes: 'web', child: 'job' }, limit: 50, say: '上限写在 notes 上，管的是 web 和 job 加起来的总和。两个小组不必各自再写。' },
];
export const MB = { sshd: 8, notes: 10, child: 30 };
const PARENT = { notes: 'root', web: 'notes', job: 'notes' };
export function usage(step, g) {
  const s = STEPS[step], under = (x) => { for (let c = x; c; c = PARENT[c]) if (c === g) return true; return false; };
  const ps = Object.keys(s.where).filter((p) => under(s.where[p]));
  return { mb: ps.reduce((a, p) => a + MB[p], 0), n: ps.length };
}

export default function mount(host, ctx = {}) {
  css('cgroup-tree', '');
  let k = 0;
  const f = frame(host, 'cgroup-tree', { label: 'cgroup 树上的进程和用量', render: draw, onSay: ctx.onSay });
  const next = f.btn('', () => { if (k < STEPS.length - 1) k++; f.say(STEPS[k].say); draw(true); });
  const again = f.btn('重来', () => { k = 0; f.say(STEPS[0].say); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, s = STEPS[k], split = s.groups.includes('web');
    const H = 262, pad = N ? 10 : 18;
    const R = { x: 1, y: 6, w: W - 2, h: H - 12 };
    const nx = N ? 88 : W * 0.27;
    const G = { root: R, notes: { x: nx, y: 58, w: W - nx - pad, h: H - 78 } };
    const gw = (G.notes.w - pad * 3) / 2;
    G.web = { x: nx + pad, y: 124, w: gw, h: 104 }; G.job = { x: nx + pad * 2 + gw, y: 124, w: gw, h: 104 };
    const NAME = { root: N ? '/' : '/sys/fs/cgroup', notes: 'notes', web: 'web', job: 'job' };
    let o = '';
    s.groups.forEach((g) => {
      const b = G[g], u = usage(k, g), fresh = hot && ((k === 1 && g === 'notes') || (k === 4 && (g === 'web' || g === 'job')));
      const lim = g === 'notes' && s.limit;
      o += `<g${fresh ? ' data-new' : ''}><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="${g === 'root' ? 'none' : g === 'notes' ? 'var(--shoal-2)' : 'var(--sea)'}" stroke="${lim ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="${lim ? 2.5 : 1.2}"/>`;
      o += txt(b.x + 12, b.y + 22, NAME[g], 'm', { w: 600 });
      const small = g === 'web' || g === 'job';
      if (N && small) o += txt(b.x + 12, b.y + 94, `${u.mb} MB`, 's');
      else if (N && g === 'notes') o += txt(b.x + 12, b.y + 44, lim ? `${u.mb} / ${s.limit} MB` : `${u.mb} MB，${u.n} 个进程`, 's', { f: lim ? 'var(--route)' : undefined });
      else o += txt(b.x + b.w - 12, b.y + 22, lim ? `用了 ${u.mb} MB，上限 ${s.limit} MB` : `${N ? '合计 ' : '用了 '}${u.mb} MB，${u.n} 个进程`, 's', { a: 'end', f: lim ? 'var(--route)' : undefined });
      o += '</g>';
    });
    // 进程
    const cw = N ? 66 : 120, ch = 34, slot = {};
    Object.entries(s.where).forEach(([p, g]) => {
      const i = (slot[g] = (slot[g] ?? -1) + 1), b = G[g];
      let x, y;
      if (g === 'root') { x = N ? 12 : 20; y = 74 + i * 56; } else if (g === 'notes') { x = b.x + pad + i * (cw + (N ? 8 : 14)); y = N ? 128 : 120; } else { x = b.x + 12; y = b.y + 38; }
      const mine = p !== 'sshd', w = g === 'web' || g === 'job' ? Math.min(cw, b.w - 24) : cw;
      o += `<g data-p="${p}"><rect x="${x}" y="${y}" width="${w}" height="${ch}" fill="${mine ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${mine ? 'var(--route)' : 'var(--ink-3)'}"/>` + txt(x + w / 2, y + 22, p === 'child' ? '孩子' : p, p === 'child' ? 't' : 'm', { a: 'middle', f: 'var(--ink)' }) + (N ? '' : g === 'root' || g === 'notes' ? txt(x + w / 2, y + ch + 16, `${MB[p]} MB`, 's', { a: 'middle' }) : '') + '</g>';
    });
    f.draw(o, H + 2);
    void split;
    if (hot) {
      f.svg.querySelectorAll('[data-new]').forEach((e) => f.anim(e, [{ opacity: 0 }, { opacity: 1 }], { duration: 500 }));
      if (k === 2) f.anim(f.svg.querySelector('[data-p=notes]'), [{ transform: `translateX(${-(nx - 10)}px)`, opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 650 });
      if (k === 3) f.anim(f.svg.querySelector('[data-p=child]'), [{ transform: `translateX(${-cw}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 650 });
    }
    const last = k === STEPS.length - 1;
    next.set({ text: last ? '到这里为止' : STEPS[k + 1].btn, disabled: last });
    again.set({ disabled: k === 0 });
  }
  draw();
  f.say(STEPS[0].say);
  return { update() {}, destroy: () => f.destroy() };
}
