// shim-task：业务进程的父进程是 shim，不是 containerd。容器记录和 Task 是两本账，一本空了另一本还在。
import { frame, css, txt } from './_kit.js';

export const init = () => ({ cd: 812, app: 'running', task: true, record: true, flash: null });
// containerd 重启：shim 和业务进程都不受影响
export function restartContainerd(s) { s.cd += 37; s.flash = 'cd'; return s.app; }
export function appExit(s) { if (s.app !== 'running') return false; s.app = 'stopped'; s.flash = 'app'; return true; }
export function taskDelete(s) { if (!s.task || s.app === 'running') return false; s.task = false; s.app = 'gone'; s.flash = 'task'; return true; }
export function containerRm(s) { if (s.task) return false; s.record = false; s.flash = 'rec'; return true; }
export const lists = (s) => ({ containers: s.record ? ['lab'] : [], tasks: s.task ? [['lab', s.app === 'running' ? 'RUNNING' : 'STOPPED']] : [] });

export default function mount(host, ctx = {}) {
  css('shim-task', '');
  let s = init();
  const f = frame(host, 'shim-task', { label: '进程树与 containers、tasks 两本账', render: draw, onSay: ctx.onSay });
  f.btn('重启 containerd', () => { restartContainerd(s); f.say('containerd 换了个 PID，shim 和业务进程原地不动。它们的父进程本来就不是 containerd，重启后它再连回 shim 就行。'); draw(); });
  f.btn('业务进程退出', () => { f.say(appExit(s) ? '进程退出了，Task 变成 STOPPED。shim 还在，替你收着退出状态。' : '业务进程已经不在跑了。'); draw(); });
  f.btn('ctr task delete', () => { f.say(taskDelete(s) ? 'Task 删掉了，tasks ls 里查不到 lab。可 containers 那本账里它还在：Spec、Runtime、SnapshotKey 一样不少。' : s.app === 'running' ? 'Task 还在跑，先让它退出。' : 'Task 已经没了。'); draw(); });
  f.btn('ctr containers rm', () => { f.say(containerRm(s) ? '这次连容器记录也删了，两本账都空了。' : '还有 Task 挂着，先删 Task。'); draw(); });
  f.btn('重来', () => { s = init(); f.say('containerd 管着一个容器 lab，它的进程由 shim 带着。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, top = 26, rh = N ? 46 : 52, tw = N ? W : W * 0.52;
    let o = txt(0, 16, 'ps --forest（PID 为示意）', 'h');
    const L = lists(s);
    const node = (lvl, y, name, sub, st) => {
      const x = lvl * (N ? 22 : 34), w = tw - x - 4, dead = st === 'gone', hot = s.flash && st === s.flash;
      return (lvl ? `<path d="M${x - (N ? 14 : 22)} ${y - rh + 30}V${y + 18}H${x}" fill="none" stroke="var(--ink-3)"/>` : '') +
        `<rect x="${x}" y="${y}" width="${w}" height="${rh - 12}" rx="2" fill="${dead ? 'none' : 'var(--sea)'}" stroke="${hot ? 'var(--route)' : dead ? 'var(--ink-3)' : 'var(--ink-3)'}"${dead ? ' stroke-dasharray="4 4"' : ''} stroke-width="${hot ? 2 : 1}"/>` +
        txt(x + 10, y + (rh - 12) / 2 + 5, name, 'm', { z: N ? 12 : 13, f: dead ? 'var(--ink-3)' : 'var(--ink)' }) + (sub ? txt(x + w - 10, y + (rh - 12) / 2 + 5, sub, 's', { a: 'end', f: hot ? 'var(--route)' : undefined }) : '');
    };
    const y0 = top + 12;
    o += node(0, y0, '1 systemd', '', '');
    o += node(1, y0 + rh, `${s.cd} containerd`, s.flash === 'cd' ? '刚重启' : '', 'cd');
    o += node(1, y0 + 2 * rh, N ? '2301 shim-runc-v2' : '2301 containerd-shim-runc-v2 -id sb-1', '', '');
    o += node(2, y0 + 3 * rh, '2320 pause', N ? '' : 'sandbox', '');
    o += node(2, y0 + 4 * rh, s.app === 'gone' ? 'lab-worker（已回收）' : s.app === 'stopped' ? 'lab-worker <defunct>' : '2344 lab-worker', s.app === 'running' ? (N ? '' : 'Task 的 PID') : s.app === 'stopped' ? '等 shim 收' : '', s.app === 'gone' ? 'gone' : 'app');
    const treeH = y0 + 5 * rh;
    // 两本账
    const bx = N ? 0 : tw + 40, by = N ? treeH + 30 : top + 12, bw = N ? (W - 16) / 2 : (W - bx - 16) / 2;
    [['containers', 'ctr containers ls', L.containers.map((c) => [c, 'Spec · SnapshotKey']), 'rec'], ['tasks', 'ctr tasks ls', L.tasks.map(([c, st]) => [c, st]), 'task']].forEach(([k, cmd, rows, fl], i) => {
      const x = bx + i * (bw + 16), hot = s.flash === fl;
      o += `<rect x="${x}" y="${by}" width="${bw}" height="${N ? 118 : 150}" fill="${k === 'containers' ? 'var(--land)' : 'var(--shoal-2)'}" stroke="${hot ? 'var(--route)' : 'var(--rule)'}" stroke-width="${hot ? 2 : 1}"/>`;
      o += txt(x + 10, by + 22, cmd, 's', { f: 'var(--ink)', z: N ? 11.5 : 12 });
      o += txt(x + 10, by + 40, k === 'containers' ? '元数据，存在库里' : '正在跑的进程', 't', { z: N ? 11.5 : 13 });
      if (!rows.length) o += txt(x + 10, by + 74, '（空）', 'm', { f: 'var(--ink-3)' });
      rows.forEach(([a, b]) => { o += txt(x + 10, by + 74, a, 'm', { w: 500 }) + txt(x + 10, by + 94, b, 's', { f: b === 'RUNNING' ? 'var(--ok)' : b === 'STOPPED' ? 'var(--warn)' : undefined }); });
    });
    const fy = Math.max(treeH, by + (N ? 118 : 150)) + 22;
    o += txt(0, fy, N ? 'shim 参数指向 sandbox ID 为实测' : '实测：Task PID 与容器 PID 一致，shim 的 -id 参数是 sandbox ID，不是业务容器 ID', 's', { f: 'var(--ink-3)', z: N ? 11.5 : 12 });
    f.draw(o, fy + 8);
    s.flash = null;
  }
  draw();
  f.say('containerd 管着一个容器 lab，它的进程由 shim 带着。先重启 containerd 看看。');
  return { update() {}, destroy: () => f.destroy() };
}
