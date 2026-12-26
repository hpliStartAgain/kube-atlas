// workload-basics：展示 Deployment → ReplicaSet → Pod 三级归属链，操作删 Pod、扩缩容、改标签摘出、改模板发新版与回滚。
import { frame, css, txt } from './_kit.js';

export const ACTIONS = ['init', 'deletePod', 'scale', 'relabel', 'rollout', 'undo'];

const DATA = {
  init: {
    dep: { replicas: 3, note: '模板哈希：6b4fd7d989' },
    rss: [{ name: 'notes-6b4fd7d989', want: 3, cur: 3, hash: '6b4fd7d989', active: true }],
    pods: [
      { name: 'k7xrt', ip: '198.51.100.42', node: 'node-1', owner: '6b4fd7d989', label: 'app=notes', extra: '存着 buy milk', tone: 'ok' },
      { name: 'rc6xg', ip: '198.51.100.177', node: 'node-3', owner: '6b4fd7d989', label: 'app=notes', extra: '', tone: 'ok' },
      { name: 'vcxw4', ip: '198.51.100.66', node: 'node-2', owner: '6b4fd7d989', label: 'app=notes', extra: '', tone: 'ok' },
    ],
    say: 'Deployment 建了 1 个 ReplicaSet（6b4fd7d989），由它维护 3 个 Pod。向 k7xrt 写入了 buy milk，其他两份没有这条数据。',
  },
  deletePod: {
    dep: { replicas: 3, note: '期望仍为 3' },
    rss: [{ name: 'notes-6b4fd7d989', want: 3, cur: 3, hash: '6b4fd7d989', active: true }],
    pods: [
      { name: 'srddg (新补)', ip: '198.51.100.43', node: 'node-1', owner: '6b4fd7d989', label: 'app=notes', extra: 'buy milk 已丢失', tone: 'warn' },
      { name: 'rc6xg', ip: '198.51.100.177', node: 'node-3', owner: '6b4fd7d989', label: 'app=notes', extra: '', tone: 'ok' },
      { name: 'vcxw4', ip: '198.51.100.66', node: 'node-2', owner: '6b4fd7d989', label: 'app=notes', extra: '', tone: 'ok' },
    ],
    say: '删掉 k7xrt：10 ms 后 ReplicaSet 立刻造出 srddg（IP 变为 .43），约 0.7 秒 Running；旧名字、旧 IP 和 buy milk 全部消失。',
  },
  scale: {
    dep: { replicas: 5, note: '模板未变，不建新 RS' },
    rss: [{ name: 'notes-6b4fd7d989', want: 5, cur: 5, hash: '6b4fd7d989', active: true }],
    pods: [
      { name: 'srddg', ip: '198.51.100.43', node: 'node-1', owner: '6b4fd7d989', label: 'app=notes', extra: '', tone: 'ok' },
      { name: 'rc6xg', ip: '198.51.100.177', node: 'node-3', owner: '6b4fd7d989', label: 'app=notes', extra: '', tone: 'ok' },
      { name: 'vcxw4', ip: '198.51.100.66', node: 'node-2', owner: '6b4fd7d989', label: 'app=notes', extra: '', tone: 'ok' },
      { name: 'hm6sr (新)', ip: '198.51.100.67', node: 'node-2', owner: '6b4fd7d989', label: 'app=notes', extra: '约 1.5s 就绪', tone: 'route' },
      { name: 'sw6jf (新)', ip: '198.51.100.178', node: 'node-3', owner: '6b4fd7d989', label: 'app=notes', extra: '约 1.5s 就绪', tone: 'route' },
    ],
    say: 'scale --replicas=5：只改数量不动模板，仍是同一个 ReplicaSet（6b4fd7d989），1.5 秒内补出 hm6sr 和 sw6jf。',
  },
  relabel: {
    dep: { replicas: 3, note: '选择器只认 app=notes' },
    rss: [{ name: 'notes-6b4fd7d989', want: 3, cur: 3, hash: '6b4fd7d989', active: true }],
    pods: [
      { name: 'rc6xg (孤儿)', ip: '198.51.100.177', node: 'node-3', owner: '（无主人）', label: 'app=debug', extra: '仍在运行可排障', tone: 'bad' },
      { name: 'fml24 (补位)', ip: '', node: '', owner: '6b4fd7d989', label: 'app=notes', extra: '自动补齐第 3 份', tone: 'route' },
      { name: 'srddg', ip: '198.51.100.43', node: 'node-1', owner: '6b4fd7d989', label: 'app=notes', extra: '', tone: 'ok' },
      { name: 'vcxw4', ip: '198.51.100.66', node: 'node-2', owner: '6b4fd7d989', label: 'app=notes', extra: '', tone: 'ok' },
    ],
    say: '把 rc6xg 标签改成 app=debug：ReplicaSet 立刻抹掉它的主人记录放走它，同时新造 fml24 补足 3 份；改回 app=notes 又会重新认领。',
  },
  rollout: {
    dep: { replicas: 3, note: '环境变量变了 → 新哈希 85b8976888' },
    rss: [
      { name: 'notes-6b4fd7d989 (旧)', want: 0, cur: 0, hash: '6b4fd7d989', active: false },
      { name: 'notes-85b8976888 (新)', want: 3, cur: 3, hash: '85b8976888', active: true },
    ],
    pods: [
      { name: '4kdvk', ip: '198.51.100.44', node: 'node-1', owner: '85b8976888', label: 'app=notes', extra: '# team-notes', tone: 'route' },
      { name: '7ff7b', ip: '198.51.100.68', node: 'node-2', owner: '85b8976888', label: 'app=notes', extra: '# team-notes', tone: 'route' },
      { name: 'c25zk', ip: '198.51.100.180', node: 'node-3', owner: '85b8976888', label: 'app=notes', extra: '# team-notes', tone: 'route' },
    ],
    say: '修改环境变量 NOTES_TITLE=team-notes：Deployment 新建 RS 85b8976888，与旧 RS 交替加一减一到 3:0，旧 RS 留着 0 份备回滚。',
  },
  undo: {
    dep: { replicas: 4, note: '先扩到 4 再 rollout undo：复用旧 RS' },
    rss: [
      { name: 'notes-6b4fd7d989 (复用)', want: 4, cur: 4, hash: '6b4fd7d989', active: true },
      { name: 'notes-85b8976888 (退下)', want: 0, cur: 0, hash: '85b8976888', active: false },
    ],
    pods: [
      { name: '68hms', ip: '198.51.100.45', node: 'node-1', owner: '6b4fd7d989', label: 'app=notes', extra: '# notes', tone: 'ok' },
      { name: '8tjzg', ip: '198.51.100.182', node: 'node-3', owner: '6b4fd7d989', label: 'app=notes', extra: '# notes', tone: 'ok' },
      { name: 'vcv8d', ip: '198.51.100.181', node: 'node-3', owner: '6b4fd7d989', label: 'app=notes', extra: '# notes', tone: 'ok' },
      { name: 'wbrvz', ip: '198.51.100.70', node: 'node-2', owner: '6b4fd7d989', label: 'app=notes', extra: '# notes', tone: 'ok' },
    ],
    say: '先扩到 4 份再 rollout undo：并没有建第三个 ReplicaSet，而是把留着的旧 RS 6b4fd7d989 从 0 拧回 4、把 85b8976888 拧回 0。',
  },
};

export const init = () => ({ act: 'init' });
export function view(s) {
  const k = DATA[s.act] ? s.act : 'init';
  return { act: k, ...DATA[k] };
}

export default function mount(host, ctx = {}) {
  css('workload-basics', '.fig-workload-basics.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-workload-basics.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-workload-basics.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'workload-basics', { label: 'Deployment、ReplicaSet 与 Pod 三层归属与联动', render: draw, onSay: ctx.onSay });

  f.seg('操作', [
    ['init', '初始 3 份'],
    ['deletePod', '删 k7xrt'],
    ['scale', '扩到 5 份'],
    ['relabel', '改标签摘出'],
    ['rollout', '改模板发新版'],
    ['undo', '回滚'],
  ], 'init', (a) => {
    s.act = a;
    f.say(view(s).say);
    draw();
    f.anim(f.svg.querySelector('[data-hot]'), [{ opacity: 0.3 }, { opacity: 1 }], { duration: 380 });
  });

  function toneStroke(t) {
    return t === 'bad' ? 'var(--bad)' : (t === 'warn' ? 'var(--warn)' : (t === 'route' ? 'var(--route)' : 'var(--ink-3)'));
  }

  function draw() {
    const N = !f.wide, W = f.W, v = view(s);
    let o = '';

    // 第 1 层：Deployment
    const dH = N ? 62 : 52;
    o += `<rect x="1" y="6" width="${W - 2}" height="${dH}" fill="var(--shoal)" stroke="var(--route)" stroke-width="1.6"/>`;
    o += txt(12, 26, `1. Deployment/notes   (replicas: ${v.dep.replicas})`, 't', { f: 'var(--ink)', w: 600 });
    if (N) {
      o += txt(12, 48, v.dep.note, 's', { f: 'var(--route)' });
    } else {
      o += txt(W - 12, 26, v.dep.note, 's', { a: 'end', f: 'var(--route)' });
      o += txt(12, 44, '职责：按模板哈希管理新旧 ReplicaSet，不直接增删 Pod', 's', { f: 'var(--ink-2)' });
    }

    // 第 2 层：ReplicaSet（1 个或 2 个）
    let y = dH + 20;
    const rsH = 58;
    if (N) {
      v.rss.forEach((rs) => {
        const stroke = rs.active ? 'var(--route)' : 'var(--ink-3)';
        o += `<rect x="1" y="${y}" width="${W - 2}" height="${rsH}" fill="${rs.active ? 'var(--sea)' : 'var(--shoal)'}" stroke="${stroke}"${rs.active ? ' stroke-width="1.5" data-hot' : ' stroke-dasharray="5 4"'}/>`;
        o += txt(12, y + 22, `2. ReplicaSet/${rs.name}`, 't', { f: rs.active ? 'var(--ink)' : 'var(--ink-3)', w: 600 });
        o += txt(12, y + 44, `DESIRED=${rs.want}  READY=${rs.cur}  主人: Deployment/notes`, 's', { f: rs.active ? 'var(--route)' : 'var(--ink-3)' });
        y += rsH + 10;
      });
    } else {
      const nRs = v.rss.length;
      const gap = 20, rw = (W - gap * (nRs - 1)) / nRs;
      v.rss.forEach((rs, i) => {
        const x = i * (rw + gap);
        const stroke = rs.active ? 'var(--route)' : 'var(--ink-3)';
        o += `<line x1="${W / 2}" y1="${dH + 6}" x2="${x + rw / 2}" y2="${y - 4}" stroke="${stroke}" stroke-width="1.4" marker-end="${f.arrow(rs.active ? 'route' : 'ink-3')}"/>`;
        o += `<rect x="${x + 1}" y="${y}" width="${rw - 2}" height="${rsH}" fill="${rs.active ? 'var(--sea)' : 'var(--shoal)'}" stroke="${stroke}"${rs.active ? ' stroke-width="1.6" data-hot' : ' stroke-dasharray="5 4"'}/>`;
        o += txt(x + 12, y + 22, `2. ReplicaSet/${rs.name}`, 't', { f: rs.active ? 'var(--ink)' : 'var(--ink-3)', w: 600 });
        o += txt(x + 12, y + 44, `DESIRED=${rs.want}  READY=${rs.cur}  ·  主人: Deployment/notes`, 's', { f: rs.active ? 'var(--route)' : 'var(--ink-3)' });
      });
      y += rsH + 22;
    }

    // 第 3 层：Pod 列表
    if (N) {
      y += 4;
      v.pods.forEach((p) => {
        const h = p.extra ? 82 : 64;
        const st = toneStroke(p.tone);
        o += `<rect x="1" y="${y}" width="${W - 2}" height="${h}" fill="${p.tone === 'route' || p.tone === 'warn' ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${st}" stroke-width="${p.tone === 'ok' ? 1 : 1.6}"${p.tone === 'bad' ? ' stroke-dasharray="5 4"' : ''}/>`;
        o += txt(12, y + 20, `Pod: ${p.name}`, 't', { f: p.tone === 'bad' ? 'var(--bad)' : 'var(--ink)', w: 600 });
        if (p.ip) o += txt(W - 12, y + 20, `${p.ip} (${p.node})`, 's', { a: 'end', f: 'var(--ink-2)' });
        o += txt(12, y + 42, `标签: ${p.label}   主人: ${p.owner}`, 's', { f: p.tone === 'bad' ? 'var(--bad)' : 'var(--ink)' });
        if (p.extra) o += txt(12, y + 64, p.extra, 's', { f: p.tone === 'warn' ? 'var(--warn)' : 'var(--route)' });
        y += h + 10;
      });
      f.draw(o, y + 4);
    } else {
      const cols = v.pods.length === 4 ? 2 : Math.min(v.pods.length, 3);
      const gap = 16, pw = (W - gap * (cols - 1)) / cols, pH = 92;
      v.pods.forEach((p, idx) => {
        const col = idx % cols, row = Math.floor(idx / cols);
        const x = col * (pw + gap), py = y + row * (pH + 14);
        const st = toneStroke(p.tone);
        if (row === 0 && p.owner !== '（无主人）') {
          o += `<line x1="${x + pw / 2}" y1="${y - 22}" x2="${x + pw / 2}" y2="${py - 4}" stroke="var(--ink-3)" stroke-width="1.2" marker-end="${f.arrow('ink-3')}"/>`;
        }
        o += `<rect x="${x + 1}" y="${py}" width="${pw - 2}" height="${pH}" fill="${p.tone === 'route' || p.tone === 'warn' ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${st}" stroke-width="${p.tone === 'ok' ? 1 : 1.7}"${p.tone === 'bad' ? ' stroke-dasharray="5 4"' : ''}/>`;
        o += txt(x + 12, py + 22, `Pod: ${p.name}`, 't', { f: p.tone === 'bad' ? 'var(--bad)' : 'var(--ink)', w: 600 });
        if (p.node) o += txt(x + pw - 12, py + 22, p.node, 's', { a: 'end', f: 'var(--ink-2)' });
        o += txt(x + 12, py + 44, p.ip ? `IP: ${p.ip}   标签: ${p.label}` : `标签: ${p.label}`, 's', { f: 'var(--ink)' });
        o += txt(x + 12, py + 64, `owner: ${p.owner}`, 's', { f: p.tone === 'bad' ? 'var(--bad)' : 'var(--ink-2)' });
        if (p.extra) o += txt(x + 12, py + 82, p.extra, 's', { f: p.tone === 'warn' ? 'var(--warn)' : 'var(--route)' });
      });
      const rows = Math.ceil(v.pods.length / cols);
      f.draw(o, y + rows * (pH + 14) + 2);
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
