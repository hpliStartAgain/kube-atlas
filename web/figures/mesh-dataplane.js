// mesh-dataplane：Istio 注入前后的同一次 web -> notes 请求路径（三段连接与加密段），以及自动领证与过半静默轮换六步。
// 读数取自 content/course/mesh-dataplane.md（Istio 集群实测段，不混入手工网络空间读数）。
import { frame, css, txt } from './_kit.js';

export const PATH_STEPS = [
  {
    mesh: false,
    hop: 0,
    say: '未注入网格：web 应用发往 Service notes，节点规则直接转给 notes Pod，整条网线明文传输「buy milk」。',
  },
  {
    mesh: true,
    hop: 1,
    say: '接入 Istio 第 1 段（明文，web Pod 内）：web 照常连 notes:80，Pod 内 iptables 把 TCP 拐到本机 15001，web 侧 Envoy 接住。',
  },
  {
    mesh: true,
    hop: 2,
    say: '接入 Istio 第 2 段（mTLS 密文，过网线）：web 侧代理直接挑中 notes Pod 地址，亮出 sa/web 证书加密发出，网线抓包 milk 为 0。',
  },
  {
    mesh: true,
    hop: 3,
    say: '接入 Istio 第 3 段（明文，notes Pod 内）：入站规则拐到 15006，notes 侧代理验完身份并解密，再以 127.0.0.6 交给本机 8080。',
  },
];

export const CERT_STEPS = [
  {
    at: 0,
    serial: '尚未领证',
    say: '1. kubelet 启动 Pod 时把受众为 istio-ca 的投影令牌 istio-token 挂进容器，证明「我是 demo/web」。',
  },
  {
    at: 1,
    serial: '生成私钥中',
    say: '2. 同容器里的 pilot-agent 在内存生成私钥和签名申请 CSR，私钥永远不出 Pod，也不写进 Secret。',
  },
  {
    at: 2,
    serial: '向 15012 申请',
    say: '3. pilot-agent 带着令牌和 CSR 连到 istiod:15012 请求签发工作负载证书。',
  },
  {
    at: 3,
    serial: '0a8c…d5a4',
    say: '4. istiod 验完令牌，签回带 spiffe://cluster.local/ns/demo/sa/web 的证书（实测耗时约 137 ms）。',
  },
  {
    at: 4,
    serial: '0a8c…d5a4',
    say: '5. Envoy 通过本地 Unix socket（SDS）从 pilot-agent 拿到证书，立刻可用于 mTLS 握手。',
  },
  {
    at: 5,
    serial: '77fd…2831',
    say: '6. 有效期过半（60 秒证约 30 秒时）自动重走 2-5 步换上新证，期间请求一直 200，容器重启 0 次。',
  },
];

export const init = () => ({ mode: 'path', step: 0 });
export function view(s) {
  const mode = s.mode === 'cert' ? 'cert' : 'path';
  const list = mode === 'path' ? PATH_STEPS : CERT_STEPS;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode, step: idx, total: list.length, done: idx === list.length - 1, item: list[idx] };
}

export default function mount(host, ctx = {}) {
  css('mesh-dataplane', '');
  let s = init();
  const f = frame(host, 'mesh-dataplane', {
    label: 'Istio 数据面三段连接与工作负载证书自动轮换',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('场景', [['path', '三段连接'], ['cert', '领证与轮换']], 'path', (v) => {
    s = { mode: v, step: 0 };
    f.say(view(s).item.say);
    draw(true);
  });
  const bNext = f.btn('下一步', () => {
    const v = view(s);
    if (!v.done) {
      s.step++;
      f.say(view(s).item.say);
      draw(true);
    }
  });
  const bReset = f.btn('重来', () => {
    s.step = 0;
    f.say(view(s).item.say);
    draw(false);
  });

  function drawPath(hot, v) {
    const W = f.W;
    const wide = W >= 760;
    const st = v.item;
    const col = !st.mesh ? 'var(--warn)' : st.hop === 2 ? 'var(--ok)' : 'var(--route)';
    const head = !st.mesh ? '未注入：直连明文' : `已注入：第 ${st.hop} 段${st.hop === 2 ? '（mTLS 加密）' : '（Pod 内明文）'}`;
    let o = txt(2, 20, head, 'h', { f: col, z: W < 500 ? 13.5 : 16 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    let bot = 0;
    if (wide) {
      const yPod = 40, hPod = 174, gap = Math.round(W * 0.14);
      const pw = Math.floor((W - 8 - gap) / 2);
      const xL = 4, xR = xL + pw + gap;

      // 两个 Pod 外框
      o += `<rect x="${xL}" y="${yPod}" width="${pw}" height="${hPod}" rx="5" fill="var(--sea)" stroke="var(--ink-2)"/>`;
      o += txt(xL + 12, yPod + 20, 'web Pod (node-2)', 'm', { w: 600, z: 12.5 });
      o += `<rect x="${xR}" y="${yPod}" width="${pw}" height="${hPod}" rx="5" fill="var(--sea)" stroke="var(--ink-2)"/>`;
      o += txt(xR + 12, yPod + 20, 'notes Pod (node-3)', 'm', { w: 600, z: 12.5 });

      const iw = Math.floor((pw - 36) / 2), ih = 58, yBox = yPod + 62;
      const wApp = xL + 12, wPrx = xL + pw - 12 - iw;
      const nPrx = xR + 12, nApp = xR + pw - 12 - iw;

      // 容器框
      o += `<rect x="${wApp}" y="${yBox}" width="${iw}" height="${ih}" rx="4" fill="var(--shoal)" stroke="var(--ink-2)"/>`;
      o += txt(wApp + iw / 2, yBox + 25, 'web 应用', 't', { a: 'middle', f: 'var(--ink)', w: 600, z: 13 });
      o += txt(wApp + iw / 2, yBox + 45, 'curl notes:80', 's', { a: 'middle', z: 11 });

      o += `<rect x="${nApp}" y="${yBox}" width="${iw}" height="${ih}" rx="4" fill="var(--shoal)" stroke="var(--ink-2)"/>`;
      o += txt(nApp + iw / 2, yBox + 25, 'notes 应用', 't', { a: 'middle', f: 'var(--ink)', w: 600, z: 13 });
      o += txt(nApp + iw / 2, yBox + 45, '监听 :8080', 's', { a: 'middle', z: 11 });

      if (st.mesh) {
        o += `<rect x="${wPrx}" y="${yBox}" width="${iw}" height="${ih}" rx="4" fill="${st.hop === 1 || st.hop === 2 ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${st.hop >= 1 ? 'var(--route)' : 'var(--rule)'}" stroke-width="1.5"/>`;
        o += txt(wPrx + iw / 2, yBox + 25, 'Envoy :15001', 'm', { a: 'middle', f: 'var(--ink)', w: 600, z: 12 });
        o += txt(wPrx + iw / 2, yBox + 45, 'UID 1337 放行', 's', { a: 'middle', z: 10.5 });

        o += `<rect x="${nPrx}" y="${yBox}" width="${iw}" height="${ih}" rx="4" fill="${st.hop === 2 || st.hop === 3 ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${st.hop >= 2 ? 'var(--ok)' : 'var(--rule)'}" stroke-width="1.5"/>`;
        o += txt(nPrx + iw / 2, yBox + 25, 'Envoy :15006', 'm', { a: 'middle', f: 'var(--ink)', w: 600, z: 12 });
        o += txt(nPrx + iw / 2, yBox + 45, '验 sa/web', 's', { a: 'middle', z: 10.5 });

        // 三段箭头
        const cy = yBox + ih / 2;
        o += `<line x1="${wApp + iw}" y1="${cy}" x2="${wPrx - 2}" y2="${cy}" stroke="${st.hop >= 1 ? 'var(--route)' : 'var(--rule)'}" stroke-width="${st.hop === 1 ? 2.4 : 1.4}" marker-end="${f.arrow(st.hop >= 1 ? 'route' : 'ink-3')}"/>`;
        o += `<line x1="${wPrx + iw}" y1="${cy}" x2="${nPrx - 2}" y2="${cy}" stroke="${st.hop >= 2 ? 'var(--ok)' : 'var(--rule)'}" stroke-width="${st.hop === 2 ? 2.8 : 1.4}" marker-end="${f.arrow(st.hop >= 2 ? 'ok' : 'ink-3')}"/>`;
        o += `<line x1="${nPrx + iw}" y1="${cy}" x2="${nApp - 2}" y2="${cy}" stroke="${st.hop >= 3 ? 'var(--route)' : 'var(--rule)'}" stroke-width="${st.hop === 3 ? 2.4 : 1.4}" marker-end="${f.arrow(st.hop >= 3 ? 'route' : 'ink-3')}"/>`;

        // 底部每段标注
        o += txt(xL + pw / 2, yPod + 148, 'iptables OUTPUT -> 15001（明文）', 's', { a: 'middle', f: st.hop === 1 ? 'var(--route)' : 'var(--ink-2)', z: 11.5 });
        o += txt(xL + pw + gap / 2, yPod + 148, '网线：mTLS 密文', 's', { a: 'middle', f: st.hop === 2 ? 'var(--ok)' : 'var(--ink-2)', w: st.hop === 2 ? 600 : 400, z: 11.5 });
        o += txt(xR + pw / 2, yPod + 148, '127.0.0.6 -> :8080（明文）', 's', { a: 'middle', f: st.hop === 3 ? 'var(--route)' : 'var(--ink-2)', z: 11.5 });

        // 移动数据包
        const pxMap = {
          1: (wApp + iw + wPrx) / 2,
          2: xL + pw + gap / 2,
          3: (nPrx + iw + nApp) / 2,
        };
        const pcx = pxMap[st.hop];
        const pktW = 86;
        o += `<g data-pkt>`;
        o += `<rect x="${pcx - pktW / 2}" y="${yBox - 30}" width="${pktW}" height="22" rx="11" fill="${st.hop === 2 ? 'var(--ok)' : 'var(--route)'}"/>`;
        o += txt(pcx, yBox - 15, st.hop === 2 ? '密文 TLS' : '明文 HTTP', 's', { a: 'middle', f: 'var(--sea)', w: 600, z: 11 });
        o += `</g>`;
      } else {
        const cy = yBox + ih / 2;
        o += `<line x1="${wApp + iw}" y1="${cy}" x2="${nApp - 2}" y2="${cy}" stroke="var(--warn)" stroke-width="2.4" stroke-dasharray="6 4" marker-end="${f.arrow('route')}"/>`;
        o += txt(W / 2, yPod + 148, '网线明文：GET / · buy milk 可直接抓包看到', 's', { a: 'middle', f: 'var(--warn)', w: 600, z: 12 });
        const pcx = W / 2, pktW = 104;
        o += `<g data-pkt>`;
        o += `<rect x="${pcx - pktW / 2}" y="${yBox - 30}" width="${pktW}" height="22" rx="11" fill="var(--warn)"/>`;
        o += txt(pcx, yBox - 15, '明文 buy milk', 's', { a: 'middle', f: 'var(--sea)', w: 600, z: 11 });
        o += `</g>`;
      }
      bot = yPod + hPod + 14;
    } else {
      // 窄屏/中屏：竖向两行 Pod（上 web Pod，中间网线，下 notes Pod）
      const xP = 4, pw = W - 8, hPod = 86;
      const yTop = 38, yWire = yTop + hPod + 32, yBot = yWire + 30;
      o += `<rect x="${xP}" y="${yTop}" width="${pw}" height="${hPod}" rx="5" fill="var(--sea)" stroke="var(--ink-2)"/>`;
      o += txt(xP + 10, yTop + 18, 'web Pod (node-2)', 's', { f: 'var(--ink)', w: 600, z: 11.5 });
      o += `<rect x="${xP}" y="${yBot}" width="${pw}" height="${hPod}" rx="5" fill="var(--sea)" stroke="var(--ink-2)"/>`;
      o += txt(xP + 10, yBot + 18, 'notes Pod (node-3)', 's', { f: 'var(--ink)', w: 600, z: 11.5 });

      const bw = Math.floor((pw - 36) / 2), bh = 46;
      const x1 = xP + 10, x2 = xP + pw - 10 - bw;

      o += `<rect x="${x1}" y="${yTop + 28}" width="${bw}" height="${bh}" rx="4" fill="var(--shoal)" stroke="var(--ink-2)"/>`;
      o += txt(x1 + bw / 2, yTop + 55, 'web 应用', 's', { a: 'middle', f: 'var(--ink)', w: 600, z: 11.5 });

      o += `<rect x="${x2}" y="${yBot + 28}" width="${bw}" height="${bh}" rx="4" fill="var(--shoal)" stroke="var(--ink-2)"/>`;
      o += txt(x2 + bw / 2, yBot + 55, 'notes :8080', 's', { a: 'middle', f: 'var(--ink)', w: 600, z: 11.5 });

      if (st.mesh) {
        o += `<rect x="${x2}" y="${yTop + 28}" width="${bw}" height="${bh}" rx="4" fill="${st.hop === 1 || st.hop === 2 ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="var(--route)" stroke-width="1.4"/>`;
        o += txt(x2 + bw / 2, yTop + 55, 'Envoy :15001', 's', { a: 'middle', f: 'var(--ink)', w: 600, z: 11 });

        o += `<rect x="${x1}" y="${yBot + 28}" width="${bw}" height="${bh}" rx="4" fill="${st.hop === 2 || st.hop === 3 ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="var(--ok)" stroke-width="1.4"/>`;
        o += txt(x1 + bw / 2, yBot + 55, 'Envoy :15006', 's', { a: 'middle', f: 'var(--ink)', w: 600, z: 11 });

        // 三段连线
        o += `<line x1="${x1 + bw}" y1="${yTop + 51}" x2="${x2 - 2}" y2="${yTop + 51}" stroke="${st.hop >= 1 ? 'var(--route)' : 'var(--rule)'}" stroke-width="${st.hop === 1 ? 2.2 : 1.3}" marker-end="${f.arrow('route')}"/>`;
        o += `<path d="M${x2 + bw / 2} ${yTop + hPod} V${yWire - 4} H${x1 + bw / 2} V${yBot}" fill="none" stroke="${st.hop >= 2 ? 'var(--ok)' : 'var(--rule)'}" stroke-width="${st.hop === 2 ? 2.4 : 1.3}"/>`;
        o += `<line x1="${x1 + bw}" y1="${yBot + 51}" x2="${x2 - 2}" y2="${yBot + 51}" stroke="${st.hop >= 3 ? 'var(--route)' : 'var(--rule)'}" stroke-width="${st.hop === 3 ? 2.2 : 1.3}" marker-end="${f.arrow('route')}"/>`;

        const pillText = st.hop === 1 ? '第 1 段：Pod 内明文' : st.hop === 2 ? '第 2 段：网线 mTLS 密文' : '第 3 段：Pod 内明文';
        const pillCol = st.hop === 2 ? 'var(--ok)' : 'var(--route)';
        o += `<g data-pkt>`;
        o += `<rect x="${W / 2 - 86}" y="${yWire - 15}" width="172" height="24" rx="12" fill="${pillCol}"/>`;
        o += txt(W / 2, yWire + 1, pillText, 's', { a: 'middle', f: 'var(--sea)', w: 600, z: 11 });
        o += `</g>`;
      } else {
        o += `<path d="M${x1 + bw / 2} ${yTop + hPod} V${yWire - 4} H${x2 + bw / 2} V${yBot}" fill="none" stroke="var(--warn)" stroke-width="2" stroke-dasharray="5 3"/>`;
        o += `<g data-pkt>`;
        o += `<rect x="${W / 2 - 86}" y="${yWire - 15}" width="172" height="24" rx="12" fill="var(--warn)"/>`;
        o += txt(W / 2, yWire + 1, '网线明文：buy milk', 's', { a: 'middle', f: 'var(--sea)', w: 600, z: 11 });
        o += `</g>`;
      }
      bot = yBot + hPod + 14;
    }

    f.draw(o, bot);
    if (hot) {
      const el = f.svg.querySelector('[data-pkt]');
      if (el) f.anim(el, [{ opacity: 0.25, transform: 'translateX(-16px)' }, { opacity: 1, transform: 'none' }], { duration: 420 });
    }
  }

  function drawCert(hot, v) {
    const W = f.W;
    const st = v.item;
    const single = W >= 780;
    const col = st.at >= 4 ? 'var(--ok)' : 'var(--route)';
    let o = txt(2, 20, `自动领证与轮换 · 当前序列号：${st.serial}`, 'h', { f: col, z: W < 500 ? 13 : 15.5 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // pilot-agent 居中：左边是 kubelet 与 Envoy，右边是 istiod；四条线就是四次交接
    const gap = single ? 104 : 26, bw = Math.floor((W - 8 - gap * 2) / 3), bh = 58, y1 = 42, y2 = 124;
    const x1 = 4, x2 = x1 + bw + gap, x3 = x2 + bw + gap, c1 = y1 + bh / 2, c2 = y2 + bh / 2;
    const bot = y2 + bh + 60, all = st.at === 5;
    const box = (x, y, h, t, sub, on) => `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="4" fill="${on ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${on ? col : 'var(--ink-3)'}" stroke-width="${on ? 1.8 : 1.1}"/>`
      + txt(x + bw / 2, y + h / 2 - 5, t, 'm', { a: 'middle', f: 'var(--ink)', w: 600, z: W < 500 ? 11 : 13 })
      + txt(x + bw / 2, y + h / 2 + 15, sub, 's', { a: 'middle', f: 'var(--ink-2)', z: W < 500 ? 10 : 11.5 });
    o += box(x1, y1, bh, 'kubelet', '挂 istio-token', st.at === 0) + box(x1, y2, bh, 'Envoy 代理', '经 SDS 取证', st.at >= 4)
      + box(x2, y1, y2 + bh - y1, 'pilot-agent', '内存里生私钥', st.at === 1 || st.at >= 3) + box(x3, y1, y2 + bh - y1, 'istiod', ':15012 签发', st.at === 2 || st.at === 3);
    // [起点, 终点, 高度, 名字, 第几步走这条线]
    const edges = [[x1 + bw, x2, c1, '令牌', 0], [x2 + bw, x3, c1, '令牌 + CSR', 2], [x3, x2 + bw, c2, '证书', 3], [x2, x1 + bw, c2, '证书', 4]];
        edges.forEach(([from, to, y, name, at]) => {
      const on = st.at === at || (all && at > 0), dir = to > from ? 1 : -1;
      o += `<line x1="${from}" y1="${y}" x2="${to - dir * 2}" y2="${y}" stroke="${on ? col : st.at > at ? 'var(--route)' : 'var(--rule)'}" stroke-width="${on ? 2 : 1.4}" marker-end="${f.arrow('route')}"/>`;
      if (single) o += txt((from + to) / 2, y - 10, name, 's', { a: 'middle', f: st.at >= at ? 'var(--ink)' : 'var(--ink-3)', z: 11.5 });
      if (on) { o += `<circle data-hop="${from - to}" cx="${to - dir * 8}" cy="${y}" r="4.5" fill="${col}"/>`; }
    });

    // 底部凭证状态卡（随步骤更新内容与滑入）
    const cy = bot - 48;
    o += `<g data-cert>`;
    o += `<rect x="4" y="${cy}" width="${W - 8}" height="38" rx="4" fill="var(--shoal)" stroke="${col}" stroke-width="1.4"/>`;
    const leftTxt = st.at === 5 ? '过半轮换：0a8c -> 77fd -> bd82' : st.at >= 3 ? 'spiffe://.../ns/demo/sa/web' : '私钥仅留内存，不落盘 Secret';
    const rightTxt = st.at === 5 ? '重启 0 次 · 200' : st.at >= 4 ? 'SDS 生效' : `第 ${st.at + 1} 步`;
    o += txt(14, cy + 24, leftTxt, 's', { f: 'var(--ink)', w: 600, z: W < 500 ? 10.5 : 12 });
    o += txt(W - 14, cy + 24, rightTxt, 's', { a: 'end', f: col, w: 600, z: W < 500 ? 10.5 : 12 });
    o += `</g>`;

    f.draw(o, bot);
    if (hot) {
      const el = f.svg.querySelector('[data-cert]');
      if (el) f.anim(el, [{ opacity: 0.35, transform: 'translateX(-12px)' }, { opacity: 1, transform: 'none' }], { duration: 360 });
      f.svg.querySelectorAll('[data-hop]').forEach((c) => f.anim(c, [{ transform: `translateX(${c.dataset.hop}px)` }, { transform: 'none' }], { duration: 620 }));
    }
  }

  function draw(hot) {
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (v.mode === 'path') drawPath(hot, v);
    else drawCert(hot, v);
  }

  draw(false);
  f.say(view(s).item.say);
  return { update() {}, destroy: () => f.destroy() };
}
