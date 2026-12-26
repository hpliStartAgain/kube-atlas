// ns-handles：登记表 → nsproxy → Namespace。每按一次，走 unshare、改名、fork、setns 中的一步。
import { frame, css, txt } from './_kit.js';

export const HOST_UTS = 4026537047, NEW_UTS = 4026537127;
// 每一步之后的状态。procs：进程名与它指向的 nsproxy；px：nsproxy 的 uts 指针（0 旧 1 新）；name：两份主机名
export const STEPS = [
  { btn: '', procs: [['bash', '宿主机的终端', 0], ['bash', '另一个终端', 0]], px: [0], name: ['node-1', null],
    say: '两个 bash 的登记表指向同一个 nsproxy，也就指向同一份主机名。谁改，两边都变。' },
  { btn: '在第二个 bash 里 unshare --uts', procs: [['bash', '宿主机的终端', 0], ['bash', '4174168', 1]], px: [0, 1], name: ['node-1', 'node-1'],
    say: '内核新建一个 nsproxy，只有 uts 指向新的一份，其余几项仍指向原来的。新的一份是照抄的，所以名字暂时相同。' },
  { btn: '执行 hostname notes-a', procs: [['bash', '宿主机的终端', 0], ['bash', '4174168', 1]], px: [0, 1], name: ['node-1', 'notes-a'],
    say: '改名改的是自己指着的那一份。宿主机的终端指着另一份，还是 node-1。' },
  { btn: '生一个孩子 sleep', procs: [['bash', '宿主机的终端', 0], ['bash', '4174168', 1], ['sleep', '4174274', 1]], px: [0, 1], name: ['node-1', 'notes-a'],
    say: 'fork 照原样复制登记表，孩子和父亲指向同一个 nsproxy。容器里的后代就是这样自动留在里面的。' },
  { btn: '从宿主机 nsenter --uts', procs: [['bash', '宿主机的终端', 0], ['bash', '4174168', 1], ['sleep', '4174274', 1], ['hostname', '从外面进来', 2]], px: [0, 1, 1], name: ['node-1', 'notes-a'],
    say: 'setns 不新建空间，只把自己的 uts 指针换到已有的那一份。它是从宿主机来的，于是也答 notes-a。' },
];
export const answer = (k, i) => { const s = STEPS[k]; return s.name[s.px[s.procs[i][2]]]; };

export default function mount(host, ctx = {}) {
  css('ns-handles', '');
  let k = 0;
  const f = frame(host, 'ns-handles', { label: '进程登记表经过 nsproxy 指向各个 Namespace', render: draw, onSay: ctx.onSay });
  const next = f.btn('', () => { if (k < STEPS.length - 1) k++; f.say(STEPS[k].say); draw(true); });
  const again = f.btn('重来', () => { k = 0; f.say(STEPS[0].say); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, s = STEPS[k];
    const pw = N ? 104 : 210, nw = N ? 74 : 170, uw = N ? 112 : 260, px = 0, nx = N ? pw + 22 : (W - uw - pw - nw) / 2 + pw, ux = W - uw;
    const rh = N ? 62 : 68, top = 34, H = top + 4 * rh + 12;
    let o = txt(px, 16, N ? '进程' : '进程的登记表', 't') + txt(nx, 16, 'nsproxy', 's') + txt(ux, 16, 'Namespace', 's');
    const py = (i) => top + i * rh, ny = (i) => top + i * (N ? 84 : 92), uy = [top, top + (N ? 84 : 92)];
    const oy = top + (N ? 178 : 194);
    const nh = N ? 64 : 66;
    // 线先画
    s.procs.forEach((p, i) => {
      const y1 = py(i) + 23, y2 = ny(p[2]) + nh / 2, a = hot && i === s.procs.length - 1 && k !== 2;
      o += `<path d="M${px + pw} ${y1}C${px + pw + (nx - px - pw) / 2} ${y1} ${nx - (nx - px - pw) / 2} ${y2} ${nx - 2} ${y2}" fill="none" stroke="${p[2] ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="1.6" marker-end="${f.arrow(p[2] ? 'route' : 'ink-3')}"${a ? ' data-new' : ''}/>`;
    });
    s.px.forEach((u, i) => {
      const y1 = ny(i) + 17, y2 = uy[u] + 24 + (i === 2 ? 14 : 0), m = (ux - nx - nw) / 2;
      o += `<path d="M${nx + nw} ${y1}C${nx + nw + m} ${y1} ${ux - m} ${y2} ${ux - 2} ${y2}" fill="none" stroke="${u ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="1.8" marker-end="${f.arrow(u ? 'route' : 'ink-3')}"/>`;
      const y3 = ny(i) + nh - 14, y4 = oy + 14 + i * 8;
      o += `<path d="M${nx + nw} ${y3}C${nx + nw + m} ${y3} ${ux - m} ${y4} ${ux - 2} ${y4}" fill="none" stroke="var(--ink-3)" stroke-width="1" stroke-dasharray="4 4"/>`;
    });
    s.procs.forEach((p, i) => {
      const y = py(i), inn = s.px[p[2]] === 1;
      o += `<rect x="${px}" y="${y}" width="${pw}" height="46" fill="var(--sea)" stroke="${inn ? 'var(--route)' : 'var(--ink-3)'}"/>`;
      o += txt(px + 10, y + 19, p[0], 'm', { w: 500 }) + txt(px + 10, y + 37, p[1], 't', { z: N ? 12 : 13 });
      if (!N) o += txt(px + pw - 10, y + 19, `答 ${answer(k, i)}`, 't', { a: 'end', f: inn ? 'var(--route)' : undefined });
    });
    s.px.forEach((u, i) => {
      const y = ny(i);
      o += `<rect x="${nx}" y="${y}" width="${nw}" height="${nh}" fill="var(--land)" stroke="${u ? 'var(--route)' : 'var(--ink-3)'}"/><line x1="${nx}" x2="${nx + nw}" y1="${y + nh / 2 + 2}" y2="${y + nh / 2 + 2}" stroke="var(--rule)"/>`;
      o += txt(nx + 10, y + 22, N ? 'uts' : 'uts_ns', 's', { f: 'var(--ink)' }) + txt(nx + 10, y + nh - 10, N ? '其余' : '其余几个指针', 't');
    });
    s.name.forEach((n, i) => {
      if (n == null) return;
      const y = uy[i];
      o += `<g${hot && ((k === 1 && i) || (k === 2 && i)) ? ' data-new' : ''}><rect x="${ux}" y="${y}" width="${uw}" height="56" fill="${i ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${i ? 'var(--route)' : 'var(--ink-3)'}"/>`;
      o += txt(ux + 10, y + 23, N ? n : `主机名 ${n}`, N ? 'm' : 'm', { w: 600 }) + txt(ux + 10, y + 43, `${N ? '' : 'uts:'}[${i ? NEW_UTS : HOST_UTS}]`, 's') + '</g>';
    });
    o += `<rect x="${ux}" y="${oy}" width="${uw}" height="${N ? 62 : 52}" fill="var(--sea)" stroke="var(--rule)"/>` + (N ? txt(ux + 10, oy + 26, '挂载、网络、', 't') + txt(ux + 10, oy + 46, '编号等，仍共用', 't') : txt(ux + 12, oy + 31, '挂载、网络、进程编号等，仍然共用', 't'));
    f.draw(o, H);
    if (hot) f.svg.querySelectorAll('[data-new]').forEach((e) => f.anim(e, [{ opacity: 0 }, { opacity: 1 }], { duration: 600 }));
    const last = k === STEPS.length - 1;
    next.set({ text: last ? '到这里为止' : STEPS[k + 1].btn, disabled: last });
    again.set({ disabled: k === 0 });
  }
  draw();
  f.say(STEPS[0].say);
  return { update() {}, destroy: () => f.destroy() };
}
