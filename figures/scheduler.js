// scheduler：一批节点先按污点、标签、requests 账本筛掉，剩下的再打分，最后写回 nodeName。
import { frame, T, R, L } from './_kit-cluster.js';

export const NODES = [
  { name: 'node-1', zone: 'a', alloc: 1900, used: 1500 },
  { name: 'node-2', zone: 'a', alloc: 1900, used: 600 },
  { name: 'node-3', zone: 'b', alloc: 1900, used: 1100 },
  { name: 'node-4', zone: 'b', alloc: 3800, used: 400, taint: 'gpu' },
  { name: 'node-5', zone: 'c', alloc: 1900, used: 1700 },
  { name: 'node-6', zone: 'c', alloc: 1900, used: 300 },
];
const MSG = {
  taint: 'node(s) had untolerated taint {gpu: true}',
  label: "node(s) didn't match Pod's node affinity/selector",
  cpu: 'Insufficient cpu',
};
// 过滤顺序照默认插件：TaintToleration → NodeAffinity → NodeResourcesFit。打分为示意的剩余比例。
export function schedule(pod, nodes = NODES) {
  const res = nodes.map((nd) => {
    let reason = null;
    if (nd.taint && !pod.tolerate) reason = 'taint';
    else if (pod.zone && pod.zone !== nd.zone) reason = 'label';
    else if (nd.used + pod.cpu > nd.alloc) reason = 'cpu';
    const score = reason ? null : Math.round((100 * (nd.alloc - nd.used - pod.cpu)) / nd.alloc);
    return { ...nd, reason, score };
  });
  let win = null;
  res.forEach((r) => { if (r.score != null && (!win || r.score > win.score)) win = r; });
  const cnt = {};
  res.forEach((r) => r.reason && (cnt[r.reason] = (cnt[r.reason] || 0) + 1));
  const parts = Object.keys(cnt).map((k) => `${cnt[k]} ${MSG[k]}`).sort();
  const message = win ? null : `0/${nodes.length} nodes are available: ${parts.join(', ')}.`;
  return { nodes: res, win: win && win.name, message, cnt };
}

const ZONES = [['', '不限'], ['a', 'zone=a'], ['c', 'zone=c'], ['x', 'zone=nonexistent']];
const SHORT = { taint: '污点', label: '标签', cpu: 'CPU 不够' };
const CSS = `.fig-scheduler-msg{font-family:var(--mono);font-size:13px;color:var(--bad);margin:10px 0 0;line-height:1.6;word-break:break-word}.fig-scheduler-msg:empty{display:none}`;

export default function mount(host, ctx = {}) {
  const pod = { zone: '', cpu: 500, tolerate: false };
  let phase = 3;
  const k = frame(host, 'scheduler', CSS, draw, ctx);
  const msg = document.createElement('p');
  msg.className = 'fig-scheduler-msg';
  k.svg.after(msg);
  const sz = k.seg('nodeSelector', ZONES, '', (v) => { pod.zone = v === 'x' ? 'nonexistent' : v; sz.set(v); run(); });
  const rg = k.range('requests.cpu', { min: 100, max: 2000, step: 100, value: 500 }, (v) => { pod.cpu = v; run(true); });
  const st = k.seg('容忍 gpu 污点', [['0', '不容忍'], ['1', '容忍']], '0', (v) => { pod.tolerate = v === '1'; st.set(v); run(); });
  k.btn('重新调度一次', () => run());

  function explain(r) {
    if (!r.win) {
      return `一个都没剩，Pod 停在 Pending，PodScheduled=False。` + (r.cnt.label
        ? '缺的是标签，抢占别的 Pod 也变不出来。'
        : r.cnt.cpu ? '算的是 requests 账本，节点实时有多闲不算数。' : '');
    }
    const out = r.nodes.filter((x) => x.reason).length;
    return `${r.nodes.length} 个节点先过筛，挡掉 ${out} 个。剩下的再打分，${r.win} 余量最大，调度器把它写进 spec.nodeName。之后才轮到那台节点的 kubelet。`;
  }
  function run(quick) {
    const r = schedule(pod);
    if (quick) {
      phase = 3;
      k.stop();
      k.say(explain(r));
      return draw();
    }
    k.seq([0, 1, 2, 3].map((p) => () => { phase = p; draw(); }), 520, () => k.say(explain(r)));
  }

  function draw() {
    const W = k.W(), n = W < 600, r = schedule(pod), N = r.nodes.length;
    const x0 = n ? 0 : 120, cw = (W - x0) / N, bw = n ? 22 : 34, top = n ? 76 : 58, bh = n ? 150 : 170, base = top + bh, H = base + (n ? 76 : 72);
    const sc = bh / 3800;
    let o = '';
    if (!n) {
      o += T(0, top - 30, '节点', 'h') + T(0, top - 10, '数字为示意', 't3');
      o += T(0, top + 30, 'CPU 账本', 'b') + T(0, top + 50, '已占 requests', 't3') + T(0, top + 68, '加这个 Pod', 't3');
      o += T(0, base + 30, phase < 2 ? '过滤' : '过滤与打分', 'b');
    } else o += T(0, 14, '节点（数字为示意）', 't2');
    r.nodes.forEach((nd, i) => {
      const cx = x0 + i * cw + cw / 2, out = phase >= 1 && nd.reason, win = phase >= 3 && r.win === nd.name;
      const op = out ? 'opacity=".45"' : '';
      o += `<g ${op}>`;
      o += T(cx, top - (n ? 34 : 30), nd.name, 'c m' + (win ? ' r' : ''));
      o += n ? T(cx, top - 18, `区 ${nd.zone}`, 'c t2') + (nd.taint ? T(cx, top - 2, '有污点', 'c warn') : '') : T(cx, top - 12, `zone=${nd.zone}${nd.taint ? ' · 有污点' : ''}`, 'c t2');
      const bx = cx - bw / 2, ah = nd.alloc * sc, uh = nd.used * sc, ph = pod.cpu * sc;
      o += R(bx, base - ah, bw, ah, 'var(--sea)', win ? 'var(--route)' : 'var(--ink-3)', `rx="2"${win ? ' stroke-width="2"' : ''}`);
      o += R(bx, base - uh, bw, uh, 'var(--land)', 'var(--land-line)', 'rx="2"');
      if (phase >= 1 && nd.reason !== 'taint' && nd.reason !== 'label') {
        const over = nd.used + pod.cpu > nd.alloc, yb = base - uh - ph;
        o += R(bx, yb, bw, ph, over ? 'none' : 'var(--route-wash)', over ? 'var(--bad)' : 'var(--route)', `rx="2"${over ? ' stroke-dasharray="3 2"' : ''}`);
      }
      o += '</g>';
      const ty = base + (n ? 22 : 30);
      if (phase >= 1 && nd.reason) o += T(cx, ty, SHORT[nd.reason], 'c bad');
      else if (phase >= 2) o += T(cx, ty, nd.score, `c m b${win ? ' r' : ''}`);
      if (win) o += T(cx, ty + 22, n ? '绑定' : '绑定到这里', 'c r');
    });
    o += L(x0, base + 0.5, W, base + 0.5, 'var(--rule)');
    const ly = H - 6;
    if (!n) o += R(0, ly - 10, 12, 12, 'var(--land)', 'var(--land-line)', 'rx="2"') + T(18, ly, '已占 requests', 't2') + R(130, ly - 10, 12, 12, 'var(--route-wash)', 'var(--route)', 'rx="2"') + T(148, ly, `这个 Pod 要 ${pod.cpu}m`, 't2') + T(330, ly, '打分为示意的剩余比例', 't3');
    else o += T(0, ly, `这个 Pod 要 ${pod.cpu}m，打分为示意`, 't2');
    k.paint(W, H, o, `调度：${r.win ? '绑定到 ' + r.win : '没有可用节点'}`);
    msg.textContent = phase >= 3 && r.message ? r.message + '（示意）' : '';
    rg.out(`${pod.cpu}m`);
  }
  k.say('Pod 要 500m CPU，不挑区，不容忍污点。6 个节点里挡掉 3 个，node-6 余量最大，被选中。改一下条件，看哪些节点被筛掉。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
