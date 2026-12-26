// raft-partition：五台断成两台和三台，旧领导者在少的那边。数据与课文实测一致：任期 3 到 4，第 14 到 16 条。
import { frame, css, txt } from './_kit.js';

const B = ['蓝', 3], R = ['红', 3], V = ['空', 4], G = ['绿', 4];
export const STEPS = [
  { btn: '', cut: false, logs: [[B], [B], [B], [B], [B]], roles: ['领导者', '跟随者', '跟随者', '跟随者', '跟随者'], term: [3, 3, 3, 3, 3], done: [14, 14, 14, 14, 14], say: '五台连在一起，n1 是任期 3 的领导者。第 14 条蓝已经提交。' },
  { btn: '拔掉 n1、n2 的网线', cut: true, logs: [[B], [B], [B], [B], [B]], roles: ['领导者', '跟随者', '跟随者', '跟随者', '跟随者'], term: [3, 3, 3, 3, 3], done: [14, 14, 14, 14, 14], say: '网络断成两半。这一刻谁都还不知道，n1 仍以为自己是领导者。' },
  { btn: '在 n1 上写红', cut: true, logs: [[B, R], [B, R], [B], [B], [B]], roles: ['领导者', '跟随者', '跟随者', '跟随者', '跟随者'], term: [3, 3, 3, 3, 3], done: [14, 14, 14, 14, 14], say: 'n1 和 n2 抄下了红，只有两台，凑不够三台。它是草稿，客户端等到超时。' },
  { btn: '三台那边选举', cut: true, logs: [[B, R], [B, R], [B, V], [B, V], [B, V]], roles: ['已退位', '跟随者', '领导者', '跟随者', '跟随者'], term: [3, 3, 4, 4, 4], done: [14, 14, 15, 15, 15], say: 'n3 当选，任期 4，先写下一条空记录。n1 联系不上多数派，自己退了下来。' },
  { btn: '在 n3 上写绿', cut: true, logs: [[B, R], [B, R], [B, V, G], [B, V, G], [B, V, G]], roles: ['已退位', '跟随者', '领导者', '跟随者', '跟随者'], term: [3, 3, 4, 4, 4], done: [14, 14, 16, 16, 16], say: '三台够了多数，绿写成了。两边的账本从第 15 条起不一样，但只有一边在往前走。' },
  { btn: '插回网线', cut: false, logs: [[B, V, G], [B, V, G], [B, V, G], [B, V, G], [B, V, G]], roles: ['跟随者', '跟随者', '领导者', '跟随者', '跟随者'], term: [4, 4, 4, 4, 4], done: [16, 16, 16, 16, 16], say: 'n1、n2 看到更大的任期，听从 n3。对账时第 15 条对不上，红被换掉。它从未提交，谁也没有被骗。' },
];

export default function mount(host, ctx = {}) {
  css('raft-partition', '');
  let k = 0;
  const f = frame(host, 'raft-partition', { label: '网络断开时两边的账本', render: draw, onSay: ctx.onSay });
  const next = f.btn('', () => { if (k < STEPS.length - 1) k++; f.say(STEPS[k].say); draw(true); });
  const again = f.btn('重来', () => { k = 0; f.say(STEPS[0].say); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, s = STEPS[k], prev = STEPS[Math.max(0, k - 1)];
    const x1 = N ? 122 : 290, cw = N ? Math.min(62, (W - x1 - 14) / 3 - 6) : (W - x1 - 38) / 3, gap = N ? 6 : 12, rh = 46, y0 = 42, split = s.cut ? 30 : 0;
    let o = '';
    for (let i = 0; i < 3; i++) o += txt(x1 + i * (cw + gap) + cw / 2, 20, `第 ${14 + i} 条`, 't', { a: 'middle' });
    const top = (i) => y0 + i * rh + (i > 1 ? split : 0) + 6;
    // 两边各自的框
    const box = (a, b, ok) => `<rect x="1" y="${top(a) - 6}" width="${W - 2}" height="${(b - a + 1) * rh + 4}" fill="none" stroke="${s.cut ? (ok ? 'var(--ok)' : 'var(--ink-3)') : 'var(--rule)'}" stroke-width="1.4"/>`;
    o += s.cut ? box(0, 1, false) + box(2, 4, true) : box(0, 4, true);
    if (s.cut) o += txt(W / 2, top(1) + rh + 13, '网络断开', 't', { a: 'middle', f: 'var(--bad)', w: 600 });
    s.logs.forEach((log, i) => {
      const y = top(i), lead = s.roles[i] === '领导者';
      o += txt(10, y + 23, `n${i + 1}`, 'm', { w: 600 });
      o += txt(N ? 34 : 50, y + 23, s.roles[i], 't', { f: lead ? 'var(--route)' : s.roles[i] === '已退位' ? 'var(--bad)' : 'var(--ink-2)', w: lead ? 600 : 400 });
      o += txt(N ? 82 : 150, y + 23, N ? `t${s.term[i]}` : `任期 ${s.term[i]}`, 't', { f: 'var(--ink-2)' });
      for (let j = 0; j < 3; j++) {
        const e = log[j], x = x1 + j * (cw + gap), was = prev.logs[i][j];
        if (!e) { o += `<rect x="${x}" y="${y + 2}" width="${cw}" height="${rh - 14}" fill="none" stroke="var(--rule)" stroke-dasharray="3 4"/>`; continue; }
        const done = 14 + j <= s.done[i], isNew = hot && (!was || was[0] !== e[0]);
        const fill = { 蓝: 'var(--shoal-2)', 红: 'var(--route-wash)', 空: 'var(--sea)', 绿: 'var(--land)' }[e[0]];
        o += `<g${isNew ? ' data-new' : ''}><rect x="${x}" y="${y + 2}" width="${cw}" height="${rh - 14}" fill="${fill}" stroke="${done ? 'var(--ok)' : 'var(--ink-3)'}" stroke-width="${done ? 2 : 1.3}"${done ? '' : ' stroke-dasharray="6 3"'}/>` + txt(x + cw / 2, y + 23, N ? `${e[0]} t${e[1]}` : `${e[0]}，任期 ${e[1]}`, 't', { a: 'middle', f: 'var(--ink)' }) + '</g>';
      }
    });
    const yb = y0 + 5 * rh + split + 30;
    o += `<rect x="1" y="${yb - 12}" width="22" height="14" fill="none" stroke="var(--ok)" stroke-width="2"/>` + txt(30, yb, '已提交', 't') + `<rect x="98" y="${yb - 12}" width="22" height="14" fill="none" stroke="var(--ink-3)" stroke-dasharray="6 3"/>` + txt(127, yb, '草稿', 't');
    f.draw(o, yb + 8);
    if (hot) f.svg.querySelectorAll('[data-new]').forEach((e) => f.anim(e, [{ opacity: 0, transform: 'translateX(-18px)' }, { opacity: 1, transform: 'none' }], { duration: 450 }));
    const last = k === STEPS.length - 1;
    next.set({ text: last ? '到这里为止' : STEPS[k + 1].btn, disabled: last });
    again.set({ disabled: k === 0 });
  }
  draw();
  f.say(STEPS[0].say);
  return { update() {}, destroy: () => f.destroy() };
}
