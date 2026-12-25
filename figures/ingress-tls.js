// ingress-tls：入口查两张表。先用 SNI 选证书，解开 TLS 后再用 Host 和 path 选路由，两次查找用的键不一样。
import { frame, T, R, L, P, tip } from './_kit-cluster.js';

export const CERTS = [{ name: 'atlas-tls', san: ['atlas.example.com'] }, { name: '默认证书（自签）', san: [] }];
export const RULES = [
  { host: 'atlas.example.com', path: '/', type: 'Prefix', to: 'atlas-web:80' },
  { host: 'atlas.example.com', path: '/api', type: 'Prefix', to: 'atlas-api:80', demo: true },
];
// Prefix 按路径段匹配：/api 匹配 /api 与 /api/v1，不匹配 /apix。
export const prefix = (p, rule) => rule === '/' || p === rule || p.startsWith(rule + '/');
// 计算部分：以 ingress-nginx 的常见行为为示意。
export function enter(host, path, insecure) {
  const cert = CERTS.findIndex((c) => c.san.includes(host));
  const ci = cert < 0 ? 1 : cert, tlsOk = cert >= 0 || insecure;
  if (!tlsOk) return { ci, tlsOk, ri: -1, code: null, text: 'curl: (60) SSL certificate problem: 证书不认识这个名字' };
  const cands = RULES.map((r, i) => ({ r, i })).filter(({ r }) => r.host === host && prefix(path, r.path));
  cands.sort((a, b) => b.r.path.length - a.r.path.length);
  const ri = cands.length ? cands[0].i : -1;
  return ri < 0 ? { ci, tlsOk, ri, code: 404, text: '404 Not Found（默认后端）' } : { ci, tlsOk, ri, code: 200, text: `200，正文来自 ${RULES[ri].to}` };
}

export default function mount(host, ctx = {}) {
  const s = { host: 'atlas.example.com', path: '/', k: false };
  const k = frame(host, 'ingress-tls', '', draw, ctx);
  const set = (key) => (v) => { s[key] = key === 'k' ? v === '1' : v; segs[key].set(v); k.say(explain()); draw(); };
  const segs = {
    host: k.seg('访问的名字', [['atlas.example.com', 'atlas.example.com'], ['www.example.com', 'www.example.com']], s.host, set('host')),
    path: k.seg('路径', [['/', '/'], ['/api/v1', '/api/v1'], ['/apix', '/apix']], s.path, set('path')),
    k: k.seg('curl', [['0', '校验证书'], ['1', '加 -k']], '0', set('k')),
  };
  function explain() {
    const r = enter(s.host, s.path, s.k);
    if (!r.tlsOk) return `握手时 SNI 是 ${s.host}，atlas-tls 的 SAN 里没有它，入口只能拿默认证书应付，curl 校验不过，HTTP 请求根本没发出去。路由表一眼都没看。`;
    let t = r.ci === 1 ? '加了 -k 才越过证书这关，这只适合隔离测试。' : `SNI 是 ${s.host}，选中 atlas-tls，握手完成。`;
    if (r.ri < 0) return t + `解开之后按 Host 查路由，没有 ${s.host} 这条规则，落到默认后端，404。证书这关过了，不代表路由也对。`;
    const rule = RULES[r.ri];
    t += `再按 Host 和 path 查路由：${s.path} 命中 ${rule.path}（Prefix），交给 ${rule.to}。`;
    if (s.path === '/apix') t += 'Prefix 按路径段比，/apix 不算 /api 的子路径，所以落到 /。';
    return t;
  }

  function draw() {
    const W = k.W(), n = W < 600, r = enter(s.host, s.path, s.k);
    const top = n ? 22 : 28, ex = 0, ew = n ? W - 4 : 300, eh = n ? 126 : 150;
    let o = '';
    // 请求信封
    o += T(0, top - 8, '一次 HTTPS 请求', 't2');
    o += R(ex, top, ew, eh, 'var(--sea)', 'var(--route)', 'rx="3" stroke-width="1.5"');
    o += T(ex + 12, top + 24, 'TLS 握手', 'b') + T(ex + 12, top + 44, `SNI = ${s.host}`, 'm r');
    o += R(ex + 12, top + 58, ew - 24, eh - 70, r.tlsOk ? 'var(--shoal)' : 'none', r.tlsOk ? 'var(--ink-3)' : 'var(--rule)', `rx="2"${r.tlsOk ? '' : ' stroke-dasharray="4 4"'}`);
    o += T(ex + 24, top + 80, r.tlsOk ? 'HTTP（解开后才看得到）' : 'HTTP（还没发出）', 'b' + (r.tlsOk ? '' : ' t3'));
    o += T(ex + 24, top + 100, `Host ${s.host}  path ${s.path}`, 'm' + (r.tlsOk ? '' : ' t3'), n ? 'style="font-size:11.5px"' : '');
    // 两张表
    const tx = n ? 0 : 380, tw2 = W - tx, ty1 = n ? top + eh + 40 : top + 4, rh = n ? 26 : 28;
    o += T(tx, ty1, '证书：按 SNI 找', 'h');
    CERTS.forEach((c, i) => {
      const y = ty1 + 14 + i * rh, hit = r.ci === i;
      o += R(tx, y, tw2, rh - 4, hit ? 'var(--route-wash)' : 'none', hit ? 'var(--route)' : 'var(--rule)', 'rx="2"');
      o += T(tx + 10, y + 17, c.name, 'm' + (hit ? ' r' : '')) + T(tx + (n ? 150 : 220), y + 17, c.san.length ? `SAN ${c.san.join(', ')}` : '不覆盖任何名字', 't2');
    });
    const ty2 = ty1 + 14 + 2 * rh + (n ? 34 : 38);
    o += T(tx, ty2, '路由：按 Host 和 path 找', 'h' + (r.tlsOk ? '' : ' t3'));
    RULES.forEach((ru, i) => {
      const y = ty2 + 14 + i * rh, hit = r.ri === i;
      o += R(tx, y, tw2, rh - 4, hit ? 'var(--route-wash)' : 'none', hit ? 'var(--route)' : 'var(--rule)', 'rx="2"' + (r.tlsOk ? '' : ' opacity=".4"'));
      o += T(tx + 10, y + 17, n ? `${ru.path} ${ru.type}` : `${ru.host}  ${ru.path}  ${ru.type}`, 'm' + (hit ? ' r' : ''));
      o += T(tx + tw2 - 10, y + 17, ru.to + (ru.demo ? '（示意）' : ''), 'e t2');
    });
    // 结果
    const ry = ty2 + 14 + 2 * rh + (n ? 26 : 30);
    o += T(tx, ry, r.text, `b ${r.code === 200 ? 'ok' : 'bad'}`);
    if (!n) {
      const c1 = ty1 + 14 + r.ci * rh + 11;
      o += P(`M${ew} ${top + 40}H${tx - 40}V${c1}H${tx - 6}`, 'var(--route)', 'none', 'stroke-width="1.6"') + tip(tx - 4, c1, 'r');
      if (r.tlsOk) {
        const c2 = r.ri >= 0 ? ty2 + 14 + r.ri * rh + 11 : ry - 5;
        o += P(`M${ew - 12} ${top + 96}H${tx - 24}V${c2}H${tx - 6}`, 'var(--route)', 'none', 'stroke-width="1.6"') + tip(tx - 4, c2, 'r');
      }
    }
    const H = ry + (n ? 16 : 14);
    k.paint(W, H, o, `SNI ${s.host}，${r.text}`);
  }
  k.say('入口查两张表：先按 SNI 选证书，解开 TLS 再按 Host 和 path 选路由。现在两张表都命中。把名字换成 www.example.com，看请求停在哪张表前面。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
