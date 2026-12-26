// container-idea：同一个进程，三样工具逐个加上去，内核给它的回答一条条改变，只有内核版本不变。
import { frame, css, txt } from './_kit.js';

export const init = () => ({ ns: false, cg: false, fs: false });
// 每一行：问题、普通进程得到的回答、加上工具以后的回答、由哪样工具改变
export const ASK = [
  ['我在哪台机器上？', 'node-1', 'notes-a', 'ns'],
  ['有哪些进程？', '宿主机上的全部', '3 个，1 号是 sh', 'ns'],
  ['8080 有人用吗？', '全机器只有一个', '自己这份还空着', 'ns'],
  ['内存能用多少？', '没有单独的上限', '最多 50 MiB', 'cg'],
  ['这是什么系统？', 'RHEL 9.6', 'Alpine 3.22', 'fs'],
  ['内核是哪一版？', '5.14', '5.14', null],
];
export const answers = (s) => ASK.map(([q, a, b, k]) => ({ q, a: k && s[k] ? b : a, changed: !!(k && s[k]) }));
export const isContainer = (s) => s.ns && s.cg && s.fs;
const SAY = {
  ns: ['加上 Namespace，主机名、进程列表和端口都换成了它自己的一份。内存和系统文件还没有变。', '去掉 Namespace，它又看见了整台机器。'],
  cg: ['加上 Cgroups，内存有了上限。它看见的东西不受影响，管的只是能用多少。', '去掉 Cgroups，它又可以把整台机器的内存吃光。'],
  fs: ['换上 rootfs，它打开的每个文件都来自那个 14 MB 的 Alpine 目录。', '拿掉 rootfs，它用的又是宿主机的文件。'],
};
const NAME = { ns: 'Namespace', cg: 'Cgroups', fs: 'rootfs' };
const DUTY = { ns: '看见什么', cg: '能用多少', fs: '文件从哪来' };

export default function mount(host, ctx = {}) {
  css('container-idea', '');
  let s = init();
  const f = frame(host, 'container-idea', { label: 'notes 向内核提问，三样工具怎样改变回答', render: draw, onSay: ctx.onSay });
  const bs = {};
  for (const k of ['ns', 'cg', 'fs']) bs[k] = f.btn('加上 ' + NAME[k], () => {
    s[k] = !s[k];
    f.say(isContainer(s) ? '三样都加上，它就是一个容器了。最后一行始终没变：回答问题的还是宿主机那一个内核。' : SAY[k][s[k] ? 0 : 1]);
    draw(k);
  });

  function draw(hot) {
    const N = !f.wide, W = f.W, rows = answers(s);
    const lw = N ? W : 250, tx = N ? 0 : lw + 56, tw = W - tx;
    let o = '';
    // 进程本身
    const ph = N ? 92 : 268, full = isContainer(s);
    o += `<rect x="1" y="8" width="${lw - 2}" height="${ph}" fill="var(--sea)" stroke="${full ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="${full ? 2.5 : 1.2}"/>`;
    o += txt(16, 36, 'notes 进程', 'h') + txt(lw - 16, 36, full ? '现在叫容器' : '普通进程', 't', { a: 'end', f: full ? 'var(--route)' : undefined });
    ['ns', 'cg', 'fs'].forEach((k, i) => {
      const w = N ? (lw - 32 - 16) / 3 : lw - 32, x = N ? 16 + i * (w + 8) : 16, y = N ? 50 : 60 + i * 68, h = N ? 38 : 56;
      o += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${s[k] ? 'var(--route-wash)' : 'none'}" stroke="${s[k] ? 'var(--route)' : 'var(--rule)'}"${s[k] ? '' : ' stroke-dasharray="4 4"'}/>`;
      if (N) o += txt(x + w / 2, y + 24, NAME[k], 's', { a: 'middle', f: s[k] ? 'var(--ink)' : 'var(--ink-3)' });
      else o += txt(x + 14, y + 24, NAME[k], 'm', { f: s[k] ? 'var(--ink)' : 'var(--ink-3)' }) + txt(x + 14, y + 44, DUTY[k], 't', { f: s[k] ? undefined : 'var(--ink-3)' });
    });
    // 问答表
    const top = N ? ph + 44 : 24, rh = N ? 40 : 41, ax = tx + (N ? tw * 0.42 : tw * 0.4);
    o += txt(tx, top, 'notes 问', 't') + txt(ax, top, '内核答', 't');
    rows.forEach((r, i) => {
      const y = top + 12 + i * rh, last = i === rows.length - 1;
      const g = r.changed && ASK[i][3] === hot;
      o += `<line x1="${tx}" x2="${W}" y1="${y}" y2="${y}" stroke="var(--rule)"/>`;
      if (r.changed) o += `<rect x="${ax - 10}" y="${y + 5}" width="${W - ax + 10}" height="${rh - 10}" fill="var(--route-wash)"${g ? ' data-hot' : ''}/>`;
      o += txt(tx, y + rh / 2 + 5, r.q, 't', { f: 'var(--ink)', z: 14 }) + txt(ax, y + rh / 2 + 5, r.a, 't', { f: last ? 'var(--ink-3)' : 'var(--ink)', z: 14, w: r.changed ? 600 : 400 });
      if (last) o += txt(W, y + rh / 2 + 5, '始终不变', 't', { a: 'end', f: 'var(--ink-3)' });
    });
    const yb = Math.max(ph + 8, top + 12 + rows.length * rh);
    // 唯一的内核
    o += `<rect x="1" y="${yb + 14}" width="${W - 2}" height="38" fill="${f.hatch}" opacity=".28"/><rect x="1" y="${yb + 14}" width="${W - 2}" height="38" fill="none" stroke="var(--ink-3)"/>`;
    o += `<rect x="${W / 2 - 112}" y="${yb + 20}" width="224" height="26" fill="var(--sea)"/>` + txt(W / 2, yb + 38, '宿主机内核 5.14，只有一个', 't', { a: 'middle', f: 'var(--ink)' });
    f.draw(o, yb + 58);
    f.svg.querySelectorAll('[data-hot]').forEach((e) => f.anim(e, [{ opacity: 0 }, { opacity: 1 }], { duration: 500 }));
    for (const k in bs) bs[k].set({ text: (s[k] ? '去掉 ' : '加上 ') + NAME[k] });
  }
  draw();
  f.say('一开始，它只是宿主机上的一个普通进程。逐个加上三样工具，看内核的回答哪些会变。');
  return { update() {}, destroy: () => f.destroy() };
}
