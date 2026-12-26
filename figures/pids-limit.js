// pids-limit：名额按任务算。进程、线程、僵尸各占一格，满了 fork 得到 EAGAIN。
import { frame, css, txt } from './_kit.js';

export const MAX = 8;
export const init = () => ({ ps: [{ n: 'notes', t: 1 }], fail: 0 });
export const current = (s) => s.ps.reduce((a, p) => a + p.t, 0);
export const listed = (s) => s.ps.filter((p) => !p.z).length; // cgroup.procs 的行数，僵尸不列
const room = (s) => { if (current(s) < MAX) return true; s.fail++; return false; };
export function addThread(s) { if (!room(s)) return false; s.ps[0].t++; return true; }
export function fork(s) { if (!room(s)) return false; s.ps.push({ n: '孩子', t: 1 }); return true; }
export function exitChild(s) { const c = s.ps.find((p) => p.n === '孩子' && !p.z); if (!c) return false; c.z = true; return true; }
export function reap(s) { const n = s.ps.length; s.ps = s.ps.filter((p) => !p.z); return n - s.ps.length; }

export default function mount(host, ctx = {}) {
  css('pids-limit', '');
  const HELLO = '上限是 8。notes 刚启动，只有一条线程，占一个名额。';
  let s = init();
  const f = frame(host, 'pids-limit', { label: '一个上限为 8 的组里名额怎样被占用', render: draw, onSay: ctx.onSay });
  const no = () => f.say('EAGAIN。名额满了，这个任务从头到尾都没有存在过，已经在里面的不受影响。');
  const bT = f.btn('开一条线程', () => { addThread(s) ? f.say('还是一个进程，名单上没有多出一行，名额却少了一个。') : no(); draw(true); });
  const bF = f.btn('生一个孩子', () => { fork(s) ? f.say('孩子占一个名额，和一条线程一样多。') : no(); draw(true); });
  const bX = f.btn('一个孩子退出', () => { exitChild(s); f.say('它退出了，但父亲还没来收尾。登记表还在，名额也没有归还。'); draw(); });
  const bR = f.btn('父亲收尾', () => { const n = reap(s); f.say(`收走 ${n} 个僵尸，登记表销毁，名额这才还回来。`); draw(); });
  const b0 = f.btn('重来', () => { s = init(); f.say(HELLO); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, cols = N ? 4 : 8, gap = N ? 8 : 12, sw = (W - 2 - gap * (cols - 1)) / cols, sh = 58, top = 40, rh = sh + 34;
    const pos = (i) => [1 + (i % cols) * (sw + gap), top + Math.floor(i / cols) * rh];
    const slots = [];
    s.ps.forEach((p, k) => { for (let t = 0; t < p.t; t++) slots.push({ p, k, t }); });
    let o = '';
    for (let i = 0; i < MAX; i++) {
      const [x, y] = pos(i), q = slots[i];
      if (!q) { o += `<rect x="${x}" y="${y}" width="${sw}" height="${sh}" fill="none" stroke="var(--ink-3)" stroke-dasharray="4 4"/>` + txt(x + sw / 2, y + 34, '空', 't', { a: 'middle', f: 'var(--ink-3)' }); continue; }
      const z = q.p.z, main = q.k === 0;
      o += `<g${hot && !s.justFail && i === slots.length - 1 ? ' data-new' : ''}><rect x="${x}" y="${y}" width="${sw}" height="${sh}" fill="${z ? f.hatch : main ? 'var(--shoal-2)' : 'var(--land)'}" stroke="${z ? 'var(--ink-3)' : main ? 'var(--ink-2)' : 'var(--land-line)'}"/>`;
      o += txt(x + sw / 2, y + 25, q.p.n, main ? 'm' : 't', { a: 'middle', f: z ? 'var(--ink-3)' : 'var(--ink)' }) + txt(x + sw / 2, y + 45, z ? '僵尸' : main ? `线程 ${q.t + 1}` : '一个进程', 's', { a: 'middle' }) + '</g>';
      // 同一进程的线程用横线连起来
      if (main) o += `<line x1="${x}" x2="${x + sw + (q.t < q.p.t - 1 && (i + 1) % cols ? gap : 0)}" y1="${y - 8}" y2="${y - 8}" stroke="var(--ink-2)" stroke-width="1.5"/>`;
      if (main && q.t === 0) o += txt(x, y - 16, `同一个进程`, 's');
    }
    const y = top + Math.ceil(MAX / cols) * rh + 8;
    const rows = [['pids.current', `${current(s)} / ${MAX}`, current(s) >= MAX], ['cgroup.procs', `${listed(s)} 行`, false], ['pids.events', `max ${s.fail}`, s.fail > 0]];
    rows.forEach(([a, b, on], i) => {
      const x = N ? 1 : 1 + i * (W / 3), yy = N ? y + i * 26 : y;
      o += txt(x, yy, a, 's') + txt(x + (N ? 130 : 110), yy, b, 'm', { w: 600, f: on ? 'var(--route)' : 'var(--ink)' });
    });
    f.draw(o, y + (N ? 60 : 8));
    if (hot) f.svg.querySelectorAll('[data-new]').forEach((e) => f.anim(e, [{ opacity: 0, transform: 'translateY(-10px)' }, { opacity: 1, transform: 'none' }], { duration: 350 }));
    bX.set({ disabled: !s.ps.some((p) => p.n === '孩子' && !p.z) }); bR.set({ disabled: !s.ps.some((p) => p.z) });
    b0.set({ disabled: current(s) === 1 && !s.fail }); void bT; void bF;
  }
  draw();
  f.say(HELLO);
  return { update() {}, destroy: () => f.destroy() };
}
