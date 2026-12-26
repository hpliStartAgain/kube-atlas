// network-policy：保留可点击的连通矩阵，并在旁边画出当前选中 Pod 连接 notes 要经过的两道门（发起方出口、接收方入口）与 DNS 路径，哪道门关着一眼可见。
import { frame, css, txt } from './_kit.js';

export const PODS = ['demo/client', 'demo/other', 'guest/client', 'guest/other'];

// 每个阶段定义：矩阵结果 + 每个发起方的三道门状态（egNotes 发起方去 notes 出口、inNotes 接收方 notes 入口、egDns 发起方去 DNS 出口）
export const STAGES = [
  {
    name: '0. 默认无策略：全部放行',
    plugin: 'Calico v3.31.7',
    defaultPick: 'demo/client',
    rows: {
      'demo/client': ['o', 'o', 'o'],
      'demo/other': ['o', 'o', 'o'],
      'guest/client': ['o', 'o', 'o'],
      'guest/other': ['o', 'o', 'o'],
    },
    doors: {
      'demo/client': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
      'demo/other': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
      'guest/client': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
      'guest/other': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
    },
    say: '默认没有任何策略时，发起方出口、notes 入口和 DNS 三道门全都敞开，跨命名空间的 guest 也能直接连 demo/notes。',
  },
  {
    name: '1. 加 deny-in：notes 入口门关上',
    plugin: 'Calico v3.31.7',
    defaultPick: 'demo/client',
    rows: {
      'demo/client': ['x', 'x', 'o'],
      'demo/other': ['x', 'x', 'o'],
      'guest/client': ['x', 'x', 'o'],
      'guest/other': ['x', 'x', 'o'],
    },
    doors: {
      'demo/client': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
      'demo/other': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
      'guest/client': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
      'guest/other': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
    },
    say: '提交 deny-in 后，demo 内所有 Pod 只要被选中且没有允许规则，入口门立刻关死。宿主机 node-2 访问本机 Pod 仍放行，出口也不受影响。',
  },
  {
    name: '2. 加 allow-client（8080）：只对 demo/client 开入口门',
    short: '2. allow-client：对 client 开入口',
    plugin: 'Calico v3.31.7',
    defaultPick: 'demo/client',
    rows: {
      'demo/client': ['o', 'o', 'o'],
      'demo/other': ['x', 'x', 'o'],
      'guest/client': ['x', 'x', 'o'],
      'guest/other': ['x', 'x', 'o'],
    },
    doors: {
      'demo/client': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
      'demo/other': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
      'guest/client': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
      'guest/other': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
    },
    say: '因为包到 notes 前已经过 DNAT，端口必须写 Pod 的 8080。demo/client 的入口门打开了；点矩阵里的 demo/other 可以看到它的入口门仍关着。',
  },
  {
    name: '3. 加 deny-out 与 client-out：忘了开 DNS 53 出口门',
    short: '3. 收紧出口：忘了开 DNS 53',
    plugin: 'Calico v3.31.7',
    defaultPick: 'demo/client',
    rows: {
      'demo/client': ['o', 'x', 'x'],
      'demo/other': ['x', 'x', 'x'],
      'guest/client': ['x', 'x', 'o'],
      'guest/other': ['x', 'x', 'o'],
    },
    doors: {
      'demo/client': { egNotes: 'open', inNotes: 'open', egDns: 'closed' },
      'demo/other': { egNotes: 'closed', inNotes: 'closed', egDns: 'closed' },
      'guest/client': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
      'guest/other': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
    },
    say: '收紧出口后，demo/client 去 notes:8080 的两道门都开着所以按地址能通，但去 kube-dns:53 的出口门关死了，按名字解析一直超时。',
  },
  {
    name: '4. 加 dns-out：打开去往 kube-dns 53 的出口门',
    short: '4. 加 dns-out：打开 DNS 出口',
    plugin: 'Calico v3.31.7',
    defaultPick: 'demo/client',
    rows: {
      'demo/client': ['o', 'o', 'x'],
      'demo/other': ['x', 'x', 'x'],
      'guest/client': ['x', 'x', 'o'],
      'guest/other': ['x', 'x', 'o'],
    },
    doors: {
      'demo/client': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
      'demo/other': { egNotes: 'closed', inNotes: 'closed', egDns: 'open' },
      'guest/client': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
      'guest/other': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
    },
    say: '给 demo 全部 Pod 放行去往 kube-system 中 kube-dns 的 53 端口（UDP 和 TCP）后，DNS 那条路重新打通，按名字访问恢复。',
  },
  {
    name: '5. 跨命名空间写成两横杠（OR）：把 guest/other 也放进了门',
    short: '5. 两横杠 OR：误放 guest/other',
    plugin: 'Calico v3.31.7',
    defaultPick: 'guest/other',
    rows: {
      'demo/client': ['o', 'o', 'x'],
      'demo/other': ['x', 'x', 'x'],
      'guest/client': ['o', 'o', 'o'],
      'guest/other': ['o', 'o', 'o'],
    },
    doors: {
      'demo/client': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
      'demo/other': { egNotes: 'closed', inNotes: 'closed', egDns: 'open' },
      'guest/client': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
      'guest/other': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
    },
    say: 'namespaceSelector 和 podSelector 写成两项是「或者」关系，只要在 guest 命名空间就放行，guest/other 的入口门被意外打开。',
  },
  {
    name: '6. 合并为一横杠（AND）：关住 guest/other，只放 guest/client',
    short: '6. 一横杠 AND：只放 guest/client',
    plugin: 'Calico v3.31.7',
    defaultPick: 'guest/other',
    rows: {
      'demo/client': ['o', 'o', 'x'],
      'demo/other': ['x', 'x', 'x'],
      'guest/client': ['o', 'o', 'o'],
      'guest/other': ['x', 'x', 'o'],
    },
    doors: {
      'demo/client': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
      'demo/other': { egNotes: 'closed', inNotes: 'closed', egDns: 'open' },
      'guest/client': { egNotes: 'open', inNotes: 'open', egDns: 'open' },
      'guest/other': { egNotes: 'open', inNotes: 'closed', egDns: 'open' },
    },
    say: '把两个选择器合并到同一个条目下才是「并且」。guest/other 的入口门立刻关上，点矩阵里的 guest/client 可以看到它的门仍开着。',
  },
  {
    name: '7. 对照：换 flannel 交 deny-in，门框画上了但没人执勤',
    short: '7. flannel 对照：门形同虚设',
    plugin: 'flannel（不执行策略）',
    defaultPick: 'demo/client',
    rows: {
      'demo/client': ['o', 'o', '-'],
      'demo/other': ['o', 'o', '-'],
      'guest/client': ['o', 'o', '-'],
      'guest/other': ['o', 'o', '-'],
    },
    doors: {
      'demo/client': { egNotes: 'open', inNotes: 'ghost', egDns: 'open' },
      'demo/other': { egNotes: 'open', inNotes: 'ghost', egDns: 'open' },
      'guest/client': { egNotes: 'open', inNotes: 'ghost', egDns: 'open' },
      'guest/other': { egNotes: 'open', inNotes: 'ghost', egDns: 'open' },
    },
    say: 'API Server 照单收下 deny-in 不会报错，但 flannel 没有策略执行组件，入口门形同虚设，所有请求直接穿门而过。',
  },
];

export const init = () => ({ step: 0, pick: 'demo/client' });
export function view(s) {
  const idx = Math.max(0, Math.min(s.step, STAGES.length - 1));
  const st = STAGES[idx];
  const pick = PODS.includes(s.pick) ? s.pick : st.defaultPick;
  return { step: idx, total: STAGES.length, done: idx === STAGES.length - 1, pick, door: st.doors[pick], ...st };
}

export default function mount(host, ctx = {}) {
  css('network-policy', '');
  let s = init();
  const f = frame(host, 'network-policy', {
    label: 'NetworkPolicy 连通矩阵与发起方出口、接收方入口及 DNS 门禁状态',
    render: draw,
    onSay: ctx.onSay,
    tap(pod) {
      if (!PODS.includes(pod)) return;
      s.pick = pod;
      const v = view(s);
      const d = v.door;
      const msg = d.inNotes === 'ghost'
        ? `当前查看 ${pod}：flannel 不执行策略，入口门不会拦包。`
        : `当前查看 ${pod}：去 notes 的出口${d.egNotes === 'open' ? '开' : '关'}、notes 入口${d.inNotes === 'open' ? '开' : '关'}、查 DNS 的出口${d.egDns === 'open' ? '开' : '关'}。`;
      f.say(msg);
      draw(true);
    },
  });

  const bNext = f.btn('下一步', () => {
    const v = view(s);
    if (!v.done) {
      s.step++;
      s.pick = STAGES[s.step].defaultPick;
      f.say(view(s).say);
      draw(true);
    }
  });
  const bPrev = f.btn('上一步', () => {
    if (s.step > 0) {
      s.step--;
      s.pick = STAGES[s.step].defaultPick;
      f.say(view(s).say);
      draw(true);
    }
  });
  const bReset = f.btn('重来', () => {
    s.step = 0;
    s.pick = STAGES[0].defaultPick;
    f.say(view(s).say);
    draw();
  });

  // 画一道门：open 绿色打开门扇 / closed 红色实杠挡路 / ghost 虚线空框未执勤
  function gate(x, y, state, label, N) {
    let o = '';
    if (state === 'closed') {
      o += `<line x1="${x}" y1="${y - 16}" x2="${x}" y2="${y + 16}" stroke="var(--bad)" stroke-width="4"/>`;
      o += txt(x, y - 22, label, 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 10 : 11 });
      o += txt(x, y + 29, '关', 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 10 : 11 });
    } else if (state === 'ghost') {
      o += `<rect x="${x - 6}" y="${y - 16}" width="12" height="32" fill="none" stroke="var(--bad)" stroke-width="1.4" stroke-dasharray="3 3"/>`;
      o += txt(x, y - 22, label, 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 10 : 11 });
      o += txt(x, y + 29, '未执行', 's', { a: 'middle', f: 'var(--bad)', z: N ? 10 : 11 });
    } else {
      // 门打开：上下门柱 + 斜向推开的门扇
      o += `<line x1="${x}" y1="${y - 17}" x2="${x}" y2="${y - 9}" stroke="var(--ok)" stroke-width="2.4"/>`;
      o += `<line x1="${x}" y1="${y + 9}" x2="${x}" y2="${y + 17}" stroke="var(--ok)" stroke-width="2.4"/>`;
      o += `<line x1="${x}" y1="${y - 9}" x2="${x + 11}" y2="${y - 15}" stroke="var(--ok)" stroke-width="2"/>`;
      o += txt(x, y - 22, label, 's', { a: 'middle', f: 'var(--ok)', w: 600, z: N ? 10 : 11 });
      o += txt(x, y + 29, '开', 's', { a: 'middle', f: 'var(--ok)', z: N ? 10 : 11 });
    }
    return o;
  }

  function drawDoors(x0, y0, w, v, N) {
    const d = v.door;
    const h = 196;
    let o = `<rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="3" fill="var(--sea)" stroke="var(--ink-3)" data-door/>`;
    o += txt(x0 + 12, y0 + 21, `路径门禁：${v.pick}`, 't', { f: 'var(--ink)', w: 600, z: N ? 12.5 : 13.5 });
    o += txt(x0 + w - 12, y0 + 21, v.plugin, 's', { a: 'end', f: v.step === 7 ? 'var(--bad)' : 'var(--ink-2)', z: N ? 10.5 : 11.5 });

    const pad = N ? 10 : 16;
    const srcW = N ? 84 : 108, dstW = N ? 84 : 108;
    const sx = x0 + pad, dx = x0 + w - pad - dstW;
    const yUp = y0 + 78, yDn = y0 + 150;
    const ySrc = (yUp + yDn) / 2 - 22;

    // 左侧：选中的发起方 Pod
    o += `<rect x="${sx}" y="${ySrc}" width="${srcW}" height="44" rx="3" fill="var(--route-wash)" stroke="var(--route)" stroke-width="1.6"/>`;
    o += txt(sx + srcW / 2, ySrc + 19, v.pick.split('/')[0] + '/', 's', { a: 'middle', f: 'var(--ink-2)', z: N ? 10 : 11 });
    o += txt(sx + srcW / 2, ySrc + 35, v.pick.split('/')[1], 'm', { a: 'middle', w: 600, z: N ? 11.5 : 12.5 });

    // 右上：notes :8080
    const notesOk = d.egNotes === 'open' && (d.inNotes === 'open' || d.inNotes === 'ghost');
    o += `<rect x="${dx}" y="${yUp - 22}" width="${dstW}" height="44" rx="3" fill="var(--sea)" stroke="var(--${notesOk ? 'ok' : 'bad'})" stroke-width="1.6"/>`;
    o += txt(dx + dstW / 2, yUp - 3, 'notes', 'm', { a: 'middle', w: 600, z: N ? 11.5 : 12.5 });
    o += txt(dx + dstW / 2, yUp + 13, '端口 8080', 's', { a: 'middle', f: 'var(--ink-2)', z: N ? 10 : 11 });

    // 右下：kube-dns :53
    const dnsOk = d.egDns === 'open';
    o += `<rect x="${dx}" y="${yDn - 22}" width="${dstW}" height="44" rx="3" fill="var(--sea)" stroke="var(--${dnsOk ? 'ok' : 'bad'})" stroke-width="1.6"/>`;
    o += txt(dx + dstW / 2, yDn - 3, 'kube-dns', 'm', { a: 'middle', w: 600, z: N ? 11.5 : 12.5 });
    o += txt(dx + dstW / 2, yDn + 13, '端口 53', 's', { a: 'middle', f: 'var(--ink-2)', z: N ? 10 : 11 });

    // 门的位置：发起方出口门在左 1/3，接收方入口门在右 2/3
    const spanStart = sx + srcW + 6, spanEnd = dx - 4;
    const gEgX = Math.round(spanStart + (spanEnd - spanStart) * 0.34);
    const gInX = Math.round(spanStart + (spanEnd - spanStart) * 0.72);

    // 上路：src → 出口门 → 入口门 → notes
    const xFork = sx + srcW;
    if (d.egNotes === 'closed') {
      o += `<path d="M${xFork} ${ySrc + 14}H${xFork + 8}V${yUp}H${gEgX - 6}" fill="none" stroke="var(--bad)" stroke-width="2.2" marker-end="${f.arrow('bad')}"/>`;
      o += `<line x1="${gEgX + 8}" y1="${yUp}" x2="${spanEnd}" y2="${yUp}" stroke="var(--rule)" stroke-dasharray="4 4"/>`;
    } else if (d.inNotes === 'closed') {
      o += `<path d="M${xFork} ${ySrc + 14}H${xFork + 8}V${yUp}H${gInX - 6}" fill="none" stroke="var(--bad)" stroke-width="2.2" marker-end="${f.arrow('bad')}"/>`;
      o += `<line x1="${gInX + 8}" y1="${yUp}" x2="${spanEnd}" y2="${yUp}" stroke="var(--rule)" stroke-dasharray="4 4"/>`;
    } else {
      o += `<path d="M${xFork} ${ySrc + 14}H${xFork + 8}V${yUp}H${spanEnd}" fill="none" stroke="var(--ok)" stroke-width="2.4" marker-end="${f.arrow('ok')}"/>`;
    }

    // 下路：src → DNS 出口门 → kube-dns
    if (d.egDns === 'closed') {
      o += `<path d="M${xFork} ${ySrc + 30}H${xFork + 8}V${yDn}H${gEgX - 6}" fill="none" stroke="var(--bad)" stroke-width="2.2" marker-end="${f.arrow('bad')}"/>`;
      o += `<line x1="${gEgX + 8}" y1="${yDn}" x2="${spanEnd}" y2="${yDn}" stroke="var(--rule)" stroke-dasharray="4 4"/>`;
    } else {
      o += `<path d="M${xFork} ${ySrc + 30}H${xFork + 8}V${yDn}H${spanEnd}" fill="none" stroke="var(--ok)" stroke-width="2.2" marker-end="${f.arrow('ok')}"/>`;
    }

    // 绘制三道门
    o += gate(gEgX, yUp, d.egNotes, '出口', N);
    o += gate(gInX, yUp, d.inNotes, '入口', N);
    o += gate(gEgX, yDn, d.egDns, 'DNS 出口', N);

    return { markup: o, height: h };
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, v = view(s);
    const isWarn = v.step === 3 || v.step === 5 || v.step === 7;
    let o = '';

    o += txt(0, 20, N && v.short ? v.short : v.name, 'h', { f: isWarn ? 'var(--bad)' : 'var(--route)', z: N ? 13 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const tY = 34;
    const matW = N ? W - 2 : Math.round(W * 0.45);
    const rowH = 40, headH = 36, matH = headH + rowH * 4;
    const cols = N
      ? [1, 108, 190, 272, matW + 1]
      : [1, 134, Math.round(134 + (matW - 134) / 3), Math.round(134 + (matW - 134) * 2 / 3), matW + 1];
    const headers = ['点一行查看', '按地址', '按名字', '集群外'];

    o += `<rect x="1" y="${tY}" width="${matW}" height="${matH}" rx="3" fill="var(--sea)" stroke="var(--ink-3)"/>`;
    o += `<rect x="1" y="${tY}" width="${matW}" height="${headH}" fill="var(--shoal)" stroke="var(--rule)"/>`;
    headers.forEach((h, i) => {
      const cx = i === 0 ? cols[0] + 10 : (cols[i] + cols[i + 1]) / 2;
      o += txt(cx, tY + 23, h, 's', { a: i === 0 ? 'start' : 'middle', f: i === 0 ? 'var(--ink-2)' : 'var(--ink)', w: 600, z: N ? 11 : 12 });
    });

    PODS.forEach((pod, ri) => {
      const ry = tY + headH + ri * rowH;
      const sel = v.pick === pod;
      let rowMarkup = `<rect class="fk-f" x="2" y="${ry + 1}" width="${matW - 2}" height="${rowH - 2}" fill="${sel ? 'var(--route-wash)' : 'transparent'}" stroke="${sel ? 'var(--route)' : 'none'}" stroke-width="1.5"/>`;
      if (ri > 0) rowMarkup += `<line x1="1" y1="${ry}" x2="${matW + 1}" y2="${ry}" stroke="var(--rule)"/>`;
      rowMarkup += txt(10, ry + 25, pod, 's', { f: sel ? 'var(--route)' : 'var(--ink)', w: 600, z: N ? 11 : 12 });
      const vals = v.rows[pod];
      for (let ci = 0; ci < 3; ci++) {
        const val = vals[ci];
        const cx = (cols[ci + 1] + cols[ci + 2]) / 2;
        const col = val === 'o' ? 'var(--ok)' : (val === 'x' ? 'var(--bad)' : 'var(--ink-3)');
        const lab = val === 'o' ? 'o 通' : (val === 'x' ? 'x 拦' : '未测');
        rowMarkup += txt(cx, ry + 25, lab, 's', { a: 'middle', f: col, w: 600, z: N ? 11 : 12 });
      }
      o += f.hit(pod, `查看 ${pod} 的入口和出口门禁`, rowMarkup, sel);
    });

    // 右侧（或窄屏下方）：两道门 + DNS 小图
    const dX = N ? 1 : matW + 18;
    const dY = N ? tY + matH + 14 : tY;
    const dW = N ? W - 2 : W - dX - 1;
    const doorRes = drawDoors(dX, dY, dW, v, N);
    o += doorRes.markup;

    const endY = Math.max(tY + matH, dY + doorRes.height) + 10;
    f.draw(o, endY);

    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bPrev.set({ disabled: v.step === 0 });
    bReset.set({ disabled: v.step === 0 });
    if (hot) {
      const el = f.svg.querySelector('[data-door]');
      if (el) f.anim(el, [{ opacity: 0.45 }, { opacity: 1 }], { duration: 320 });
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
