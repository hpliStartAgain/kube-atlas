// ns-handles：七类 Namespace 各自独立。user、cgroup 共用，不代表其他几类也没分开。
import { frame, css, txt } from './_kit.js';

export const TYPES = ['cgroup', 'ipc', 'mnt', 'net', 'pid', 'user', 'uts'];
// 历史对照：ipc/mnt/net/pid/uts 不同，user/cgroup 相同
export const init = () => ({ shared: { cgroup: true, user: true, ipc: false, mnt: false, net: false, pid: false, uts: false }, hostname: null, pick: null });
// 宿主初始空间的 inode（示意，常见取值）
const INO = { cgroup: 4026531835, ipc: 4026531839, mnt: 4026531840, net: 4026531992, pid: 4026531836, user: 4026531837, uts: 4026531838 };
export const inode = (s, t, side) => (s.shared[t] || side === 'L' ? INO[t] : 4026532200 + TYPES.indexOf(t));
const MEAN = {
  cgroup: ['/proc/self/cgroup 显示宿主视角的完整路径。限额照样能设，那是 cgroup 控制器本身的事。', '/proc/self/cgroup 只显示自己子树里的路径。'],
  ipc: ['System V 共享内存和消息队列跟宿主是同一套。', '共享内存、消息队列各用各的。'],
  mnt: ['挂载和卸载会直接改到宿主的挂载表。', '挂载表各自一份。'],
  net: ['看见的是宿主的网卡、路由和端口。', '有自己的网卡、路由和端口。'],
  pid: ['ps 能看见宿主上的全部进程。', '进程编号从 1 重新数。'],
  user: ['容器里的 UID 999 就是宿主上的 UID 999，没有映射。', 'UID 可以映射，比如容器里的 0 对应宿主上的 100000。'],
  uts: ['改主机名会改到宿主。', '主机名各是各的。'],
};
export function toggle(s, t) { s.shared[t] = !s.shared[t]; s.pick = t; s.hostname = null; return s.shared[t]; }
// 在容器里 sethostname：共用 uts 时宿主也变
export function setHost(s) { s.hostname = { inside: 'atlas-uts', outside: s.shared.uts ? 'atlas-uts' : '原主机名' }; return s.hostname; }
export const meaning = (t, shared) => MEAN[t][shared ? 0 : 1];

export default function mount(host, ctx = {}) {
  css('ns-handles', '');
  let s = init();
  const f = frame(host, 'ns-handles', { label: '两个进程的七类 Namespace 句柄', tap, render: draw, onSay: ctx.onSay });
  function tap(t) {
    const sh = toggle(s, t);
    f.say(`${t} ${sh ? '改成共用' : '改成分开'}：${meaning(t, sh)}其他六类一根线都没动。`);
    draw();
  }
  f.btn('在容器里改主机名', () => {
    const h = setHost(s);
    f.say(s.shared.uts ? 'uts 是共用的，宿主的主机名也跟着变了。' : `容器里变成 ${h.inside}，宿主还是原来的名字。只有 uts 这一类管主机名。`);
    draw();
  });
  f.btn('回到历史对照', () => { s = init(); f.say('历史对照：ipc、mnt、net、pid、uts 不同，user、cgroup 相同。点任意一行改改看。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, top = N ? 64 : 62, rh = N ? 36 : 42;
    const lx = N ? 62 : 230, rx = W - (N ? 68 : 230), mid = (lx + rx) / 2;
    let o = '';
    // 两个进程
    const proc = (x, name, sub, hn, a) => txt(x, 18, name, 'h', { a }) + txt(x, 38, sub, 't', { a }) + (hn ? txt(x, top + 7 * rh + 18, `hostname: ${hn}`, 's', { a, f: hn === 'atlas-uts' ? 'var(--route)' : undefined }) : '');
    o += proc(N ? 0 : lx, '宿主上的 shell', N ? '' : '/proc/self/ns/*', s.hostname?.outside, N ? 'start' : 'end');
    o += proc(N ? W : rx, 'lab-worker', N ? '' : '/proc/<pid>/ns/*', s.hostname?.inside, N ? 'end' : 'start');
    TYPES.forEach((t, i) => {
      const y = top + i * rh + rh / 2, sh = s.shared[t], sel = s.pick === t;
      const c = sel ? 'var(--route)' : 'var(--ink-3)', sw = sel ? 2 : 1.3;
      let g = `<rect class="fk-f" x="${N ? 0 : lx - 80}" y="${y - rh / 2 + 3}" width="${N ? W : rx - lx + 160}" height="${rh - 6}" rx="2" fill="${sel ? 'var(--route-wash)' : 'transparent'}" stroke="${sel ? 'var(--route)' : 'transparent'}"/>`;
      if (sh) {
        g += `<path d="M${lx} ${y}H${mid - 14}M${mid + 14} ${y}H${rx}" stroke="${c}" stroke-width="${sw}"/><circle cx="${mid}" cy="${y}" r="12" fill="var(--land)" stroke="var(--land-line)"/>`;
      } else {
        const a = lx + (mid - lx) * 0.55, b = rx - (rx - mid) * 0.55;
        g += `<path d="M${lx} ${y}H${a - 10}M${b + 10} ${y}H${rx}" stroke="${c}" stroke-width="${sw}"/><circle cx="${a}" cy="${y}" r="9" fill="var(--sea)" stroke="var(--ink-2)"/><circle cx="${b}" cy="${y}" r="9" fill="var(--sea)" stroke="var(--ink-2)"/>`;
      }
      g += txt(lx - 12, y + 5, t, 'm', { w: 500, a: 'end' });
      if (!N) g += txt(lx + 8, y - 7, String(inode(s, t, 'L')), 's', { z: 11.5 }) + txt(rx - 8, y - 7, String(inode(s, t, 'R')), 's', { a: 'end', z: 11.5, f: sh ? undefined : 'var(--ink)' });
      g += txt(rx + 12, y + 5, sh ? '同一个' : '各自一个', 't', { f: sh ? 'var(--ink)' : undefined });
      o += f.hit(t, `${t}：${sh ? '共用' : '分开'}，按下切换`, g, sh);
    });
    // 端点竖线
    o += `<line x1="${lx}" x2="${lx}" y1="${top}" y2="${top + 7 * rh}" stroke="var(--ink-2)" stroke-width="2"/><line x1="${rx}" x2="${rx}" y1="${top}" y2="${top + 7 * rh}" stroke="var(--ink-2)" stroke-width="2"/>`;
    const fy = top + 7 * rh + (s.hostname ? 44 : 22);
    o += txt(0, fy, N ? '实心圆是共用的同一个对象。inode 为示意。' : '实心圆是两边共用的同一个 Namespace 对象，空心圆是各自的。inode 数值为示意。', 's', { f: 'var(--ink-3)' });
    f.draw(o, fy + 10);
  }
  draw();
  f.say('历史对照：ipc、mnt、net、pid、uts 不同，user、cgroup 相同。点任意一行改改看。');
  return { update() {}, destroy: () => f.destroy() };
}
