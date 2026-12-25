// pvc-csi：卷建在哪个区，要等 Pod 选好节点才知道。WaitForFirstConsumer 的 Pending 是在等这一步。
import { frame, T, R, L, P, wrap } from './_kit-cluster.js';

export const STAGES = ['PVC Pending', 'Bound', 'Attached', 'Mounted', '已回收'];
// 计算部分：mode = wffc | immediate；ops 为依次执行的动作。区 b 的节点 CPU 已满（示意）。
export function run(mode, ops) {
  const s = { disk: null, pod: null, pvc: 'Pending', stage: 0, note: 'waiting for first consumer', term: false };
  if (mode === 'immediate') Object.assign(s, { disk: 'b', pvc: 'Bound', stage: 1, note: '立即供应，建在 b 区' });
  for (const op of ops) {
    if (op === 'pod' && !s.pod) {
      if (mode === 'immediate' && s.disk === 'b') {
        s.pod = { zone: null, pending: true };
        s.note = "0/2 nodes are available: 1 Insufficient cpu, 1 node(s) had volume node affinity conflict.";
      } else {
        s.pod = { zone: 'a' };
        Object.assign(s, { disk: 'a', pvc: 'Bound', stage: 3, note: 'Bound → Attached → Mounted，/data 写读成功' });
      }
    }
    if (op === 'delpvc' && s.pvc !== 'Deleted') {
      if (s.pod && !s.pod.pending) Object.assign(s, { term: true, note: 'PVC Terminating：kubernetes.io/pvc-protection 还在，等 writer 结束' });
      else Object.assign(s, { pvc: 'Deleted', disk: null, stage: 4, note: 'reclaimPolicy Delete：PV 和底层卷一起删掉' });
    }
    if (op === 'delpod' && s.pod) {
      s.pod = null;
      if (s.term) Object.assign(s, { pvc: 'Deleted', disk: null, stage: 4, term: false, note: 'writer 结束，保护解除，PVC 删除，卷按 Delete 回收' });
      else if (s.stage === 3) Object.assign(s, { stage: 1, note: '卸载并解除关联，PVC 仍是 Bound，卷还在' });
    }
  }
  return s;
}

export default function mount(host, ctx = {}) {
  let mode = 'wffc', ops = [];
  const k = frame(host, 'pvc-csi', '', draw, ctx);
  const sm = k.seg('volumeBindingMode', [['wffc', 'WaitForFirstConsumer'], ['immediate', 'Immediate']], mode, (v) => { mode = v; ops = []; sm.set(v); k.say(v === 'wffc' ? 'PVC 停在 Pending，在等第一个用它的 Pod。现在创建 writer。' : 'Immediate 不等人，PVC 一创建就供应。供应器不知道 Pod 会去哪，这里把卷建在了 b 区。现在创建 writer。'); draw(); });
  const act = (op, say) => () => { ops = [...ops, op]; k.say(say(run(mode, ops))); draw(); };
  const bPod = k.btn('创建 writer', act('pod', (s) => s.pod.pending
    ? '卷在 b 区，Pod 只能去 b 区的节点，可那台 CPU 满了；a 区有空位却够不着卷。Pod 卡在 Pending，这就是先供应后调度的坑。'
    : '调度先给 writer 选了 a 区的节点（b 区 CPU 满了），卷随后建在 a 区。绑定、关联到节点、挂进容器，一步步往下走，/data 能读写了。'));
  const bDel = k.btn('删掉 PVC', act('delpvc', (s) => s.term
    ? 'writer 还在用它，PVC 卡在 Terminating。这是 pvc-protection 在保护数据，不是卡死。'
    : '没人在用，PVC 删掉后，reclaimPolicy 是 Delete，PV 和底层卷一起删了，数据回不来。'));
  const bPodDel = k.btn('删掉 writer', act('delpod', (s) => s.pvc === 'Deleted'
    ? 'writer 一结束，保护就解除，PVC 接着删掉，卷按 Delete 回收。'
    : 'writer 删了，卷从节点上卸下、解除关联。PVC 还是 Bound，数据还在。'));

  function draw() {
    const W = k.W(), n = W < 600, s = run(mode, ops);
    const top = n ? 64 : 52, zw = n ? (W - 10) / 2 : (W - 180) / 2, zh = n ? 190 : 196, zx = (z) => (n ? (z === 'a' ? 0 : zw + 10) : z === 'a' ? 150 : 150 + zw + 30);
    let o = '';
    // 悬着的 Pod 或 PVC
    o += T(0, n ? 16 : 18, n ? '两个可用区（示意）' : '两个可用区，b 区节点的 CPU 已满（示意）', 't2');
    if (!n) o += T(0, top + 26, 'PVC data', 'h') + T(0, top + 76, s.disk ? `卷在 ${s.disk} 区` : s.pvc === 'Deleted' ? '卷已删除' : '卷还没建', 't2') + T(0, top + 46, s.pvc === 'Deleted' ? '已删除' : s.term ? 'Terminating' : s.pvc, s.pvc === 'Pending' || s.term ? 'warn' : s.pvc === 'Deleted' ? 't3' : 'ok');
    else o += T(0, 40, `PVC data：${s.pvc === 'Deleted' ? '已删除' : s.term ? 'Terminating' : s.pvc}`, s.pvc === 'Pending' || s.term ? 'warn' : 'ok');
    ['a', 'b'].forEach((z) => {
      const x = zx(z);
      o += R(x, top, zw, zh, 'var(--shoal-2)', 'none', 'rx="3" opacity=".6"') + T(x + 12, top + 22, `${z} 区`, 'h');
      const nx = x + 14, ny = top + 40, nw = zw - 28, nh = n ? 70 : 74;
      o += R(nx, ny, nw, nh, 'var(--land)', 'var(--land-line)', 'rx="2"') + T(nx + 10, ny + 20, `node-${z}1`, 'm');
      o += T(nx + 10, ny + 40, z === 'b' ? 'CPU 已满' : 'CPU 有空', z === 'b' ? 'warn' : 't2');
      if (s.pod && s.pod.zone === z) {
        o += R(nx + nw - (n ? 76 : 100), ny + 10, n ? 66 : 90, nh - 20, 'var(--sea)', 'var(--route)', 'rx="2"') + T(nx + nw - (n ? 68 : 90), ny + 32, 'writer', 'm r') + T(nx + nw - (n ? 68 : 90), ny + 50, '/data', 'm t2');
      }
      // 卷
      if (s.disk === z) {
        const dx = x + zw / 2 - 30, dy = top + zh - 56;
        o += P(`M${dx} ${dy + 6}v28a30 6 0 0 0 60 0v-28`, 'var(--ink-2)', 'var(--sea)') + `<ellipse cx="${dx + 30}" cy="${dy + 6}" rx="30" ry="6" fill="var(--sea)" stroke="var(--ink-2)"/>`;
        o += T(dx + 70, dy + 26, 'PV 卷', 't2');
        if (s.stage >= 2 && s.pod && s.pod.zone === z) o += L(dx + 30, dy, dx + 30, ny + nh, 'var(--ink)', 'stroke-width="2"') + T(dx + 38, dy - 8, n ? '' : '关联到节点', 't2');
      }
    });
    if (s.pod && s.pod.pending) {
      const px = n ? zw + 10 : zx('b') + zw - 150, py = n ? top - 44 : 8;
      o += R(px, py, n ? zw : 140, 32, 'none', 'var(--bad)', 'rx="2" stroke-dasharray="4 3"') + T(px + 10, py + 21, 'writer Pending', 'bad m');
    }
    // 阶段条
    const sy = top + zh + (n ? 30 : 34), sw = (W - (n ? 0 : 150)) / STAGES.length, sx0 = n ? 0 : 150;
    if (!n) o += T(0, sy + 18, '走到哪一步', 'b');
    STAGES.forEach((t, i) => {
      const x = sx0 + i * sw, reached = i <= s.stage && !(i === 4 && s.stage !== 4), cur = i === s.stage;
      o += R(x + 1, sy, sw - 4, 28, cur ? 'var(--route-wash)' : 'none', cur ? 'var(--route)' : reached ? 'var(--ink-2)' : 'var(--rule)', 'rx="2"');
      o += T(x + sw / 2 - 1, sy + 19, n ? t.replace('PVC ', '') : t, `c ${cur ? 'r' : reached ? '' : 't3'}`);
    });
    const ny2 = sy + 52, mono = s.pod && s.pod.pending, ls = wrap(s.note, W - 4, n ? 11.5 : 13, mono);
    ls.forEach((t, i) => (o += T(0, ny2 + i * 18, t, mono ? 'bad m' : 't2', n ? 'style="font-size:11.5px"' : '')));
    const H = ny2 + (ls.length - 1) * 18 + (n ? 12 : 10);
    k.paint(W, H, o, `PVC ${s.pvc}，阶段 ${STAGES[s.stage]}`);
    const used = ops.includes('pod');
    bPod.disabled = !!s.pod || s.pvc === 'Deleted' || (used && mode === 'immediate');
    bDel.disabled = s.pvc === 'Deleted' || s.term;
    bPodDel.disabled = !s.pod;
  }
  k.say('PVC 停在 Pending，事件写着 waiting for first consumer。它不是坏了，是在等第一个用它的 Pod 先选好节点。现在创建 writer。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
