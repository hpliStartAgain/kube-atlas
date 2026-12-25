// controllers：期望线与实际格子之间的差，被 ReplicaSet 一批批补上。
import { frame, T, R, L, P, HATCH } from './_kit-cluster.js';

// 计算部分：从 (期望 d, 实际 a, 配额 q) 推出之后每一拍的记录。
export function reconcile(d, a, q = null) {
  const out = [];
  let fails = 0;
  for (let guard = 0; a !== d && guard < 8; guard++) {
    if (a > d) {
      out.push({ d, a: d, rm: a - d, note: `删 ${a - d}` });
      a = d;
      break;
    }
    let need = d - a, size = 1, failed = false;
    while (need > 0) {
      const b = Math.min(size, need), ok = q == null ? b : Math.max(0, Math.min(b, q - a));
      a += ok;
      need -= b;
      if (ok < b) {
        out.push({ d, a, add: ok, fail: b - ok, note: 'FailedCreate' });
        failed = true;
        break;
      }
      out.push({ d, a, add: b, note: `+${b}` });
      size *= 2;
    }
    if (failed) {
      out.push({ d, a, note: '退避' });
      if (++fails >= 2) break;
    }
  }
  return out;
}
export const opening = () => [
  { d: 2, a: 2 }, { d: 2, a: 1, gone: 1, note: '被删' }, ...reconcile(2, 1), { d: 2, a: 2 }, ...reconcile(5, 2), { d: 5, a: 5 },
];

const CSS = `.fig-controllers-new{stroke:var(--ink);stroke-width:1.6}`;

export default function mount(host, ctx = {}) {
  let log = opening(), q = null;
  const k = frame(host, 'controllers', CSS, draw, ctx);
  const last = () => log[log.length - 1];
  const push = (rows, msg) => {
    k.seq(rows.map((r) => () => { log = [...log, r].slice(-24); draw(); }), 360, () => { k.say(msg()); draw(); });
    draw();
  };
  const segD = k.seg('期望 replicas', [[2, '2'], [5, '5'], [8, '8']], 5, (v) => {
    if (k.busy()) return;
    const a = last().a, rows = reconcile(+v, a, q);
    segD.set(v);
    push(rows, () => {
      const f = rows.some((r) => r.fail), end = last().a;
      if (+v < a) return `期望降到 ${v}，多出来的 ${a - v} 个一次删掉，删除不分批。`;
      if (f) return `有一批撞上配额，记一条 FailedCreate，这一轮剩下的批次直接跳过。控制器退避后再试，数量停在 ${end}。放开配额它会自己补齐。`;
      if (+v === a) return '期望和实际本来就一样，控制器这一轮什么也不做。';
      return `期望从 ${a} 改成 ${v}。ReplicaSet 一批批建：先 1 个，成了再翻倍。配额或准入一拦，后面的请求就不白发。`;
    });
  });
  const segQ = k.seg('命名空间配额', [['none', '不限'], [3, 'pods 最多 3']], 'none', (v) => {
    if (k.busy()) return;
    q = v === 'none' ? null : +v;
    segQ.set(v);
    const { d, a } = last();
    const rows = q != null && a > q ? [] : reconcile(d, a, q);
    if (!rows.length) {
      k.say(q == null ? '配额放开了。现在期望和实际一致，没有差额要补。' : '配额只管新建。已经在跑的 Pod 不会因此被删，下次扩容才会撞上。');
      return draw();
    }
    push(rows, () => (q == null ? `配额放开，下一次重试就把差额补上了，现在是 ${last().a} 个。` : `配额卡住了，数量停在 ${last().a}。`));
  });
  const bDel = k.btn('删掉一个 Pod', () => {
    if (k.busy()) return;
    const { d, a } = last();
    if (!a) return;
    const rows = [{ d, a: a - 1, gone: 1, note: '被删' }, ...reconcile(d, a - 1, q)];
    push(rows, () => rows.some((r) => r.fail)
      ? '少了一个，控制器想补，却撞上配额。'
      : '你删了一个，下一轮 ReplicaSet 发现少了，补了一个新的。新 Pod 换了名字和 UID，原来那个没有复活。');
  });

  function draw() {
    const W = k.W(), n = W < 600, cols = n ? 10 : 18, x0 = n ? 26 : 140, x1 = W - (n ? 4 : 96);
    const cw = (x1 - x0) / cols, sq = n ? 12 : 15, gap = 3, top = n ? 44 : 36, base = top + 8 * (sq + gap) + 4, H = base + (n ? 46 : 44);
    const rows = [...Array(Math.max(0, cols - log.length)).fill({ d: log[0].d, a: log[0].a }), ...log].slice(-cols), y = (c) => base - c * (sq + gap);
    let o = '';
    o += n ? T(0, 16, 'Pod 数', 'h') + T(64, 16, '一列是一拍，时间为示意', 't3') : T(0, top + 14, 'Pod 数', 'h') + T(0, top + 34, '一列是一拍', 't3') + T(0, top + 52, '时间为示意', 't3');
    for (let c = 0; c <= 8; c += 2) o += T(x0 - 8, y(c) + 4, c, 'e t3 m');
    o += L(x0, base + 1, x1, base + 1, 'var(--rule)');
    let path = '';
    rows.forEach((r, i) => {
      const cx = x0 + i * cw + (cw - sq) / 2;
      // 期望线（阶梯）
      const yy = y(r.d) - gap / 2;
      path += `${i ? 'L' : 'M'}${x0 + i * cw} ${yy}H${x0 + (i + 1) * cw}`;
      // 差额
      if (r.a < r.d) o += R(cx - 2, y(r.d) + gap / 2, sq + 4, (r.d - r.a) * (sq + gap), HATCH);
      for (let j = 0; j < r.a; j++) {
        const fresh = r.add && j >= r.a - r.add;
        o += R(cx, y(j + 1) + gap, sq, sq, 'var(--land)', fresh ? 'var(--ink)' : 'var(--land-line)', `rx="2"${fresh ? ' class="fig-controllers-new"' : ''}`);
      }
      for (let j = 0; j < (r.fail || 0); j++) o += R(cx, y(r.a + j + 1) + gap, sq, sq, 'none', 'var(--bad)', 'rx="2" stroke-dasharray="3 2"');
      for (let j = 0; j < (r.gone || r.rm || 0); j++) o += R(cx + 2, y(r.a + j + 1) + gap + 2, sq - 4, sq - 4, 'none', 'var(--ink-3)', 'rx="2" stroke-dasharray="2 2"');
      if (r.note) {
        const cls = r.fail ? 'bad' : r.gone ? 'r' : r.note === '退避' ? 'warn' : 't2';
        const t = n ? { FailedCreate: '失败', '被删': '删', '退避': '等' }[r.note] || r.note : r.note === 'FailedCreate' ? '失败' : r.note;
        o += T(x0 + i * cw + cw / 2, base + 18, t, `c ${cls}`);
      }
    });
    o += P(path, 'var(--ink)', 'none', 'stroke-width="2"');
    const lr = rows[rows.length - 1];
    if (!n) o += T(x1 + 10, y(lr.d) + 4, '期望', 'b') + T(x1 + 10, y(lr.d) + 22, `replicas ${lr.d}`, 't2 m');
    const ly = H - 8;
    o += R(0, ly - 10, 12, 12, 'var(--land)', 'var(--land-line)', 'rx="2"') + T(18, ly, '实际 Pod', 't2');
    o += R(n ? 92 : 100, ly - 10, 12, 12, HATCH) + T(n ? 110 : 118, ly, '差额', 't2');
    o += L(n ? 160 : 176, ly - 4, n ? 180 : 200, ly - 4, 'var(--ink)', 'stroke-width="2"') + T(n ? 186 : 206, ly, '期望', 't2');
    if (!n) o += R(260, ly - 10, 12, 12, 'none', 'var(--bad)', 'rx="2" stroke-dasharray="3 2"') + T(278, ly, '被拒的创建', 't2');
    k.paint(W, H, o, `期望 ${lr.d} 个，实际 ${lr.a} 个`);
    bDel.disabled = k.busy() || !lr.a;
    segD.set(lr.d);
  }
  k.say('先是一个 Pod 被删，下一拍就补上。后来期望从 2 改成 5，ReplicaSet 先建 1 个，成了再建 2 个。改一下期望或配额，看差额怎样补。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
