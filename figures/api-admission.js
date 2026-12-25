// api-admission：请求像船过一串闸门。认证、授权、准入、写入，停在哪道闸，回来的文本就不同；can-i 只走到授权。
import { frame, T, R, L, P, tip } from './_kit-cluster.js';

export const GATES = ['认证', '授权', '准入', 'etcd'];
const SA = 'system:serviceaccount:atlas-admit:limited-sa';
// 计算部分：who = admin | sa | sa-bound；pod = priv | full；label = restricted | none；dry = server | real。
export function admit(c) {
  const canI = c.who !== 'sa';
  const name = c.pod === 'priv' ? 'privileged-test' : 'ok-test'; // 与课程实测的两个 Pod 同名
  if (!canI) return { stop: 1, code: 403, canI, text: `Error from server (Forbidden): pods is forbidden: User "${SA}" cannot create resource "pods" in API group "" in the namespace "atlas-admit"` };
  if (c.label === 'restricted' && c.pod === 'priv') return { stop: 2, code: 403, canI, text: `Error from server (Forbidden): pods "${name}" is forbidden: violates PodSecurity "restricted:latest": privileged (container "app" must not set securityContext.privileged=true)` };
  if (c.dry === 'server') return { stop: 3, code: 201, canI, dry: true, text: `pod/${name} created (server dry run)` };
  return { stop: 4, code: 201, canI, text: `pod/${name} created` };
}
const CSS = `.fig-api-admission-out{font:13.5px/1.6 var(--mono);margin:10px 0 0;padding:10px 12px;background:var(--sea);border-left:2px solid var(--rule);white-space:pre-wrap;word-break:break-word;color:var(--ink)}
.fig-api-admission-out.bad{border-color:var(--bad)}.fig-api-admission-out.ok{border-color:var(--ok)}`;

export default function mount(host, ctx = {}) {
  const c = { who: 'sa', pod: 'priv', label: 'restricted', dry: 'server' };
  let prev = null;
  const k = frame(host, 'api-admission', CSS, draw, ctx);
  const out = document.createElement('pre');
  k.svg.after(out);
  const set = (key) => (v) => { c[key] = v; segs[key].set(v); k.say(explain()); draw(); };
  const segs = {
    who: k.seg('谁来创建', [['admin', '管理员'], ['sa', 'limited-sa'], ['sa-bound', 'limited-sa + RoleBinding']], c.who, set('who')),
    pod: k.seg('Pod 字段', [['priv', 'privileged: true'], ['full', '按 restricted 写全']], c.pod, set('pod')),
    label: k.seg('命名空间标签', [['restricted', 'enforce=restricted'], ['none', '不加']], c.label, set('label')),
    dry: k.seg('提交方式', [['server', '--dry-run=server'], ['real', '真创建']], c.dry, set('dry')),
  };
  function explain() {
    const r = admit(c), was = prev;
    prev = r.stop;
    if (r.stop === 1) return 'limited-sa 在授权这道闸就被挡了：403，cannot create。can-i 也只问到这一道，回答 no。请求连准入都没走到。';
    if (r.stop === 2) return (was === 1 ? '补了 RoleBinding，can-i 变成 yes，请求过了授权，却在准入被挡。' : '授权放行了，准入把它挡下。') + '状态码还是 403，文本换成了 PodSecurity。can-i 从来不看对象长什么样。';
    if (r.stop === 3) return '四道闸里过了三道，服务端 dry-run 跑完准入就返回，不写 etcd。';
    return '这次真写进 etcd 了。本课到 dry-run 为止，真创建记得清理。';
  }

  function draw() {
    const W = k.W(), n = W < 600, r = admit(c);
    const x0 = n ? 0 : 90, x1 = W - (n ? 2 : 20), gx = (i) => x0 + ((i + 1) * (x1 - x0)) / 5, top = n ? 34 : 36;
    const cy = top + (n ? 82 : 86), ch = n ? 46 : 52, H = cy + ch / 2 + (n ? 34 : 40);
    let o = '';
    // can-i 小航道
    const qy = top + 18;
    o += T(n ? 0 : 0, qy - 18, n ? 'auth can-i create pods' : 'kubectl auth can-i create pods', 't2 m');
    o += P(`M${x0} ${qy}H${gx(1) - 8}`, 'var(--route)', 'none', 'stroke-width="1.5"') + tip(gx(1) - 8, qy, 'r');
    o += P(`M${gx(1) - 8} ${qy + 10}H${x0 + 30}`, 'var(--ink-3)', 'none', 'stroke-dasharray="3 3"');
    o += T(gx(1) + 12, qy + 5, r.canI ? 'yes' : 'no', `m b ${r.canI ? 'ok' : 'bad'}`);
    if (!n) o += T(gx(1) + 50, qy + 5, '只问授权，不带对象', 't3');
    // 主航道
    o += R(x0, cy - ch / 2, x1 - x0, ch, 'var(--shoal-2)', 'none', 'rx="3"');
    o += n ? '' : T(0, cy + 5, '创建请求', 'b');
    GATES.forEach((g, i) => {
      const x = gx(i), closed = r.stop === i, passed = r.stop > i;
      o += T(x, cy - ch / 2 - 10, g, `c ${closed ? 'bad b' : passed ? '' : 't3'}`);
      if (i === 3) {
        o += R(x - 14, cy - ch / 2 + 6, 28, ch - 12, 'var(--land)', r.stop === 4 ? 'var(--ok)' : 'var(--land-line)', 'rx="2"');
        return;
      }
      o += closed
        ? R(x - 4, cy - ch / 2 - 4, 8, ch + 8, 'var(--bad)', 'none', 'rx="1"')
        : L(x, cy - ch / 2 - 4, x, cy - ch / 2 + 8, 'var(--ink-2)', 'stroke-width="6"') + L(x, cy + ch / 2 - 8, x, cy + ch / 2 + 4, 'var(--ink-2)', 'stroke-width="6"');
    });
    // 请求线
    const endX = r.stop === 3 ? gx(3) - 24 : r.stop === 4 ? gx(3) - 16 : gx(r.stop) - 10;
    o += P(`M${x0 + 6} ${cy}H${endX}`, 'var(--route)', 'none', 'stroke-width="2.5"') + tip(endX + 2, cy, 'r');
    const sx = r.stop >= 3 ? (r.stop === 3 ? gx(2) + 30 : gx(3) - 60) : gx(r.stop);
    const st = r.stop >= 3 ? (r.dry ? (n ? '不写 etcd' : '201，dry-run 不写 etcd') : '201，已写入') : '403';
    o += T(Math.min(sx, W - 4), cy + ch / 2 + 22, st, `${r.stop >= 3 ? 'ok' : 'bad'} b${sx > W - 120 ? ' e' : ' c'}`);
    if (!n) o += T(0, cy + ch / 2 + 22, '响应', 't3');
    k.paint(W, H, o, `请求停在${GATES[Math.min(r.stop, 3)]}，can-i ${r.canI ? 'yes' : 'no'}`);
    out.textContent = r.text;
    out.className = `fig-api-admission-out ${r.stop >= 3 ? 'ok' : 'bad'}`;
  }
  k.say(explain(), false);
  draw();
  return { update() {}, destroy: k.destroy };
}
