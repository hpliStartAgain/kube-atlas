// memory-oom：137 只说明进程吃了 SIGKILL。是谁发的，要看 memory.events 和内核日志。
import { frame, css, txt } from './_kit.js';

export const LIMIT = 50; // MiB，memory.limit_in_bytes=52428800
const BASE = 6; // 解释器自身，示意
export const init = () => ({ n: 0, end: null, oomKill: 0, forkErr: false, sweep: false });
// 再申请 10 MB。超过上限时先回收：全是匿名页、swap 为 0，回收不到，组内 OOM 杀掉它。
export function alloc(s) {
  if (s.end) return 'dead';
  if (BASE + (s.n + 1) * 10 > LIMIT) { s.end = 'oom'; s.oomKill++; s.sweep = true; return 'oom'; }
  s.n++;
  return 'ok';
}
export function killOutside(s) { if (s.end) return false; s.end = 'kill'; return true; }
export function forkInDeadNs(s) { if (s.end) return false; s.forkErr = true; return true; }
// 三处痕迹
export function traces(s) {
  return {
    exit: s.end ? 137 : null,
    oomKill: s.oomKill,
    log: s.end === 'oom',
    errno: s.forkErr ? 'ENOMEM' : null,
  };
}

export default function mount(host, ctx = {}) {
  css('memory-oom', '');
  let s = init();
  const f = frame(host, 'memory-oom', { label: '一个进程往 50 MiB 的组里申请内存', render: draw, onSay: ctx.onSay });
  const bA = f.btn('再申请 10 MB', () => {
    const r = alloc(s);
    if (r === 'oom') {
      f.say('超了。内核先去回收，可这些全是匿名页，swap 又是 0，一页也丢不掉。组内 OOM 选中它，发了 SIGKILL。');
    } else f.say(`allocated ${s.n * 10} MB。匿名页一申请就记到这个组的账上。`);
    draw();
    if (r === 'oom') f.anim(f.svg.querySelector('[data-sweep]'), [{ transform: 'translateX(0)', opacity: 1 }, { transform: `translateX(${sweepW}px)`, opacity: 1 }, { transform: `translateX(${sweepW}px)`, opacity: 0 }], { duration: 1100 });
  });
  const bK = f.btn('从外面 kill -9', () => {
    killOutside(s);
    f.say('退出码一样是 137。可 memory.events 没动，日志里也没有 OOM。这次是别人发的 SIGKILL。');
    draw();
  });
  const bF = f.btn('fork（PID 1 已退出）', () => {
    forkInDeadNs(s);
    f.say('fork 返回 ENOMEM，可内存明明还有富余。这个 PID 空间的 1 号已经退出，内核不让再生新进程，借用了这个错误码。');
    draw();
  });
  const bR = f.btn('重来', () => { s = init(); f.say('一个 python3 进程，组上限 50 MiB，swap 为 0。'); draw(); });
  let sweepW = 0;

  function draw() {
    const N = !f.wide, W = f.W, T = traces(s), x0 = N ? 0 : 150, bw = W - x0 - (N ? 2 : 40), sx = (v) => x0 + (bw * v) / 56;
    const by = 46, bh = N ? 46 : 56;
    let o = N ? txt(0, 16, 'memory.max 50 MiB · swap 0', 's') : txt(0, by + 22, '这个组', 'h') + txt(0, by + 44, 'swap 为 0', 't');
    o += `<rect x="${x0}" y="${by}" width="${sx(LIMIT) - x0}" height="${bh}" fill="var(--sea)" stroke="var(--ink-3)"/>`;
    o += `<rect x="${sx(LIMIT)}" y="${by}" width="${sx(56) - sx(LIMIT)}" height="${bh}" fill="${f.hatch}"/>`;
    o += `<line x1="${sx(LIMIT)}" x2="${sx(LIMIT)}" y1="${by - 12}" y2="${by + bh + 6}" stroke="${s.end === 'oom' ? 'var(--bad)' : 'var(--ink)'}" stroke-width="2"/>`;
    o += txt(sx(LIMIT), by - 18, '上限', 't', { a: 'middle' });
    // 解释器自身 + 每块 10 MB
    const chunk = (a, b, label, fill, st) => `<rect x="${sx(a) + 1}" y="${by + 4}" width="${sx(b) - sx(a) - 2}" height="${bh - 8}" fill="${fill}" stroke="${st}"/>` + (label ? txt((sx(a) + sx(b)) / 2, by + bh / 2 + 5, label, 's', { a: 'middle', f: 'var(--ink)' }) : '');
    o += chunk(0, BASE, '', 'var(--land-line)', 'none');
    if (!N) o += txt(x0, by + bh + 18, '解释器自身，示意', 's', { f: 'var(--ink-3)' });
    for (let i = 0; i < s.n; i++) o += chunk(BASE + i * 10, BASE + (i + 1) * 10, (i + 1) * 10 + ' MB', 'var(--land)', 'var(--land-line)');
    if (s.end === 'oom') o += chunk(BASE + s.n * 10, LIMIT, '', 'none', 'var(--bad)').replace('stroke="var(--bad)"', 'stroke="var(--bad)" stroke-dasharray="4 3"');
    sweepW = sx(LIMIT) - x0 - 4;
    if (s.sweep) o += `<g data-sweep opacity="0"><line x1="${x0 + 2}" x2="${x0 + 2}" y1="${by - 4}" y2="${by + bh + 4}" stroke="var(--route)" stroke-width="2"/></g>`;
    // 进程本身
    const py = by + bh + (N ? 30 : 48);
    o += txt(x0, py, 'python3', 'm', { w: 500, f: s.end ? 'var(--ink-3)' : 'var(--ink)', x: s.end ? 'text-decoration="line-through"' : '' });
    o += txt(x0 + 74, py, s.end ? '已结束' : s.forkErr ? '活着，fork 失败了' : '活着，还在申请', 't', { f: s.end ? 'var(--bad)' : undefined });
    if (s.sweep && !N && W - sx(LIMIT) > 170) o += txt(sx(LIMIT) + 12, by + bh / 2 + 5, '回收：没有可丢的页', 't', { f: 'var(--route)' });
    // 三处痕迹
    const ty = py + (N ? 34 : 44), rows = [
      ['退出码', T.exit ?? '—', T.exit ? '128 + 9，被 SIGKILL 结束' : ''],
      ['memory.events oom_kill', T.oomKill, T.oomKill ? '比之前 +1' : '没变'],
      ['内核日志', T.log ? 'Memory cgroup out of memory' : '—', T.log ? 'Killed process (python3)' : ''],
      ['fork 返回', T.errno ?? '—', T.errno ? '不是内存不够' : ''],
    ];
    o += `<line x1="0" x2="${W}" y1="${ty - 22}" y2="${ty - 22}" stroke="var(--rule)"/>`;
    rows.forEach(([k, v, d], i) => {
      const y = ty + i * (N ? 46 : 28), on = v !== '—' && v !== 0;
      o += txt(0, y, k, 't') + txt(N ? 0 : 220, N ? y + 19 : y, String(v), 'm', { f: on ? 'var(--route)' : 'var(--ink-3)' });
      if (d) o += txt(N ? W : 560, y, d, 't', N ? { a: 'end' } : {});
    });
    f.draw(o, ty + rows.length * (N ? 46 : 28));
    bA.set({ disabled: !!s.end });
    bK.set({ disabled: !!s.end });
    bF.set({ disabled: !!s.end || s.forkErr });
    bR.set({ disabled: !s.n && !s.end && !s.forkErr });
    s.sweep = false;
  }
  draw();
  f.say('一个 python3 进程，组上限 50 MiB，swap 为 0。每次申请 10 MB 看看。');
  return { update() {}, destroy: () => f.destroy() };
}
