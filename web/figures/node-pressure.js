// node-pressure：节点内存是一只水箱。memory.available 掉过阈值，kubelet 按「超 requests、优先级、超出量」当场驱逐。
import { frame, T, R, L, P, HATCH } from './_kit-cluster.js';

export const CAP = 4096, SYS = 900, LINE = 100;
export const base = (batch, prio) => [
  { n: 'api', q: 'Guaranteed', use: 800, req: 1024, prio: 1000 },
  { n: 'cache', q: 'BestEffort', use: 600, req: 0, prio: 1000 },
  { n: 'batch', q: 'Burstable', use: batch, req: 512, prio },
];
// 计算部分：排序键照 kubelet 的内存压力排序；循环驱逐直到 available 回到阈值以上。
export function rank(pods) {
  return [...pods].sort((a, b) => (b.use > b.req) - (a.use > a.req) || a.prio - b.prio || (b.use - b.req) - (a.use - a.req));
}
export function pressure(pods) {
  const avail = (ps) => CAP - SYS - ps.reduce((s, p) => s + p.use, 0);
  let live = pods.slice();
  const before = avail(live), evicted = [];
  while (avail(live) < LINE && live.length) {
    const v = rank(live)[0];
    evicted.push(v.n);
    live = live.filter((p) => p !== v);
  }
  return { before, after: avail(live), evicted, order: rank(pods).map((p) => p.n) };
}

const MI = (v) => (v >= 1024 ? `${+(v / 1024).toFixed(2)}Gi` : `${v}Mi`);

export default function mount(host, ctx = {}) {
  let batch = 1000, prio = 0, gone = [];
  const k = frame(host, 'node-pressure', '', draw, ctx);
  const rg = k.range('batch 的内存用量', { min: 400, max: 1900, step: 50, value: batch }, (v) => { batch = v; check(); });
  const sp = k.seg('batch 的优先级', [[0, '0'], [2000, '2000']], 0, (v) => { prio = +v; sp.set(v); check(); });
  const bReset = k.btn('把被驱逐的 Pod 补回来', () => { gone = []; batch = 1000; rg.set(batch); k.say('补回来了，batch 用量回到 1Gi。'); draw(); });
  function check() {
    const live = base(batch, prio).filter((p) => !gone.includes(p.n)), r = pressure(live);
    if (r.evicted.length) {
      gone = [...gone, ...r.evicted];
      const first = r.evicted[0];
      k.say(`memory.available 掉到 ${r.before}Mi，低于 ${LINE}Mi，kubelet 当场驱逐 ${r.evicted.join('、')}。` +
        (first === 'batch' ? 'batch 用量超过 requests，优先级又最低，排第一。' : `${first} 同样超了 requests，优先级比 batch 低，先轮到它。`) +
        `水位回到 ${r.after}Mi。这条路是 kubelet 在本地按阈值做的，不走节点失联那条 50 秒加 300 秒的时间线。`);
    } else k.say(`memory.available = 容量 − 工作集，现在还剩 ${r.before}Mi。` + (r.before < 400 ? '已经很靠近那条线了。' : ''));
    draw();
  }

  function draw() {
    const W = k.W(), n = W < 600, pods = base(batch, prio), live = pods.filter((p) => !gone.includes(p.n));
    const avail = CAP - SYS - live.reduce((s, p) => s + p.use, 0);
    const tw = n ? 130 : 190, th = n ? 300 : 300, top = n ? 30 : 28, sc = th / CAP, bot = top + th;
    let o = '';
    o += T(0, top - 12, n ? '节点内存 4Gi（示意）' : '节点内存 4Gi（数值为示意）', 't2');
    o += R(0, top, tw, th, 'var(--sea)', 'var(--ink-3)', 'rx="2"');
    let y = bot;
    const layer = (h, fill, stroke, a, b, c) => {
      y -= h;
      o += R(1, y, tw - 2, h, fill, stroke, 'rx="1"');
      if (h > 30) o += T(10, y + 18, a, 'b') + T(10, y + 34, b, 't2 m');
      else if (h > 16) o += T(10, y + h / 2 + 5, a, 'b');
      return y;
    };
    layer(SYS * sc, HATCH, 'var(--rule)', '系统与其他', MI(SYS));
    pods.forEach((p) => {
      if (gone.includes(p.n)) return;
      const top0 = layer(p.use * sc, 'var(--land)', 'var(--land-line)', p.n, `${MI(p.use)}`);
      if (p.req && p.req < p.use) {
        const ry = top0 + (p.use - p.req) * sc;
        o += L(1, ry, tw - 1, ry, 'var(--ink-2)', 'stroke-dasharray="3 3"');
        if (!n) o += T(tw - 6, ry - 4, `requests ${MI(p.req)}`, 'e t3');
      }
    });
    const ly = top + LINE * sc, low = avail < LINE;
    o += L(-4, ly, tw + (n ? 10 : 20), ly, 'var(--bad)', 'stroke-width="2"');
    o += T(tw + (n ? 14 : 24), ly - 4, n ? '阈值 100Mi' : '驱逐阈值 100Mi', 'bad');
    const ah = Math.max(0, avail) * sc, am = Math.max(top + ah / 2 + 5, ly + 22);
    o += `<path d="M${tw + 6} ${top + 1}h6V${top + ah - 1}h-6" stroke="var(--ink-2)" fill="none"/>` + T(tw + (n ? 14 : 24), am, `available ${avail}Mi`, `m ${low ? 'bad' : 'ok'}`);
    // 排序表
    const rx = n ? 0 : tw + 190, ry0 = n ? bot + 70 : top + 64, cw = n ? [0, 52, 136, 186, 262] : [0, 90, 230, 330, 450];
    const hd = n ? ['Pod', 'QoS', '超 req', '优先级', '顺序'] : ['Pod', 'QoS', '超过 requests', '优先级', '驱逐顺序'];
    o += T(rx, ry0 - 34, n ? '内存压力时谁先走' : '内存压力时 kubelet 怎么排', 'h');
    hd.forEach((h, i) => (o += T(rx + cw[i], ry0 - 8, h, 't3')));
    rank(pods).forEach((p, i) => {
      const yy = ry0 + 18 + i * (n ? 26 : 30), g = gone.includes(p.n), over = p.use > p.req;
      if (g) o += R(rx - 6, yy - 17, (n ? W : W - rx) - 2, n ? 24 : 26, 'var(--route-wash)', 'none', 'rx="2"');
      o += T(rx + cw[0], yy, p.n, 'b');
      o += T(rx + cw[1], yy, p.q, 't2');
      o += T(rx + cw[2], yy, over ? (n ? '是' : `是，多 ${MI(p.use - p.req)}`) : '否', over ? 'warn' : 't2');
      o += T(rx + cw[3], yy, p.prio, 'm');
      o += T(rx + cw[4], yy, g ? 'Evicted' : `${i + 1}`, g ? 'r m' : 'm t2');
    });
    if (!n) o += T(rx, ry0 + 116, '先看用量是否超过 requests，再看优先级，最后看超出多少。QoS 名字本身不是排序键。', 't3');
    const H = n ? ry0 + 18 + 3 * 26 + 10 : bot + 12;
    k.paint(W, H, o, `memory.available ${avail}Mi，已驱逐 ${gone.join(' ') || '无'}`);
    rg.out(MI(batch));
    rg.input.disabled = gone.includes('batch');
    bReset.disabled = !gone.length;
  }
  k.say('节点 4Gi，memory.available = 容量 − 工作集，现在还剩 796Mi，离 100Mi 那条线还远。把 batch 的用量往上拖。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
