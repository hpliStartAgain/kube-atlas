// api-authn：一个请求带着不同的证件来，依次问过几种认证办法，得到一个身份，或者 401。
import { frame, css, txt } from './_kit.js';

export const WAYS = ['客户端证书', 'ServiceAccount 令牌', '公司账号的令牌', '匿名'];
// v：每种办法的回答，pass 不归我管 / ok 认识 / bad 证件有问题 / skip 没有问到
// stop：停在第几道门，0 是认证（401），4 是鉴权（403），6 是一路走到写入
export const CASES = {
  none: { t: '什么都不带', v: ['pass', 'pass', 'pass', 'ok'], who: 'system:anonymous', groups: ['system:unauthenticated'], stop: 4, say: '前面都说不归我管，也没有谁报错，于是算作匿名。匿名用户没有权限扩容，停在鉴权，得到 403。' },
  cert: { t: '管理员的证书', v: ['ok', 'skip', 'skip', 'skip'], who: 'kubernetes-admin', groups: ['kubeadm:cluster-admins', 'system:authenticated'], stop: 6, say: '证书是集群的 CA 签的，名字取自 CN，组取自 O。第一种办法就认出来了，后面的不再问。管理员什么都能做，一路走到写入。' },
  alice: { t: 'alice 的证书', v: ['ok', 'skip', 'skip', 'skip'], who: 'alice', groups: ['dev', 'system:authenticated'], stop: 4, say: '同样是集群的 CA 签的，认证过了，知道她是 alice。可是还没有人给过她权限，停在鉴权，得到 403。' },
  fake: { t: '自己签的证书', v: ['bad', 'pass', 'pass', 'skip'], who: null, stop: 0, say: '签名不是集群的 CA 签的。错误先记下，后面两种照样问，都说不归我管。因为有人报过错，轮不到匿名，直接 401。' },
  sa: { t: 'Pod 的令牌', v: ['pass', 'ok', 'skip', 'skip'], who: 'system:serviceaccount:demo:notes', groups: ['system:serviceaccounts', 'system:serviceaccounts:demo', 'system:authenticated'], stop: 4, say: '签名、受众、有效期都对，绑定的 Pod 也还在，身份认出来了。这个身份同样没有扩容的权限，停在鉴权，得到 403。' },
  bad: { t: '改过内容的令牌', v: ['pass', 'bad', 'pass', 'skip'], who: null, stop: 0, say: '上面写着由集群自己签发，归第二种办法管，一核对，签名和内容对不上。第三种一看不是公司签的，不归它管。得到 401。' },
};
const DOORS = ['认证', '审计', '冒充', '限流', '鉴权', '准入', '写入'];
const V = { pass: ['不归我管', 'var(--ink-2)', 'var(--rule)', 'none'], ok: ['认识', 'var(--ok)', 'var(--ok)', 'var(--shoal-2)'], bad: ['有问题', 'var(--bad)', 'var(--bad)', 'none'], skip: ['没有问到', 'var(--ink-3)', 'var(--rule)', 'none'] };

export default function mount(host, ctx = {}) {
  css('api-authn', '.fig-api-authn.is-narrow .fig-kit-seg{width:100%}.fig-api-authn.is-narrow .fig-kit-seg>span{display:none}.fig-api-authn.is-narrow .fig-kit-seg>div{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;width:100%}.fig-api-authn.is-narrow .fig-kit-acts .fig-kit-seg button{margin-left:0;border-radius:3px;white-space:nowrap}');
  let k = 'none';
  const f = frame(host, 'api-authn', { label: '一个请求经过认证的过程', render: draw, onSay: ctx.onSay });
  f.seg('带来的证件', [['none', '不带'], ['cert', '管理员'], ['alice', 'alice'], ['fake', '假证书'], ['sa', 'Pod 令牌'], ['bad', '假令牌']], k, (v) => { k = v; f.say(CASES[k].say); draw(true); });

  function draw(hot) {
    const N = !f.wide, W = f.W, c = CASES[k];
    let o = txt(1, 18, N ? 'PATCH …/notes/scale' : 'PATCH …/deployments/notes/scale', 'm') + txt(W - 1, 18, c.t, 't', { a: 'end', f: 'var(--ink)' });
    // 七道门
    const n = DOORS.length, g = N ? 4 : 10, dw = (W - 2 - g * (n - 1)) / n, dy = 32, dh = 40;
    DOORS.forEach((d, i) => {
      const x = 1 + i * (dw + g), pass = c.who && i < c.stop, here = i === c.stop && (i === 0 || i === 4), last = c.who && c.stop === 6 && i === 6;
      const st = here ? 'var(--bad)' : pass || last ? 'var(--ok)' : 'var(--rule)';
      o += `<rect x="${x}" y="${dy}" width="${dw}" height="${dh}" fill="${pass || last ? 'var(--shoal-2)' : 'none'}" stroke="${st}" stroke-width="${here ? 2.5 : 1.3}"/>` + txt(x + dw / 2, dy + 25, d, 't', { a: 'middle', f: pass || here || last ? 'var(--ink)' : 'var(--ink-3)', z: N ? 12.5 : 14 });
      if (here) o += txt(Math.min(Math.max(x + dw / 2, 18), W - 18), dy + dh + 18, i === 0 ? '401' : '403', 'm', { a: 'middle', f: 'var(--bad)', w: 600 });
    });
    const y0 = dy + dh + 48;
    o += txt(1, y0, '认证这一道门里，依次问', 'h');
    const cols = N ? 1 : 4, bw = (W - 2 - 12 * (cols - 1)) / cols, bh = N ? 42 : 72;
    WAYS.forEach((w, i) => {
      const [t, col, st, fill] = V[c.v[i]], x = 1 + (N ? 0 : i * (bw + 12)), y = y0 + 14 + (N ? i * (bh + 8) : 0), dim = c.v[i] === 'skip';
      o += `<g${hot ? ` data-i="${i}"` : ''}><rect x="${x}" y="${y}" width="${bw}" height="${bh}" fill="${fill}" stroke="${st}" stroke-width="${c.v[i] === 'ok' || c.v[i] === 'bad' ? 2 : 1.2}"${dim ? ' stroke-dasharray="4 4"' : ''}/>`;
      o += txt(x + 12, y + (N ? 27 : 28), w, 't', { f: dim ? 'var(--ink-3)' : 'var(--ink)', w: 600 }) + txt(N ? x + bw - 12 : x + 12, y + (N ? 27 : 54), t, 't', { f: col, a: N ? 'end' : 'start' }) + '</g>';
    });
    const y1 = y0 + 14 + (N ? 4 * (bh + 8) : bh) + 30;
    o += txt(1, y1, '结果', 'h');
    if (c.who) o += txt(N ? 1 : 60, y1 + (N ? 26 : 0), c.who, 'm', { w: 600 }) + (N ? c.groups.map((g, i) => txt(i ? 29 : 1, y1 + 48 + i * 20, (i ? '' : '组：') + g, 's')).join('') : txt(60, y1 + 24, '组：' + c.groups.join('，'), 's'));
    else o += txt(N ? 1 : 60, y1 + (N ? 26 : 0), '401 Unauthorized', 'm', { w: 600, f: 'var(--bad)' }) + txt(N ? 1 : 60, y1 + (N ? 48 : 24), '不知道你是谁，后面几道门都不会走到', 't');
    f.draw(o, y1 + (N ? 98 : 32));
    if (hot) f.svg.querySelectorAll('[data-i]').forEach((e, i) => f.anim(e, [{ opacity: 0.15 }, { opacity: 1 }], { duration: 320, delay: i * 130, fill: 'backwards' }));
  }
  draw();
  f.say(CASES[k].say);
  return { update() {}, destroy: () => f.destroy() };
}
