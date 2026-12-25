// kubelet-sync：Pod UID 换成下划线出现在 cgroup 目录名里；resources 决定走哪个 QoS 分支，limits 变成 cpu.max 和 memory.max 里的数。
import { frame, T, R, L, P, tw } from './_kit-cluster.js';

export const UID = '3f6b8c1e-9d2a-4c7b-a1e5-0b7d4e2f9a61';
export const PRESETS = {
  lab: { t: 'web-a 实测', req: { cpu: 10, mem: 16 }, lim: { cpu: 100, mem: 32 } },
  equal: { t: 'requests = limits', req: { cpu: 100, mem: 32 }, lim: { cpu: 100, mem: 32 } },
  reqOnly: { t: '只写 requests', req: { cpu: 10, mem: 16 }, lim: {} },
  none: { t: '都不写', req: {}, lim: {} },
};
// 计算部分。
export function qos({ req, lim }) {
  if (!req.cpu && !req.mem && !lim.cpu && !lim.mem) return 'BestEffort';
  if (lim.cpu && lim.mem && (req.cpu || lim.cpu) === lim.cpu && (req.mem || lim.mem) === lim.mem) return 'Guaranteed';
  return 'Burstable';
}
export function cgroup(p, uid = UID) {
  const q = qos(p), u = uid.replace(/-/g, '_');
  const mid = q === 'Guaranteed' ? [] : [`kubepods-${q.toLowerCase()}.slice`];
  const pod = q === 'Guaranteed' ? `kubepods-pod${u}.slice` : `kubepods-${q.toLowerCase()}-pod${u}.slice`;
  return {
    qos: q,
    path: ['kubepods.slice', ...mid, pod, 'cri-containerd-7c1e…a9.scope'],
    cpuMax: p.lim.cpu ? `${p.lim.cpu * 100} 100000` : 'max 100000',
    memMax: p.lim.mem ? String(p.lim.mem * 1048576) : 'max',
  };
}
const fmt = (o) => [o.cpu && `cpu: ${o.cpu}m`, o.mem && `memory: ${o.mem}Mi`].filter(Boolean).join(', ') || '无';

export default function mount(host, ctx = {}) {
  let key = 'lab';
  const k = frame(host, 'kubelet-sync', '', draw, ctx);
  const sg = k.seg('resources 写法', Object.entries(PRESETS).map(([a, b]) => [a, b.t]), key, (v) => { key = v; sg.set(v); k.say(explain()); draw(); });
  function explain() {
    const p = PRESETS[key], g = cgroup(p);
    if (key === 'lab') return '这是 web-a 实测的配置。limits.cpu=100m 变成 cpu.max 的 10000 100000，每 100 毫秒最多跑 10 毫秒；32Mi 变成 33554432 字节。requests 小于 limits，所以挂在 burstable 分支下。';
    if (g.qos === 'Guaranteed') return 'requests 和 limits 写成一样，QoS 变成 Guaranteed，Pod 目录直接挂在 kubepods.slice 下面，少了一层 burstable。文件里的数只看 limits，没变。';
    if (g.qos === 'BestEffort') return '什么都不写就是 BestEffort，换到 besteffort 分支。cpu.max 和 memory.max 都是 max，内核不替它设上限。';
    return '只写 requests 不写 limits，还是 Burstable，可 cpu.max 和 memory.max 都变成了 max。limits 才会落成这两个文件里的上限。';
  }

  function draw() {
    const W = k.W(), n = W < 600, p = PRESETS[key], g = cgroup(p), fs = n ? 11.5 : 13, cw = fs * 0.6;
    const top = n ? 20 : 26;
    let o = '';
    // API 这一侧
    o += T(0, top, n ? 'API 里的 Pod web-a' : 'API 里的 Pod web-a（UID 为示意）', 't2');
    o += T(0, top + 24, 'metadata.uid: ', 'm', `style="font-size:${fs}px"`);
    const ux = tw('metadata.uid: ', fs, true), uidShow = n ? UID.slice(0, 18) + '…' : UID;
    o += T(ux, top + 24, uidShow, 'm r', `style="font-size:${fs}px"`);
    o += T(0, top + 46, `requests  ${fmt(p.req)}`, 'm t2', `style="font-size:${fs}px"`);
    o += T(0, top + 66, `limits    ${fmt(p.lim)}`, 'm', `style="font-size:${fs}px"`);
    o += T(n ? 0 : 520, n ? top + 90 : top + 24, `QoS ${g.qos}`, 'b');
    // 节点上的目录
    const py = top + (n ? 124 : 112), lh = n ? 24 : 26;
    o += T(0, py - 10, n ? '节点上 /sys/fs/cgroup/' : '节点上：/sys/fs/cgroup/（cgroup v2，systemd 驱动）', 't2');
    const lines = g.path.map((d, i) => ({ d, i }));
    lines.forEach(({ d, i }) => {
      const x = i * (n ? 10 : 22), y = py + 14 + i * lh;
      if (i) o += P(`M${x - (n ? 6 : 14)} ${y - lh + 4}V${y - 4}H${x - 4}`, 'var(--rule)');
      const at = d.indexOf(UID.replace(/-/g, '_'));
      if (at >= 0) {
        const pre = d.slice(0, at), post = d.slice(at + 36);
        const mid = n ? d.slice(at, at + 8) + '…' : d.slice(at, at + 36);
        o += T(x, y, pre, 'm', `style="font-size:${fs}px"`);
        o += T(x + pre.length * cw, y, mid, 'm r', `style="font-size:${fs}px"`);
        o += T(x + (pre.length + mid.length) * cw, y, post, 'm', `style="font-size:${fs}px"`);
      } else o += T(x, y, d, `m${d.includes(g.qos.toLowerCase()) ? ' b' : ''}`, `style="font-size:${fs}px"`);
    });
    // 文件
    const fx = (g.path.length - 1) * (n ? 10 : 22) + (n ? 10 : 22), fy = py + 14 + g.path.length * lh + 4;
    const files = [['cpu.max', g.cpuMax], ['memory.max', g.memMax]];
    files.forEach(([f, v], i) => {
      const y = fy + i * (n ? 74 : 34);
      o += P(`M${fx - (n ? 6 : 14)} ${y - lh + 4}V${y - 4}H${fx - 4}`, 'var(--rule)');
      o += T(fx, y, f, 'm t2', `style="font-size:${fs}px"`) + T(fx + (n ? 84 : 110), y, v, 'm b', `style="font-size:${fs}px"`);
    });
    // 100 毫秒条
    const sx = n ? fx : fx + 330, sy = n ? fy + 14 : fy - 14, sw = n ? W - fx - 6 : Math.min(300, W - sx - 200), q = p.lim.cpu ? p.lim.cpu / 1000 : 1;
    o += R(sx, sy, sw, 16, 'var(--sea)', 'var(--rule)', 'rx="2"') + R(sx, sy, sw * Math.min(1, q), 16, 'var(--land)', 'var(--land-line)', 'rx="2"');
    o += T(n ? sx : sx + sw + 12, n ? sy + 32 : sy + 13, p.lim.cpu ? `每 100ms 周期最多跑 ${p.lim.cpu / 10}ms` : '不限：整个周期都能跑', 't2');
    const my = fy + (n ? 74 : 34);
    if (!n) o += T(fx + 330, my, p.lim.mem ? `= ${p.lim.mem}Mi，用到这里又回收不动就 OOM` : '不设上限', 't2');
    else o += T(fx, my + 20, p.lim.mem ? `= ${p.lim.mem}Mi` : '不设上限', 't2');
    const H = my + (n ? 30 : 18);
    k.paint(W, H, o, `QoS ${g.qos}，cpu.max ${g.cpuMax}，memory.max ${g.memMax}`);
  }
  k.say(explain(), false);
  draw();
  return { update() {}, destroy: k.destroy };
}
