// cri-sandbox：展示 Pod 沙箱（pause + net/ipc/uts）与三个容器的共享关系，对比「杀 notes」「杀 pause」「无 kubelet 杀 pause」。
import { frame, css, txt } from './_kit.js';

export const SCENES = ['normal', 'killNotes', 'killPause', 'noKubelet'];

const DATA = {
  normal: {
    head: 'node-2：Pod notes 正常运行',
    sandbox: { id: '2473e967e27a9', att: 0, state: 'Ready', pid: '20787', net: '4026532261', ip: '198.51.100.97' },
    title: { id: '776c79175a3e7', state: 'Exited (已写标题)', hot: false },
    backup: { id: '26c1dc3bb0570', pid: '20888', att: 0, state: 'Running', hot: false },
    notes: { id: 'c59d8fb029a24', pid: '20916', att: 0, state: 'Running', hot: false },
    vol: '/data：notes.txt ("buy milk")、notes.bak',
    tone: 'ok',
    say: '沙箱 pause（PID 20787）先建立 net 4026532261 和 IP 198.51.100.97；backup 与 notes 加入同一个网络空间，mnt 和 pid 各自独立。',
  },
  killNotes: {
    head: 'node-2：pkill -9 notes 之后（5 秒后）',
    sandbox: { id: '2473e967e27a9', att: 0, state: 'Ready（未动）', pid: '20787', net: '4026532261', ip: '198.51.100.97' },
    title: { id: '776c79175a3e7', state: 'Exited（未重跑）', hot: false },
    backup: { id: '26c1dc3bb0570', pid: '20888', att: 0, state: 'Running（未中断）', hot: false },
    notes: { id: '0d05308d8c6b9', pid: '21991', att: 1, state: '新建 Running (旧 Exited)', hot: true },
    vol: '/data：buy milk 仍在（共享卷不受容器重建影响）',
    tone: 'route',
    say: '只杀 notes：pause、net 编号和 Pod IP 198.51.100.97 全部不变；kubelet 留着旧容器查日志，新造 notes 容器（ATTEMPT=1，PID 21991）。',
  },
  killPause: {
    head: 'node-2：kill -9 pause（20787）之后',
    sandbox: { id: '5bbd52dc1d60f', att: 1, state: '新建 Ready', pid: '22588', net: '4026532282', ip: '198.51.100.98' },
    title: { id: '重跑一次', state: 'Exited（重新执行）', hot: true },
    backup: { id: '9804f8c15bff7', pid: '22689', att: 0, state: '新建 Running', hot: true },
    notes: { id: '4f159e7117447', pid: '22785', att: 2, state: '退避后新建 Running', hot: true },
    vol: '/data：buy milk 仍在（Pod 对象与卷未删除）',
    tone: 'warn',
    say: '杀掉 pause：kubelet 看到沙箱 NotReady 后重建整个沙箱（IP 变为 198.51.100.98），连 init 容器 title 也重新跑了一遍。',
  },
  noKubelet: {
    head: 'lab 机（无 kubelet）：手工杀 pause (5229)',
    sandbox: { id: '0b3e258f87ff8', att: 0, state: 'NotReady', pid: '已死', net: 'netns 文件仍在', ip: '198.51.100.196' },
    title: { id: '-', state: '本次未建 init', hot: false },
    backup: { id: '-', pid: '-', att: 0, state: '本次未建 sidecar', hot: false },
    notes: { id: '0cae678db64a5', pid: '仍在运行', att: 1, state: 'Running（未被内核连坐）', hot: true },
    vol: '证明：重来一遍是 kubelet 的决定，不是内核自动行为',
    tone: 'bad',
    say: '没有 kubelet 时杀掉 pause：沙箱变成 NotReady，但 notes 仍在 Running，网络挂载文件也还在。可见重建沙箱是 kubelet 的主动决策。',
  },
};

export const init = () => ({ scene: 'normal' });
export function view(s) {
  const k = DATA[s.scene] ? s.scene : 'normal';
  return { scene: k, ...DATA[k] };
}

export default function mount(host, ctx = {}) {
  css('cri-sandbox', '.fig-cri-sandbox.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-cri-sandbox.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-cri-sandbox.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'cri-sandbox', { label: 'Pod 沙箱与容器共享机制及两类故障对比', render: draw, onSay: ctx.onSay });

  f.seg('实验', [
    ['normal', '正常运行'],
    ['killNotes', '杀掉 notes'],
    ['killPause', '杀掉 pause'],
    ['noKubelet', '无 kubelet 杀 pause'],
  ], 'normal', (sc) => {
    s.scene = sc;
    f.say(view(s).say);
    draw();
    f.anim(f.svg.querySelector('[data-hot]'), [{ opacity: 0.3 }, { opacity: 1 }], { duration: 380 });
  });

  function box(x, y, w, h, title, l1, l2, hot, dim) {
    const stroke = hot ? 'var(--route)' : (dim ? 'var(--rule)' : 'var(--ink-3)');
    const fill = hot ? 'var(--route-wash)' : 'var(--sea)';
    let m = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="${hot ? 2 : 1}"${dim ? ' stroke-dasharray="5 4"' : ''}${hot ? ' data-hot' : ''}/>`;
    m += txt(x + 10, y + 20, title, 't', { f: dim ? 'var(--ink-3)' : 'var(--ink)', w: 600 });
    m += txt(x + 10, y + 40, l1, 's', { f: hot ? 'var(--route)' : (dim ? 'var(--ink-3)' : 'var(--ink)') });
    m += txt(x + 10, y + 58, l2, 's', { f: 'var(--ink-2)' });
    return m;
  }

  function draw() {
    const N = !f.wide, W = f.W, v = view(s);
    const sb = v.sandbox;
    const sbBad = s.scene === 'noKubelet';
    const sbNew = s.scene === 'killPause';
    const sbStroke = sbBad ? 'var(--bad)' : (sbNew ? 'var(--warn)' : 'var(--route)');
    let o = '';

    o += txt(0, 20, v.head, 'h', { f: sbBad ? 'var(--bad)' : 'var(--ink)', z: N ? 14 : 16 });

    if (N) {
      let y = 32;
      // 沙箱框
      const sbH = 104;
      o += `<rect x="1" y="${y}" width="${W - 2}" height="${sbH}" fill="${f.hatch}" opacity=".16"/><rect x="1" y="${y}" width="${W - 2}" height="${sbH}" fill="none" stroke="${sbStroke}" stroke-width="1.6"${sbNew || sbBad ? ' data-hot' : ''}/>`;
      o += txt(12, y + 20, `Pod 沙箱 /pause（${sb.state}）`, 't', { f: sbBad ? 'var(--bad)' : 'var(--ink)', w: 600 });
      o += txt(12, y + 44, `ID: ${sb.id}  ATTEMPT=${sb.att}  PID=${sb.pid}`, 's', { f: 'var(--ink)' });
      o += txt(12, y + 66, `共享 net: ${sb.net}  (另共享 ipc, uts)`, 's', { f: sbNew ? 'var(--warn)' : 'var(--route)' });
      o += txt(12, y + 88, `Pod IP: ${sb.ip}`, 's', { f: sbNew ? 'var(--warn)' : 'var(--ok)', w: 600 });
      y += sbH + 12;

      const bw = W - 2;
      o += box(1, y, bw, 72, '1. init 容器：title', `状态：${v.title.state}`, '独立 mnt / pid · 跑完退出，无常驻 Task', v.title.hot, s.scene === 'noKubelet');
      y += 82;
      o += box(1, y, bw, 72, '2. sidecar 容器：backup', `ID: ${v.backup.id}  PID: ${v.backup.pid}`, s.scene === 'noKubelet' ? '本次实验未创建 sidecar' : `状态：${v.backup.state} · 127.0.0.1 可访 notes`, v.backup.hot, s.scene === 'noKubelet');
      y += 82;
      o += box(1, y, bw, 72, '3. 主容器：notes', `ID: ${v.notes.id}  ATTEMPT=${v.notes.att}  PID: ${v.notes.pid}`, `状态：${v.notes.state} · 独立 mnt / pid`, v.notes.hot, false);
      y += 82;

      o += `<rect x="1" y="${y}" width="${W - 2}" height="42" fill="var(--shoal)" stroke="var(--rule)"/>`;
      o += txt(12, y + 26, v.vol, 's', { f: 'var(--ink)' });
      f.draw(o, y + 52);
    } else {
      // 宽屏：外框为整个 Pod 沙箱，上条为共享 Namespace + pause，中排三容器并列，底条为共享卷
      const pY = 32, pH = 266;
      o += `<rect x="1" y="${pY}" width="${W - 2}" height="${pH}" fill="${f.hatch}" opacity=".12"/><rect x="1" y="${pY}" width="${W - 2}" height="${pH}" fill="none" stroke="${sbStroke}" stroke-width="1.8"/>`;

      // 顶部沙箱条
      const topY = pY + 14, topH = 74;
      o += `<rect x="14" y="${topY}" width="${W - 28}" height="${topH}" fill="var(--sea)" stroke="${sbStroke}" stroke-width="1.5"${sbNew || sbBad ? ' data-hot' : ''}/>`;
      o += txt(26, topY + 24, `Pod 沙箱：/pause 容器（${sb.state}）`, 't', { f: sbBad ? 'var(--bad)' : 'var(--ink)', w: 600 });
      o += txt(W - 26, topY + 24, `Pod IP: ${sb.ip}`, 'm', { a: 'end', f: sbNew ? 'var(--warn)' : 'var(--ok)', w: 600 });
      o += txt(26, topY + 52, `沙箱 ID: ${sb.id}    ATTEMPT: ${sb.att}    PID: ${sb.pid}    共享 net: ${sb.net} · ipc · uts`, 's', { f: sbNew ? 'var(--warn)' : 'var(--route)' });

      // 中间三个容器
      const cY = topY + topH + 18, cH = 92, gap = 16, cw = (W - 28 - gap * 2) / 3;
      const x1 = 14, x2 = x1 + cw + gap, x3 = x2 + cw + gap;
      o += box(x1, cY, cw, cH, 'init 容器：title', `状态：${v.title.state}`, '独立 mnt / pid · 跑完即退', v.title.hot, s.scene === 'noKubelet');
      o += box(x2, cY, cw, cH, 'sidecar 容器：backup', `ID: ${v.backup.id} · PID ${v.backup.pid}`, `${v.backup.state} · 经 127.0.0.1 访 notes`, v.backup.hot, s.scene === 'noKubelet');
      o += box(x3, cY, cw, cH, '主容器：notes', `ID: ${v.notes.id} · ATT=${v.notes.att} · PID ${v.notes.pid}`, `${v.notes.state} · 独立 mnt / pid`, v.notes.hot, false);

      // 底部共享卷条
      const vY = cY + cH + 16, vH = 40;
      o += `<rect x="14" y="${vY}" width="${W - 28}" height="${vH}" fill="var(--shoal)" stroke="var(--rule)"/>`;
      o += txt(26, vY + 25, v.vol, 's', { f: 'var(--ink)' });

      f.draw(o, pY + pH + 10);
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
