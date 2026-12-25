// network-policy：一条新连接要过两头。被策略选中的方向进入隔离，放不放行看所有策略允许规则的并集。
import { frame, T, R, L, P, act, tip } from './_kit-cluster.js';

export const POL = [
  { id: 'deny', name: 'client-deny-egress', on: 'client', dir: 'egress', allow: [], d: '选中 client 出站，规则为空' },
  { id: 'dns', name: 'client-allow-dns', on: 'client', dir: 'egress', allow: ['dns'], d: '放行到 kube-dns 的 53' },
  { id: 'web', name: 'client-allow-web', on: 'client', dir: 'egress', allow: ['web'], d: '放行到 app=web 的 8080' },
  { id: 'in', name: 'web-allow-client', on: 'web', dir: 'ingress', allow: ['web'], d: '选中 web 入站，只收 client' },
];
export const CONN = [{ id: 'dns', t: 'DNS 查询', to: 'CoreDNS :53', end: 'dns' }, { id: 'web', t: '业务请求', to: 'web :8080', end: 'web' }];
// 计算部分：方向未被选中则不隔离；被选中则看允许并集。
export function verdict(on, conn) {
  const act_ = POL.filter((p) => on.includes(p.id));
  const side = (who, dir) => {
    const ps = act_.filter((p) => p.on === who && p.dir === dir);
    if (!ps.length) return 'open';
    return ps.some((p) => p.allow.includes(conn.id)) ? 'allow' : 'deny';
  };
  const eg = side('client', 'egress'), ing = side(conn.end, 'ingress');
  return { eg, ing, ok: eg !== 'deny' && ing !== 'deny' };
}

const WORD = { open: ['不隔离', '放行'], allow: ['隔离', '规则允许'], deny: ['隔离', '没有规则允许'] };

export default function mount(host, ctx = {}) {
  let on = ['deny'];
  const k = frame(host, 'network-policy', '', draw, ctx);
  k.on('p', (id) => {
    on = on.includes(id) ? on.filter((x) => x !== id) : [...on, id];
    k.say(explain(id));
    draw();
  });
  k.btn('全部删掉', () => { on = []; k.say(explain()); draw(); });
  function explain(last) {
    const [d, w] = CONN.map((c) => verdict(on, c));
    if (!on.length) return '没有策略选中任何一方，两个方向都不隔离，两条连接都通。';
    if (last === 'deny' && !on.includes('deny') && (on.includes('dns') || on.includes('web'))) return '删掉 deny 那条也不解除隔离：剩下的 allow 策略同样选中了 client 的出站。隔离是“被选中”带来的，不是策略名字。';
    if (d.eg === 'deny' && w.eg === 'deny') return 'client 被一条空的出站策略选中，出站就进入隔离。并集是空的，连 DNS 也出不去，nslookup 和 wget 都超时。';
    if (d.ok && !w.ok && w.eg === 'deny') return '并集里只有 DNS，nslookup 通了，wget 还是超时。名字带 deny 的那条也压不过别的允许，标准 NetworkPolicy 只有并集，没有优先级。';
    if (!d.ok && w.ok) return 'wget 能连上 web，可名字解析不出来。DNS 也是出站流量，得单独放行。';
    if (w.ing !== 'open') return w.ok ? 'web 这头也被选中了，入站进入隔离，靠 web-allow-client 放行。一条新连接要两头都允许，回包不用另写规则。' : 'web 入站隔离了却没有允许 client 的规则，请求在对端被挡。';
    return d.ok && w.ok ? '两条连接都在并集里，都通了。' : '看表里哪一格是红的，就是哪一头没放行。';
  }

  function draw() {
    const W = k.W(), n = W < 600;
    const cw = n ? (W - 6) / 2 : 250, ch = n ? 58 : 62, top = n ? 24 : 30;
    let o = '';
    o += T(0, top - 10, n ? '策略（点一下加上或去掉）' : '命名空间里的 NetworkPolicy（点一下加上或去掉）', 't2');
    POL.forEach((p, i) => {
      const x = n ? (i % 2) * (cw + 6) : 0, y = n ? top + Math.floor(i / 2) * (ch + 8) : top + i * (ch + 10), a = on.includes(p.id);
      o += act(`p:${p.id}`, `${a ? '去掉' : '加上'} ${p.name}`,
        R(x, y, cw, ch, a ? 'var(--land)' : 'none', a ? 'var(--land-line)' : 'var(--ink-3)', `class="hit" rx="2"${a ? '' : ' stroke-dasharray="4 4"'}`) +
        T(x + 10, y + 22, n ? p.name.replace('client-', 'c-') : p.name, 'm' + (a ? ' b' : ' t3'), n ? 'style="font-size:11.5px"' : '') +
        T(x + 10, y + 44, n ? p.d.slice(0, 12) : p.d, a ? 't2' : 't3'), a);
    });
    // 判定表
    const gx = n ? 0 : 310, gy = n ? top + 2 * (ch + 8) + 40 : top + 6, rh = n ? 74 : 92;
    const cols = n ? [0, 96, 192, 282] : [gx, gx + 170, gx + 370, gx + 570];
    const hd = n ? ['连接', 'client 出站', '对端入站', '结果'] : ['连接', 'client 这头：出站', '对端：入站', '结果'];
    hd.forEach((h, i) => (o += T(cols[i], gy, h, 'b')));
    CONN.forEach((c, j) => {
      const v = verdict(on, c), y = gy + 18 + j * rh, mid = y + rh / 2 - 6;
      o += L(n ? 0 : gx, y, W, y, 'var(--rule)');
      o += T(cols[0], mid - 6, c.t, 'b') + T(cols[0], mid + 14, c.to, 'm t2', n ? 'style="font-size:11.5px"' : '');
      [v.eg, v.ing].forEach((s, i) => {
        const x = cols[i + 1], cls = s === 'deny' ? 'bad' : s === 'allow' ? 'ok' : 't2';
        o += R(x - 6, y + 10, (n ? 90 : 180) - 8, rh - 20, s === 'deny' ? 'var(--sea)' : 'none', s === 'deny' ? 'var(--bad)' : 'var(--rule)', 'rx="2"');
        o += T(x + 4, mid - 6, WORD[s][0], 't3') + T(x + 4, mid + 14, n && s === 'deny' ? '不允许' : WORD[s][1], cls);
      });
      // 连接线
      const x0 = cols[1] - 14, stop = v.eg === 'deny' ? cols[1] + (n ? 30 : 60) : v.ing === 'deny' ? cols[2] + (n ? 30 : 60) : cols[3] - 10;
      o += P(`M${x0} ${y + rh - 4}H${stop}`, 'var(--route)', 'none', 'stroke-width="2"') + (v.ok ? tip(stop + 2, y + rh - 4, 'r') : L(stop, y + rh - 10, stop, y + rh + 2, 'var(--bad)', 'stroke-width="3"'));
      o += T(cols[3], mid + 4, v.ok ? '通' : '超时', `b ${v.ok ? 'ok' : 'bad'}`, 'style="font-size:16px"');
    });
    const H = n ? gy + 18 + 2 * rh + 28 : Math.max(gy + 18 + 2 * rh + 34, top + 4 * (ch + 10) + 4);
    o += T(n ? 0 : gx, H - 6, n ? '前提：CNI 真的执行策略' : '前提：CNI 支持并执行 NetworkPolicy。回包属于已允许的连接，不用另写规则。', 't3');
    k.paint(W, H, o, `已加策略：${on.join('、') || '无'}`);
  }
  k.say(explain(), false);
  draw();
  return { update() {}, destroy: k.destroy };
}
