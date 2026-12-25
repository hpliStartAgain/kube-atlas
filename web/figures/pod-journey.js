// pod-journey：泳道上的接力。apply 在第一棒就返回了，后面每个组件只跟 API Server 读写。
import { frame, T, R, L, C, act, tw } from './_kit-cluster.js';

export const LANES = [['kubectl', 'kubectl'], ['API Server · etcd', 'API'], ['Deployment 控制器', 'Deploy'], ['ReplicaSet 控制器', 'RS'], ['调度器', '调度器'], ['kubelet · node-1', 'kubelet']];
// 事件：lane 为执行者；pod 动作 add/bind/run/del。名字与 UID 后缀为示意。
export const CREATE = [
  { lane: 0, t: 'apply', s: 'kubectl 把 Deployment 交给 API Server，过了认证、授权和准入，写进 etcd，就回了 created。后面的事都发生在它返回之后。' },
  { lane: 2, t: '建 RS', s: 'Deployment 控制器从 WATCH 里看到新对象，建了一个 ReplicaSet。它自己不建 Pod。' },
  { lane: 3, t: '建 2 Pod', pod: [['add', 'k2x9p', '3f6b'], ['add', 't7m4q', 'c41d']], s: 'ReplicaSet 控制器发现期望 2、实际 0，建了两个 Pod。它们还没有节点，都是 Pending。' },
  { lane: 4, t: '绑定', pod: [['bind', 'k2x9p']], s: '调度器给 k2x9p 选了 node-1，写回 spec.nodeName。t7m4q 还在排队。' },
  { lane: 4, t: '绑定', pod: [['bind', 't7m4q']], s: 't7m4q 也绑到了 node-1。绑定是一次 API 写入，调度器写完就去处理下一个 Pod。' },
  { lane: 5, t: '起容器', pod: [['run', 'k2x9p']], s: 'node-1 的 kubelet 看到绑给自己的 Pod，经 CRI 起 sandbox 和容器，再把 Running 和 Pod IP 写回 API Server。' },
  { lane: 5, t: '起容器', pod: [['run', 't7m4q']], s: '两个都 Running 了，READY 2/2。从 apply 返回到这里，kubectl 一次都没参与。' },
];
export const DELETE = [
  { lane: 0, t: 'delete', pod: [['del', 'k2x9p']], you: 1, s: '你删了 k2x9p。' },
  { lane: 3, t: '补 1 个', pod: [['add', 'w9z2r', '8a2d']], s: 'ReplicaSet 发现只剩 1 个，补建了 w9z2r。名字和 UID 都是新的，原来那个没有复活。' },
  { lane: 4, t: '绑定', pod: [['bind', 'w9z2r']], s: '调度器给新 Pod 选节点，写回 nodeName。' },
  { lane: 5, t: '起容器', pod: [['run', 'w9z2r']], s: 'kubelet 把它跑起来，副本又回到 2 个。' },
];
// 计算部分：前 i 个事件之后，API 里各 Pod 的字段。
export function podsAt(evs, i) {
  const m = new Map();
  evs.slice(0, i).forEach((e) => (e.pod || []).forEach(([op, name, uid]) => {
    if (op === 'add') m.set(name, { name, uid, node: null, status: 'Pending', ready: '0/1' });
    const p = m.get(name);
    if (op === 'bind') Object.assign(p, { node: 'node-1', status: 'ContainerCreating' });
    if (op === 'run') Object.assign(p, { status: 'Running', ready: '1/1' });
    if (op === 'del') m.delete(name);
  }));
  return [...m.values()];
}

export default function mount(host, ctx = {}) {
  let evs = CREATE.slice(), i = 4;
  const k = frame(host, 'pod-journey', '', draw, ctx);
  const go = (j) => {
    i = Math.max(1, Math.min(evs.length, j));
    k.say(evs[i - 1].s);
    draw();
  };
  const bPrev = k.btn('上一棒', () => go(i - 1));
  const bNext = k.btn('下一棒', () => go(i + 1));
  const bDel = k.btn('删掉 k2x9p', () => {
    evs = [...CREATE, ...DELETE];
    k.seq(DELETE.map((_, j) => () => go(CREATE.length + j + 1)), 700);
  });
  const bRe = k.btn('从 apply 重来', () => { k.stop(); evs = CREATE.slice(); go(1); });
  k.on('ev', (v) => { k.stop(); go(+v + 1); });

  function draw() {
    const W = k.W(), n = W < 600, x0 = n ? 64 : 170, x1 = W - (n ? 10 : 64), lh = n ? 34 : 40, top = n ? 30 : 34;
    const N = evs.length, cw = (x1 - x0) / Math.max(N, 7), ly = (l) => top + l * lh, cx = (j) => x0 + j * cw + cw / 2;
    const pods = podsAt(evs, i), ty = ly(5) + (n ? 46 : 52), rh = n ? 22 : 26, H = ty + 3 * rh + (n ? 18 : 14);
    let o = '';
    // 已返回之后的区域
    const ax = x0 + cw;
    o += R(ax, top - 22, W - ax, ly(5) + 18 - top + 22, 'var(--route-wash)');
    o += L(ax, top - 22, ax, ly(5) + 18, 'var(--route)', 'stroke-width="1.5" stroke-dasharray="5 4"');
    o += T(ax + 8, top - 8, n ? 'created 已返回' : 'kubectl 在这里拿到 created，之后的接力都在它返回之后', 'r');
    LANES.forEach(([a, b], l) => {
      const y = ly(l) + 14;
      o += L(x0, y, x1, y, l === 1 ? 'var(--ink-3)' : 'var(--rule)', l === 1 ? 'stroke-width="5" opacity=".5"' : '');
      o += T(0, y + 4, n ? b : a, l === 1 ? 'b' : 't2');
    });
    evs.forEach((e, j) => {
      const x = cx(j), y = ly(e.lane) + 14, ya = ly(1) + 14, done = j < i, cur = j === i - 1;
      const c = cur ? 'var(--route)' : done ? 'var(--ink)' : 'var(--ink-3)';
      let g = '';
      if (e.lane !== 1) g += L(x, Math.min(y, ya), x, Math.max(y, ya), c, `stroke-width="${cur ? 2 : 1.2}"${done ? '' : ' stroke-dasharray="3 3"'}`);
      g += C(x, ya, 4, c);
      g += C(x, y, cur ? 8 : 6, done ? c : 'var(--shoal)', c, `class="hit" stroke-width="${cur ? 2.5 : 1.5}"`);
      // apply 在虚线左边，标签放到点的左侧，不和虚线重叠。
      if (!n) g += e.lane || j ? T(x + 13, y + (e.lane ? 5 : -12), e.t, `${cur ? 'r' : done ? '' : 't3'}`) : T(x - 12, y - 12, e.t, `e ${cur ? 'r' : ''}`);
      o += act(`ev:${j}`, `第 ${j + 1} 棒：${LANES[e.lane][0]} ${e.t}`, g);
    });
    // 窄屏不写每一棒的名字，只给当前这一棒挂一个名牌。
    if (n && i) {
      const e = evs[i - 1], w = tw(e.t, 12) + 14, y = ly(e.lane) + 14;
      const bx = Math.max(x0 - 6, Math.min(x1 - w, cx(i - 1) - w / 2));
      o += R(bx, y - 33, w, 19, 'var(--sea)', 'var(--route)', 'rx="2"') + T(bx + 7, y - 19, e.t, 'r b');
    }
    // API 里的 Pod 字段
    const cols = n ? [0, 70, 150, 236] : [0, 200, 360, 520, 700];
    const hd = n ? ['Pod', 'NODE', 'STATUS', 'READY'] : ['Pod（API 里的对象）', 'UID（示意）', 'spec.nodeName', 'status', 'READY'];
    o += L(0, ty - 18, W, ty - 18, 'var(--rule)');
    hd.forEach((h, c) => (o += T(cols[c], ty, h, 't3')));
    if (!pods.length) o += T(0, ty + rh, '还没有 Pod', 't2');
    pods.forEach((p, r) => {
      const y = ty + (r + 1) * rh, st = p.status === 'Running' ? 'ok' : p.status === 'Pending' ? 'warn' : 't2';
      const cells = n ? [p.name, p.node || '<none>', p.status === 'ContainerCreating' ? 'Creating' : p.status, p.ready]
        : [`atlas-web-…-${p.name}`, `${p.uid}…`, p.node || '<none>', p.status, p.ready];
      const cl = n ? ['m', 'm' + (p.node ? '' : ' t3'), st, 'm'] : ['m', 'm t2', 'm' + (p.node ? '' : ' t3'), st, 'm'];
      cells.forEach((v, c) => (o += T(cols[c], y, v, cl[c])));
    });
    k.paint(W, H, o, `接力第 ${i} 棒，${pods.length} 个 Pod`);
    bPrev.disabled = i <= 1 || k.busy();
    bNext.disabled = i >= evs.length || k.busy();
    bDel.disabled = !(evs.length === CREATE.length && i === CREATE.length) || k.busy();
  }
  k.say('apply 早就返回了。ReplicaSet 已经建好两个 Pod，调度器刚把 k2x9p 绑到 node-1，t7m4q 还是 Pending。往后走一棒，看谁接手。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
