// service-path：Service、名单（EndpointSlice）、转发表（节点规则）各自更新，请求只看转发表。
import { frame, T, R, L, tw } from './_kit-cluster.js';

export const LAG_EP = 1, LAG_RULE = 2; // 秒，示意
const IP = { 'web-a': '.11', 'web-b': '.12' };
// 计算部分：changes 为 [{t, sel, port}]，返回三条轨道的分段和每秒一次的请求结果。
export function timeline(changes, until) {
  const seg = (arr) => arr.map((c, i) => ({ ...c, end: i + 1 < arr.length ? arr[i + 1].t : until })).filter((c) => c.t < until);
  const spec = seg(changes);
  const eps = seg(changes.map((c) => ({ t: c.t + LAG_EP, pods: c.sel === 'web' ? ['web-a', 'web-b'] : [], port: c.port })));
  const rules = seg(changes.map((c) => ({ t: c.t + LAG_EP + LAG_RULE, pods: c.sel === 'web' ? ['web-a', 'web-b'] : [], port: c.port })));
  const at = (arr, t) => arr.filter((s) => s.t <= t).pop();
  const reqs = [];
  for (let t = 1; t < until; t++) {
    const r = at(rules, t) || rules[0];
    const ok = r.pods.length > 0 && r.port === 8080;
    reqs.push({ t, ok, body: ok ? r.pods[t % r.pods.length] : null });
  }
  return { spec, eps, rules, reqs };
}

export default function mount(host, ctx = {}) {
  let changes = [{ t: -20, sel: 'web', port: 8080 }], now = 7;
  const k = frame(host, 'service-path', '', draw, ctx);
  const cur = () => changes[changes.length - 1];
  const patch = (c, msg) => {
    if (k.busy()) return;
    changes = [...changes, { ...cur(), ...c, t: now }];
    k.say('patch 成功，API 里的 Service 已经是新值。');
    k.seq([1, 2, 3, 4, 5].map(() => () => { now += 1; draw(); }), 520, () => k.say(msg));
    draw();
  };
  const sSel = k.seg('selector', [['web', 'app=web'], ['api', 'app=api']], 'web', (v) => {
    if (v === cur().sel) return;
    sSel.set(v);
    patch({ sel: v }, v === 'api'
      ? '名单晚一拍变空，转发表再晚一拍跟上。转发表没变之前，请求还走旧路，之后全都连不上。Pod 一直在跑，直连 8080 照样有正文。'
      : '名单先回来两个地址，转发表随后跟上，请求又通了。');
  });
  const sPort = k.seg('targetPort', [[8080, '8080'], [80, '80']], 8080, (v) => {
    if (+v === cur().port) return;
    sPort.set(v);
    patch({ port: +v }, +v === 80
      ? '名单里还是两个 ready=true 的地址，只是端口变成 80。转发表跟上后，请求全部失败，因为进程只在 8080 上监听。'
      : '端口回到 8080，转发表跟上后请求恢复。');
  });

  function draw() {
    const W = k.W(), n = W < 600, span = n ? 10 : 16, x0 = n ? 0 : 168, x1 = W - (n ? 2 : 10), sc = (x1 - x0) / span, t0 = now + 0.5 - span; // 右边留半秒，「现在」线不压最后一个请求点
    const X = (t) => x0 + Math.max(0, Math.min(span, t - t0)) * sc;
    const tl = timeline(changes, now + 0.5), th = n ? 30 : 34, gap = n ? 26 : 14, top = n ? 24 : 26;
    const ty = (i) => top + i * (th + gap) + (n ? 16 : 0), H = ty(3) + th + (n ? 40 : 38);
    const lab = [['你改的 Service', 'Service spec'], ['名单', 'EndpointSlice'], ['转发表', '节点规则'], ['请求', '每秒一次']];
    let o = '';
    lab.forEach(([a, b], i) => {
      o += n ? T(0, ty(i) - 6, `${a} · ${b}`, 't2') : T(0, ty(i) + 15, a, 'b') + T(0, ty(i) + 32, b, 't3');
    });
    const band = (i, arr, text, bad, fill) => arr.forEach((s) => {
      if (s.end <= t0) return;
      const a = X(s.t), b = X(s.end), w = b - a, y = ty(i), lb = text(s), isBad = bad(s);
      o += R(a, y, w, th, fill, isBad ? 'var(--bad)' : 'var(--rule)', `rx="2"${isBad ? ' stroke-dasharray="4 3"' : ''}`);
      const fit = tw(lb, n ? 12 : 13, true) + 14 < w;
      if (fit) o += T(a + 8, y + th / 2 + 5, lb, `m ${isBad ? 'bad' : ''}`);
    });
    band(0, tl.spec, (s) => `app=${s.sel} → ${s.port}`, () => false, 'var(--land)');
    band(1, tl.eps, (s) => (s.pods.length ? `${s.pods.join(' ')} :${s.port}` : '空'), (s) => !s.pods.length, 'var(--sea)');
    band(2, tl.rules, (s) => (s.pods.length ? (n ? '' : '→ ') + s.pods.map((p) => IP[p] + ':' + s.port).join(' ') : '无后端'), (s) => !s.pods.length, 'var(--sea)');
    // 改动发生处
    changes.forEach((c) => {
      if (c.t <= t0) return;
      const x = X(c.t);
      o += L(x, ty(0) - 4, x, ty(2) + th + 4, 'var(--route)', 'stroke-width="1.5" stroke-dasharray="3 3"');
      o += L(X(c.t + LAG_EP), ty(1) - 3, X(c.t + LAG_EP), ty(1) + th + 3, 'var(--ink-2)');
      o += L(X(c.t + LAG_EP + LAG_RULE), ty(2) - 3, X(c.t + LAG_EP + LAG_RULE), ty(2) + th + 3, 'var(--ink-2)');
    });
    tl.reqs.forEach((r) => {
      if (r.t <= t0) return;
      const x = X(r.t), y = ty(3) + th / 2;
      o += R(x - 11, y - 11, 22, 22, r.ok ? 'none' : 'var(--sea)', r.ok ? 'var(--ok)' : 'var(--bad)', 'rx="11"');
      o += T(x, y + 5, r.ok ? r.body.slice(-1) : '✗', `c m ${r.ok ? 'ok' : 'bad'}`);
    });
    const nx = X(now + 0.5);
    o += L(nx, top - 10, nx, ty(3) + th + 6, 'var(--route)', 'stroke-width="2"') + T(nx - 4, top - 12 + (n ? 0 : 0), '现在', 'e r');
    const fy = H - 8;
    o += T(n ? 0 : x0, fy, n ? 'a/b 为命中的后端，延迟为示意' : '圆里的 a、b 是这次命中的后端。几处更新的先后是真的，间隔秒数为示意，本课没测收敛时长。', 't3');
    k.paint(W, H, o, `Service ${cur().sel} 端口 ${cur().port}`);
    sSel.el.querySelectorAll('button').forEach((b) => (b.disabled = k.busy()));
    sPort.el.querySelectorAll('button').forEach((b) => (b.disabled = k.busy()));
  }
  k.say('selector 是 app=web，targetPort 8080，三处都对得上，每秒一次请求都成功。改一处，看名单、转发表和请求按什么先后变。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
