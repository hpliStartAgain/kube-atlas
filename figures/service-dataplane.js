// service-dataplane：同一件事（把 203.0.113.80:80 换成某个 notes Pod）在 iptables、nftables、IPVS、eBPF 四种实现里的查找、选人与改写路径，以及老连接在后端摘除/断电时的行为。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  iptables: {
    label: 'iptables',
    steps: [
      {
        name: '入口链逐条比对：排在越后越慢',
        short: 'iptables：入口链逐条比对',
        stage: 0,
        say: '新连接首包进入 KUBE-SERVICES 链从头逐条比对。实测挂 3000 个端口时，第 1 条建连 44 微秒，第 3005 条 162 微秒，直连 Pod 也要把三千条全比完（156 微秒）。',
      },
      {
        name: '进入 KUBE-SVC 链：按 1/3、1/2、1 掷骰子选后端',
        short: 'KUBE-SVC：1/3、1/2、1 随机选',
        stage: 1,
        say: '命中后依次掷骰子：第一条 1/3 机会中签，没中的 2/3 再乘 1/2 进第二条，余下 1/3 归第三条。3000 次实测为 1007、1027、966。',
      },
      {
        name: '跳进 KUBE-SEP 做 DNAT，写入 conntrack',
        short: 'KUBE-SEP 做 DNAT 记下连接',
        stage: 2,
        say: '选定 198.51.100.60:8080 后在 KUBE-SEP 链里执行 DNAT 并记入连接跟踪表，同一条连接后续的包不再重走规则链。',
      },
    ],
  },
  nftables: {
    label: 'nftables',
    steps: [
      {
        name: '入口只有一条规则：查 service-ips 哈希表',
        short: 'nftables：一次查哈希表',
        stage: 0,
        say: 'services 链拿「目的地址、协议、端口」直接查 vmap @service-ips 哈希表。加到 3005 项时链长仍是 2 行，建连稳定在 37 到 39 微秒。',
      },
      {
        name: 'numgen random mod 3 一次查表挑后端',
        short: 'numgen mod 3 一次挑后端',
        stage: 1,
        say: '跳进 notes 链后直接生成 0 到 2 的随机数查小表，不必像 iptables 那样逐条计算 1/3、1/2 概率。',
      },
      {
        name: '跳到后端链执行 dnat，3000 次分流均匀',
        short: '跳到后端链执行 dnat',
        stage: 2,
        say: '在选中的后端链把目的改为 198.51.100.177:8080，3000 次实测分别为 986、1037、977 次。',
      },
    ],
  },
  ipvs: {
    label: 'IPVS',
    steps: [
      {
        name: 'kube-ipvs0 挂上 ClusterIP，包进 IPVS 哈希表',
        short: 'IPVS：kube-ipvs0 进哈希表',
        stage: 0,
        say: '所有 ClusterIP 以 /32 挂在 DOWN 状态的 kube-ipvs0 网卡上，让内核将其认成本机地址并送进 IPVS 哈希表。3004 项下建连 39 到 49 微秒。',
      },
      {
        name: '默认按 rr 轮询分派，3000 次正好各 1000',
        short: 'rr 轮询：各 1000 次',
        stage: 1,
        say: 'IPVS 内置轮询（rr）、最少连接等调度算法。默认 rr 下 3000 次新建连接精确均分为 1000、1000、1000。',
      },
      {
        name: 'v1.35 起弃用；切回 iptables 会留下残留',
        short: '切回 iptables 留残留',
        stage: 2,
        say: '实测从 IPVS 切回 iptables 后，kube-ipvs0 和 4 条虚拟服务原样保留（kube-proxy 不互清），需手工清理或排空重启节点。',
      },
    ],
  },
  ebpf: {
    label: 'eBPF',
    steps: [
      {
        name: 'curl 调用 connect，包还没造就触发 eBPF',
        short: 'eBPF：connect 时触发',
        stage: 0,
        say: '独立 Calico eBPF 环境中没有 kube-proxy。curl 调用 connect(203.0.113.80:80) 时，挂在 cgroup_inet4_connect 的程序先接手。',
      },
      {
        name: '查内核 eBPF NAT 表，在套接字层改好目的',
        short: '查 eBPF Map 改套接字目的',
        stage: 1,
        say: 'calico_connect_v4 查表选中 198.51.100.69:8080 并改写套接字目标，curl 自己仍以为连的是 203.0.113.80:80。',
      },
      {
        name: '包离开 client 网卡时已是真实 Pod 地址',
        short: '离开网卡已是 Pod 地址',
        stage: 2,
        say: '实测 22:23:03.083 在 client 网卡抓到的第一个 SYN 包目的已是 198.51.100.69:8080，不经过 iptables 或 IPVS。外部入站流量由网卡层处理（据文档）。',
      },
    ],
  },
  oldconn: {
    label: '老连接',
    steps: [
      {
        name: '02:10:02.034 首包选中 .74，写入 conntrack',
        short: '02:10:02 首包选中 .74',
        stage: 0,
        say: '长连接在建连时选中 dmlgf（198.51.100.74）并记入连接跟踪表，第一次请求返回 notes-54dd447f54-dmlgf。',
      },
      {
        name: '02:10:06.095 改标签摘出名单，老连接仍连 .74',
        short: '02:10:06 摘出名单仍连 .74',
        stage: 1,
        say: '改掉标签后 EndpointSlice 名单换成 .60、.177、.75（已无 .74），但同一条连接不重选，第二次请求仍由 .74 回答。',
      },
      {
        name: '02:10:18.879 切断 .74 网卡，老连接等满 8 秒超时',
        short: '02:10:18 断网卡等 8 秒超时',
        stage: 2,
        say: '拔掉 .74 网线模拟断电后，内核仍按旧记录往 .74 发包，脚本等满 8.0 秒超时。客户端必须设超时并换新连接重试。',
      },
    ],
  },
};

export const init = () => ({ mode: 'iptables', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'iptables';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('service-dataplane', '.fig-service-dataplane.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-service-dataplane.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-service-dataplane.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'service-dataplane', { label: '四种 Service 转发实现与老连接行为对比', render: draw, onSay: ctx.onSay });

  f.seg('方式', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'iptables', (m) => {
    s.mode = m;
    s.step = 0;
    f.say(view(s).say);
    draw(true);
  });
  const bNext = f.btn('下一步', () => {
    const v = view(s);
    if (!v.done) {
      s.step++;
      f.say(view(s).say);
      draw(true);
    }
  });
  const bReset = f.btn('重来', () => {
    s.step = 0;
    f.say(view(s).say);
    draw();
  });

  const textW = (t, z = 12) => [...String(t)].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e00 ? z : z * 0.62), 0);

  function box(x, y, w, h, title, sub, tone = 'idle', dashed = false, z = 12) {
    const stroke = tone === 'bad' ? 'var(--bad)' : tone === 'ok' ? 'var(--ok)' : tone === 'route' ? 'var(--route)' : 'var(--ink-3)';
    const fill = tone === 'route' ? 'var(--route-wash)' : 'var(--sea)';
    let o = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="${tone === 'idle' ? 1.1 : 1.8}"${dashed ? ' stroke-dasharray="5 4"' : ''}/>`;
    o += txt(x + w / 2, y + (sub ? 20 : h / 2 + 4), title, 'm', { a: 'middle', f: tone === 'bad' ? 'var(--bad)' : 'var(--ink)', w: 600, z });
    if (sub) o += txt(x + w / 2, y + 38, sub, 's', { a: 'middle', f: tone === 'bad' ? 'var(--bad)' : 'var(--ink-2)', z: Math.max(10, z - 1.5) });
    return o;
  }

  function pill(cx, y, label, tone, maxW, z = 11.5) {
    const w = Math.min(maxW - 4, Math.max(90, textW(label, z) + 22));
    const x = Math.max(2, Math.min(maxW - w - 2, cx - w / 2));
    const col = tone === 'bad' ? 'var(--bad)' : tone === 'ok' ? 'var(--ok)' : 'var(--route)';
    const fill = tone === 'bad' ? 'var(--shoal)' : tone === 'ok' ? 'var(--sea)' : 'var(--route-wash)';
    return `<g data-hot><rect x="${x}" y="${y}" width="${w}" height="26" rx="13" fill="var(--sea)"/><rect x="${x}" y="${y}" width="${w}" height="26" rx="13" fill="${fill}" stroke="${col}" stroke-width="1.6"/>`
      + txt(x + w / 2, y + 17, label, 's', { a: 'middle', f: col, w: 600, z }) + `</g>`;
  }

  function animHot() {
    const el = f.svg.querySelector('[data-hot]');
    if (el) f.anim(el, [{ opacity: 0.25, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 360 });
  }

  function drawIptables(W, N, v) {
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: 'var(--route)', z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const rows = [
      ['1', '203.0.113.183:1022', '44 微秒'],
      ['...', '中间 3003 条依次比对', '线性增长'],
      ['3005', '203.0.113.181:1007', '162 微秒'],
      ['未中', '直连 Pod 198.51.100.62', '156 微秒'],
    ];
    const probs = [
      ['1/3', '.177:8080', '1007 次', false],
      ['1/2', '.60:8080', '1027 次', true],
      ['1', '.74:8080', '966 次', false],
    ];

    if (N) {
      const y0 = 36, cw = W - 4;
      // 1) KUBE-SERVICES 线性链
      const h1 = 114;
      o += `<rect x="2" y="${y0}" width="${cw}" height="${h1}" rx="3" fill="var(--sea)" stroke="var(--${v.stage === 0 ? 'route' : 'ink-3'})" stroke-width="${v.stage === 0 ? 1.8 : 1.1}"/>`;
      o += txt(10, y0 + 18, 'KUBE-SERVICES（逐条比对）', 's', { f: 'var(--ink)', w: 600 });
      rows.forEach(([idx, ip, ms], i) => {
        const ry = y0 + 26 + i * 20;
        const hi = v.stage === 0 && (i === 0 || i === 2);
        o += txt(12, ry + 13, idx, 's', { f: hi ? 'var(--route)' : 'var(--ink-3)', w: hi ? 600 : 400, z: 10.5 });
        o += txt(52, ry + 13, ip, 's', { f: hi ? 'var(--ink)' : 'var(--ink-2)', z: 10.5 });
        o += txt(W - 10, ry + 13, ms, 's', { a: 'end', f: hi ? 'var(--route)' : 'var(--ink-2)', w: hi ? 600 : 400, z: 10.5 });
      });
      // 2) KUBE-SVC 概率链
      const y2 = y0 + h1 + 22, h2 = 96;
      o += `<line x1="${W / 2}" y1="${y0 + h1}" x2="${W / 2}" y2="${y2 - 3}" stroke="var(--${v.stage >= 1 ? 'route' : 'ink-3'})" stroke-width="1.8" marker-end="${f.arrow(v.stage >= 1 ? 'route' : 'ink-3')}"/>`;
      o += `<rect x="2" y="${y2}" width="${cw}" height="${h2}" rx="3" fill="var(--sea)" stroke="var(--${v.stage === 1 ? 'route' : 'ink-3'})" stroke-width="${v.stage === 1 ? 1.8 : 1.1}"/>`;
      o += txt(10, y2 + 18, 'KUBE-SVC（依次掷骰子）', 's', { f: 'var(--ink)', w: 600 });
      probs.forEach(([p, ep, cnt, hit], i) => {
        const ry = y2 + 26 + i * 21;
        const on = v.stage >= 1 && hit;
        if (on) o += `<rect data-hot x="6" y="${ry}" width="${cw - 8}" height="19" rx="2" fill="var(--route-wash)"/>`;
        o += txt(12, ry + 13, `概率 ${p}`, 's', { f: on ? 'var(--route)' : 'var(--ink-2)', w: on ? 600 : 400, z: 11 });
        o += txt(106, ry + 13, `→ ${ep}`, 's', { f: on ? 'var(--ink)' : 'var(--ink-2)', w: on ? 600 : 400, z: 11 });
        o += txt(W - 10, ry + 13, cnt, 's', { a: 'end', f: on ? 'var(--route)' : 'var(--ink-3)', z: 11 });
      });
      // 3) KUBE-SEP DNAT
      const y3 = y2 + h2 + 22;
      o += `<line x1="${W / 2}" y1="${y2 + h2}" x2="${W / 2}" y2="${y3 - 3}" stroke="var(--${v.stage === 2 ? 'ok' : 'ink-3'})" stroke-width="1.8" marker-end="${f.arrow(v.stage === 2 ? 'ok' : 'ink-3')}"/>`;
      o += box(2, y3, cw, 46, 'KUBE-SEP → DNAT 改目的', '203.0.113.80:80 → 198.51.100.60:8080', v.stage === 2 ? 'ok' : 'idle');
      f.draw(o, y3 + 56);
      return;
    }

    // 中屏（600..879）用两行两列，避免四列强挤产生负宽或裁字
    if (W < 880) {
      const y1 = 44, listH = 158;
      const xC = 2, wC = 118, gap = 34;
      const xL = xC + wC + gap, wL = W - xL - 2;
      o += box(xC, y1 + 52, wC, 54, 'client', '去 .113.80:80', 'route');
      o += `<line x1="${xC + wC}" y1="${y1 + 79}" x2="${xL - 4}" y2="${y1 + 79}" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;

      o += `<rect x="${xL}" y="${y1}" width="${wL}" height="${listH}" rx="3" fill="var(--sea)" stroke="var(--${v.stage === 0 ? 'route' : 'ink-3'})" stroke-width="${v.stage === 0 ? 2 : 1.2}"/>`;
      o += txt(xL + 10, y1 + 20, 'KUBE-SERVICES（逐条比对）', 's', { f: 'var(--ink)', w: 600 });
      o += `<line x1="${xL + 14}" y1="${y1 + 32}" x2="${xL + 14}" y2="${y1 + listH - 12}" stroke="var(--${v.stage === 0 ? 'route' : 'ink-3'})" stroke-width="1.8" marker-end="${f.arrow(v.stage === 0 ? 'route' : 'ink-3')}"/>`;
      rows.forEach(([idx, ip, ms], i) => {
        const ry = y1 + 28 + i * 31;
        const hi = v.stage === 0 && (i === 0 || i === 2);
        o += `<rect${hi ? ' data-hot' : ''} x="${xL + 24}" y="${ry}" width="${wL - 32}" height="25" rx="2" fill="${hi ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${hi ? 'var(--route)' : 'var(--rule)'}"/>`;
        o += txt(xL + 30, ry + 16, `${idx}  ${ip}`, 's', { f: hi ? 'var(--ink)' : 'var(--ink-2)', z: 11 });
        o += txt(xL + wL - 14, ry + 16, ms, 's', { a: 'end', f: hi ? 'var(--route)' : 'var(--ink-2)', w: hi ? 600 : 400, z: 11 });
      });

      const y2 = y1 + listH + 28, h2 = 166;
      const xS = 2, wS = Math.floor((W - 44) * 0.52);
      const xP = xS + wS + 40, wP = W - xP - 2;
      const cMid = v.stage >= 1 ? 'route' : 'ink-3';
      o += `<path d="M${xL + wL / 2} ${y1 + listH}V${y1 + listH + 14}H${xS + wS / 2}V${y2 - 4}" fill="none" stroke="var(--${cMid})" stroke-width="${v.stage >= 1 ? 2 : 1.2}" marker-end="${f.arrow(cMid)}"/>`;

      o += `<rect x="${xS}" y="${y2}" width="${wS}" height="${h2}" rx="3" fill="var(--sea)" stroke="var(--${v.stage === 1 ? 'route' : 'ink-3'})" stroke-width="${v.stage === 1 ? 2 : 1.2}"/>`;
      o += txt(xS + 10, y2 + 20, 'KUBE-SVC（依次掷骰子）', 's', { f: 'var(--ink)', w: 600 });
      probs.forEach(([p, ep, cnt, hit], i) => {
        const ry = y2 + 34 + i * 42;
        const on = v.stage >= 1 && hit;
        o += `<rect${on && v.stage === 1 ? ' data-hot' : ''} x="${xS + 10}" y="${ry}" width="${wS - 20}" height="34" rx="2" fill="${on ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${on ? 'var(--route)' : 'var(--rule)'}" stroke-width="${on ? 1.6 : 1}"/>`;
        o += txt(xS + 18, ry + 15, `概率 ${p}  →  ${ep}`, 's', { f: on ? 'var(--route)' : 'var(--ink)', w: on ? 600 : 400, z: 11 });
        o += txt(xS + 18, ry + 29, `实测命中 ${cnt}`, 's', { f: 'var(--ink-2)', z: 10.5 });
        const py = y2 + 12 + i * 54;
        const actOut = v.stage === 2 && hit;
        o += `<line x1="${xS + wS}" y1="${ry + 17}" x2="${xP - 4}" y2="${py + 22}" stroke="var(--${actOut ? 'ok' : 'ink-3'})" stroke-width="${actOut ? 2.4 : 1.1}" marker-end="${f.arrow(actOut ? 'ok' : 'ink-3')}"/>`;
      });

      const pods = [
        ['notes-frkzd', '.177:8080 (node-3)', false],
        ['notes-g8zhs', '.60:8080 (node-1)', true],
        ['notes-dmlgf', '.74:8080 (node-2)', false],
      ];
      pods.forEach(([nm, sub, hit], i) => {
        const py = y2 + 12 + i * 54;
        o += box(xP, py, wP, 44, nm, sub, v.stage === 2 && hit ? 'ok' : 'idle', false, 11.5);
      });

      if (v.stage === 2) {
        o += pill(W / 2, y2 + h2 + 14, 'DNAT：203.0.113.80:80 → 198.51.100.60:8080（记入 conntrack）', 'ok', W);
      }
      f.draw(o, y2 + h2 + (v.stage === 2 ? 48 : 16));
      return;
    }

    // 宽屏（>= 880）：按比例四列排布
    const yTop = 58;
    const gap = Math.max(22, Math.min(34, Math.floor(W * 0.03)));
    const xC = 2, wC = Math.round(W * 0.11);
    const xL = xC + wC + gap, wL = Math.round(W * 0.28);
    const xS = xL + wL + gap, wS = Math.round(W * 0.245);
    const xP = xS + wS + gap, wP = W - xP - 2;

    o += box(xC, yTop + 56, wC, 54, 'client', '去 .113.80:80', 'route');
    o += `<line x1="${xC + wC}" y1="${yTop + 83}" x2="${xL - 4}" y2="${yTop + 83}" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;

    // KUBE-SERVICES 竖向扫描链
    const listH = 166;
    o += `<rect x="${xL}" y="${yTop}" width="${wL}" height="${listH}" rx="3" fill="var(--sea)" stroke="var(--${v.stage === 0 ? 'route' : 'ink-3'})" stroke-width="${v.stage === 0 ? 2 : 1.2}"/>`;
    o += txt(xL + 10, yTop + 20, 'KUBE-SERVICES（逐条比对）', 's', { f: 'var(--ink)', w: 600 });
    // 左侧向下扫描箭头
    o += `<line x1="${xL + 14}" y1="${yTop + 34}" x2="${xL + 14}" y2="${yTop + listH - 14}" stroke="var(--${v.stage === 0 ? 'route' : 'ink-3'})" stroke-width="1.8" marker-end="${f.arrow(v.stage === 0 ? 'route' : 'ink-3')}"/>`;
    rows.forEach(([idx, ip, ms], i) => {
      const ry = yTop + 30 + i * 32;
      const hi = v.stage === 0 && (i === 0 || i === 2);
      o += `<rect${hi ? ' data-hot' : ''} x="${xL + 24}" y="${ry}" width="${wL - 32}" height="26" rx="2" fill="${hi ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${hi ? 'var(--route)' : 'var(--rule)'}"/>`;
      o += txt(xL + 30, ry + 17, `${idx}  ${ip}`, 's', { f: hi ? 'var(--ink)' : 'var(--ink-2)', z: 11 });
      o += txt(xL + wL - 14, ry + 17, ms, 's', { a: 'end', f: hi ? 'var(--route)' : 'var(--ink-2)', w: hi ? 600 : 400, z: 11 });
    });

    o += `<line x1="${xL + wL}" y1="${yTop + 83}" x2="${xS - 4}" y2="${yTop + 83}" stroke="var(--${v.stage >= 1 ? 'route' : 'ink-3'})" stroke-width="${v.stage >= 1 ? 2.2 : 1.2}" marker-end="${f.arrow(v.stage >= 1 ? 'route' : 'ink-3')}"/>`;

    // KUBE-SVC 概率链
    o += `<rect x="${xS}" y="${yTop}" width="${wS}" height="${listH}" rx="3" fill="var(--sea)" stroke="var(--${v.stage === 1 ? 'route' : 'ink-3'})" stroke-width="${v.stage === 1 ? 2 : 1.2}"/>`;
    o += txt(xS + 10, yTop + 20, 'KUBE-SVC（依次掷骰子）', 's', { f: 'var(--ink)', w: 600 });
    probs.forEach(([p, ep, cnt, hit], i) => {
      const ry = yTop + 34 + i * 42;
      const on = v.stage >= 1 && hit;
      o += `<rect${on && v.stage === 1 ? ' data-hot' : ''} x="${xS + 10}" y="${ry}" width="${wS - 20}" height="34" rx="2" fill="${on ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${on ? 'var(--route)' : 'var(--rule)'}" stroke-width="${on ? 1.6 : 1}"/>`;
      o += txt(xS + 18, ry + 15, `概率 ${p}  →  ${ep}`, 's', { f: on ? 'var(--route)' : 'var(--ink)', w: on ? 600 : 400, z: 11 });
      o += txt(xS + 18, ry + 29, `实测命中 ${cnt}`, 's', { f: 'var(--ink-2)', z: 10.5 });
      if (i < 2) {
        o += `<line x1="${xS + 26}" y1="${ry + 34}" x2="${xS + 26}" y2="${ry + 42}" stroke="var(--ink-3)" stroke-width="1.2"/>`;
      }
      // 连向右侧对应 Pod
      const py = yTop + 12 + i * 54;
      const actOut = v.stage === 2 && hit;
      o += `<line x1="${xS + wS}" y1="${ry + 17}" x2="${xP - 4}" y2="${py + 22}" stroke="var(--${actOut ? 'ok' : 'ink-3'})" stroke-width="${actOut ? 2.4 : 1.1}" marker-end="${f.arrow(actOut ? 'ok' : 'ink-3')}"/>`;
    });

    // 右侧 3 个 notes Pod
    const pods = [
      ['notes-frkzd', '.177:8080 (node-3)', false],
      ['notes-g8zhs', '.60:8080 (node-1)', true],
      ['notes-dmlgf', '.74:8080 (node-2)', false],
    ];
    pods.forEach(([nm, sub, hit], i) => {
      const py = yTop + 12 + i * 54;
      o += box(xP, py, wP, 44, nm, sub, v.stage === 2 && hit ? 'ok' : 'idle', false, 11.5);
    });

    if (v.stage === 2) {
      o += pill(W / 2, yTop + listH + 14, 'DNAT：203.0.113.80:80 → 198.51.100.60:8080（记入 conntrack）', 'ok', W);
    }
    f.draw(o, yTop + listH + (v.stage === 2 ? 48 : 16));
  }

  function drawHash(W, N, v, isIpvs) {
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: isIpvs && v.stage === 2 ? 'var(--bad)' : 'var(--route)', z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const counts = isIpvs ? ['1000 次', '1000 次', '1000 次'] : ['986 次', '1037 次', '977 次'];
    const eps = [
      ['notes-frkzd', '.177:8080', counts[0], !isIpvs],
      ['notes-g8zhs', '.60:8080', counts[1], isIpvs],
      ['notes-dmlgf', '.74:8080', counts[2], false],
    ];

    if (N) {
      const y0 = 36, cw = W - 4;
      o += box(2, y0, cw, 48, isIpvs ? 'kube-ipvs0 + IPVS 哈希表' : 'vmap @service-ips 哈希表', isIpvs ? '3004 项 · 一次查到（39–49 微秒）' : '3005 项 · 一次查到（37–39 微秒）', v.stage === 0 ? 'route' : 'ok');
      const y1 = y0 + 68;
      o += `<line x1="${W / 2}" y1="${y0 + 48}" x2="${W / 2}" y2="${y1 - 3}" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;
      o += box(2, y1, cw, 48, isIpvs ? '调度器：rr 轮询' : 'numgen random mod 3', isIpvs ? '3000 次：1000 / 1000 / 1000' : '3000 次：986 / 1037 / 977', v.stage === 1 ? 'route' : 'idle');
      const y2 = y1 + 68;
      o += `<line x1="${W / 2}" y1="${y1 + 48}" x2="${W / 2}" y2="${y2 - 3}" stroke="var(--${isIpvs && v.stage === 2 ? 'bad' : 'ok'})" stroke-width="2" marker-end="${f.arrow(isIpvs && v.stage === 2 ? 'bad' : 'ok')}"/>`;
      if (isIpvs && v.stage === 2) {
        o += box(2, y2, cw, 50, '切回 iptables 后的残留', 'kube-ipvs0 与 4 条服务仍在，需手工清理', 'bad', true);
      } else {
        o += box(2, y2, cw, 50, isIpvs ? '转发至 198.51.100.60:8080' : 'dnat to 198.51.100.177:8080', '后续包直接走连接跟踪', v.stage === 2 ? 'ok' : 'idle');
      }
      f.draw(o, y2 + 60);
      return;
    }

    // 中屏（600..879）用两行两列，避免四列挤出负宽
    if (W < 880) {
      const y1 = 44, hH = 148;
      const xC = 2, wC = 118, gap = 34;
      const xH = xC + wC + gap, wH = W - xH - 2;
      o += box(xC, y1 + 47, wC, 54, 'client', '去 .113.80:80', 'route');
      o += `<line x1="${xC + wC}" y1="${y1 + 74}" x2="${xH - 4}" y2="${y1 + 74}" stroke="var(--route)" stroke-width="2.2" marker-end="${f.arrow('route')}"/>`;

      o += `<rect${v.stage === 0 ? ' data-hot' : ''} x="${xH}" y="${y1}" width="${wH}" height="${hH}" rx="3" fill="${v.stage === 0 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="var(--${v.stage === 0 ? 'route' : 'ok'})" stroke-width="1.8"/>`;
      o += txt(xH + 12, y1 + 22, isIpvs ? 'IPVS 哈希表（3004 项）' : 'vmap @service-ips（3005 项）', 'm', { w: 600, z: 12.5 });
      o += txt(xH + 12, y1 + 44, isIpvs ? 'kube-ipvs0 (DOWN)：203.0.113.80/32' : '键：203.0.113.80 . tcp . 80', 's', { f: 'var(--ink-2)' });
      o += `<rect x="${xH + 12}" y="${y1 + 60}" width="${wH - 24}" height="38" rx="3" fill="var(--sea)" stroke="var(--route)" stroke-width="1.5"/>`;
      o += txt(xH + wH / 2, y1 + 76, '哈希一次命中，不逐条扫描', 's', { a: 'middle', f: 'var(--route)', w: 600 });
      o += txt(xH + wH / 2, y1 + 92, isIpvs ? '实测建连：39 到 49 微秒' : '实测建连：37 到 39 微秒', 's', { a: 'middle', f: 'var(--ink-2)' });
      o += txt(xH + 12, y1 + 124, isIpvs ? 'v1.35 起弃用，切回 iptables 不自清' : 'v1.33 起稳定，规则链恒为 2 行', 's', { f: isIpvs ? 'var(--bad)' : 'var(--ink-2)' });

      const y2 = y1 + hH + 28, h2 = 152;
      const xS = 2, wS = Math.floor((W - 44) * 0.48);
      const xP = xS + wS + 40, wP = W - xP - 2;
      const cMid = v.stage >= 1 ? 'route' : 'ink-3';
      o += `<path d="M${xH + wH / 2} ${y1 + hH}V${y1 + hH + 14}H${xS + wS / 2}V${y2 + 20}" fill="none" stroke="var(--${cMid})" stroke-width="${v.stage >= 1 ? 2 : 1.2}" marker-end="${f.arrow(cMid)}"/>`;

      o += `<rect${v.stage === 1 ? ' data-hot' : ''} x="${xS}" y="${y2 + 24}" width="${wS}" height="104" rx="3" fill="${v.stage === 1 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="var(--${v.stage === 1 ? 'route' : 'ink-3'})" stroke-width="${v.stage === 1 ? 1.8 : 1.2}"/>`;
      o += txt(xS + wS / 2, y2 + 48, isIpvs ? '调度算法：rr 轮询' : 'numgen random mod 3', 'm', { a: 'middle', w: 600, z: 12.5 });
      o += txt(xS + wS / 2, y2 + 72, isIpvs ? '轮流点名：0 → 1 → 2' : '取余一次查小表选后端', 's', { a: 'middle', f: 'var(--ink-2)' });
      o += txt(xS + wS / 2, y2 + 96, isIpvs ? '3000 次：1000 / 1000 / 1000' : '3000 次：986 / 1037 / 977', 's', { a: 'middle', f: 'var(--route)', w: 600 });

      eps.forEach(([nm, ip, cnt, hit], i) => {
        const py = y2 + i * 54;
        const act = v.stage === 2 && hit && !(isIpvs && v.stage === 2);
        o += `<line x1="${xS + wS}" y1="${y2 + 76}" x2="${xP - 4}" y2="${py + 22}" stroke="var(--${act ? 'ok' : 'ink-3'})" stroke-width="${act ? 2.4 : 1.1}" marker-end="${f.arrow(act ? 'ok' : 'ink-3')}"/>`;
        o += box(xP, py, wP, 44, nm, `${ip} · ${cnt}`, act ? 'ok' : 'idle', false, 11.5);
      });

      if (isIpvs && v.stage === 2) {
        o += pill(W / 2, y2 + h2 + 16, '切回 iptables 后：kube-ipvs0 与 4 条 IPVS 条目仍留在本机，需手工清理', 'bad', W);
        f.draw(o, y2 + h2 + 50);
      } else if (v.stage === 2) {
        o += pill(W / 2, y2 + h2 + 16, 'dnat to 198.51.100.177:8080（只改一次，后续走连接跟踪）', 'ok', W);
        f.draw(o, y2 + h2 + 50);
      } else {
        f.draw(o, y2 + h2 + 18);
      }
      return;
    }

    const yTop = 58, bh = 54;
    const gap = Math.max(24, Math.min(36, Math.floor(W * 0.032)));
    const xC = 2, wC = Math.round(W * 0.11);
    const xH = xC + wC + gap, wH = Math.round(W * 0.27);
    const xS = xH + wH + gap, wS = Math.round(W * 0.23);
    const xP = xS + wS + gap, wP = W - xP - 2;

    o += box(xC, yTop + 50, wC, bh, 'client', '去 .113.80:80', 'route');
    o += `<line x1="${xC + wC}" y1="${yTop + 77}" x2="${xH - 4}" y2="${yTop + 77}" stroke="var(--route)" stroke-width="2.2" marker-end="${f.arrow('route')}"/>`;

    // 中间：一次哈希直达表
    const hH = 152;
    o += `<rect${v.stage === 0 ? ' data-hot' : ''} x="${xH}" y="${yTop}" width="${wH}" height="${hH}" rx="3" fill="${v.stage === 0 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="var(--${v.stage === 0 ? 'route' : 'ok'})" stroke-width="1.8"/>`;
    o += txt(xH + 12, yTop + 22, isIpvs ? 'IPVS 哈希表（3004 项）' : 'vmap @service-ips（3005 项）', 'm', { w: 600, z: 12.5 });
    o += txt(xH + 12, yTop + 44, isIpvs ? 'kube-ipvs0 (DOWN)：203.0.113.80/32' : '键：203.0.113.80 . tcp . 80', 's', { f: 'var(--ink-2)' });
    o += `<rect x="${xH + 12}" y="${yTop + 62}" width="${wH - 24}" height="38" rx="3" fill="var(--sea)" stroke="var(--route)" stroke-width="1.5"/>`;
    o += txt(xH + wH / 2, yTop + 78, '哈希一次命中，不逐条扫描', 's', { a: 'middle', f: 'var(--route)', w: 600 });
    o += txt(xH + wH / 2, yTop + 94, isIpvs ? '实测建连：39 到 49 微秒' : '实测建连：37 到 39 微秒', 's', { a: 'middle', f: 'var(--ink-2)' });
    o += txt(xH + 12, yTop + 126, isIpvs ? 'v1.35 起弃用，切回 iptables 不自清' : 'v1.33 起稳定，规则链恒为 2 行', 's', { f: isIpvs ? 'var(--bad)' : 'var(--ink-2)' });

    o += `<line x1="${xH + wH}" y1="${yTop + 77}" x2="${xS - 4}" y2="${yTop + 77}" stroke="var(--${v.stage >= 1 ? 'route' : 'ink-3'})" stroke-width="2.2" marker-end="${f.arrow(v.stage >= 1 ? 'route' : 'ink-3')}"/>`;

    // 中右：选后端
    o += `<rect${v.stage === 1 ? ' data-hot' : ''} x="${xS}" y="${yTop + 24}" width="${wS}" height="104" rx="3" fill="${v.stage === 1 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="var(--${v.stage === 1 ? 'route' : 'ink-3'})" stroke-width="${v.stage === 1 ? 1.8 : 1.2}"/>`;
    o += txt(xS + wS / 2, yTop + 48, isIpvs ? '调度算法：rr 轮询' : 'numgen random mod 3', 'm', { a: 'middle', w: 600, z: 12.5 });
    o += txt(xS + wS / 2, yTop + 72, isIpvs ? '轮流点名：0 → 1 → 2' : '取余一次查小表选后端', 's', { a: 'middle', f: 'var(--ink-2)' });
    o += txt(xS + wS / 2, yTop + 96, isIpvs ? '3000 次：1000 / 1000 / 1000' : '3000 次：986 / 1037 / 977', 's', { a: 'middle', f: 'var(--route)', w: 600 });

    // 右侧 3 个 Pod
    eps.forEach(([nm, ip, cnt, hit], i) => {
      const py = yTop + i * 54;
      const act = v.stage === 2 && hit && !(isIpvs && v.stage === 2);
      o += `<line x1="${xS + wS}" y1="${yTop + 77}" x2="${xP - 4}" y2="${py + 22}" stroke="var(--${act ? 'ok' : 'ink-3'})" stroke-width="${act ? 2.4 : 1.1}" marker-end="${f.arrow(act ? 'ok' : 'ink-3')}"/>`;
      o += box(xP, py, wP, 44, nm, `${ip} · ${cnt}`, act ? 'ok' : 'idle', false, 11.5);
    });

    if (isIpvs && v.stage === 2) {
      o += pill(W / 2, yTop + hH + 16, '切回 iptables 后：kube-ipvs0 与 4 条 IPVS 条目仍留在本机，需手工清理', 'bad', W);
      f.draw(o, yTop + hH + 50);
    } else if (v.stage === 2) {
      o += pill(W / 2, yTop + hH + 16, 'dnat to 198.51.100.177:8080（只改一次，后续走连接跟踪）', 'ok', W);
      f.draw(o, yTop + hH + 50);
    } else {
      f.draw(o, yTop + hH + 18);
    }
  }

  function drawEbpf(W, N, v) {
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: v.stage === 2 ? 'var(--ok)' : 'var(--route)', z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    if (N) {
      const y0 = 36, cw = W - 4;
      o += box(2, y0, cw, 46, '1 curl 调用 connect()', '传入 203.0.113.80:80', v.stage === 0 ? 'route' : 'idle');
      const y1 = y0 + 64;
      o += `<line x1="${W / 2}" y1="${y0 + 46}" x2="${W / 2}" y2="${y1 - 3}" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;
      o += box(2, y1, cw, 50, '2 cgroup_inet4_connect', '查 eBPF NAT 表，直接改成 .69:8080', v.stage === 1 ? 'route' : 'ok');
      const y2 = y1 + 68;
      o += `<line x1="${W / 2}" y1="${y1 + 50}" x2="${W / 2}" y2="${y2 - 3}" stroke="var(--${v.stage === 2 ? 'ok' : 'ink-3'})" stroke-width="2" marker-end="${f.arrow(v.stage === 2 ? 'ok' : 'ink-3')}"/>`;
      o += box(2, y2, cw, 50, '3 client eth0 发包 → notes', 'SYN 目的已是 198.51.100.69:8080（不走 iptables）', v.stage === 2 ? 'ok' : 'idle');
      f.draw(o, y2 + 60);
      return;
    }

    if (W < 880) {
      const y1 = 64, bh = 56, gap = 36;
      const bw = Math.floor((W - 4 - gap) / 2);
      const x0 = 2, x1 = x0 + bw + gap;
      const y2 = y1 + bh + 32;
      const nodes = [
        ['curl 进程', 'connect(203.0.113.80:80)', v.stage === 0 ? 'route' : 'idle'],
        ['cgroup_inet4_connect', '查 eBPF Map 改套接字目的', v.stage === 1 ? 'route' : (v.stage === 2 ? 'ok' : 'idle')],
        ['client 网卡 eth0', '已写 198.51.100.69:8080', v.stage === 2 ? 'ok' : 'idle'],
        ['notes-cc5nh (node-2)', '198.51.100.69:8080', v.stage === 2 ? 'ok' : 'idle'],
      ];
      o += box(x0, y1, bw, bh, nodes[0][0], nodes[0][1], nodes[0][2], false, 12);
      o += box(x1, y1, bw, bh, nodes[1][0], nodes[1][1], nodes[1][2], false, 12);
      o += box(x0, y2, bw, bh, nodes[2][0], nodes[2][1], nodes[2][2], false, 12);
      o += box(x1, y2, bw, bh, nodes[3][0], nodes[3][1], nodes[3][2], false, 12);
      const c0 = v.stage === 2 ? 'ok' : 'route';
      const c1 = v.stage >= 1 ? (v.stage === 2 ? 'ok' : 'route') : 'ink-3';
      const c2 = v.stage === 2 ? 'ok' : 'ink-3';
      o += `<line x1="${x0 + bw}" y1="${y1 + bh / 2}" x2="${x1 - 4}" y2="${y1 + bh / 2}" stroke="var(--${c0})" stroke-width="2.2" marker-end="${f.arrow(c0)}"/>`;
      o += `<path d="M${x1 + bw / 2} ${y1 + bh}V${y1 + bh + 16}H${x0 + bw / 2}V${y2 - 4}" fill="none" stroke="var(--${c1})" stroke-width="${v.stage >= 1 ? 2.2 : 1.2}" marker-end="${f.arrow(c1)}"/>`;
      o += `<line x1="${x0 + bw}" y1="${y2 + bh / 2}" x2="${x1 - 4}" y2="${y2 + bh / 2}" stroke="var(--${c2})" stroke-width="${v.stage === 2 ? 2.2 : 1.2}" marker-end="${f.arrow(c2)}"/>`;
      if (v.stage === 1) {
        o += pill(W / 2, 32, 'eBPF NAT 表：.132 / .10 / .69 → 选中 .69:8080', 'route', W);
      } else if (v.stage === 2) {
        o += pill(W / 2, 32, '198.51.100.133 → 198.51.100.69:8080（抓包首包）', 'ok', W);
      }
      const ySkip = y2 + bh + 22;
      o += `<rect x="2" y="${ySkip}" width="${W - 4}" height="36" rx="3" fill="var(--shoal)" stroke="var(--rule)" stroke-dasharray="4 4"/>`;
      o += txt(W / 2, ySkip + 22, 'kube-proxy = 0 · iptables = 0 · IPVS = 0（本机发起不经过它们）', 's', { a: 'middle', f: 'var(--ink-2)' });
      f.draw(o, ySkip + 46);
      return;
    }

    const yTop = 64, bh = 58;
    const bw = Math.floor((W - 120) / 4);
    const xs = [2, 2 + bw + 38, 2 + (bw + 38) * 2, W - bw - 2];
    const cy = yTop + bh / 2;

    const nodes = [
      ['curl 进程', 'connect(203.0.113.80:80)', v.stage === 0 ? 'route' : 'idle'],
      ['cgroup_inet4_connect', '查 eBPF Map 改套接字目的', v.stage === 1 ? 'route' : (v.stage === 2 ? 'ok' : 'idle')],
      ['client 网卡 eth0', '已写 198.51.100.69:8080', v.stage === 2 ? 'ok' : 'idle'],
      ['notes-cc5nh (node-2)', '198.51.100.69:8080', v.stage === 2 ? 'ok' : 'idle'],
    ];
    for (let i = 0; i < 3; i++) {
      const on = v.stage >= i;
      const col = v.stage === 2 ? 'ok' : (on ? 'route' : 'ink-3');
      o += `<line x1="${xs[i] + bw}" y1="${cy}" x2="${xs[i + 1] - 4}" y2="${cy}" stroke="var(--${col})" stroke-width="${on ? 2.4 : 1.2}" marker-end="${f.arrow(col)}"/>`;
    }
    nodes.forEach(([t, sub, tone], i) => {
      o += box(xs[i], yTop, bw, bh, t, sub, tone, false, 12);
    });

    // 下方标出：跳过了 iptables / IPVS
    const ySkip = yTop + bh + 34;
    o += `<rect x="${xs[1]}" y="${ySkip}" width="${xs[2] + bw - xs[1]}" height="38" rx="3" fill="var(--shoal)" stroke="var(--rule)" stroke-dasharray="4 4"/>`;
    o += txt((xs[1] + xs[2] + bw) / 2, ySkip + 23, 'kube-proxy = 0 · iptables = 0 · IPVS = 0（本机发起不经过它们）', 's', { a: 'middle', f: 'var(--ink-2)' });

    if (v.stage === 1) {
      o += pill(xs[1] + bw / 2, yTop - 32, 'eBPF NAT 表：.132 / .10 / .69 → 选中 .69:8080', 'route', W);
    } else if (v.stage === 2) {
      o += pill(xs[2] + bw / 2, yTop - 32, '198.51.100.133 → 198.51.100.69:8080（抓包首包）', 'ok', W);
    }
    f.draw(o, ySkip + 48);
  }

  function drawOldConn(W, N, v) {
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: v.stage === 2 ? 'var(--bad)' : 'var(--route)', z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    if (N) {
      const y0 = 36, cw = W - 4;
      o += box(2, y0, cw, 46, '同一条长连接（client）', 'conntrack 锁定 198.51.100.74:8080', 'route');
      const y1 = y0 + 66;
      const col = v.stage === 2 ? 'bad' : 'ok';
      o += `<line x1="${W / 2}" y1="${y0 + 46}" x2="${W / 2}" y2="${y1 - 3}" stroke="var(--${col})" stroke-width="2.2"${v.stage === 2 ? ' stroke-dasharray="5 3"' : ''} marker-end="${f.arrow(col)}"/>`;
      o += box(2, y1, cw, 48, '旧后端 dmlgf (.74)', v.stage === 0 ? '在名单里 · 正常回答' : v.stage === 1 ? '已摘出名单 · 老连接照常回答' : '网卡已切断 · 等满 8.0 秒超时', v.stage === 2 ? 'bad' : 'ok', v.stage === 2);
      const y2 = y1 + 64;
      o += box(2, y2, cw, 44, '新补位副本 (.75)', v.stage >= 1 ? '已在名单里，但只接新连接' : '尚未补位', 'idle', v.stage === 0);
      f.draw(o, y2 + 54);
      return;
    }

    const M = W < 820;
    const yTop = 64, bh = 54;
    const bw = Math.min(180, Math.floor((W - 96) / 3));
    const midW = bw + (M ? 16 : 34);
    const x0 = 2, x1 = Math.round((W - midW) / 2), x2 = W - bw - 2;
    o += box(x0, yTop + 34, bw, bh, 'client（长连接）', '同一条 TCP 连接', 'route', false, M ? 11.5 : 12);
    o += box(x1, yTop + 34, midW, bh, '连接跟踪表', '锁定 198.51.100.74:8080', 'route', false, M ? 11.5 : 12);
    o += box(x2, yTop, bw, bh, 'dmlgf (.74)', v.stage === 0 ? '02:10:02 正常回答' : v.stage === 1 ? '02:10:06 已摘名仍回答' : '02:10:18 断网卡超时', v.stage === 2 ? 'bad' : 'ok', v.stage === 2, M ? 11.5 : 12);
    o += box(x2, yTop + 72, bw, bh, '新补位副本 (.75)', v.stage >= 1 ? '已在名单，但只接新连接' : '尚未加入名单', 'idle', v.stage === 0, M ? 11.5 : 12);

    o += `<line x1="${x0 + bw}" y1="${yTop + 61}" x2="${x1 - 4}" y2="${yTop + 61}" stroke="var(--route)" stroke-width="2.2" marker-end="${f.arrow('route')}"/>`;
    const c2 = v.stage === 2 ? 'bad' : 'ok';
    o += `<path d="M${x1 + midW} ${yTop + 61}L${x2 - 4} ${yTop + 27}" fill="none" stroke="var(--${c2})" stroke-width="2.4"${v.stage === 2 ? ' stroke-dasharray="5 3"' : ''} marker-end="${f.arrow(c2)}"/>`;
    if (v.stage >= 1) {
      o += `<path d="M${x1 + midW} ${yTop + 61}L${x2 - 4} ${yTop + 99}" fill="none" stroke="var(--rule)" stroke-width="1.2" stroke-dasharray="4 4"/>`;
    }
    const msg = v.stage === 0 ? '首包选定 .74，记入连接跟踪' : v.stage === 1 ? 'EndpointSlice 已无 .74，但老连接不重选' : '断电无告别，发往 .74 无回音（等满 8.0 秒超时）';
    o += pill(W / 2, yTop + 144, msg, c2, W);
    f.draw(o, yTop + 178);
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (v.mode === 'nftables') drawHash(W, N, v, false);
    else if (v.mode === 'ipvs') drawHash(W, N, v, true);
    else if (v.mode === 'ebpf') drawEbpf(W, N, v);
    else if (v.mode === 'oldconn') drawOldConn(W, N, v);
    else drawIptables(W, N, v);
    if (hot) animHot();
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
