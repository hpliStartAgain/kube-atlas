// runc-life：runc create 的三次接力、停在 exec.fifo 上的 1 号，以及 runc start 读走一个字节以后的变化。
import { frame, css, txt } from './_kit.js';

export const LANES = [
  { k: 'create', t: 'runc create', p: '323' },
  { k: 's0', t: '0:PARENT', p: '332' },
  { k: 's1', t: '1:CHILD', p: '334' },
  { k: 's2', t: '2:INIT', p: '335' },
  { k: 'start', t: 'runc start', p: '' },
];
// 每条泳道在第几步开始、第几步结束（含），null 表示还活着
export const LIFE = { create: [0, 5], s0: [1, 3], s1: [2, 3], s2: [3, null], start: [7, 7] };
export const STEPS = [
  ['runc create 启动，读 config.json，先造好一根命名管道 exec.fifo。', '还没有', '造好了'],
  ['它生出 0:PARENT。这个进程先等着，等父亲把它放进容器的 cgroup，再往下走。', 'creating', '造好了'],
  ['0:PARENT 生出 1:CHILD。后者一次要来六类新空间，可新的 PID 空间它自己进不去。', 'creating', '造好了'],
  ['1:CHILD 再生一个 2:INIT，出生在新空间里，是 1 号。前面两个完成使命，先后退出。', 'creating', '造好了'],
  ['1 号独自布置屋子：挂载，换根，改主机名，收走能力。', 'creating', '造好了'],
  ['1 号打开管道的写端，另一头没人，它就睡着了。runc create 退出。', 'created', '一头有人'],
  ['这是留给别人的时间：网络空间已经在了，把网卡放进去，配好地址。', 'created', '一头有人'],
  ['runc start 打开另一头，读走一个字节，删掉管道文件，然后退出。', 'created → running', '两头都通'],
  ['1 号醒来，exec 成 notes。编号没变，机器上已经没有任何 runc 进程。', 'running', '已删除'],
];
export function alive(k, i) {
  const [a, b] = LIFE[k];
  return i >= a && (b == null || i <= b);
}

export default function mount(host, ctx = {}) {
  css('runc-life', '');
  let i = 0;
  const f = frame(host, 'runc-life', { label: 'runc create 与 runc start 的分工', render: draw, onSay: ctx.onSay });
  const next = f.btn('下一步', () => { i++; f.say(STEPS[i][0]); draw(); f.anim(f.svg.querySelector('[data-now]'), [{ opacity: 0.2 }, { opacity: 1 }]); });
  const back = f.btn('重来', () => { i = 0; f.say(STEPS[0][0]); draw(); });
  function draw() {
    const N = !f.wide, W = f.W, x0 = N ? 92 : 170, n = STEPS.length, cw = (W - x0) / n, rh = N ? 46 : 48, y0 = 10;
    let o = `<rect x="${x0 + i * cw}" y="0" width="${cw}" height="${y0 + LANES.length * rh}" fill="var(--shoal)" opacity=".7" data-now="1"/>`;
    LANES.forEach((l, j) => {
      const y = y0 + j * rh, [a, b] = LIFE[l.k], on = alive(l.k, i), end = Math.min(b == null ? i : b, i);
      const born = i >= a, name = l.k === 's2' && i >= 8 ? 'notes' : l.t;
      o += txt(0, y + 18, name, 'm', { z: N ? 12 : 14, w: on ? 600 : 400, f: on ? 'var(--ink)' : 'var(--ink-3)' });
      if (l.p) o += txt(0, y + 34, l.k === 's2' ? `${l.p}，里面 1 号` : l.p, 's', { z: N ? 11 : 12 });
      o += `<path d="M${x0} ${y + 20}H${W}" stroke="var(--rule)" stroke-width="1"/>`;
      if (!born) return;
      const x1 = x0 + a * cw + 3, x2 = x0 + (end + 1) * cw - 3;
      const wait = l.k === 's2' && i >= 5;
      const seg = (p, q, fill, stroke, dash) => `<rect x="${p}" y="${y + 9}" width="${q - p}" height="22" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="1.4"${dash ? ' stroke-dasharray="4 3"' : ''}/>`;
      if (!wait) o += seg(x1, x2, on ? 'var(--route-wash)' : 'var(--land)', on ? 'var(--route)' : 'var(--ink-3)');
      else {
        const w1 = x0 + 5 * cw, w2 = x0 + (Math.min(i, 7) + 1) * cw;
        o += seg(x1, w1, 'var(--route-wash)', 'var(--route)') + seg(w1, w2 - (i > 7 ? 0 : 3), 'var(--sea)', 'var(--route)', 1);
        if (!N || i >= 6) o += txt((w1 + w2) / 2, y + 25, N ? '等' : '睡着等', 't', { a: 'middle', z: 12 });
        if (i > 7) o += seg(w2, x2, 'var(--ok)', 'var(--ok)');
      }
      if (!on) o += `<path d="M${x2 + 3} ${y + 10}V${y + 30}" stroke="var(--ink-3)" stroke-width="2"/>`;
    });
    if (i >= 7) {
      const xf = x0 + 7.5 * cw, ya = y0 + 4 * rh + 8, yb = y0 + 3 * rh + 33;
      o += `<path d="M${xf} ${ya}V${yb + 2}" stroke="var(--route)" stroke-width="1.8" marker-end="${f.arrow('route')}"/>`;
    }
    if (i >= 6) o += `<path d="M${x0 + 6.5 * cw} ${y0 + 3 * rh - 16}V${y0 + 3 * rh + 7}" stroke="var(--ok)" stroke-width="1.8" marker-end="${f.arrow('ok')}"/>` + txt(x0 + 6.5 * cw, y0 + 3 * rh - 22, '接网线', 't', { a: 'middle', z: N ? 11.5 : 13, f: 'var(--ink)' });
    const yb = y0 + LANES.length * rh + 24, S = STEPS[i];
    const kv = (x, y, k, v) => txt(x, y, k, 't') + txt(x + (N ? 92 : 100), y, v, 'm', { w: 500 });
    o += kv(0, yb, '容器的状态', S[1]) + (N ? kv(0, yb + 22, 'exec.fifo', S[2]) : kv(W * 0.42, yb, 'exec.fifo', S[2]));
    f.draw(o, yb + (N ? 30 : 10));
    next.set({ disabled: i >= n - 1 });
    back.set({ disabled: !i });
  }
  draw();
  f.say(STEPS[0][0]);
  return { update() {}, destroy: () => f.destroy() };
}
