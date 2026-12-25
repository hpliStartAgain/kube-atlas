// observe-slo：1000 个请求里的失败，与 SLO 允许的预算比，得到燃烧率；燃烧率决定预算条多快烧完。
import { frame, T, R, L, P, HATCH } from './_kit-cluster.js';

export const TOTAL = 1000, WINDOW = 30;
const r3 = (x) => Math.round(x * 1000) / 1000;
// 计算部分。
export function budget(errors, slo, total = TOTAL) {
  const allowed = r3(total * (1 - slo)), burn = r3(errors / total / (1 - slo));
  return { allowed, errors, remaining: r3(allowed - errors), burn, sli: r3((total - errors) / total), days: burn ? r3(WINDOW / burn) : Infinity, hour: Math.round((burn * 10000) / (WINDOW * 24)) / 100 };
}
const pos = (i) => (i * 613 + 137) % TOTAL;

export default function mount(host, ctx = {}) {
  let errors = 10, slo = 0.995;
  const k = frame(host, 'observe-slo', '', draw, ctx);
  const ss = k.seg('SLO', [[0.99, '99%'], [0.995, '99.5%'], [0.999, '99.9%']], 0.995, (v) => { slo = +v; ss.set(v); k.say(explain()); draw(); });
  const rg = k.range('1000 个请求里失败', { min: 0, max: 30, value: errors }, (v) => { errors = v; k.say(explain()); draw(); });
  function explain() {
    const b = budget(errors, slo), pct = `${+(slo * 100).toFixed(1)}%`;
    if (!errors) return `一个没错，燃烧率 0，预算不动。`;
    let t = `1000 个请求错了 ${errors} 个。SLO ${pct} 只允许错 ${b.allowed} 个，`;
    t += b.remaining < 0 ? `预算超支 ${r3(-b.remaining)} 个。` : b.remaining ? `预算还剩 ${b.remaining} 个。` : '预算正好用完。';
    t += `燃烧率 ${b.burn}：`;
    if (b.burn > 1) t += `照这个速度，30 天的预算 ${+b.days.toFixed(1)} 天就烧完，一小时烧掉约 ${b.hour}%。`;
    else if (b.burn === 1) t += '照这个速度，30 天刚好烧完。';
    else t += '照这个速度，30 天窗口用不完。';
    return t;
  }

  function draw() {
    const W = k.W(), n = W < 600, b = budget(errors, slo);
    const cols = n ? 40 : 50, cs = n ? 6 : 7, cg = n ? 2.4 : 3, top = n ? 24 : 34, rows = TOTAL / cols;
    const gw = cols * (cs + cg), gh = rows * (cs + cg);
    let o = '';
    o += T(0, top - 12, n ? '1000 个请求，一格一个（示意）' : '1000 个请求，一格一个（教学构造的计数）', 't2');
    const errSet = new Set([...Array(errors)].map((_, i) => pos(i)));
    for (let i = 0; i < TOTAL; i++) {
      const x = (i % cols) * (cs + cg), y = top + Math.floor(i / cols) * (cs + cg), e = errSet.has(i);
      o += R(x, y, cs, cs, e ? 'var(--bad)' : 'var(--shoal-2)', 'none', e ? '' : 'opacity=".8"');
    }
    // 预算条
    const by = top + gh + (n ? 24 : 30), slots = Math.max(b.allowed, errors, 1), bw = n ? W - 6 : gw, sw = bw / Math.max(slots, 10);
    o += T(0, by - 8, `预算：允许失败 ${b.allowed} 个`, 'b');
    for (let i = 0; i < Math.max(slots, 10); i++) {
      const x = i * sw, inB = i < b.allowed, used = i < errors;
      if (!inB && !used) continue;
      o += R(x + 1, by, sw - 2, 20, used ? (inB ? 'var(--warn)' : HATCH) : 'var(--sea)', used && !inB ? 'var(--bad)' : 'var(--rule)', 'rx="2"');
    }
    o += T(0, by + 40, b.remaining < 0 ? `超支 ${r3(-b.remaining)} 个` : `剩 ${b.remaining} 个`, b.remaining < 0 ? 'bad' : 'ok');
    // 燃尽图
    const cx0 = n ? 30 : gw + 90, cx1 = W - (n ? 8 : 10), cy0 = n ? by + 90 : top + 6, cy1 = n ? cy0 + 150 : top + gh + 70;
    const X = (d) => cx0 + (d / WINDOW) * (cx1 - cx0), Y = (f) => cy0 + (1 - f) * ((cy1 - cy0) * 0.8);
    o += T(cx0, cy0 - 12, n ? '30 天预算还剩多少' : '30 天预算还剩多少（按流量均匀外推）', 't2');
    o += L(cx0, Y(1), cx0, Y(0), 'var(--rule)') + L(cx0, Y(0), cx1, Y(0), 'var(--rule)');
    o += T(cx0 - 6, Y(1) + 4, '100%', 'e t3 m') + T(cx0 - 6, Y(0) + 4, '0', 'e t3 m');
    [0, 10, 20, 30].forEach((d) => (o += T(X(d), Y(0) + 18, d ? `${d} 天` : '0', 'c t3')));
    o += P(`M${X(0)} ${Y(1)}L${X(30)} ${Y(0)}`, 'var(--ink-3)', 'none', 'stroke-dasharray="4 4"');
    if (!n) o += T(X(30) - 6, Y(0) - 8 - 16, '燃烧率 1', 'e t3');
    if (b.burn > 0) {
      const end = Math.min(WINDOW, b.days), f = 1 - (b.burn * end) / WINDOW;
      o += P(`M${X(0)} ${Y(1)}L${X(end)} ${Y(Math.max(0, f))}`, 'var(--bad)', 'none', 'stroke-width="2.5"');
      if (b.days <= WINDOW) {
        o += L(X(end), Y(0) - 6, X(end), Y(0) + 6, 'var(--bad)', 'stroke-width="2"');
        o += T(Math.min(X(end) + 6, cx1 - 90), Y(0) - 12, `第 ${+b.days.toFixed(1)} 天用完`, 'bad');
      }
      o += T(cx1, cy0 - 12, `燃烧率 ${b.burn}`, 'e bad b');
    } else o += P(`M${X(0)} ${Y(1)}H${X(30)}`, 'var(--ok)', 'none', 'stroke-width="2.5"');
    const H = Math.max(cy1, by + 46) + 8;
    k.paint(W, H, o, `失败 ${errors}，允许 ${b.allowed}，燃烧率 ${b.burn}`);
    rg.out(`${errors} 个`);
  }
  k.say(explain(), false);
  draw();
  return { update() {}, destroy: k.destroy };
}
