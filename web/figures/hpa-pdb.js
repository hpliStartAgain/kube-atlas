// hpa-pdb：副本数是比例算出来的，PDB 的驱逐额度跟着健康副本数走。
import { frame, T, R, L, P, HATCH } from './_kit-cluster.js';

export const CFG = { cur: 4, target: 50, min: 2, max: 6, minAvail: 1 };
// 计算部分：HPA 原始推荐、容差、上下限与缩容窗口。
export function hpa(usage, req, c = CFG) {
  const util = Math.round((100 * usage) / req), ratio = util / c.target;
  const raw = Math.ceil(c.cur * ratio), skip = ratio >= 0.9 && ratio <= 1.1;
  const clamped = Math.min(c.max, Math.max(c.min, skip ? c.cur : raw));
  const wait = clamped < c.cur; // 缩容稳定窗口内先不动
  return { util, ratio, raw, skip, clamped, final: wait ? c.cur : clamped, wait };
}
export const pdb = (replicas, evicting, minAvail = CFG.minAvail) => {
  const healthy = replicas - evicting;
  return { healthy, desired: minAvail, allowed: Math.max(0, healthy - minAvail) };
};

export default function mount(host, ctx = {}) {
  let usage = 100, req = 100, ev = 0;
  const k = frame(host, 'hpa-pdb', '', draw, ctx);
  const rg = k.range('每个 Pod 平均 CPU', { min: 20, max: 200, step: 10, value: usage }, (v) => { usage = v; ev = 0; k.say(sayHpa()); draw(); });
  const sr = k.seg('requests.cpu', [[100, '100m'], [200, '200m']], 100, (v) => { req = +v; ev = 0; sr.set(v); k.say(sayHpa()); draw(); });
  const bEv = k.btn('drain：驱逐一个 Pod', () => {
    const h = hpa(usage, req), d = pdb(h.final, ev);
    if (!d.allowed) return k.say('额度用完了，Eviction API 回 429，drain 在这里等。替补 Pod 就绪、健康数回来之前，一个也赶不走。直接 delete 会绕过这道检查。'), draw();
    ev++;
    const left = pdb(h.final, ev).allowed;
    k.say(`drain 走 Eviction API，PDB 还有额度，放行。现在额度剩 ${left}。` + (left ? '' : '再驱逐一个试试。'));
    draw();
  });
  const bRep = k.btn('替补就绪', () => { ev = Math.max(0, ev - 1); k.say(`Deployment 在别处补的 Pod 就绪了，健康数回来，额度也跟着回来。`); draw(); });
  function sayHpa() {
    const h = hpa(usage, req);
    let t = `每个 Pod 平均 ${usage}m，requests 是 ${req}m，利用率 ${h.util}%，是目标 50% 的 ${+h.ratio.toFixed(2)} 倍。`;
    if (h.skip) return t + '比值落在 0.9 到 1.1 之间，HPA 不动。';
    t += `${CFG.cur} × ${+h.ratio.toFixed(2)} 向上取整是 ${h.raw}`;
    if (h.raw > CFG.max) t += `，超过上限 ${CFG.max}，定在 ${CFG.max}。`;
    else if (h.raw < CFG.min) t += `，低于下限 ${CFG.min}，定在 ${CFG.min}。`;
    else t += '。';
    if (h.wait) t += '这是缩容，要过 5 分钟稳定窗口，副本先不动。';
    return t + `PDB 至少留 ${CFG.minAvail} 个健康的，能驱逐 ${pdb(h.final, 0).allowed} 个。`;
  }

  function draw() {
    const W = k.W(), n = W < 600, h = hpa(usage, req), d = pdb(h.final, ev);
    const slots = 10, sw = n ? 26 : 44, sg = n ? 6 : 10, x0 = n ? 0 : 150, top = n ? 26 : 30;
    const sx = (i) => x0 + i * (sw + sg);
    let o = '';
    // 利用率条
    const bw = n ? W - 8 : 520, by = top + 8, full = 400, ux = (v) => x0 + (Math.min(v, full) / full) * bw;
    o += n ? T(0, top - 6, `CPU 利用率 = 用量 ÷ requests`, 't2') : T(0, by + 16, '利用率', 'b') + T(0, by + 34, '用量 ÷ requests', 't3');
    o += R(x0, by, bw, 22, 'var(--sea)', 'var(--rule)', 'rx="2"') + R(x0, by, ux(h.util) - x0, 22, 'var(--land)', 'var(--land-line)', 'rx="2"');
    o += L(ux(50), by - 6, ux(50), by + 28, 'var(--ink)', 'stroke-width="2"') + T(ux(50) + 4, by + 42, '目标 50%', 't2');
    o += T(Math.min(ux(h.util), x0 + bw) - 6, by + 16, `${h.util}%`, 'e m b');
    // 算式
    const fy = by + (n ? 74 : 76);
    const expr = h.skip ? `比值 ${+h.ratio.toFixed(2)}，在容差内，不动` : `${CFG.cur} × ${+h.ratio.toFixed(2)} → ${h.raw}${h.raw !== h.clamped ? `，夹到 ${h.clamped}` : ''}${h.wait ? '，等 5 分钟' : ''}`;
    o += n ? T(0, fy, expr, 'm') : T(0, fy, 'HPA', 'b') + T(x0, fy, expr, 'm', 'style="font-size:16px"');
    // 副本槽
    const ry = fy + (n ? 22 : 24), maxX = sx(CFG.max) - sg / 2;
    if (!n) o += T(0, ry + 26, '副本', 'b') + T(0, ry + 44, '假设扩缩已完成', 't3');
    for (let i = 0; i < slots; i++) {
      const x = sx(i), live = i < h.final, evd = live && i >= h.final - ev, want = !live && i < Math.min(h.raw, slots) && !h.skip;
      if (live) o += R(x, ry, sw, sw, evd ? 'none' : 'var(--shoal-2)', evd ? 'var(--route)' : 'var(--ink)', `rx="2"${evd ? ' stroke-dasharray="4 3"' : ''}`);
      else if (want) o += R(x, ry, sw, sw, HATCH, 'var(--ink-3)', 'rx="2" stroke-dasharray="3 3"');
    }
    if (h.raw > slots && !h.skip) o += T(sx(slots) - 4, ry + sw / 2 + 5, `…${h.raw}`, 'm t3');
    o += L(maxX, ry - 10, maxX, ry + sw + 10, 'var(--warn)', 'stroke-width="2"') + T(maxX + 4, ry - 12, `上限 ${CFG.max}`, 'warn');
    // PDB 额度
    const py = ry + sw + (n ? 22 : 26), keepX = sx(CFG.minAvail) - sg / 2, endX = sx(h.final) - sg / 2;
    if (!n) o += T(0, py + 16, 'PDB', 'b') + T(0, py + 34, `minAvailable ${CFG.minAvail}`, 't3');
    o += P(`M${x0} ${py}v8H${keepX - 3}v-8`, 'var(--ink-2)') + T(x0, py + 26, n ? '留着' : '必须留着', 't2');
    if (endX > keepX + 4) {
      o += P(`M${keepX + 3} ${py}v8H${endX}v-8`, d.allowed ? 'var(--ok)' : 'var(--bad)');
      o += T(keepX + 6, py + 26, `可驱逐 ${d.allowed}`, d.allowed ? 'ok' : 'bad');
      if (ev) o += T(keepX + 6, py + 46, `驱逐中 ${ev}，替补还没就绪`, 'r');
    }
    const H = py + 60;
    k.paint(W, H, o, `利用率 ${h.util}%，副本 ${h.final}，可驱逐 ${d.allowed}`);
    rg.out(`${usage}m`);
    bRep.disabled = !ev;
    bEv.disabled = false;
  }
  k.say(sayHpa(), false);
  draw();
  return { update() {}, destroy: k.destroy };
}
