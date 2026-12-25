// pids-limit：pids 控制器数的是任务，线程也算。一个进程带三个线程，占四个名额。
import { frame, css, txt } from './_kit.js';

export const MAX = 5;
export const init = () => ({ ps: [{ n: 'worker', t: 1 }], fail: null });
export const current = (s) => s.ps.reduce((a, p) => a + p.t, 0);
export const procs = (s) => s.ps.length;
// 新任务先要拿到名额；没有就 EAGAIN。
function want(s, what) {
  if (current(s) >= MAX) { s.fail = what; return false; }
  s.fail = null;
  return true;
}
export function addThread(s) { if (!want(s, 'thread')) return 'EAGAIN'; s.ps[0].t++; return 'ok'; }
export function fork(s) { if (!want(s, 'fork')) return 'EAGAIN'; s.ps.push({ n: '子进程', t: 1 }); return 'ok'; }
export function runPs(s) { if (!want(s, 'ps')) return 'EAGAIN'; s.ps.push({ n: 'ps', t: 1, brief: 1 }); return 'ok'; }
export function psDone(s) { s.ps = s.ps.filter((p) => !p.brief); }
export function joinThread(s) { s.fail = null; if (s.ps[0].t > 1) s.ps[0].t--; }

export default function mount(host, ctx = {}) {
  css('pids-limit', '');
  let s = init();
  const f = frame(host, 'pids-limit', { label: `pids.max=${MAX} 的名额`, render: draw, onSay: ctx.onSay });
  const no = (w) => f.say(`${w}失败：fork: retry: Resource temporarily unavailable。${MAX} 个名额已经被占满，cgroup.procs 却还没几行。`);
  f.btn('加一个线程', () => { addThread(s) === 'EAGAIN' ? no('创建线程') : f.say(`worker 还是一个进程，cgroup.procs 仍是 ${procs(s)} 行，可 pids.current 变成了 ${current(s)}。`); draw(); });
  f.btn('fork 子进程', () => { fork(s) === 'EAGAIN' ? no('fork ') : f.say('子进程占一个名额，和一个线程一样多。'); draw(); });
  f.btn('在组里跑 ps', () => {
    if (runPs(s) === 'EAGAIN') { f.say('连 ps 都起不来。在组里看问题的命令自己也要一个名额，所以要从组外观察。'); draw(); return; }
    f.say('ps 运行的这一会儿，它自己也占着一个名额，跑完才还回来。');
    draw();
    f.seq([() => {}, () => { psDone(s); draw(); }], 1400);
  });
  f.btn('结束一个线程', () => { joinThread(s); f.say(`线程 join 之后名额立刻还回来，pids.current=${current(s)}。`); draw(); });
  f.btn('重来', () => { f.stop(); s = init(); f.say('一个单线程进程，pids.current=1。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, x0 = N ? 0 : 150, slotW = N ? (W - 4 * 6) / MAX : Math.min(150, (W - x0 - 40 - 4 * 12) / MAX), gap = N ? 6 : 12, sy = N ? 56 : 52, sh = N ? 58 : 66;
    let o = N ? txt(0, 18, `pids.max = ${MAX}`, 'm', { w: 500 }) : txt(0, sy + 28, `pids.max = ${MAX}`, 'm', { w: 500 }) + txt(0, sy + 50, '每格一个任务', 't');
    const sx = (i) => x0 + i * (slotW + gap);
    // 把任务铺进格子
    const slots = [];
    s.ps.forEach((p, pi) => { for (let t = 0; t < p.t; t++) slots.push({ pi, label: p.n, sub: t === 0 ? (p.brief ? '运行中' : '主线程') : `线程 ${t + 1}`, brief: p.brief }); });
    for (let i = 0; i < MAX; i++) {
      const sl = slots[i];
      o += `<rect x="${sx(i)}" y="${sy}" width="${slotW}" height="${sh}" rx="2" fill="${sl ? (sl.brief ? 'var(--route-wash)' : 'var(--land)') : 'none'}" stroke="${sl ? (sl.brief ? 'var(--route)' : 'var(--land-line)') : 'var(--ink-3)'}"${sl ? '' : ' stroke-dasharray="4 4"'}/>`;
      if (sl) o += txt(sx(i) + 10, sy + 25, sl.label, 'm', { w: 500, z: N ? 12 : 13 }) + txt(sx(i) + 10, sy + 45, sl.sub, 't', { z: N ? 12 : 13 });
      else o += txt(sx(i) + slotW / 2, sy + sh / 2 + 5, '空', 't', { a: 'middle', f: 'var(--ink-3)' });
    }
    // 同一进程的格子用括号圈起来
    let i0 = 0;
    s.ps.forEach((p) => {
      const a = sx(i0), b = sx(i0 + p.t - 1) + slotW, y = sy - 10;
      o += `<path d="M${a} ${y + 6}V${y}H${b}V${y + 6}" fill="none" stroke="var(--ink-2)" stroke-width="1.2"/>`;
      if (p.t > 1) o += txt((a + b) / 2, y - 6, `一个进程，${p.t} 个任务`, 't', { a: 'middle', f: 'var(--ink)' });
      i0 += p.t;
    });
    // 失败的那次申请
    let y = sy + sh + 24;
    if (s.fail) {
      const fx = N ? 0 : x0, fw = N ? W : slotW * 2 + gap;
      o += `<rect x="${fx}" y="${y}" width="${fw}" height="34" rx="2" fill="none" stroke="var(--bad)" stroke-dasharray="4 3"/>`;
      o += txt(fx + 10, y + 22, `${{ thread: '新线程', fork: '新进程', ps: 'ps' }[s.fail]}：EAGAIN`, 'm', { f: 'var(--bad)' });
      y += 34;
    }
    // 读数：同一时刻的两种数法
    const ry = y + 34, rows = [['cgroup.procs', `${procs(s)} 行`], ['cgroup.threads', `${current(s)} 行`], ['pids.current', String(current(s))]];
    o += `<line x1="0" x2="${W}" y1="${ry - 24}" y2="${ry - 24}" stroke="var(--rule)"/>`;
    rows.forEach(([k, v], i) => {
      const x = N ? 0 : x0 + i * Math.min(230, (W - x0) / 3), yy = N ? ry + i * 24 : ry;
      o += txt(x, yy, k, 't') + txt(x + (N ? 130 : 120), yy, v, 'm', { f: k === 'cgroup.procs' ? 'var(--ink)' : 'var(--route)' });
    });
    const ny = N ? ry + 3 * 24 + 4 : ry + 30;
    o += txt(0, ny, '实测：1 个进程加 3 个线程时，procs 1 行、threads 4 行、pids.current=4', 's', { f: 'var(--ink-3)', z: N ? 11.5 : 12 });
    if (N) o = o.replace('实测：1 个进程加 3 个线程时，procs 1 行、threads 4 行、pids.current=4', '实测：1 进程 + 3 线程 → pids.current=4');
    f.draw(o, ny + 10);
  }
  draw();
  f.say('一个单线程进程，pids.current=1。给它加几个线程试试。');
  return { update() {}, destroy: () => f.destroy() };
}
