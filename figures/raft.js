// raft：论文图 8 的时序。旧任期的记录抄够半数也不能直接算提交，两种规矩走到不同的结局。
import { frame, css, txt } from './_kit.js';

const E1 = ['旧', 1], B = ['蓝', 2], R = ['红', 3], V = ['空', 4];
export const NAMES = ['甲', '乙', '丙', '丁', '戊'];
// logs：每台的账本；up：是否活着；leader；term；done：已提交到第几条；lost：被改掉的格子
export const COMMON = [
  { btn: '', logs: [[E1], [E1], [E1], [E1], [E1]], leader: null, term: 1, down: [], done: 1, say: '五台机器，第 1 条大家都有，已经提交。每格写着内容和它的任期。' },
  { btn: '第一幕：甲写下蓝', logs: [[E1, B], [E1, B], [E1], [E1], [E1]], leader: 0, term: 2, down: [], done: 1, say: '甲是任期 2 的领导者，把蓝写在第 2 条，刚抄给乙。只有两台，还是草稿。' },
  { btn: '第二幕：甲断电，戊当选', logs: [[E1, B], [E1, B], [E1], [E1], [E1, R]], leader: 4, term: 3, down: [0], done: 1, say: '戊得到丙、丁和自己三票，它们都没见过蓝。戊把红写在第 2 条，还没发出去。' },
  { btn: '第三幕：戊断电，甲回来', logs: [[E1, B], [E1, B], [E1, B], [E1], [E1, R]], leader: 0, term: 4, down: [4], done: 1, say: '甲在任期 4 重新当选，把手里的蓝继续发给丙。现在三台有蓝，过半数了。算不算提交？' },
];
export const RULE = {
  count: [
    { btn: '数够了，算提交', logs: COMMON[3].logs, leader: 0, term: 4, down: [4], done: 2, say: '甲数了数，三台都有，于是告诉客户端，蓝写好了。' },
    { btn: '第四幕：甲断电，戊参选', logs: COMMON[3].logs, leader: 4, term: 5, down: [0], done: 2, votes: [1, 2, 3, 4], say: '戊最后一条是任期 3，乙和丙的是任期 2，任期大的算更新，所以都投给它。' },
    { btn: '戊用自己的账覆盖', logs: [[E1, B], [E1, R], [E1, R], [E1, R], [E1, R]], leader: 4, term: 5, down: [0], done: 2, bad: true, say: '答应过客户端的蓝没有了。这样的规矩不能用。' },
  ],
  own: [
    { btn: '先写一条自己任期的', logs: [[E1, B, V], [E1, B, V], [E1, B, V], [E1], [E1, R]], leader: 0, term: 4, down: [4], done: 3, say: '甲写一条任期 4 的空记录，抄够三台，提交。前面的蓝跟着一起算数。' },
    { btn: '第四幕：甲断电，戊参选', logs: [[E1, B, V], [E1, B, V], [E1, B, V], [E1], [E1, R]], leader: null, term: 5, down: [0], done: 3, votes: [3, 4], refuse: [1, 2], say: '乙和丙最后一条是任期 4，比戊的 3 大，不投给它。戊只有两票，当不上，蓝安然无恙。' },
  ],
};

export default function mount(host, ctx = {}) {
  css('raft', '');
  let rule = 'count', k = 0;
  const seq = () => COMMON.concat(RULE[rule]);
  const f = frame(host, 'raft', { label: '五台机器的账本随时间的变化', render: draw, onSay: ctx.onSay });
  f.seg('提交的规矩', [['count', '数够半数'], ['own', '只数自己任期']], rule, (v) => { rule = v; k = Math.min(k, 3); f.say(seq()[k].say); draw(); });
  const next = f.btn('', () => { if (k < seq().length - 1) k++; f.say(seq()[k].say); draw(true); });
  const again = f.btn('重来', () => { k = 0; f.say(seq()[0].say); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, S = seq(), s = S[k], prev = S[Math.max(0, k - 1)];
    const x1 = N ? 118 : 250, cw = N ? Math.min(66, (W - x1 - 8) / 3 - 6) : (W - x1 - 26) / 3, gap = N ? 6 : 12, rh = N ? 46 : 48, y0 = 58;
    let o = txt(1, 18, `任期 ${s.term}`, 'h');
    for (let i = 0; i < 3; i++) o += txt(x1 + i * (cw + gap) + cw / 2, y0 - 12, `第 ${i + 1} 条`, 't', { a: 'middle', f: i < s.done ? 'var(--ok)' : 'var(--ink-3)' });
    NAMES.forEach((n, i) => {
      const y = y0 + i * rh, off = s.down.includes(i), lead = s.leader === i;
      const role = off ? '断电' : lead ? '领导者' : s.votes?.includes(i) ? (i === 4 ? '参选' : '投给戊') : s.refuse?.includes(i) ? '不投' : '跟随者';
      o += txt(1, y + 25, n, 'h', { f: off ? 'var(--ink-3)' : 'var(--ink)' });
      o += txt(N ? 28 : 40, y + 25, role, 't', { f: off ? 'var(--ink-3)' : lead ? 'var(--route)' : s.refuse?.includes(i) ? 'var(--ok)' : 'var(--ink-2)', w: lead ? 600 : 400 });
      for (let j = 0; j < 3; j++) {
        const e = s.logs[i][j], x = x1 + j * (cw + gap), was = prev.logs[i][j], isNew = hot && e && (!was || was[0] !== e[0]);
        if (!e) { o += `<rect x="${x}" y="${y + 4}" width="${cw}" height="${rh - 12}" fill="none" stroke="var(--rule)" stroke-dasharray="3 4"/>`; continue; }
        const over = s.bad && j === 1 && i > 0 && i < 3, fill = e[0] === '蓝' ? 'var(--shoal-2)' : e[0] === '红' ? 'var(--route-wash)' : 'var(--sea)', st = over ? 'var(--bad)' : e[0] === '蓝' ? 'var(--ink-2)' : e[0] === '红' ? 'var(--route)' : 'var(--ink-3)';
        o += `<g${isNew ? ' data-new' : ''}${off ? ' opacity=".45"' : ''}><rect x="${x}" y="${y + 4}" width="${cw}" height="${rh - 12}" fill="${fill}" stroke="${st}" stroke-width="${over ? 2.5 : 1.4}"/>` + txt(x + cw / 2, y + 26, N ? `${e[0]} ${e[1]}` : `${e[0]}，任期 ${e[1]}`, 't', { a: 'middle', f: 'var(--ink)' }) + '</g>';
      }
    });
    const yb = y0 + 5 * rh + 14;
    o += txt(1, yb, s.bad ? '已经答应过的第 2 条被改掉了' : `已提交到第 ${s.done} 条`, 't', { f: s.bad ? 'var(--bad)' : 'var(--ok)', w: 600 });
    f.draw(o, yb + 8);
    if (hot) f.svg.querySelectorAll('[data-new]').forEach((e) => f.anim(e, [{ opacity: 0, transform: 'translateX(-18px)' }, { opacity: 1, transform: 'none' }], { duration: 450 }));
    const last = k === S.length - 1;
    next.set({ text: last ? '到这里为止' : S[k + 1].btn, disabled: last });
    again.set({ disabled: k === 0 });
  }
  draw();
  f.say(COMMON[0].say);
  return { update() {}, destroy: () => f.destroy() };
}
