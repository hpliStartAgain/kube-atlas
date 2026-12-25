// dns-path：短名按 ndots 和 search 展开成一串候选名，一个个问，直到命中。
import { frame, T, R, L, tw, tip } from './_kit-cluster.js';

export const SEARCH = ['atlas-dns.svc.cluster.local', 'svc.cluster.local', 'cluster.local'];
export const RECORDS = {
  'atlas-web.atlas-dns.svc.cluster.local': '198.51.100.30',
  'kubernetes.default.svc.cluster.local': '198.51.100.1',
  'api.example.com': '203.0.113.10',
};
// 计算部分：候选顺序与逐个查询的结果（停在第一个命中）。
export function candidates(name, ndots) {
  if (name.endsWith('.')) return [name.slice(0, -1)];
  const rel = SEARCH.map((s) => `${name}.${s}`);
  return (name.split('.').length - 1) >= ndots ? [name, ...rel] : [...rel, name];
}
export function resolve(name, ndots) {
  const all = candidates(name, ndots), out = [];
  for (const q of all) {
    const ip = RECORDS[q];
    out.push({ q, rc: ip ? 'NOERROR' : 'NXDOMAIN', ip, ext: ip && !q.endsWith('cluster.local') });
    if (ip) break;
  }
  return { all, asked: out };
}

const NAMES = [['atlas-web', 'atlas-web'], ['kubernetes.default', 'kubernetes.default'], ['api.example.com', 'api.example.com'], ['atlas-web.atlas-dns.svc.cluster.local.', '末尾带点的全名']];

export default function mount(host, ctx = {}) {
  let name = 'api.example.com', nd = 5, shown = 99;
  const k = frame(host, 'dns-path', '', draw, ctx);
  const sN = k.seg('查询名', NAMES, name, (v) => { name = v; sN.set(v); play(); });
  const sD = k.seg('ndots', [[1, '1'], [2, '2'], [5, '5']], 5, (v) => { nd = +v; sD.set(v); play(); });
  function play() {
    const r = resolve(name, nd);
    shown = 0;
    k.seq(r.asked.map((_, i) => () => { shown = i + 1; draw(); }), 480, () => k.say(explain(r)));
    draw();
  }
  function explain(r) {
    const nx = r.asked.length - 1, hit = r.asked[nx];
    if (name.endsWith('.')) return '末尾带点就是绝对名，不拼任何后缀，只问一次。nameserver 没变，还是那个集群 DNS。';
    const dots = name.split('.').length - 1, first = dots >= nd;
    let t = `${name} 有 ${dots} 个点，${first ? `不少于 ndots:${nd}，先按原名查` : `少于 ndots:${nd}，先拼 search 后缀`}。`;
    t += nx === 1 ? '第 1 个名字是 NXDOMAIN，第 2 个才命中。' : nx ? `前 ${nx} 个名字都是 NXDOMAIN，第 ${nx + 1} 个才命中。` : '第一个名字就命中。';
    if (hit.ext) t += nx ? '外部域名偶尔慢，常常就多在这几轮来回上。' : '';
    return t;
  }

  function draw() {
    const W = k.W(), n = W < 600, r = resolve(name, nd), fs = n ? 12 : 13;
    const lx = n ? 0 : 330, rh = n ? 52 : 44, top = n ? 112 : 34, H = top + 4 * rh + (n ? 30 : 30);
    let o = '';
    // resolv.conf
    const conf = ['nameserver 198.51.100.10', 'search atlas-dns.svc.cluster.local', '       svc.cluster.local cluster.local', `options ndots:${nd}`];
    if (n) {
      o += T(0, 16, '/etc/resolv.conf（示意）', 't2');
      [`search atlas-dns.svc.cluster.local`, `  svc.cluster.local cluster.local`, `options ndots:${nd}`].forEach((c, i) => (o += T(0, 38 + i * 18, c, 'm')));
    } else {
      o += T(0, top + 4, '/etc/resolv.conf', 'h') + T(0, top + 24, '地址与记录为示意', 't3');
      o += R(0, top + 38, 300, 104, 'var(--sea)', 'var(--rule)', 'rx="2"');
      conf.forEach((c, i) => (o += T(12, top + 64 + i * 22, c, 'm' + (i === 3 ? ' r' : ''))));
    }
    // 查询梯子
    o += T(lx + 22, top - (n ? 8 : 10), n ? '依次查询的名字' : '客户端依次查询的名字', 't2');
    r.all.forEach((q, i) => {
      const y = top + i * rh + (n ? 8 : 6), a = r.asked[i], vis = a && i < shown, cx = lx + 22;
      const own = name.replace(/\.$/, ''), suffix = q.startsWith(own) ? q.slice(own.length) : '';
      o += T(lx, y + 20, i + 1, 't3 m');
      o += T(cx, y + 20, own, `m${vis ? '' : ' t3'}`, `style="font-size:${fs}px"`);
      if (suffix) o += T(cx + tw(own, fs, true), y + 20, suffix, `m ${vis ? 't2' : 't3'}`, `style="font-size:${fs}px"`);
      const chip = !a ? '没问' : !vis ? '…' : a.ip ? `${a.rc} ${a.ip}` : a.rc;
      const cls = !a || !vis ? 't3' : a.ip ? 'ok' : 'warn';
      const rx = n ? cx : W - 300, ry = n ? y + 40 : y + 20;
      o += T(rx, ry, chip + (vis && a.ext ? (n ? ' · 上游' : ' · CoreDNS 转发上游') : ''), `m ${cls}`);
    });
    // 查询路线
    if (shown) {
      const y0 = top + 6, y1 = top + (Math.min(shown, r.asked.length) - 1) * rh + (n ? 8 : 6) + 14;
      o += L(lx + 12, y0, lx + 12, y1, 'var(--route)', 'stroke-width="2"') + tip(lx + 18, y1, 'r');
    }
    o += T(n ? 0 : lx, H - 6, n ? 'A 与 AAAA 可能各问一次，实际报文看客户端' : '这是候选名字的顺序。A 和 AAAA 可能各问一次，命中后还继续不继续，取决于客户端的解析库。', 't3');
    k.paint(W, H, o, `${name} 在 ndots ${nd} 下查询 ${r.asked.length} 次`);
  }
  k.say(explain(resolve(name, nd)), false);
  draw();
  return { update() {}, destroy: k.destroy };
}
