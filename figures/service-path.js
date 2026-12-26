// service-path：画 client、node-1 内核、VXLAN 隧道、node-3、notes 的真实路径，看包上的「源 → 目的」在 DNAT 处改写与回程还原，以及三种故障和 NodePort 路线。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  dnat: {
    label: '正常 DNAT',
    steps: [
      {
        name: '离开 client，目的地是虚拟 ClusterIP',
        at: 0.5, dir: 'go', tone: 'route',
        pkt: '198.51.100.18 → 203.0.113.252:80',
        conntrack: false,
        say: 'client 发出的包只认识 Service 的虚拟地址 203.0.113.252:80，这个地址不在任何一块网卡上。',
      },
      {
        name: '在 node-1 内核做 DNAT，目的当场改写',
        at: 1, dir: 'go', tone: 'route',
        pkt: '198.51.100.18 → 198.51.100.156:8080',
        flip: '203.0.113.252:80 → 198.51.100.156:8080',
        conntrack: true,
        say: '包在 node-1 查路由前命中 kube-proxy 写下的规则，目的地址和端口当场改成 198.51.100.156:8080，并记入连接跟踪表。',
      },
      {
        name: '穿过隧道和 node-3，原样到达 notes',
        at: 3.5, dir: 'go', tone: 'ok',
        pkt: '198.51.100.18 → 198.51.100.156:8080',
        conntrack: true,
        say: '离开 node-1 后，隧道和 node-3 看到的只是普通 Pod 通信，源地址保持 198.51.100.18 不变，最终送达 notes 的 8080 端口。',
      },
      {
        name: '回程经过 node-1，把源改回 ClusterIP',
        at: 0.5, dir: 'back', tone: 'ok',
        pkt: '203.0.113.252:80 → 198.51.100.18',
        backRaw: '198.51.100.156:8080 → 198.51.100.18',
        conntrack: true,
        say: 'notes 把回包原路送回 node-1，内核对照连接跟踪表把来源从 198.51.100.156:8080 换回 203.0.113.252:80，再交给 client。',
      },
    ],
  },
  empty: {
    label: '空端点',
    steps: [
      {
        name: '包到达 node-1，查到 EndpointSlice 为空',
        at: 0.6, dir: 'go', tone: 'route',
        pkt: '198.51.100.18 → 203.0.113.252:80',
        say: 'selector 写错后 EndpointSlice 里没有任何地址，kube-proxy 不会生成 DNAT 规则，只写一条 REJECT 规则。',
      },
      {
        name: '停在 node-1，本机直接回 ICMP 端口不可达',
        at: 1, dir: 'reject-local', tone: 'bad',
        pkt: '198.51.100.1 → .18：ICMP 端口不可达',
        say: '包没进隧道也没到 node-3，直接在 node-1 被 filter 表拦截，3 毫秒内由本机网关回一个 ICMP 端口不可达。',
      },
    ],
  },
  badport: {
    label: '端口写错',
    steps: [
      {
        name: '在 node-1 被改写成错误的 80 端口',
        at: 1, dir: 'go', tone: 'route',
        pkt: '198.51.100.18 → 198.51.100.156:80',
        conntrack: true, back: '80',
        say: 'targetPort 错写成 80 时，EndpointSlice 里有 Pod 地址，node-1 照常 DNAT 并把包送进隧道。',
      },
      {
        name: '包送到 notes，但 80 端口没人监听',
        at: 4, dir: 'go', tone: 'bad',
        pkt: '198.51.100.18 → 198.51.100.156:80',
        conntrack: true, back: '80',
        say: '包一路穿到 node-3 的 notes Pod，但容器只听在 8080 端口，80 端口无人接听。',
      },
      {
        name: 'notes 内核回 TCP RST，原路返回 client',
        at: 2, dir: 'reject-remote', tone: 'bad',
        pkt: '203.0.113.252:80 → .18：TCP RST',
        conntrack: true, back: '80',
        say: '拒绝来自远端 notes 自己：它回了一个 TCP RST，经 node-1 改回来源后在 3 毫秒内到达 client。',
      },
    ],
  },
  norule: {
    label: '缺规则',
    steps: [
      {
        name: '包到达 node-1，但该节点漏了入口规则',
        at: 0.6, dir: 'go', tone: 'route',
        pkt: '198.51.100.18 → 203.0.113.252:80',
        say: '只有 node-1 删掉了 203.0.113.252 的入口规则，node-2 和 node-3 仍然正常。',
      },
      {
        name: '没人改写地址，包被送去默认网关，最后超时',
        at: 1, dir: 'gw', tone: 'bad',
        pkt: '198.51.100.18 → 203.0.113.252:80',
        say: '没匹配任何规则，内核只能按路由表把包扔给默认网关 192.0.2.1。网关不认识这个虚拟地址，请求等到超时，curl 记为 000。',
      },
    ],
  },
  nodeport: {
    label: 'NodePort',
    steps: [
      {
        name: 'Cluster 模式去程：node-1 同时改源和改目的',
        npMode: 'cluster-go', tone: 'route',
        say: '默认 Cluster 模式下，lab 访问没有 Pod 的 node-1:30080，node-1 既做 DNAT 改目的为 notes，又做 SNAT 把源改成自己的 198.51.100.0。',
      },
      {
        name: 'Cluster 模式回程：绕回 node-1 还原地址',
        npMode: 'cluster-back', tone: 'ok',
        say: '因为源地址改成了 node-1，notes 才会把回包寄回 node-1，再由 node-1 换回 192.0.2.11:30080 给 lab。代价是 notes 看不到真实的 192.0.2.14。',
      },
      {
        name: 'Local 模式：不跨节点转发，保留真实源地址',
        npMode: 'local', tone: 'ok',
        say: '改为 Local 后，没有 Pod 的 node-1 直接丢弃返回 000；直连有 Pod 的 node-3:30080 时不做 SNAT，notes 直接看到真实来源 192.0.2.14。',
      },
    ],
  },
};

export const init = () => ({ mode: 'dnat', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'dnat';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('service-path', '.fig-service-path.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-service-path.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-service-path.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'service-path', { label: 'Service 跨节点包路径、故障停点与 NodePort 路线', render: draw, onSay: ctx.onSay });

  f.seg('场景', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'dnat', (m) => {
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

  function box(x, y, w, h, title, sub, tone = 'idle', dashed = false, compact = false) {
    const stroke = tone === 'bad' ? 'var(--bad)' : tone === 'ok' ? 'var(--ok)' : tone === 'route' ? 'var(--route)' : 'var(--ink-3)';
    const fill = tone === 'route' ? 'var(--route-wash)' : 'var(--sea)';
    let o = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="${tone === 'idle' ? 1.1 : 1.8}"${dashed ? ' stroke-dasharray="5 4"' : ''}/>`;
    o += txt(x + w / 2, y + 20, title, 'm', { a: 'middle', f: tone === 'bad' ? 'var(--bad)' : 'var(--ink)', w: 600, z: compact ? 11.5 : 12.5 });
    if (sub) o += txt(x + w / 2, y + 38, sub, 's', { a: 'middle', f: 'var(--ink-2)', z: compact ? 10 : 11 });
    return o;
  }

  function pill(cx, y, text, tone = 'route', N = false, maxW = 1056) {
    const z = N ? 11 : (maxW < 760 ? 11 : 12);
    const w = Math.min(maxW - 4, Math.max(140, [...text].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e00 ? z * 1.05 : z * 0.65), 0) + 22));
    const px = Math.max(2, Math.min(maxW - w - 2, cx - w / 2));
    const col = tone === 'bad' ? 'var(--bad)' : tone === 'ok' ? 'var(--ok)' : 'var(--route)';
    const fill = tone === 'bad' ? 'var(--shoal)' : tone === 'ok' ? 'var(--sea)' : 'var(--route-wash)';
    return `<g data-pkt><rect x="${px}" y="${y}" width="${w}" height="28" rx="14" fill="${fill}" stroke="${col}" stroke-width="1.6"/>`
      + txt(px + w / 2, y + 18, text, 's', { a: 'middle', f: col, w: 600, z }) + `</g>`;
  }

  function drawClusterPath(W, N, v) {
    let o = '';
    o += txt(0, 20, v.name, 'h', { f: v.tone === 'bad' ? 'var(--bad)' : 'var(--route)', z: N ? 14 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const stations = [
      ['client', '.100.18'],
      ['node-1 内核', v.mode === 'norule' ? '规则缺失' : (v.mode === 'empty' ? 'REJECT' : 'DNAT')],
      ['VXLAN 隧道', 'flannel.1'],
      ['node-3', '192.0.2.13'],
      ['notes', v.mode === 'badport' ? '听 :8080' : '.100.156:8080'],
    ];

    if (N) {
      // 窄屏：纵向 5 站轨道，右侧留出包气泡与回程/默认网关分岔
      const bx = 4, bw = 114, bh = 44, gap = 16, y0 = 36;
      const ys = stations.map((_, i) => y0 + i * (bh + gap));
      const cy = (i) => ys[i] + bh / 2;

      // 纵向连接线
      for (let i = 0; i < 4; i++) {
        const reach = (v.mode === 'dnat' && (v.step >= 2 || i === 0))
          || (v.mode === 'badport' && (v.step >= 1 || i === 0))
          || ((v.mode === 'empty' || v.mode === 'norule') && i === 0);
        const col = reach ? (v.tone === 'bad' && i > 0 ? 'bad' : 'route') : 'ink-3';
        o += `<line x1="${bx + bw / 2}" y1="${ys[i] + bh}" x2="${bx + bw / 2}" y2="${ys[i + 1] - 3}" stroke="var(--${col})" stroke-width="${reach ? 2 : 1.1}" marker-end="${f.arrow(col)}"/>`;
      }

      stations.forEach(([t, sub], i) => {
        const tone = (i === 1 && (v.mode === 'empty' || v.mode === 'norule') && v.step === 1)
          || (i === 4 && v.mode === 'badport' && v.step >= 1) ? 'bad'
          : (i === 1 && v.conntrack) ? 'route'
          : (i === 4 && v.mode === 'dnat' && v.step >= 2) ? 'ok' : 'idle';
        o += box(bx, ys[i], bw, bh, t, sub, tone, i === 1 && v.mode === 'norule' && v.step === 1);
      });

      // 右侧显示运动中的包、返回箭头或默认网关分支
      const rx = bx + bw + 14, rw = W - rx - 2;
      const pktIdx = v.dir === 'back' || v.dir === 'reject-remote' ? 0 : Math.min(4, Math.floor(v.at));
      const py = ys[pktIdx] + 6;
      o += `<g data-pkt><rect x="${rx}" y="${py}" width="${rw}" height="34" rx="4" fill="${v.tone === 'bad' ? 'var(--shoal)' : 'var(--route-wash)'}" stroke="var(--${v.tone})" stroke-width="1.6"/>`
        + txt(rx + rw / 2, py + 21, v.pkt.replace(/198\.51\.100\./g, '.').replace(/203\.0\.113\./g, 'svc.'), 's', { a: 'middle', f: `var(--${v.tone})`, w: 600, z: 11 }) + `</g>`;

      if (v.dir === 'back') {
        o += `<path d="M${rx + rw - 10} ${cy(4)}V${ys[0] + 45}" fill="none" stroke="var(--ok)" stroke-width="2" stroke-dasharray="5 3" marker-end="${f.arrow('ok')}"/>`;
        o += txt(rx + rw - 16, cy(2), '回程还原源地址', 's', { a: 'end', f: 'var(--ok)' });
      } else if (v.dir === 'reject-local') {
        o += `<path d="M${rx + 34} ${py}Q${rx + 34} ${cy(0)} ${bx + bw + 6} ${cy(0)}" fill="none" stroke="var(--bad)" stroke-width="2" marker-end="${f.arrow('bad')}"/>`;
      } else if (v.dir === 'reject-remote') {
        o += `<path d="M${rx + rw - 10} ${cy(4)}V${ys[0] + 45}" fill="none" stroke="var(--bad)" stroke-width="2" stroke-dasharray="5 3" marker-end="${f.arrow('bad')}"/>`;
      } else if (v.dir === 'gw') {
        const gy = ys[2] + 6;
        o += box(rx, gy, rw, 44, '默认网关 192.0.2.1', '丢弃 · 超时 000', 'bad', true);
        o += `<path d="M${rx + rw / 2} ${py + 34}V${gy - 4}" fill="none" stroke="var(--bad)" stroke-width="2" stroke-dasharray="5 3" marker-end="${f.arrow('bad')}"/>`;
      }
      if (v.conntrack) {
        const cyBox = ys[4] + bh + 14;
        o += `<rect x="4" y="${cyBox}" width="${W - 8}" height="30" rx="3" fill="var(--shoal)" stroke="var(--rule)"/>`;
        o += txt(W / 2, cyBox + 19, `conntrack：svc.252:80 ↔ .156:${v.back || '8080'}`, 's', { a: 'middle', f: 'var(--ink-2)' });
        f.draw(o, cyBox + 40);
      } else {
        f.draw(o, ys[4] + bh + 14);
      }
      return;
    }

    // 宽屏：横向 5 站主路径 + 下方 conntrack / 默认网关分岔
    const M = W < 820;
    const n = 5, bw = Math.min(148, Math.floor((W - (M ? 96 : 140)) / 5)), bh = 50;
    const stepX = (W - bw) / (n - 1);
    const xs = stations.map((_, i) => Math.round(i * stepX));
    const cx = (i) => xs[i] + bw / 2;
    const yMain = 84, yMid = yMain + bh / 2;

    // 去程线段
    for (let i = 0; i < 4; i++) {
      const active = (v.mode === 'dnat' && (v.step >= 2 || (v.step >= 1 && i === 0) || (v.step === 0 && i === 0)))
        || (v.mode === 'badport' && (v.step >= 1 || i === 0))
        || ((v.mode === 'empty' || v.mode === 'norule') && i === 0);
      const col = active ? (v.mode === 'badport' && v.step >= 1 && i > 0 ? 'bad' : 'route') : 'ink-3';
      o += `<line x1="${xs[i] + bw + 2}" y1="${yMid}" x2="${xs[i + 1] - 4}" y2="${yMid}" stroke="var(--${col})" stroke-width="${active ? 2.2 : 1.2}" marker-end="${f.arrow(col)}"/>`;
    }

    // 5 个站点方框
    stations.forEach(([t, sub], i) => {
      const tone = (i === 1 && (v.mode === 'empty' || v.mode === 'norule') && v.step === 1)
        || (i === 4 && v.mode === 'badport' && v.step >= 1) ? 'bad'
        : (i === 1 && v.conntrack) ? 'route'
        : (i === 4 && v.mode === 'dnat' && v.step >= 2) ? 'ok' : 'idle';
      o += box(xs[i], yMain, bw, bh, t, sub, tone, i === 1 && v.mode === 'norule' && v.step === 1, M);
    });

    // 节点上方的去程/当前包气泡
    const pktX = cx(0) + (cx(4) - cx(0)) * (v.at / 4);
    if (v.dir === 'go') {
      o += pill(pktX, 36, v.pkt, v.tone, false, W);
      o += `<line x1="${pktX}" y1="64" x2="${pktX}" y2="${yMain - 6}" stroke="var(--${v.tone})" stroke-width="1.3" stroke-dasharray="3 3"/>`;
    }

    // 下方回程线 / 拒绝返回线 / 默认网关分岔 / conntrack 账本
    const yRet = yMain + bh + 44;
    let botY = yRet + 24;

    if (v.dir === 'back') {
      // notes → node-1 → client 回程曲线
      o += `<path d="M${cx(4)} ${yMain + bh + 4}V${yRet}H${cx(1) + 4}" fill="none" stroke="var(--ok)" stroke-width="2" marker-end="${f.arrow('ok')}"/>`;
      o += `<path d="M${cx(1) - 4} ${yRet}H${cx(0)}V${yMain + bh + 6}" fill="none" stroke="var(--ok)" stroke-width="2.4" marker-end="${f.arrow('ok')}"/>`;
      o += txt((cx(4) + cx(1)) / 2, yRet - 8, v.backRaw, 's', { a: 'middle', f: 'var(--ink-2)', z: M ? 10.5 : 11.5 });
      o += pill((cx(0) + cx(1)) / 2 + 40, yRet + 12, v.pkt, 'ok', false, W);
      botY = yRet + 50;
    } else if (v.dir === 'reject-local') {
      o += `<path d="M${cx(1)} ${yMain + bh + 4}V${yRet}H${cx(0)}V${yMain + bh + 6}" fill="none" stroke="var(--bad)" stroke-width="2.4" marker-end="${f.arrow('bad')}"/>`;
      o += pill((cx(0) + cx(1)) / 2 + 40, yRet + 10, v.pkt, 'bad', false, W);
      botY = yRet + 48;
    } else if (v.dir === 'reject-remote') {
      o += `<path d="M${cx(4)} ${yMain + bh + 4}V${yRet}H${cx(0)}V${yMain + bh + 6}" fill="none" stroke="var(--bad)" stroke-width="2.4" marker-end="${f.arrow('bad')}"/>`;
      o += pill(cx(2), yRet + 10, v.pkt, 'bad', false, W);
      botY = yRet + 48;
    } else if (v.dir === 'gw') {
      const gwW = Math.min(196, Math.max(168, Math.floor(W * 0.28))), gwX = Math.max(2, cx(1) - gwW / 2), gwY = yMain + bh + 54;
      o += `<line x1="${cx(1)}" y1="${yMain + bh + 2}" x2="${cx(1)}" y2="${gwY - 4}" stroke="var(--bad)" stroke-width="2.2" stroke-dasharray="5 3" marker-end="${f.arrow('bad')}"/>`;
      o += box(gwX, gwY, gwW, 48, '默认网关 192.0.2.1', '不认识虚拟地址 · 超时 000', 'bad', true, M);
      o += pill(Math.max(cx(1) + 150, (cx(2) + cx(4)) / 2), yMain + bh + 12, v.pkt, 'bad', false, W);
      botY = gwY + 60;
    } else if (v.conntrack) {
      const ctW = Math.min(360, W - 8), ctX = Math.max(2, Math.min(W - ctW - 2, cx(1) - 60)), ctY = yMain + bh + 28;
      o += `<line x1="${cx(1)}" y1="${yMain + bh + 2}" x2="${cx(1)}" y2="${ctY - 2}" stroke="var(--route)" stroke-width="1.2" stroke-dasharray="3 3"/>`;
      o += `<rect x="${ctX}" y="${ctY}" width="${ctW}" height="32" rx="3" fill="var(--shoal)" stroke="var(--route)"/>`;
      o += txt(ctX + ctW / 2, ctY + 20, `conntrack：203.0.113.252:80 ↔ 198.51.100.156:${v.back || '8080'}`, 's', { a: 'middle', f: 'var(--ink)', z: M ? 11 : 12 });
      botY = ctY + 42;
    }

    f.draw(o, botY);
  }

  function drawNodePort(W, N, v) {
    let o = '';
    o += txt(0, 20, v.name, 'h', { f: v.npMode === 'local' ? 'var(--ok)' : 'var(--route)', z: N ? 14 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    if (N) {
      // 窄屏：上下分步路线
      const y0 = 36;
      if (v.npMode !== 'local') {
        const bw = W - 8, bh = 46;
        o += box(4, y0, bw, bh, '集群外 lab (192.0.2.14)', '访问 node-1:30080', 'route');
        o += `<line x1="${W / 2}" y1="${y0 + bh}" x2="${W / 2}" y2="${y0 + bh + 22}" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;
        o += box(4, y0 + bh + 24, bw, bh + 4, 'node-1:30080（本机无 Pod）', 'SNAT 改源为 198.51.100.0 + DNAT', 'route');
        const col2 = v.npMode === 'cluster-back' ? 'ok' : 'route';
        const a2 = v.npMode === 'cluster-back'
          ? `<line x1="${W / 2}" y1="${y0 + bh * 2 + 58}" x2="${W / 2}" y2="${y0 + bh * 2 + 32}" stroke="var(--ok)" stroke-width="2.2" marker-end="${f.arrow('ok')}"/>`
          : `<line x1="${W / 2}" y1="${y0 + bh * 2 + 28}" x2="${W / 2}" y2="${y0 + bh * 2 + 54}" stroke="var(--route)" stroke-width="2.2" marker-end="${f.arrow('route')}"/>`;
        o += a2;
        o += box(4, y0 + bh * 2 + 58, bw, bh + 4, 'node-3 上的 notes (.100.156:8080)', '看到来源 198.51.100.0（丢真实 IP）', col2);
        f.draw(o, y0 + bh * 3 + 74);
      } else {
        const bw = W - 8, bh = 46;
        o += box(4, y0, bw, bh, '路线 1：lab → node-1:30080', '本机没有 Pod，直接丢弃返回 000', 'bad', true);
        o += box(4, y0 + bh + 18, bw, bh + 8, '路线 2：lab → node-3:30080 → notes', '不做 SNAT，notes 看到真实来源 192.0.2.14', 'ok');
        f.draw(o, y0 + bh * 2 + 38);
      }
      return;
    }

    // 宽屏：左侧 lab，中间上下 node-1 与 node-3，右侧 notes
    const M = W < 820;
    const bw = Math.min(170, Math.floor((W - 108) / 3)), bh = 52;
    const midW = bw + (M ? 14 : 20);
    const x0 = 4, x1 = Math.round((W - midW) / 2), x2 = W - bw - 4;
    const yTop = 76, yBot = 182, yMid = (yTop + yBot) / 2;

    o += box(x0, yMid, bw, bh, '集群外 lab', '192.0.2.14', 'route', false, M);
    o += box(x1, yTop, midW, bh, 'node-1:30080', v.npMode === 'local' ? '本机无 Pod · 丢弃 000' : 'SNAT(.100.0) + DNAT', v.npMode === 'local' ? 'bad' : 'route', v.npMode === 'local', M);
    o += box(x1, yBot, midW, bh, 'node-3:30080', v.npMode === 'local' ? '本机有 Pod · 不做 SNAT' : '转发至本机 notes', v.npMode === 'local' ? 'ok' : 'idle', false, M);
    o += box(x2, yBot, bw, bh, 'notes (node-3)', v.npMode === 'local' ? '看到来源 192.0.2.14' : '看到来源 198.51.100.0', 'ok', false, M);

    if (v.npMode === 'cluster-go') {
      o += `<path d="M${x0 + bw} ${yMid + 18}L${x1 - 4} ${yTop + bh / 2}" fill="none" stroke="var(--route)" stroke-width="2.2" marker-end="${f.arrow('route')}"/>`;
      o += `<path d="M${x1 + midW} ${yTop + bh / 2}H${x2 + bw / 2}V${yBot - 4}" fill="none" stroke="var(--route)" stroke-width="2.2" marker-end="${f.arrow('route')}"/>`;
      o += pill((x1 + x2 + bw) / 2, 36, '198.51.100.0 → 198.51.100.156:8080', 'route', false, W);
    } else if (v.npMode === 'cluster-back') {
      o += `<path d="M${x2 + bw / 2} ${yBot - 2}V${yTop + bh / 2}H${x1 + midW + 4}" fill="none" stroke="var(--ok)" stroke-width="2.2" marker-end="${f.arrow('ok')}"/>`;
      o += `<path d="M${x1 - 2} ${yTop + bh / 2}L${x0 + bw + 4} ${yMid + 18}" fill="none" stroke="var(--ok)" stroke-width="2.2" marker-end="${f.arrow('ok')}"/>`;
      o += pill((x1 + x2 + bw) / 2, 36, '回包先回 node-1 再换源给 lab', 'ok', false, W);
    } else {
      // Local 两条线同时对比
      o += `<path d="M${x0 + bw} ${yMid + 16}L${x1 - 4} ${yTop + bh / 2}" fill="none" stroke="var(--bad)" stroke-width="2" stroke-dasharray="5 3" marker-end="${f.arrow('bad')}"/>`;
      o += `<path d="M${x0 + bw} ${yMid + 36}L${x1 - 4} ${yBot + bh / 2}" fill="none" stroke="var(--ok)" stroke-width="2.4" marker-end="${f.arrow('ok')}"/>`;
      o += `<path d="M${x1 + midW} ${yBot + bh / 2}H${x2 - 4}" fill="none" stroke="var(--ok)" stroke-width="2.4" marker-end="${f.arrow('ok')}"/>`;
      o += pill((x1 + x2 + bw) / 2, yBot + bh + 12, '192.0.2.14 → 198.51.100.156:8080（直达 200）', 'ok', false, W);
    }

    f.draw(o, yBot + bh + 52);
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, v = view(s);
    if (v.mode === 'nodeport') drawNodePort(W, N, v);
    else drawClusterPath(W, N, v);

    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (hot) {
      const el = f.svg.querySelector('[data-pkt]');
      if (el) f.anim(el, [{ opacity: 0.25, transform: 'translateX(-10px)' }, { opacity: 1, transform: 'none' }], { duration: 380 });
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
