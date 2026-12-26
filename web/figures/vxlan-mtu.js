// vxlan-mtu：按字节比例展示 VXLAN 逐层套头（98→148 字节）、三张表填信封，以及封装后的包与 1500/1450 链路门的比较。
import { frame, css, txt } from './_kit.js';

export const WRAP_STEPS = [
  {
    name: '离开 cni0，内层帧 98 字节',
    t1: 0, t2: 0, t3: 0, mac: 'cni0 原始 MAC', wrap: 0,
    say: '刚离开 client 和 cni0 时，这是一帧普通以太网包：14 字节内层以太网头加上 84 字节内层 IP 和 ICMP，一共 98 字节。',
  },
  {
    name: '查路由表：下一跳 198.51.100.64',
    t1: 1, t2: 0, t3: 0, mac: '等待对端 MAC', wrap: 0,
    say: '包进入宿主机后先查路由表，得知去 198.51.100.64/26 要从 flannel.1 发给下一跳 198.51.100.64，内层 TTL 从 64 减到 63。',
  },
  {
    name: '查邻居表：填入内层目的 MAC',
    t1: 2, t2: 1, t3: 0, mac: '6a:28:..:ac:a7', wrap: 0,
    say: '接着查静态邻居表，拿到 198.51.100.64 的 MAC 6a:28:a4:d2:ac:a7，填进 14 字节内层以太网头的目的 MAC。',
  },
  {
    name: '查 FDB 表：找到宿主机 192.0.2.12',
    t1: 2, t2: 2, t3: 1, mac: '6a:28:..:ac:a7', wrap: 1,
    say: '再拿这个 MAC 去查转发表 FDB，得知它在节点 192.0.2.12 上。这一步确定了外层 IP 信封要寄给谁。',
  },
  {
    name: '逐层套上 8 + 8 + 20 + 14 字节外层头',
    t1: 2, t2: 2, t3: 2, mac: '6a:28:..:ac:a7', wrap: 2,
    say: '内核在 98 字节原帧外依次套上 8 字节 VXLAN、8 字节 UDP、20 字节外层 IP 和 14 字节外层以太网头，整帧涨到 148 字节，正好多了 50 字节。',
  },
];

export const GATE_STEPS = [
  {
    name: '物理链路宽 1500，Pod 发 1450 字节',
    gate: 1500, inner: 1450, overhead: 50, pass: true,
    say: '正常以太网允许 1500 字节 IP 包。Pod 发出的 1450 字节套上 50 字节头正好 1500，贴着门框过去。',
  },
  {
    name: '链路收窄到 1450，小包照常穿过',
    gate: 1450, inner: 155, overhead: 50, pass: true,
    say: '底层链路收窄到 1450 时，84 字节 ping 和带 115 字节响应头的 155 字节 HTTP 小包套完头也远不到 1450，所以能连上也能拿到 200 状态码。',
  },
  {
    name: '链路宽 1450，正文大包卡在门外',
    gate: 1450, inner: 1450, overhead: 50, pass: false,
    say: '紧接着发 1450 字节正文大包，套完 50 字节变成 1500，比 1450 的门宽出 50 字节。交换机静默丢弃且不回提醒，curl 拿到 200 后收不到正文直到超时。',
  },
  {
    name: '把 Pod MTU 调到 1400，正好穿过',
    gate: 1450, inner: 1400, overhead: 50, pass: true,
    say: '把 Pod 网卡 MTU 调小到 1400 后，套上 50 字节正好 1450，大包顺畅过门。若只改写 TCP MSS，能救 HTTP 却救不了 ping 和 UDP。',
  },
];

export const init = () => ({ mode: 'wrap', step: 0 });
export function view(s) {
  const list = s.mode === 'gate' ? GATE_STEPS : WRAP_STEPS;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: s.mode, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('vxlan-mtu', '');
  let s = init();
  const f = frame(host, 'vxlan-mtu', { label: 'VXLAN 三张表封包比例与链路门宽对比', render: draw, onSay: ctx.onSay });

  f.seg('观察', [['wrap', '套信封（98→148 字节）'], ['gate', '过门（对比链路 MTU）']], 'wrap', (m) => {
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

  function drawWrap(W, N, v) {
    let o = '';
    o += txt(0, 20, v.name, 'h', { f: 'var(--route)', z: N ? 14 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // 上半部：三张表横向（宽屏）或竖向（窄屏）排列
    const tables = [
      { st: v.t1, title: '1 路由表', line: N ? '.64/26 → .64 (flannel.1)' : '.64/26 → 198.51.100.64 (flannel.1)' },
      { st: v.t2, title: '2 邻居表', line: N ? '.64 → 6a:28:..:ac:a7' : '198.51.100.64 → 6a:28:a4:d2:ac:a7' },
      { st: v.t3, title: '3 转发表 FDB', line: N ? '6a:28.. → 192.0.2.12' : '6a:28:a4:d2:ac:a7 → 192.0.2.12' },
    ];
    let tBot = 34;
    const tAnchors = [];
    if (N) {
      tables.forEach((t, i) => {
        const y = 34 + i * 44;
        const col = t.st === 1 ? 'var(--route)' : t.st === 2 ? 'var(--ok)' : 'var(--ink-3)';
        const fill = t.st === 1 ? 'var(--route-wash)' : 'var(--sea)';
        o += `<rect x="1" y="${y}" width="${W - 2}" height="36" rx="3" fill="${fill}" stroke="${col}" stroke-width="${t.st === 1 ? 1.8 : 1.1}"/>`;
        o += txt(10, y + 23, t.title, 's', { f: t.st ? 'var(--ink)' : 'var(--ink-2)', w: 600 });
        o += txt(104, y + 23, t.st ? t.line : '尚未查找', 's', { f: t.st === 1 ? 'var(--route)' : t.st === 2 ? 'var(--ink)' : 'var(--ink-3)' });
        tAnchors.push([W / 2, y + 36]);
        tBot = y + 36;
      });
    } else {
      const gap = 16, tw = (W - 2 * gap) / 3, th = 58, y = 36;
      tables.forEach((t, i) => {
        const x = i * (tw + gap);
        const col = t.st === 1 ? 'var(--route)' : t.st === 2 ? 'var(--ok)' : 'var(--ink-3)';
        const fill = t.st === 1 ? 'var(--route-wash)' : 'var(--sea)';
        o += `<rect x="${x}" y="${y}" width="${tw}" height="${th}" rx="3" fill="${fill}" stroke="${col}" stroke-width="${t.st === 1 ? 1.8 : 1.1}"/>`;
        o += txt(x + 12, y + 22, t.title, 't', { f: t.st ? 'var(--ink)' : 'var(--ink-2)', w: 600 });
        o += txt(x + 12, y + 44, t.st ? t.line : '尚未查找', 's', { f: t.st === 1 ? 'var(--route)' : t.st === 2 ? 'var(--ink)' : 'var(--ink-3)' });
        tAnchors.push([x + tw / 2, y + th]);
      });
      tBot = y + th;
    }

    // 下半部：严格按 148 字节比例绘制嵌套帧（14 + 20 + 8 + 8 + 14 + 84 = 148）
    const pY = tBot + (N ? 46 : 64);
    const pH = N ? 46 : 56;
    const x0 = 2, maxW = W - 4;
    const scale = maxW / 148;
    const wOutEth = 14 * scale;
    const wOutIp = 20 * scale;
    const wUdp = 8 * scale;
    const wVx = 8 * scale;
    const wInEth = 14 * scale;
    const wInIp = 84 * scale;
    const xInEth = x0 + wOutEth + wOutIp + wUdp + wVx;
    const xInIp = xInEth + wInEth;

    // 外层 4 段占位虚线（未套时显示空槽，套完时填满）
    const outerShown = v.wrap === 2;
    const outerReady = v.wrap >= 1;
    const segs = [
      { x: x0, w: wOutEth, b: 14, label: '外以太网', detail: '14B', show: outerShown, fill: 'var(--land)', stroke: 'var(--ink-2)' },
      { x: x0 + wOutEth, w: wOutIp, b: 20, label: '外 IP', detail: '20B (.11→.12)', show: outerReady, fill: outerShown ? 'var(--route-wash)' : 'none', stroke: 'var(--route)', dashed: !outerShown },
      { x: x0 + wOutEth + wOutIp, w: wUdp, b: 8, label: 'UDP', detail: '8B (:8472)', show: outerShown, fill: 'var(--shoal-2)', stroke: 'var(--route)' },
      { x: x0 + wOutEth + wOutIp + wUdp, w: wVx, b: 8, label: 'VXLAN', detail: '8B (vni 1)', show: outerShown, fill: 'var(--shoal-2)', stroke: 'var(--route)' },
    ];

    // 标尺基线：先画出 98 字节内层帧范围与 +50 字节外层范围
    const xOuterEnd = xInEth;
    if (outerShown) {
      o += `<g data-wrap>`;
      segs.forEach((sg) => {
        o += `<rect x="${sg.x}" y="${pY}" width="${sg.w}" height="${pH}" fill="${sg.fill}" stroke="${sg.stroke}" stroke-width="1.4"/>`;
        if (!N || sg.b >= 14) {
          o += txt(sg.x + sg.w / 2, pY + pH / 2 + 4, `${sg.b}`, 's', { a: 'middle', f: 'var(--ink)', w: 600 });
        }
      });
      o += `</g>`;
    } else if (outerReady) {
      // 第 3 步：刚查到 FDB，外层 IP 槽位高亮虚线等待套入
      const ipSg = segs[1];
      o += `<rect x="${x0}" y="${pY}" width="${xOuterEnd - x0 - 2}" height="${pH}" fill="none" stroke="var(--rule)" stroke-dasharray="4 4"/>`;
      o += `<rect x="${ipSg.x}" y="${pY}" width="${ipSg.w}" height="${pH}" fill="var(--route-wash)" stroke="var(--route)" stroke-width="1.6" stroke-dasharray="4 3" data-wrap/>`;
      o += txt(ipSg.x + ipSg.w / 2, pY + pH / 2 + 4, '20', 's', { a: 'middle', f: 'var(--route)', w: 600 });
      o += txt(x0, pY + pH + 33, N ? '外层目的 .12' : '还没套，已知外层目的 192.0.2.12', 's', { f: 'var(--route)' });
    } else {
      o += `<rect x="${x0}" y="${pY}" width="${xOuterEnd - x0 - 2}" height="${pH}" fill="none" stroke="var(--rule)" stroke-dasharray="4 4"/>`;
      o += txt(x0 + (xOuterEnd - x0) / 2, pY + pH / 2 + 4, N ? '外层空 50B' : '外层空槽（50 字节）', 's', { a: 'middle', f: 'var(--ink-3)' });
    }

    // 内层以太网头 14B
    const macHot = v.t2 === 1;
    o += `<rect x="${xInEth}" y="${pY}" width="${wInEth}" height="${pH}" fill="${macHot ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${macHot ? 'var(--route)' : 'var(--ink-2)'}" stroke-width="${macHot ? 1.8 : 1.3}"/>`;
    o += txt(xInEth + wInEth / 2, pY + pH / 2 + 4, '14', 's', { a: 'middle', f: macHot ? 'var(--route)' : 'var(--ink)', w: 600 });

    // 内层 IP + ICMP 84B
    o += `<rect x="${xInIp}" y="${pY}" width="${wInIp}" height="${pH}" fill="var(--sea)" stroke="var(--ok)" stroke-width="1.5"/>`;
    if (N) {
      o += txt(xInIp + wInIp / 2, pY + 20, '内层 IP+ICMP 84B', 's', { a: 'middle', f: 'var(--ink)', w: 600 });
      o += txt(xInIp + wInIp / 2, pY + 37, `.10 → .92 (TTL ${v.t1 ? 63 : 64})`, 's', { a: 'middle', f: 'var(--ink-2)' });
    } else {
      o += txt(xInIp + wInIp / 2, pY + 24, '内层 IP + ICMP（84 字节）', 'm', { a: 'middle', w: 600 });
      o += txt(xInIp + wInIp / 2, pY + 44, `198.51.100.10 → 198.51.100.92 · TTL ${v.t1 ? 63 : 64}`, 's', { a: 'middle', f: 'var(--ink-2)' });
    }

    // 查表时的连线：表 -> 信封对应栏位
    if (v.t2 === 1) {
      const [ax, ay] = tAnchors[1], tx = xInEth + wInEth / 2;
      o += `<path d="M${ax} ${ay + 2}V${pY - 22}H${tx}V${pY - 3}" fill="none" stroke="var(--route)" stroke-width="1.6" stroke-dasharray="4 3" marker-end="${f.arrow('route')}"/>`;
      o += txt(tx, pY - 26, N ? '填内层 MAC' : '填入内层目的 MAC 6a:28:..:ac:a7', 's', { a: 'middle', f: 'var(--route)' });
    }
    if (v.t3 === 1) {
      const [ax, ay] = tAnchors[2], tx = segs[1].x + segs[1].w / 2;
      o += `<path d="M${ax} ${ay + 2}V${pY - 26}H${tx}V${pY - 3}" fill="none" stroke="var(--route)" stroke-width="1.6" stroke-dasharray="4 3" marker-end="${f.arrow('route')}"/>`;
    }

    // 上方分段标注（仅套完后显示四层外层头名称）
    if (outerShown) {
      const labelY1 = pY - 12, labelY2 = pY - 28;
      if (N) {
        o += txt(2, labelY1, '外以太14 + 外IP20 + UDP8 + VX8', 's', { a: 'start', f: 'var(--route)' });
      } else {
        o += txt(segs[0].x + segs[0].w / 2, labelY1, '外以太 14', 's', { a: 'middle', f: 'var(--ink-2)' });
        o += txt(segs[1].x + segs[1].w / 2, labelY2, '外 IP 20 (.11→.12)', 's', { a: 'middle', f: 'var(--route)', w: 600 });
        o += txt(segs[2].x + segs[2].w / 2, labelY1, 'UDP 8', 's', { a: 'middle', f: 'var(--route)' });
        o += txt(segs[3].x + segs[3].w / 2, labelY2, 'VXLAN 8', 's', { a: 'middle', f: 'var(--route)' });
        o += txt(xInEth + wInEth / 2, labelY1, '内以太 14', 's', { a: 'middle', f: 'var(--ink)' });
      }
    }

    // 下方长度标尺：显示 98B 内层帧与 148B 完整外层帧
    const rY = pY + pH + 16;
    o += `<line x1="${xInEth}" y1="${rY}" x2="${x0 + maxW}" y2="${rY}" stroke="var(--ok)" stroke-width="1.5"/>`;
    o += `<line x1="${xInEth}" y1="${rY - 4}" x2="${xInEth}" y2="${rY + 4}" stroke="var(--ok)" stroke-width="1.5"/>`;
    o += `<line x1="${x0 + maxW}" y1="${rY - 4}" x2="${x0 + maxW}" y2="${rY + 4}" stroke="var(--ok)" stroke-width="1.5"/>`;
    o += txt((xInEth + x0 + maxW) / 2, rY + 17, N ? '内层帧 98 字节（14+84）' : '原内层以太网帧：98 字节（14 + 84）', 's', { a: 'middle', f: 'var(--ok)' });

    let endY = rY + 28;
    if (outerShown) {
      const rY2 = rY + 30;
      o += `<line x1="${x0}" y1="${rY2}" x2="${x0 + maxW}" y2="${rY2}" stroke="var(--route)" stroke-width="1.6"/>`;
      o += `<line x1="${x0}" y1="${rY2 - 4}" x2="${x0}" y2="${rY2 + 4}" stroke="var(--route)" stroke-width="1.6"/>`;
      o += `<line x1="${x0 + maxW}" y1="${rY2 - 4}" x2="${x0 + maxW}" y2="${rY2 + 4}" stroke="var(--route)" stroke-width="1.6"/>`;
      o += txt(W / 2, rY2 + 17, N ? '封装后 148 字节（+50 字节头）' : '封装后整帧 148 字节（多了 50 字节：IP 层多背 20+8+8+14）', 's', { a: 'middle', f: 'var(--route)', w: 600 });
      endY = rY2 + 28;
    }

    f.draw(o, endY);
  }

  function drawGate(W, N, v) {
    let o = '';
    o += txt(0, 20, v.name, 'h', { f: v.pass ? 'var(--ok)' : 'var(--bad)', z: N ? 14 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // 比例标尺：0 .. 1600 字节映射到画布宽度
    const x0 = 6, xMax = W - (N ? 14 : 30), maxB = 1600;
    const sx = (b) => x0 + ((xMax - x0) * b) / maxB;
    const gateX = sx(v.gate);
    const total = v.inner + v.overhead;

    const topY = 48, barY = 92, barH = N ? 44 : 52, wallBot = barY + barH + 34;

    // 刻度线
    [0, 500, 1000, 1400, 1450, 1500].forEach((b) => {
      if (N && (b === 1400 || b === 1500)) return;
      const x = sx(b);
      o += `<line x1="${x}" y1="${topY + 12}" x2="${x}" y2="${wallBot}" stroke="var(--rule)" stroke-dasharray="2 4"/>`;
      o += txt(x, wallBot + 16, `${b}`, 's', { a: b === 0 ? 'start' : 'middle', f: 'var(--ink-3)' });
    });

    // 右侧链路门墙（超过 gate 的区域画成斜线墙）
    o += `<rect x="${gateX}" y="${topY + 10}" width="${xMax - gateX}" height="${wallBot - topY - 10}" fill="${f.hatch}" opacity="0.55"/>`;
    o += `<line x1="${gateX}" y1="${topY}" x2="${gateX}" y2="${wallBot}" stroke="${v.pass ? 'var(--ok)' : 'var(--bad)'}" stroke-width="3"/>`;
    o += txt(gateX, topY - 6, `链路门宽 ${v.gate} 字节`, 's', { a: gateX > W - 90 ? 'end' : 'middle', f: v.pass ? 'var(--ok)' : 'var(--bad)', w: 600 });

    // 内层 IP 包 + 50 字节头（按真实字节比例）
    const wIn = sx(v.inner) - x0;
    const wOh = sx(total) - sx(v.inner);
    const over = Math.max(0, total - v.gate);

    o += `<g data-wrap>`;
    // 50B 封装头在左侧，内层包在右侧，合起来看总宽是否撞门
    o += `<rect x="${x0}" y="${barY}" width="${wOh}" height="${barH}" fill="var(--route)" opacity="0.88"/>`;
    const inFitEnd = sx(Math.min(total, v.gate));
    o += `<rect x="${x0 + wOh}" y="${barY}" width="${Math.max(0, inFitEnd - (x0 + wOh))}" height="${barH}" fill="var(--sea)" stroke="${v.pass ? 'var(--ok)' : 'var(--bad)'}" stroke-width="1.6"/>`;
    if (over > 0) {
      // 超出门宽的那 50 字节涂红并画撞墙标记
      const overW = sx(total) - gateX;
      o += `<rect x="${gateX}" y="${barY}" width="${overW}" height="${barH}" fill="var(--bad)" opacity="0.85"/>`;
      o += txt(gateX - 6, barY - 10, `超出 ${over}B →`, 's', { a: 'end', f: 'var(--bad)', w: 600 });
    }
    o += `</g>`;

    // 包上简洁标注（按实测宽判断：小包 155B 框太窄，标注放到框右侧避免压边）
    if (wIn > 170) {
      o += txt(x0 + wOh + (inFitEnd - x0 - wOh) / 2, barY + barH / 2 + 5, `内层 IP ${v.inner} 字节`, 'm', { a: 'middle', w: 600, z: N ? 12 : 14 });
    } else {
      o += txt(x0 + wOh + wIn + 8, barY + barH / 2 + 5, `50 + ${v.inner} = ${total} 字节`, 'm', { f: 'var(--ok)', w: 600, z: N ? 12 : 13 });
    }

    // 结果指示箭头
    const resY = barY + barH + 22;
    if (v.pass) {
      o += txt(x0, resY, N ? `总长 ${total} 字节，不超过 ${v.gate}，顺利通过` : `总长 ${v.inner} + 50 = ${total} 字节，不超过 ${v.gate}，顺利通过`, 't', { f: 'var(--ok)', w: 600, z: N ? 12 : 13 });
    } else {
      o += txt(x0, resY, N ? `总长 ${total} 字节，超过 ${v.gate}，被静默丢弃` : `总长 ${v.inner} + 50 = ${total} 字节，超过 ${v.gate}，被交换机静默丢弃`, 't', { f: 'var(--bad)', w: 600, z: N ? 12 : 13 });
    }

    // 底部放大条：拆解左端那 50 字节的 4 段头比例（20 + 8 + 8 + 14）
    const zY = wallBot + 36;
    o += txt(x0, zY, '左端 50 字节头拆解（按比例放大）：', 's', { f: 'var(--ink-2)' });
    const zBarY = zY + 10, zH = 26, zW = N ? W - 12 : Math.min(460, W - 40);
    const parts = [
      [20, '外IP 20'],
      [8, 'UDP 8'],
      [8, 'VX 8'],
      [14, '内以太 14'],
    ];
    let cx = x0;
    parts.forEach(([b, lb], i) => {
      const pw = (zW * b) / 50;
      o += `<rect x="${cx}" y="${zBarY}" width="${pw}" height="${zH}" fill="${i === 0 ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="var(--route)" stroke-width="1.2"/>`;
      o += txt(cx + pw / 2, zBarY + 17, N && b === 8 ? `${b}` : lb, 's', { a: 'middle', f: 'var(--ink)' });
      cx += pw;
    });

    f.draw(o, zBarY + zH + 14);
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, v = view(s);
    if (v.mode === 'gate') drawGate(W, N, v);
    else drawWrap(W, N, v);

    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (hot) {
      const el = f.svg.querySelector('[data-wrap]');
      if (el) f.anim(el, [{ opacity: 0.25, transform: 'translateX(-12px)' }, { opacity: 1, transform: 'none' }], { duration: 420 });
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
