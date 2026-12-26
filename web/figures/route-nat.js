// route-nat：三种走法，规则开或关，看每一跳上包的源和目的怎样变。读数取自正文的抓包。
import { frame, css, txt } from './_kit.js';

const A = '198.51.100.11', B = '198.51.100.12', BR = '198.51.100.1', N1 = '192.0.2.14', N2 = '192.0.2.12';
// [从, 到, 源, 目的, 说明, 失败]
export const FLOWS = {
  out: { name: '出门', rule: 'MASQUERADE',
    on: [['a', 'h', A + ':40000', N2 + ':8080', 'notes-a 发出 SYN，交给网关 node-1。'], ['h', 'n', N1 + ':40000', N2 + ':8080', 'node-1 换上自己的源地址，记下这条连接，送出去。'], ['n', 'h', N2 + ':8080', N1 + ':40000', 'node-2 只认识 node-1，回答寄给它。'], ['h', 'a', N2 + ':8080', A + ':40000', 'node-1 照记录把目的地址改回来，notes-a 收到回答。']],
    off: [['a', 'h', A + ':59854', N2 + ':8080', 'notes-a 发出 SYN，交给网关 node-1。'], ['h', 'n', A + ':59854', N2 + ':8080', 'node-1 原样转出去，源地址还是容器的。'], ['n', 'g', N2 + ':8080', A + ':59854', 'node-2 不认识这个地址，把回答交给机房网关，从此没了下文。', 1]] },
  in: { name: '进门', rule: 'DNAT',
    on: [['n', 'h', N2 + ':45678', N1 + ':8080', 'node-2 访问 node-1 的 8080。'], ['h', 'a', N2 + ':45678', A + ':8080', '还没查路由，目的地址先换成 notes-a，于是转进容器网。'], ['a', 'h', A + ':8080', N2 + ':45678', 'notes-a 的回答不在本网段，交给网关 node-1。'], ['h', 'n', N1 + ':8080', N2 + ':45678', 'node-1 照记录把源地址改回来，node-2 认得这个回答。']],
    off: [['n', 'h', N2 + ':45678', N1 + ':8080', '没有规则，目的地就是 node-1 自己。它的 8080 没有人听，立即拒绝。', 1]] },
  hair: { name: '邻居互访', rule: '折返时换源',
    on: [['a', 'h', A + ':36524', N1 + ':8081', 'notes-a 访问 node-1 的 8081，其实是 notes-b。'], ['h', 'b', BR + ':36524', B + ':8080', '目的换成 notes-b，源也换成 node-1 在容器网里的地址。'], ['b', 'h', B + ':8080', BR + ':36524', 'notes-b 以为来客是 node-1，回答交给它。'], ['h', 'a', N1 + ':8081', A + ':36524', '两头的地址都改回来，notes-a 收到想要的回答。']],
    off: [['a', 'h', A + ':36510', N1 + ':8081', 'notes-a 访问 node-1 的 8081，其实是 notes-b。'], ['h', 'b', A + ':36510', B + ':8080', '只换了目的，来客仍写着 notes-a。'], ['b', 'a', B + ':8080', A + ':36510', 'notes-b 看来客同网段，经网桥直接送去。notes-a 不认识这个源地址，中止连接。', 1]] },
};

export default function mount(host, ctx = {}) {
  css('route-nat', '');
  let k = 'out', on = 'off', i = 0;
  const f = frame(host, 'route-nat', { label: '地址在每一跳上怎样变化', render: draw, onSay: ctx.onSay });
  f.seg('走法', Object.entries(FLOWS).map(([v, o]) => [v, o.name]), k, (v) => { k = v; i = 0; go(); });
  f.seg('规则', [['off', '没加'], ['on', '加上']], on, (v) => { on = v; i = 0; go(); });
  const next = f.btn('下一步', () => { i++; go(); });
  const again = f.btn('重来', () => { i = 0; go(); });
  function draw() {
    const list = FLOWS[k][on], s = list[i], N = !f.wide, W = f.W, bw = N ? 84 : 170, bh = 50, H1 = 6, H2 = 104, mx = W / 2;
    const P = { a: [bw / 2 + 1, H1, 'notes-a', '.11'], b: [bw / 2 + 1, H2, 'notes-b', '.12'], h: [mx, (H1 + H2) / 2, 'node-1', N ? '网关' : '容器的网关'], n: [W - bw / 2 - 1, H1, 'node-2', N2], g: [W - bw / 2 - 1, H2, '机房网关', N1.replace('.14', '.1')] };
    const bad = !!s[5], col = bad ? 'bad' : 'route';
    let o = '';
    const edge = (p, q, c, w, arrow) => {
      const [x1, y1] = P[p], [x2, y2] = P[q], cy1 = y1 + bh / 2, cy2 = y2 + bh / 2;
      if (x1 === x2) { const d = y2 > y1 ? 1 : -1; return `<path d="M${x1} ${cy1 + d * bh / 2}V${cy2 - d * (bh / 2 + 3)}" stroke="var(--${c})" stroke-width="${w}"${arrow ? ` marker-end="${f.arrow(c)}"` : ''}/>`; }
      const d = x2 > x1 ? 1 : -1; return `<path d="M${x1 + d * bw / 2} ${cy1}L${x2 - d * (bw / 2 + 3)} ${cy2}" stroke="var(--${c})" stroke-width="${w}"${arrow ? ` marker-end="${f.arrow(c)}"` : ''}/>`;
    };
    [['a', 'h'], ['b', 'h'], ['h', 'n']].forEach(([p, q]) => { if (!((s[0] === p && s[1] === q) || (s[0] === q && s[1] === p))) o += edge(p, q, 'rule', 1.3); });
    o += edge(s[0], s[1], col, 2.4, 1);
    Object.entries(P).forEach(([id, [x, y, t, d]]) => { const act = id === s[0] || id === s[1]; o += `<rect x="${x - bw / 2}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="${id === s[0] ? 'var(--route-wash)' : 'var(--sea)'}" stroke="var(--${act ? col : 'ink-3'})" stroke-width="${act ? 1.8 : 1.1}"/>` + txt(x, y + 21, t, 'm', { a: 'middle', w: 600, z: N ? 13 : 15 }) + txt(x, y + 39, d, 's', { a: 'middle', z: N ? 11 : 12 }); });
    const ty = H2 + bh + 28, prev = list[i - 1], ch = (n) => (prev && prev[n] !== s[n] ? 'var(--route)' : 'var(--ink)');
    const back = prev && s[2] === prev[3] && s[3] === prev[2]; // 回答只是把源和目的对调，没有人改过地址
    const c2 = back ? 'var(--ink)' : ch(2), c3 = back ? 'var(--ink)' : ch(3), z = N ? 14 : 16;
    o += txt(0, ty, `第 ${i + 1} 跳`, 'h') + txt(0, ty + 28, '源', 't') + txt(46, ty + 28, s[2], 'm', { z, f: c2, w: c2 === 'var(--ink)' ? 400 : 600 }) + txt(0, ty + 54, '目的', 't') + txt(46, ty + 54, s[3], 'm', { z, f: c3, w: c3 === 'var(--ink)' ? 400 : 600 });
    f.draw(o, ty + 64);
    next.set({ disabled: i >= list.length - 1 }); again.set({ disabled: i === 0 });
  }
  function go() { f.say(FLOWS[k][on][i][4]); draw(); }
  go();
  return { update() {}, destroy: () => f.destroy() };
}
