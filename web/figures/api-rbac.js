// api-rbac：两张绑定发给 alice 所在的组，规则叠加。选一个动作，看每条规则对不对得上。
import { frame, css, txt } from './_kit.js';

export const RULES = [
  { id: 'get', t: 'deployments', name: 'notes', verb: 'get' },
  { id: 'scale', t: 'deployments/scale', name: 'notes', verb: 'patch' },
];
export const ASKS = {
  get: { t: '读取', res: 'deployments', name: 'notes', verb: 'get' },
  scale: { t: '改份数', res: 'deployments/scale', name: 'notes', verb: 'patch' },
  image: { t: '换镜像', res: 'deployments', name: 'notes', verb: 'patch' },
  list: { t: '列出', res: 'deployments', name: '', verb: 'list' },
  del: { t: '删除', res: 'deployments', name: 'notes', verb: 'delete' },
};
// 逐项比对，返回 [资源, 名字, 动作] 是否对上
export const match = (r, a) => [r.t === a.res, r.name === a.name, r.verb === a.verb];
export const allowed = (on, a) => RULES.some((r) => on[r.id] && match(r, a).every(Boolean));

export default function mount(host, ctx = {}) {
  css('api-rbac', '.fig-api-rbac.is-narrow .fig-kit-seg>span{display:none}');
  let ask = 'get';
  const on = { get: false, scale: false };
  const f = frame(host, 'api-rbac', { label: '请求的属性与角色里每条规则的比对', tap, render: draw, onSay: ctx.onSay });
  f.seg('alice 想做', Object.entries(ASKS).map(([k, v]) => [k, v.t]), ask, (v) => { ask = v; draw(true); talk(); });
  function tap(id) { on[id] = !on[id]; draw(); talk(); }
  function talk() {
    const a = ASKS[ask], ok = allowed(on, a);
    if (ok) f.say('有一条规则三项都对得上，立刻放行，其余的不用再看。');
    else if (!on.get && !on.scale) f.say('清单还是空的，没有一条对得上，按拒绝处理。点一下规则，把它加进角色里。');
    else if (ask === 'list') f.say('列出一批东西时，请求里没有名字，限定了名字的规则对不上，动作也不同。');
    else if (ask === 'image') f.say('动作是 patch，可对象是 deployments，规则写的是 deployments/scale。差一个子资源，就是两种东西。');
    else f.say('加进来的规则没有一条三项都对得上。谁也没有禁止它，只是没有人允许。');
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, a = ASKS[ask], ok = allowed(on, a);
    const cx = N ? [0, 0.5, 0.78] : [0, 0.42, 0.66], bw = W - 2;
    let o = txt(1, 18, '请求里能看到的', 'h');
    const row = (y, vals, marks, box, title, dim) => {
      let s = `<rect class="fk-f" x="1" y="${y}" width="${bw}" height="${N ? 62 : 54}" fill="${box.f}" stroke="${box.s}" stroke-width="${box.w || 1.2}"${box.d ? ' stroke-dasharray="5 4"' : ''}/>`;
      const ty = y + (N ? 24 : 33);
      const x0 = N ? 12 : 150;
      s += txt(N ? 12 : 14, N ? y + 20 : ty, title, 't', { f: dim ? 'var(--ink-3)' : 'var(--ink)', w: 600 });
      vals.forEach((v, i) => {
        const x = x0 + (bw - x0 - 10) * cx[i], yy = N ? y + 46 : ty;
        s += txt(x, yy, v || '（没有）', 'm', { z: N ? 12 : 13, f: dim ? 'var(--ink-3)' : marks ? (marks[i] ? 'var(--ok)' : 'var(--bad)') : 'var(--ink)' });
      });
      return s;
    };
    o += row(30, [a.res, a.name, a.verb], null, { f: 'var(--route-wash)', s: 'var(--route)', w: 1.8 }, 'alice · dev 组');
    const y1 = 30 + (N ? 62 : 54) + 34, rh = (N ? 62 : 54) + 10;
    o += txt(1, y1, '角色里的规则，点一下加上或去掉', 'h');
    RULES.forEach((r, i) => {
      const m = match(r, a), hit = on[r.id] && m.every(Boolean), y = y1 + 14 + i * rh;
      o += f.hit(r.id, `规则 ${r.t} ${r.verb}，${on[r.id] ? '已加上' : '没有加'}`, row(y, [r.t, r.name, r.verb], on[r.id] ? m : null, { f: hit ? 'var(--shoal-2)' : 'transparent', s: hit ? 'var(--ok)' : on[r.id] ? 'var(--ink-2)' : 'var(--rule)', w: hit ? 2.2 : 1.2, d: !on[r.id] }, on[r.id] ? '已加上' : '没有加', !on[r.id]), on[r.id]);
    });
    const y2 = y1 + 14 + RULES.length * rh + 26;
    o += `<g data-r>` + txt(1, y2, ok ? '放行' : '403 Forbidden', 'm', { w: 600, z: 17, f: ok ? 'var(--ok)' : 'var(--bad)' }) + '</g>';
    if (!N) o += txt(150, y2, '三列依次是资源、名字、动作，要全部对上', 't');
    else o += txt(1, y2 + 22, '每行依次是资源、名字、动作，要全部对上', 't');
    f.draw(o, y2 + (N ? 30 : 10));
    if (hot) f.anim(f.svg.querySelector('[data-r]'), [{ opacity: 0 }, { opacity: 1 }], { duration: 350 });
  }
  draw();
  talk();
  return { update() {}, destroy: () => f.destroy() };
}
