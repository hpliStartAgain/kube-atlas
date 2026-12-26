// pid-proc：同一个进程在两层 PID 空间各有一个号；ps 读的是 /proc，而 /proc 属于挂载它的那一层。
import { frame, css, txt } from './_kit.js';

// 外层号为示意；内层 getpid()=1 与各布尔读数为实测。
const HOST = [[1, 'systemd'], [2, 'kthreadd'], [812, 'sshd'], [4120, 'bash'], [3369549, 'unshare']];
export const OUTER = 3369551, OUTER_PS = 3369625;
export const init = () => ({ remount: false, ps: false });
// ps 透过 /proc 能看到哪些进程、用哪层的号
export function psView(s) {
  const self = s.remount ? 1 : OUTER;
  const rows = s.remount
    ? [[1, 'bash'], [2, 'ps']]
    : [...HOST, [OUTER, 'bash'], [OUTER_PS, 'ps']];
  return { rows, self, getpid: 1, proc1Same: s.remount, selfEqualsGetpid: self === 1, nspid: `${OUTER} 1` };
}
// 实测布尔：重挂前后
export const MEASURED = { before: { proc1SamePidNamespace: false, procSelfEqualsGetpid: false, nspidDepth: 2 }, after: { proc1SamePidNamespace: true, procSelfEqualsGetpid: true } };

export default function mount(host, ctx = {}) {
  css('pid-proc', '');
  let s = init();
  const f = frame(host, 'pid-proc', { label: '两层 PID 空间和 /proc 挂在哪一层', render: draw, onSay: ctx.onSay });
  const bPs = f.btn('运行 ps', () => {
    s.ps = true;
    f.say(s.remount ? '只剩两行：bash 是 1，ps 是 2。现在 /proc 和 getpid 说的是同一层。' : 'getpid() 明明是 1，ps 却列出一长串宿主进程，号也是宿主的。它读的是从外面继承来的 /proc。');
    draw();
  });
  const bM = f.btn('在子空间里重挂 /proc', () => {
    s.remount = true;
    s.ps = false;
    f.say('mount -t proc 是在子空间里做的，新的 procfs 就属于子空间。再跑一次 ps 看看。');
    draw();
    f.anim(f.svg.querySelector('[data-lens]'), [{ transform: `translateY(${lensDy}px)` }, { transform: 'none' }], { duration: 650 });
  });
  const bR = f.btn('重来', () => { s = init(); f.say('unshare --pid --fork 之后，bash 在子空间里是 1 号。'); draw(); });
  let lensDy = 0;

  function draw() {
    const N = !f.wide, W = f.W, v = psView(s), rw = N ? W : W * 0.58, top = 30, gapY = N ? 104 : 120;
    const yO = top + 30, yI = yO + gapY;
    const ox = (i, n) => (N ? 14 : 30) + ((rw - (N ? 60 : 70)) * i) / (n - 1);
    let o = txt(0, top, '宿主的 PID 空间', 'h') + txt(0, top + gapY, '子 PID 空间', 'h');
    // 两条编号尺
    o += `<line x1="0" x2="${rw}" y1="${yO + 16}" y2="${yO + 16}" stroke="var(--ink-3)"/><line x1="0" x2="${rw}" y1="${yI + 16}" y2="${yI + 16}" stroke="var(--ink-3)"/>`;
    const outer = [...HOST, [OUTER, 'bash'], ...(s.ps ? [[OUTER_PS, 'ps']] : [])];
    const pos = {};
    outer.forEach(([n, name], i) => {
      const x = ox(i, 7);
      pos[n] = x;
      const mine = n === OUTER || n === OUTER_PS;
      o += `<circle cx="${x}" cy="${yO + 16}" r="${mine ? 6 : 4}" fill="${mine ? 'var(--route)' : 'var(--ink-3)'}"/>`;
      if (!N || n !== 3369549) o += txt(x, yO + 4, String(n), 's', { a: 'middle', f: mine ? 'var(--ink)' : undefined, z: N ? 10 : undefined });
      if (!N || mine) o += txt(x, yO + 38, name, 't', { a: 'middle' });
    });
    const inner = [[1, 'bash', OUTER], ...(s.ps ? [[2, 'ps', OUTER_PS]] : [])];
    inner.forEach(([n, name, out]) => {
      const x = pos[out];
      o += `<line x1="${x}" x2="${x}" y1="${yO + 46}" y2="${yI - 12}" stroke="var(--route)" stroke-width="1.5" stroke-dasharray="5 4"/>`;
      o += `<circle cx="${x}" cy="${yI + 16}" r="6" fill="var(--route)"/>` + txt(x, yI + 4, String(n), 'm', { a: 'middle', w: 500 }) + txt(x, yI + 38, name, 't', { a: 'middle' });
    });
    // /proc 取景框：挂在哪层就框住哪条尺
    const ly = s.remount ? yI - 8 : yO - 12, lensH = 58;
    lensDy = yO - 12 - (yI - 8);
    o += `<g data-lens><rect x="0" y="${ly}" width="${rw}" height="${lensH}" fill="none" stroke="var(--route)" stroke-width="2"/>${txt(rw, s.remount ? ly + lensH + 18 : ly - 6, '/proc 属于这一层', 't', { a: 'end', f: 'var(--route)' })}</g>`;
    // ps 的输出与两条读数
    const px = N ? 0 : rw + 40, py = N ? yI + 70 : top - 8, pw = N ? W : W - px, lh = N ? 17 : 19;
    const out = [[`bash 问 getpid()    → 1`, 'var(--ink)'], [`bash 读 /proc/self  → ${v.self}`, v.self === 1 ? 'var(--ok)' : 'var(--warn)']];
    if (s.ps) {
      out.push(['$ ps -o pid,comm', 'var(--ink)']);
      (N && !s.remount ? [...v.rows.slice(0, 2), ['…', ''], ...v.rows.slice(-2)] : v.rows).forEach(([n, c]) => out.push([`${String(n).padStart(5)} ${c}`]));
    } else out.push(['$ ps 还没运行', 'var(--ink-3)']);
    const ph = N ? out.length * lh + 22 : 230;
    o += `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" fill="var(--sea)" stroke="var(--rule)"/>`;
    out.forEach(([t, c], i) => { o += txt(px + 12, py + 24 + i * lh, t, 's', { f: c }); });
    const by = N ? py + ph + 26 : yI + 76;
    
    o += txt(0, by, s.remount ? (N ? '两边都按里面这一层回答。' : '两本花名册对上了：getpid() 和 /proc 都按里面这一层回答。') : (N ? 'getpid() 按里层回答，/proc 按外层回答。' : 'getpid() 按里面这一层回答，/proc 按外面那一层回答。'), 't');
    o += txt(0, by + 20, '外层的 sshd 等编号为示意', 's', { f: 'var(--ink-3)' });
    f.draw(o, by + 28);
    bM.set({ disabled: s.remount });
    bR.set({ disabled: !s.remount && !s.ps });
    bPs.set({ disabled: s.ps });
  }
  draw();
  f.say('unshare --pid --fork 之后，bash 在子空间里是 1 号。先跑一次 ps。');
  return { update() {}, destroy: () => f.destroy() };
}
