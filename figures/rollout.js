// rollout：新旧两组副本在「可用下限」和「总数上限」之间一拍拍换位。
import { frame, T, R, L, HATCH } from './_kit-cluster.js';

// 计算部分：每拍先让上一拍新建的 Pod 就绪，再扩新，再按可用下限缩旧。
export function simulate(rep, surge, unav, healthy = true) {
  if (!surge && !unav) return { invalid: true, rows: [] };
  let old = rep, nr = 0, nn = 0, same = 0;
  const rows = [{ old, nr, nn }];
  for (let i = 0; i < 20; i++) {
    if (healthy) { nr += nn; nn = 0; }
    const total = old + nr + nn, all = nr + nn;
    const target = Math.min(rep, all + Math.max(0, rep + surge - total));
    nn += target - all;
    old -= Math.min(old, Math.max(0, old + nr - (rep - unav)));
    const row = { old, nr, nn }, prev = rows[rows.length - 1];
    if (row.old === prev.old && row.nr === prev.nr && row.nn === prev.nn) { if (++same >= 1) return { rows, stuck: true }; }
    rows.push(row);
    if (!old && nr === rep) return { rows, done: true };
  }
  return { rows, stuck: true };
}

export default function mount(host, ctx = {}) {
  const p = { rep: 2, surge: 1, unav: 0, ok: true };
  let shown = 99;
  const k = frame(host, 'rollout', '', draw, ctx);
  const re = (key) => (v) => { p[key] = key === 'ok' ? v === '1' : +v; segs[key].set(v); play(); };
  const segs = {
    rep: k.seg('replicas', [[2, '2'], [4, '4'], [6, '6']], 2, re('rep')),
    surge: k.seg('maxSurge', [[0, '0'], [1, '1'], [2, '2']], 1, re('surge')),
    unav: k.seg('maxUnavailable', [[0, '0'], [1, '1'], [2, '2']], 0, re('unav')),
    ok: k.seg('新版本', [['1', '能就绪'], ['0', '探针写错了']], '1', re('ok')),
  };
  k.btn('重放这次发布', () => play());
  function play() {
    const r = simulate(p.rep, p.surge, p.unav, p.ok);
    shown = 1;
    k.seq(r.rows.slice(1).map((_, i) => () => { shown = i + 2; draw(); }), 420, () => k.say(explain(r)));
    draw();
  }
  function explain(r) {
    if (r.invalid) return 'maxSurge 和 maxUnavailable 不能同时为 0，那样一个 Pod 也换不动，API 会直接拒绝。';
    const last = r.rows[r.rows.length - 1], lo = p.rep - p.unav, hi = p.rep + p.surge;
    if (r.done) return `${r.rows.length - 1} 拍换完。可用数一直不低于 ${lo}，总数一直不超过 ${hi}。${p.unav ? '允许少 ' + p.unav + ' 个，所以换得快一些，代价是中途容量变小。' : '可用数一个都不能少，所以要等新 Pod 就绪，才能删旧 Pod。'}`;
    return `新 Pod 起来了但一直不就绪，发布停在这里：旧的剩 ${last.old} 个在扛流量。${p.unav ? `可用已经降到 ${last.old}，正好卡在下限。` : '旧副本一个没少，请求照常成功。'}控制器不会自己回滚，默认 600 秒后 Progressing 变成 False。`;
  }

  function draw() {
    const W = k.W(), n = W < 600, r = simulate(p.rep, p.surge, p.unav, p.ok), rows = r.rows.slice(0, shown);
    const sq = n ? 18 : 28, gp = n ? 4 : 8, x0 = n ? 44 : 120, rh = n ? 26 : 38, top = n ? 62 : 58;
    const xs = (c) => x0 + c * (sq + gp), lo = p.rep - p.unav, hi = p.rep + p.surge, maxRows = Math.max(rows.length, 5);
    const H = top + maxRows * rh + (n ? 48 : 40);
    let o = '';
    if (r.invalid) {
      o += T(0, 40, 'maxSurge 与 maxUnavailable 同时为 0：API 拒绝这个 Deployment', 'bad');
      k.paint(W, 80, o);
      return;
    }
    // 上下限
    const lx = xs(lo) - gp / 2, hx = xs(hi) - gp / 2, yb = top + maxRows * rh;
    o += L(lx, top - 22, lx, yb, 'var(--ok)', 'stroke-width="1.5" stroke-dasharray="5 4"');
    o += L(hx, top - 22, hx, yb, 'var(--warn)', 'stroke-width="1.5" stroke-dasharray="5 4"');
    o += T(lx - 4, top - 28, n ? `可用≥${lo}` : `可用不低于 ${lo}`, 'e ok') + T(hx + 4, top - 28, n ? `总数≤${hi}` : `总数不超过 ${hi}`, 'warn');
    if (!n) o += T(0, top - 28, '一行是一拍', 't3');
    rows.forEach((row, i) => {
      const y = top + i * rh, cells = [...Array(row.old).fill('o'), ...Array(row.nr).fill('r'), ...Array(row.nn).fill('n')];
      o += T(0, y + sq - 5, n ? `${i}` : i ? `第 ${i} 拍` : '开始', 't3' + (n ? ' m' : ''));
      cells.forEach((c, j) => {
        const f = c === 'o' ? 'var(--land)' : c === 'r' ? 'var(--shoal-2)' : HATCH, s = c === 'o' ? 'var(--land-line)' : c === 'r' ? 'var(--ink)' : 'var(--bad)';
        o += R(xs(j), y, sq, sq, f, s, `rx="2"${c === 'n' ? ' stroke-dasharray="3 2"' : ''}`);
      });
      if (!n) o += T(Math.max(hx, xs(cells.length)) + 24, y + sq - 5, `可用 ${row.old + row.nr} · 总数 ${cells.length}`, 'm t2');
    });
    if (r.stuck && shown >= r.rows.length) o += T(n ? x0 : Math.max(hx, xs(r.rows[r.rows.length - 1].old + r.rows[r.rows.length - 1].nn + r.rows[r.rows.length - 1].nr)) + 24, top + rows.length * rh + sq - 6, '停住了', 'bad b');
    const fy = H - 10;
    const lg = [['var(--land)', 'var(--land-line)', '旧版本'], ['var(--shoal-2)', 'var(--ink)', '新版本，已就绪'], [HATCH, 'var(--bad)', '新版本，未就绪']];
    let lxp = 0;
    lg.forEach(([f, s, t]) => {
      o += R(lxp, fy - 11, 13, 13, f, s, 'rx="2"') + T(lxp + 19, fy, t, 't2');
      lxp += n ? (t.length > 3 ? 118 : 70) : 150;
    });
    k.paint(W, H, o, `发布：${rows.length - 1} 拍`);
  }
  k.say(explain(simulate(p.rep, p.surge, p.unav, p.ok)), false);
  draw();
  return { update() {}, destroy: k.destroy };
}
