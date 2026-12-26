// cni-routing：保留 h1/h2/r/h3 拓扑，去掉底部大文字框，让包直接沿线移动；BGP 场景用虚线画路由消息、实线画数据包，看得出数据不经过反射器。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  direct: {
    label: '同二层直连',
    steps: [
      {
        name: 'h1 查路由：下一跳直接写 h2 的节点 IP',
        pos: 'h1', pkt: '.2 → .66 不加头', tone: 'route',
        say: 'h1 与 h2 接在同一台交换机下。h1 路由表写着 198.51.100.64/26 via 192.0.2.12，不需要隧道网卡。',
      },
      {
        name: '包经交换机直奔 h2，1500 字节原样通过',
        pos: 'h1-h2', pkt: '.2 → .66 · 1500B', tone: 'ok',
        say: '以太网头里的目的 MAC 是 h2，交换机照着转发。Pod 的 1500 字节 IP 包原样过线，没有封装开销。',
      },
      {
        name: '直达 h2 的 pod-2，不经过路由器 r',
        pos: 'h2', pkt: '到达 .66（TTL 62）', tone: 'ok',
        say: '包送到 h2 后直接交给 pod-2，TTL 为 62，路由器 r 没有参与这次转发。',
      },
    ],
  },
  router: {
    label: '隔路由器受阻',
    steps: [
      {
        name: '想把下一跳直接写成 h3，内核不收',
        pos: 'h1-bad', pkt: 'via .213 拒收', tone: 'bad',
        say: 'h3 在路由器另一侧的网段里，不是二层直连邻居，内核报错 invalid gateway，这条路由加不上去。',
      },
      {
        name: '改把下一跳写成路由器 r，包送到 r',
        pos: 'h1-r', pkt: '.2 → .130', tone: 'route',
        say: '把下一跳改成同网段的路由器 r（192.0.2.1），路由加得上，包也顺利发到了 r。',
      },
      {
        name: '路由器 r 不认识 Pod 网段，包停在 r 被丢弃',
        pos: 'r-drop', pkt: '无路由，丢弃', tone: 'bad',
        say: '路由器 r 只认识 192.0.2.x 两段节点网段，不认识 198.51.100.128/26，包在 r 处丢弃，h3 收不到。',
      },
    ],
  },
  rr: {
    label: 'BGP 反射器',
    steps: [
      {
        name: '虚线：r 当反射器，把 h2 和 h3 的路由转告给 h1',
        short: '虚线：r 把路由转告给 h1',
        pos: 'rr-ctrl', pkt: '', tone: 'route',
        say: '同一 AS 默认不转告内部邻居的路由。把 r 设为路由反射器后，BGP 路由消息经 r 传给 h1，h1 学到去 h2 走 .12、去 h3 走 .1。',
      },
      {
        name: '实线：h1 发往 h2 的数据包直走交换机，不经过 r',
        short: '实线：h1→h2 直走交换机，不经 r',
        pos: 'rr-h2', pkt: '.2 → .66 (TTL 62)', tone: 'ok',
        say: 'h1 路由表里去 .64/26 的下一跳仍是 192.0.2.12。虚线路由消息经过了 r，实线数据包却直奔 h2，不绕行反射器。',
      },
      {
        name: '实线：h1 发往 h3 的数据包经物理网关 r 送达',
        short: '实线：h1→h3 经网关 r 送达',
        pos: 'rr-h3', pkt: '.2 → .130 (TTL 61)', tone: 'ok',
        say: '去另一侧子网 h3 的数据包经过 r 转发到达 h3，TTL 为 61。因为 r 本身同时也是两段网络之间的物理路由器。',
      },
    ],
  },
  ipip: {
    label: 'IPIP 兜底',
    steps: [
      {
        name: '在 h1 的 tunl0 出口套上 20 字节外层节点 IP 头',
        short: 'h1 套上 20 字节外层 IP 头',
        pos: 'ipip-h1', pkt: '外IP(.11→.213) + 内IP', tone: 'route',
        say: '物理路由器管不了时，Calico 可退回 IPIP：在 84 字节原包外套 20 字节节点 IP 头变成 104 字节，MTU 降到 1480。',
      },
      {
        name: '路由器 r 只看外层节点 IP，照常转发过门',
        pos: 'ipip-r', pkt: '外 .11→.213 · 104B', tone: 'route',
        say: '包到达路由器 r 时，r 只需要认识外层的 192.0.2.213，不需要学任何 Pod 网段，直接把包转给右侧子网。',
      },
      {
        name: '到达 h3 后拆掉外层 20 字节头，交回原 Pod 包',
        short: '到 h3 拆掉外层头交回 Pod 包',
        pos: 'ipip-h3', pkt: '拆封 → .130 (MTU 1480)', tone: 'ok',
        say: '包抵达 h3 后由内核拆掉外层 IP 头，把里面的原始 Pod 包交给目标容器。开销比 VXLAN 少 30 字节。',
      },
    ],
  },
};

export const init = () => ({ mode: 'direct', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'direct';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('cni-routing', '.fig-cni-routing.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-cni-routing.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-cni-routing.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'cni-routing', { label: '直接路由、隔路由器、BGP 反射器与 IPIP 的线上传输路径', render: draw, onSay: ctx.onSay });

  f.seg('场景', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'direct', (m) => {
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

  function nodeBox(x, y, w, h, title, sub, tone = 'idle', dashed = false) {
    const stroke = tone === 'bad' ? 'var(--bad)' : tone === 'ok' ? 'var(--ok)' : tone === 'route' ? 'var(--route)' : 'var(--ink-3)';
    const fill = tone === 'route' ? 'var(--route-wash)' : 'var(--sea)';
    let o = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="${tone === 'idle' ? 1.1 : 1.8}"${dashed ? ' stroke-dasharray="5 4"' : ''}/>`;
    o += txt(x + w / 2, y + 21, title, 'm', { a: 'middle', f: tone === 'bad' ? 'var(--bad)' : 'var(--ink)', w: 600, z: 12.5 });
    o += txt(x + w / 2, y + 40, sub, 's', { a: 'middle', f: 'var(--ink-2)', z: 11 });
    return o;
  }

  function pktBadge(cx, cy, label, tone, ipipWrap = false, N = false) {
    if (!label) return '';
    const w = Math.min(N ? 196 : 210, Math.max(96, label.length * (N ? 7.4 : 7.8) + 18));
    const h = ipipWrap ? 30 : 24;
    const x = Math.max(2, cx - w / 2), y = cy - h / 2;
    const col = tone === 'bad' ? 'var(--bad)' : tone === 'ok' ? 'var(--ok)' : 'var(--route)';
    const fill = tone === 'bad' ? 'var(--shoal)' : tone === 'ok' ? 'var(--sea)' : 'var(--route-wash)';
    let o = `<g data-pkt><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="var(--sea)"/>`;
    if (ipipWrap) {
      o += `<rect x="${x - 4}" y="${y - 3}" width="${w + 8}" height="${h + 6}" rx="6" fill="var(--shoal-2)" stroke="var(--route)" stroke-width="1.4" stroke-dasharray="4 2"/>`;
    }
    o += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${fill}" stroke="${col}" stroke-width="1.6"/>`;
    o += txt(x + w / 2, y + h / 2 + 4, label, 's', { a: 'middle', f: col, w: 600, z: N ? 10.5 : 11.5 });
    o += `</g>`;
    return o;
  }

  function moveIn() {
    const el = f.svg.querySelector('[data-pkt]');
    if (el) f.anim(el, [{ opacity: 0.25, transform: 'translateX(-10px)' }, { opacity: 1, transform: 'none' }], { duration: 380 });
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    let o = '';
    o += txt(0, 20, N && v.short ? v.short : v.name, 'h', { f: v.tone === 'bad' ? 'var(--bad)' : 'var(--route)', z: N ? 13 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // 图例：仅 1 行，区分实线数据包与虚线 BGP 路由消息
    const legY = 38;
    o += `<line x1="2" y1="${legY}" x2="26" y2="${legY}" stroke="var(--ok)" stroke-width="2.4" marker-end="${f.arrow('ok')}"/>`;
    o += txt(32, legY + 4, '实线：数据包', 's', { f: 'var(--ink-2)' });
    o += `<line x1="${N ? 132 : 152}" y1="${legY}" x2="${N ? 156 : 176}" y2="${legY}" stroke="var(--route)" stroke-width="1.8" stroke-dasharray="5 3" marker-end="${f.arrow('route')}"/>`;
    o += txt(N ? 162 : 182, legY + 4, '虚线：BGP 路由消息', 's', { f: 'var(--ink-2)' });

    const isRR = v.mode === 'rr';
    const isIpip = v.mode === 'ipip';

    if (N) {
      // 窄屏：上排 h1、h2 并列，中间交换机条 sw，中下路由器 r，底部 h3
      const bw = Math.floor((W - 22) / 2), bh = 52;
      const x1 = 2, x2 = W - bw - 2, yTop = 58;
      const ySw = yTop + bh + 30, swH = 22;
      const yR = ySw + swH + 40, rW = W - 60, rX = 30, rH = 50;
      const y3 = yR + rH + 44, h3W = W - 60, h3X = 30, h3H = 50;

      const c1 = x1 + bw / 2, c2 = x2 + bw / 2, cM = W / 2;

      // 物理连线底座
      o += `<line x1="${c1}" y1="${yTop + bh}" x2="${c1}" y2="${ySw}" stroke="var(--ink-3)" stroke-width="1.2"/>`;
      o += `<line x1="${c2}" y1="${yTop + bh}" x2="${c2}" y2="${ySw}" stroke="var(--ink-3)" stroke-width="1.2"/>`;
      o += `<line x1="${cM}" y1="${ySw + swH}" x2="${cM}" y2="${yR}" stroke="var(--ink-3)" stroke-width="1.2"/>`;
      o += `<line x1="${cM}" y1="${yR + rH}" x2="${cM}" y2="${y3}" stroke="var(--ink-3)" stroke-width="1.2"/>`;

      // BGP 虚线（路由消息：h2/h3 经 r 反射给 h1）
      if (isRR) {
        o += `<path d="M${x2 + bw - 8} ${yTop + bh}V${yR + 12}H${rX + rW + 2}" fill="none" stroke="var(--route)" stroke-width="1.7" stroke-dasharray="5 3" marker-end="${f.arrow('route')}"/>`;
        o += `<path d="M${rX - 2} ${yR + 12}H${x1 + 8}V${yTop + bh + 3}" fill="none" stroke="var(--route)" stroke-width="1.7" stroke-dasharray="5 3" marker-end="${f.arrow('route')}"/>`;
        o += `<path d="M${h3X + h3W - 16} ${y3}V${yR + rH + 3}" fill="none" stroke="var(--route)" stroke-width="1.7" stroke-dasharray="5 3" marker-end="${f.arrow('route')}"/>`;
      }

      // 数据包实线（按当前模式和步骤高亮）
      if (v.pos === 'h1-h2' || v.pos === 'h2' || v.pos === 'rr-h2') {
        o += `<path d="M${c1 + 6} ${yTop + bh}V${ySw + swH / 2}H${c2 - 6}V${yTop + bh + 4}" fill="none" stroke="var(--ok)" stroke-width="2.6" marker-end="${f.arrow('ok')}"/>`;
      } else if (v.pos === 'h1-r' || v.pos === 'r-drop') {
        o += `<path d="M${c1 + 6} ${yTop + bh}V${ySw + swH / 2}H${cM}V${yR - 4}" fill="none" stroke="var(--${v.pos === 'r-drop' ? 'bad' : 'route'})" stroke-width="2.4" marker-end="${f.arrow(v.pos === 'r-drop' ? 'bad' : 'route')}"/>`;
      } else if (v.pos === 'rr-h3' || v.pos === 'ipip-r' || v.pos === 'ipip-h3') {
        const col = isIpip && v.pos !== 'ipip-h3' ? 'route' : 'ok';
        o += `<path d="M${c1 + 6} ${yTop + bh}V${ySw + swH / 2}H${cM}V${yR - 3}" fill="none" stroke="var(--${col})" stroke-width="2.4" marker-end="${f.arrow(col)}"/>`;
        o += `<line x1="${cM}" y1="${yR + rH}" x2="${cM}" y2="${y3 - 4}" stroke="var(--${col})" stroke-width="2.4" marker-end="${f.arrow(col)}"/>`;
      }

      // 节点盒子
      o += nodeBox(x1, yTop, bw, bh, 'h1 (.2.11)', 'Pod .0/26', v.pos === 'h1-bad' ? 'bad' : 'route');
      o += nodeBox(x2, yTop, bw, bh, 'h2 (.2.12)', 'Pod .64/26', (v.pos === 'h2' || v.pos === 'rr-h2') ? 'ok' : 'idle');
      o += `<rect x="${x1 + 20}" y="${ySw}" width="${W - 40}" height="${swH}" rx="2" fill="var(--land)" stroke="var(--ink-2)"/>`
        + txt(cM, ySw + 15, '交换机 sw（同二层）', 's', { a: 'middle', f: 'var(--ink)' });
      o += nodeBox(rX, yR, rW, rH, isRR ? '路由器 r（BGP 反射器）' : '路由器 r (.1 / .129)', isRR ? '只转告路由，不经 h1→h2 数据' : (isIpip ? '只看外层 192.0.2.x' : '默认不认识 Pod 网段'), v.pos === 'r-drop' ? 'bad' : (isRR ? 'route' : 'idle'), v.pos === 'r-drop');
      o += nodeBox(h3X, y3, h3W, h3H, 'h3 (192.0.2.213)', 'Pod 198.51.100.128/26', (v.pos === 'rr-h3' || v.pos === 'ipip-h3') ? 'ok' : (v.mode === 'router' ? 'bad' : 'idle'), v.mode === 'router');

      // 移动的包气泡
      const posMap = {
        h1: [c1, yTop + bh + 15],
        'h1-h2': [cM, yTop + bh + 15],
        h2: [c2, yTop + bh + 15],
        'h1-bad': [c1 + 30, yTop + bh + 15],
        'h1-r': [cM, ySw + swH + 20],
        'r-drop': [cM, yR - 14],
        'rr-h2': [cM, yTop + bh + 15],
        'rr-h3': [cM, yR + rH + 22],
        'ipip-h1': [c1 + 36, yTop + bh + 15],
        'ipip-r': [cM, ySw + swH + 20],
        'ipip-h3': [cM, yR + rH + 22],
      };
      if (posMap[v.pos]) {
        const [px, py] = posMap[v.pos];
        o += pktBadge(px, py, v.pkt, v.tone, isIpip && v.pos !== 'ipip-h3', true);
      }

      f.draw(o, y3 + h3H + 14);
      if (hot) moveIn();
      return;
    }

    // 宽屏：左侧 h1、h2 并排接在竖向交换机 sw 上，中间路由器 r，右侧 h3
    const y1 = 84, bw = 186, bh = 56, y2 = y1 + bh + 86;
    const xL = 2, xSw = xL + bw + 44, swW = 34;
    const xR = Math.round(W * 0.50), rW = 198;
    const x3 = W - bw - 2;
    const yMid = Math.round((y1 + y2 + bh) / 2) - 28;

    const swMid = xSw + swW / 2;
    const h1Y = y1 + bh / 2, h2Y = y2 + bh / 2, rY = yMid + bh / 2;

    // 物理底座连线
    o += `<line x1="${xL + bw}" y1="${h1Y}" x2="${xSw}" y2="${h1Y}" stroke="var(--ink-3)" stroke-width="1.3"/>`;
    o += `<line x1="${xL + bw}" y1="${h2Y}" x2="${xSw}" y2="${h2Y}" stroke="var(--ink-3)" stroke-width="1.3"/>`;
    o += `<line x1="${xSw + swW}" y1="${rY}" x2="${xR}" y2="${rY}" stroke="var(--ink-3)" stroke-width="1.3"/>`;
    o += `<line x1="${xR + rW}" y1="${rY}" x2="${x3}" y2="${rY}" stroke="var(--ink-3)" stroke-width="1.3"/>`;

    // BGP 虚线（控制面路由消息：顶部弧线 h2/h3 → r → h1）
    if (isRR) {
      const yCtrlTop = y1 - 14, yCtrlBot = y2 + bh + 22;
      // h2 经下方虚线发给 r
      o += `<path d="M${xL + bw / 2} ${y2 + bh + 2}V${yCtrlBot}H${xR + rW / 2}V${yMid + bh + 4}" fill="none" stroke="var(--route)" stroke-width="1.8" stroke-dasharray="6 4" marker-end="${f.arrow('route')}"/>`;
      // h3 经下方虚线发给 r
      o += `<path d="M${x3 + bw / 2} ${yMid + bh + 2}V${yCtrlBot}H${xR + rW / 2 + 16}V${yMid + bh + 4}" fill="none" stroke="var(--route)" stroke-width="1.8" stroke-dasharray="6 4" marker-end="${f.arrow('route')}"/>`;
      // r 反射给 h1（上方虚线）
      o += `<path d="M${xR + rW / 2} ${yMid - 2}V${yCtrlTop}H${xL + bw / 2}V${y1 - 4}" fill="none" stroke="var(--route)" stroke-width="2" stroke-dasharray="6 4" marker-end="${f.arrow('route')}"/>`;
      o += txt((xL + bw / 2 + xR + rW / 2) / 2, yCtrlTop - 6, 'BGP 反射：.64/26 via .12 · .128/26 via .1', 's', { a: 'middle', f: 'var(--route)', w: 600 });
    }

    // 数据面实线（按步骤点亮）
    if (v.pos === 'h1-h2' || v.pos === 'h2' || v.pos === 'rr-h2') {
      o += `<path d="M${xL + bw} ${h1Y}H${swMid}V${h2Y}H${xL + bw + 4}" fill="none" stroke="var(--ok)" stroke-width="2.8" marker-end="${f.arrow('ok')}"/>`;
    } else if (v.pos === 'h1-r' || v.pos === 'r-drop') {
      const col = v.pos === 'r-drop' ? 'bad' : 'route';
      o += `<path d="M${xL + bw} ${h1Y}H${swMid}V${rY}H${xR - 4}" fill="none" stroke="var(--${col})" stroke-width="2.6" marker-end="${f.arrow(col)}"/>`;
    } else if (v.pos === 'rr-h3' || v.pos === 'ipip-r' || v.pos === 'ipip-h3') {
      const col = isIpip && v.pos !== 'ipip-h3' ? 'route' : 'ok';
      o += `<path d="M${xL + bw} ${h1Y}H${swMid}V${rY}H${xR - 4}" fill="none" stroke="var(--${col})" stroke-width="2.6" marker-end="${f.arrow(col)}"/>`;
      o += `<line x1="${xR + rW}" y1="${rY}" x2="${x3 - 4}" y2="${rY}" stroke="var(--${col})" stroke-width="2.6" marker-end="${f.arrow(col)}"/>`;
    }

    // 交换机 sw 竖条
    o += `<rect x="${xSw}" y="${y1}" width="${swW}" height="${y2 + bh - y1}" rx="3" fill="var(--land)" stroke="var(--ink-2)" stroke-width="1.3"/>`;
    o += txt(swMid, rY - 4, 'sw', 'm', { a: 'middle', w: 600, z: 12 });
    o += txt(swMid, rY + 14, '二层', 's', { a: 'middle', z: 10.5 });

    // 四个节点盒子
    o += nodeBox(xL, y1, bw, bh, 'h1 (192.0.2.11)', 'Pod 198.51.100.0/26', v.pos === 'h1-bad' ? 'bad' : 'route');
    o += nodeBox(xL, y2, bw, bh, 'h2 (192.0.2.12)', 'Pod 198.51.100.64/26', (v.pos === 'h2' || v.pos === 'rr-h2') ? 'ok' : 'idle');
    o += nodeBox(xR, yMid, rW, bh, isRR ? '路由器 r（BGP 反射器）' : '路由器 r (.1 / .129)', isRR ? '转告路由，不经 h1→h2 数据' : (isIpip ? '只看外层 192.0.2.x' : '默认不认识 Pod 网段'), v.pos === 'r-drop' ? 'bad' : (isRR ? 'route' : 'idle'), v.pos === 'r-drop');
    o += nodeBox(x3, yMid, bw, bh, 'h3 (192.0.2.213)', 'Pod 198.51.100.128/26', (v.pos === 'rr-h3' || v.pos === 'ipip-h3') ? 'ok' : (v.mode === 'router' ? 'bad' : 'idle'), v.mode === 'router');

    // 线上移动的包气泡
    const posMap = {
      h1: [xL + bw / 2, y1 + bh + 24],
      'h1-h2': [xL + bw / 2, y1 + bh + 43],
      h2: [xL + bw / 2, y2 - 22],
      'h1-bad': [xL + bw / 2, y1 + bh + 24],
      'h1-r': [(xSw + swW + xR) / 2, rY - 22],
      'r-drop': [xR + rW / 2, yMid - 22],
      'rr-h2': [xL + bw / 2, y1 + bh + 43],
      'rr-h3': [(xR + rW + x3) / 2, yMid - 20],
      'ipip-h1': [xL + bw / 2 + 20, y1 + bh + 26],
      'ipip-r': [(xSw + swW + xR) / 2, rY - 26],
      'ipip-h3': [(xR + rW + x3) / 2, yMid - 20],
    };
    if (posMap[v.pos]) {
      const [px, py] = posMap[v.pos];
      o += pktBadge(px, py, v.pkt, v.tone, isIpip && v.pos !== 'ipip-h3', false);
    }

    const endH = isRR ? y2 + bh + 38 : y2 + bh + 18;
    f.draw(o, endH);

    if (hot) moveIn();
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
