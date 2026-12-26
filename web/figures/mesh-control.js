// mesh-control：一条 90/10 与切换规则经 100ms 防抖推送到代理的最终一致过程、1 -> 3 -> 12 重试放大，以及坏 Pod 异常点驱逐。
// 读数与时刻取自 content/course/mesh-control.md。
import { frame, css, txt } from './_kit.js';

export const PUSH_STEPS = [
  {
    at: 0,
    t: '+0 ms',
    w1: 'v1 (100%)',
    w2: 'v1 (100%)',
    say: '0 ms：执行 kubectl patch 把流量全切向 v2，API Server 收下对象。此时 web 和 web2 仍按旧规则走 v1。',
  },
  {
    at: 1,
    t: '+100 ms',
    w1: 'v1 (100%)',
    w2: 'v1 (100%)',
    say: '+100 ms：istiod 收到 watch 变化后先防抖等满 100 ms，确认没有连续修改，开始算新配置并逐个推送 RDS。',
  },
  {
    at: 2,
    t: '+121 ms',
    w1: 'v2 (100%)',
    w2: 'v1 (100%)',
    say: '+121 ms：web 先收到推送并切到 v2；同一时刻 web2 还没收到，仍在走 v1（两者相差数毫秒）。',
  },
  {
    at: 3,
    t: '+129 ms',
    w1: 'v2 (100%)',
    w2: 'v2 (100%)',
    say: '+129 ms：web2 也切到 v2，两边对齐。若 web2 的 pilot-agent 被冻住，它会一直停在上一步的 v1。',
  },
];

export const RETRY_STEPS = [
  {
    stage: 0,
    say: '用户只点了一次按钮，发出 1 个 POST 请求给永远返回 500 的 bad。点「下一步」看多层重试怎样相乘。',
  },
  {
    stage: 1,
    say: '客户端 curl 配了 --retry 2：首次失败后再重试 2 次，1 次点击变成 3 轮请求送进代理。',
  },
  {
    stage: 2,
    say: 'web 侧 Envoy 配了 attempts: 3（1 次加 3 次重试 = 4）：3 轮各乘以 4，bad 瞬间挨了 12 次 POST！',
  },
];

export const EJECT_STEPS = [
  {
    stage: 0,
    t: '23:55:06',
    say: '23:55:06：mix 背后一好（good）一坏（bad），此时两个都在 web 代理的可用名单里。',
  },
  {
    stage: 1,
    t: '23:55:08',
    say: '23:55:08：bad 连续吐出 3 次 500，触发 outlierDetection，被 web 代理请出可用名单（约 11 秒），请求全走 good 得 200。',
  },
  {
    stage: 2,
    t: '23:55:19',
    say: '23:55:19：约 11 秒后放回试探，bad 再次连吐 500，于是第二次被请出去约 22 秒；Kubernetes EndpointSlice 里它仍是 Ready。',
  },
];

export const init = () => ({ mode: 'push', step: 0 });
export function view(s) {
  const mode = s.mode === 'retry' || s.mode === 'eject' ? s.mode : 'push';
  const list = mode === 'push' ? PUSH_STEPS : mode === 'retry' ? RETRY_STEPS : EJECT_STEPS;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode, step: idx, total: list.length, done: idx === list.length - 1, item: list[idx] };
}

export default function mount(host, ctx = {}) {
  css('mesh-control', '.fig-mesh-control.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-mesh-control.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-mesh-control.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'mesh-control', {
    label: 'Istio 规则推送最终一致、重试 1 变 12 放大与异常点驱逐',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('场景', [['push', '规则推送'], ['retry', '1 变 12 放大'], ['eject', '坏实例驱逐']], 'push', (v) => {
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

  function drawPush(hot, v) {
    const W = f.W;
    const wide = W >= 740;
    const st = v.item;
    const col = st.at === 3 ? 'var(--ok)' : st.at === 2 ? 'var(--warn)' : 'var(--route)';
    let o = txt(2, 20, `xDS 推送时刻：${st.t}`, 'h', { f: col, z: W < 500 ? 14 : 16 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    let bot = 0;
    if (wide) {
      const bw = Math.floor((W - 8 - 80) / 3), bh = 62;
      const xA = 4, xI = xA + bw + 40, xP = xI + bw + 40;
      const yMid = 84, y1 = 44, y2 = 128;

      // API Server
      o += `<rect x="${xA}" y="${yMid}" width="${bw}" height="${bh}" rx="4" fill="${st.at === 0 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${st.at >= 0 ? 'var(--route)' : 'var(--rule)'}" stroke-width="1.4"/>`;
      o += txt(xA + bw / 2, yMid + 26, 'API Server', 'm', { a: 'middle', w: 600, z: 13 });
      o += txt(xA + bw / 2, yMid + 46, '收下 VirtualService', 's', { a: 'middle', z: 11.5 });

      // istiod
      o += `<rect x="${xI}" y="${yMid}" width="${bw}" height="${bh}" rx="4" fill="${st.at === 1 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${st.at >= 1 ? 'var(--route)' : 'var(--rule)'}" stroke-width="1.5"/>`;
      o += txt(xI + bw / 2, yMid + 26, 'istiod 控制面', 'm', { a: 'middle', w: 600, z: 13 });
      o += txt(xI + bw / 2, yMid + 46, st.at >= 1 ? '防抖 100 ms 后推送' : 'watch 等待变化', 's', { a: 'middle', f: st.at === 1 ? 'var(--route)' : 'var(--ink-2)', z: 11.5 });

      // web & web2
      const c1 = st.at >= 2 ? 'var(--ok)' : 'var(--ink-3)';
      const c2 = st.at >= 3 ? 'var(--ok)' : st.at === 2 ? 'var(--warn)' : 'var(--ink-3)';
      o += `<rect x="${xP}" y="${y1}" width="${bw}" height="${bh}" rx="4" fill="${st.at >= 2 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${c1}" stroke-width="1.5"/>`;
      o += txt(xP + bw / 2, y1 + 26, 'web 代理 (node-2)', 'm', { a: 'middle', w: 600, z: 12.5 });
      o += txt(xP + bw / 2, y1 + 47, `当前路由：${st.w1}`, 's', { a: 'middle', f: c1, w: 600, z: 11.5 });

      o += `<rect x="${xP}" y="${y2}" width="${bw}" height="${bh}" rx="4" fill="${st.at >= 3 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${c2}" stroke-width="1.5"/>`;
      o += txt(xP + bw / 2, y2 + 26, 'web2 代理 (node-3)', 'm', { a: 'middle', w: 600, z: 12.5 });
      o += txt(xP + bw / 2, y2 + 47, `当前路由：${st.w2}`, 's', { a: 'middle', f: c2, w: 600, z: 11.5 });

      // 连线
      o += `<line x1="${xA + bw}" y1="${yMid + bh / 2}" x2="${xI - 2}" y2="${yMid + bh / 2}" stroke="${st.at >= 1 ? 'var(--route)' : 'var(--rule)'}" stroke-width="1.8" marker-end="${f.arrow('route')}"/>`;
      o += `<line x1="${xI + bw}" y1="${yMid + 20}" x2="${xP - 2}" y2="${y1 + bh / 2}" stroke="${st.at >= 2 ? 'var(--ok)' : 'var(--rule)'}" stroke-width="${st.at >= 2 ? 2 : 1.3}" marker-end="${f.arrow(st.at >= 2 ? 'ok' : 'ink-3')}"/>`;
      o += `<line x1="${xI + bw}" y1="${yMid + 42}" x2="${xP - 2}" y2="${y2 + bh / 2}" stroke="${st.at >= 3 ? 'var(--ok)' : 'var(--rule)'}" stroke-width="${st.at >= 3 ? 2 : 1.3}" stroke-dasharray="${st.at === 2 ? '4 3' : ''}" marker-end="${f.arrow(st.at >= 3 ? 'ok' : 'ink-3')}"/>`;

      // 飞行中的 RDS 小点
      const dotPos = [
        [xA + bw / 2, yMid - 12],
        [xI + bw / 2, yMid - 12],
        [xP - 18, y1 + bh / 2 - 12],
        [xP - 18, y2 + bh / 2 + 12],
      ][st.at];
      o += `<circle data-dot cx="${dotPos[0]}" cy="${dotPos[1]}" r="6" fill="${col}"/>`;
      bot = y2 + bh + 18;
    } else {
      // 窄/中屏：三行竖排
      const yA = 36, yI = 104, yP = 176, bh = 50;
      o += `<rect x="4" y="${yA}" width="${W - 8}" height="${bh}" rx="4" fill="${st.at === 0 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="var(--route)"/>`;
      o += txt(16, yA + 22, 'API Server', 'm', { w: 600, z: 12.5 }) + txt(W - 16, yA + 22, '收下规则 (+0 ms)', 's', { a: 'end', z: 11 });
      o += txt(16, yA + 40, 'VirtualService: v2=100%', 's', { f: 'var(--ink-2)', z: 11 });

      o += `<rect x="4" y="${yI}" width="${W - 8}" height="${bh}" rx="4" fill="${st.at === 1 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${st.at >= 1 ? 'var(--route)' : 'var(--rule)'}"/>`;
      o += txt(16, yI + 22, 'istiod 控制面', 'm', { w: 600, z: 12.5 }) + txt(W - 16, yI + 22, st.at >= 1 ? '防抖 +100 ms 推送' : '等待 watch', 's', { a: 'end', f: st.at >= 1 ? 'var(--route)' : 'var(--ink-2)', z: 11 });
      o += txt(16, yI + 40, '逐个下发 RDS 路由表', 's', { f: 'var(--ink-2)', z: 11 });

      const gap = 10, pw = Math.floor((W - 8 - gap) / 2);
      const c1 = st.at >= 2 ? 'var(--ok)' : 'var(--ink-3)';
      const c2 = st.at >= 3 ? 'var(--ok)' : st.at === 2 ? 'var(--warn)' : 'var(--ink-3)';
      o += `<rect x="4" y="${yP}" width="${pw}" height="62" rx="4" fill="${st.at >= 2 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${c1}" stroke-width="1.5"/>`;
      o += txt(4 + pw / 2, yP + 24, 'web 代理', 'm', { a: 'middle', w: 600, z: 12 });
      o += txt(4 + pw / 2, yP + 46, st.w1, 's', { a: 'middle', f: c1, w: 600, z: 11.5 });

      const x2 = 4 + pw + gap;
      o += `<rect x="${x2}" y="${yP}" width="${pw}" height="62" rx="4" fill="${st.at >= 3 ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${c2}" stroke-width="1.5"/>`;
      o += txt(x2 + pw / 2, yP + 24, 'web2 代理', 'm', { a: 'middle', w: 600, z: 12 });
      o += txt(x2 + pw / 2, yP + 46, st.w2, 's', { a: 'middle', f: c2, w: 600, z: 11.5 });

      o += `<line x1="${W / 2}" y1="${yA + bh}" x2="${W / 2}" y2="${yI - 2}" stroke="${st.at >= 1 ? 'var(--route)' : 'var(--rule)'}" stroke-width="1.6" marker-end="${f.arrow('route')}"/>`;
      o += `<line x1="${4 + pw / 2}" y1="${yI + bh}" x2="${4 + pw / 2}" y2="${yP - 2}" stroke="${st.at >= 2 ? 'var(--ok)' : 'var(--rule)'}" stroke-width="1.6" marker-end="${f.arrow(st.at >= 2 ? 'ok' : 'ink-3')}"/>`;
      o += `<line x1="${x2 + pw / 2}" y1="${yI + bh}" x2="${x2 + pw / 2}" y2="${yP - 2}" stroke="${st.at >= 3 ? 'var(--ok)' : 'var(--rule)'}" stroke-width="1.6" stroke-dasharray="${st.at === 2 ? '4 3' : ''}" marker-end="${f.arrow(st.at >= 3 ? 'ok' : 'ink-3')}"/>`;

      o += `<circle data-dot cx="${st.at === 2 ? 4 + pw / 2 : st.at === 3 ? x2 + pw / 2 : W / 2}" cy="${st.at === 0 ? yA + bh : st.at === 1 ? yI + bh : yP - 10}" r="5.5" fill="${col}"/>`;
      bot = yP + 74;
    }

    f.draw(o, bot);
    if (hot) {
      const el = f.svg.querySelector('[data-dot]');
      if (el) f.anim(el, [{ opacity: 0.2, transform: wide ? 'translateX(-24px)' : 'translateY(-16px)' }, { opacity: 1, transform: 'none' }], { duration: 420 });
    }
  }

  function drawRetry(hot, v) {
    const W = f.W;
    const st = v.item.stage;
    const col = st === 2 ? 'var(--bad)' : st === 1 ? 'var(--warn)' : 'var(--route)';
    let o = txt(2, 20, `重试放大：1 -> 3 -> 12`, 'h', { f: col, z: W < 500 ? 14 : 16 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const rows = [
      { label: '用户点击', n: 1, show: true, col: 'var(--route)', note: '1 次' },
      { label: 'curl (--retry 2)', n: 3, show: st >= 1, col: 'var(--warn)', note: 'x 3 = 3 次' },
      { label: 'Envoy (attempts: 3)', n: 12, show: st >= 2, col: 'var(--bad)', note: 'x 4 = 12 次到 bad' },
    ];

    const y0 = 42, rowH = 56, padX = 12;
    rows.forEach((r, idx) => {
      const y = y0 + idx * rowH;
      o += txt(4, y + 14, r.label, 't', { f: r.show ? 'var(--ink)' : 'var(--ink-3)', w: 600, z: W < 500 ? 11.5 : 13 });
      o += txt(W - 4, y + 14, r.show ? r.note : '待触发', 's', { a: 'end', f: r.show ? r.col : 'var(--ink-3)', w: 600, z: W < 500 ? 11 : 12 });
      o += `<rect x="4" y="${y + 22}" width="${W - 8}" height="24" rx="3" fill="var(--sea)" stroke="var(--rule)"/>`;
      if (r.show) {
        const innerW = W - 20;
        const unit = (innerW - 11 * 4) / 12;
        o += `<g data-bars="${idx}">`;
        for (let k = 0; k < r.n; k++) {
          const bx = 10 + k * (unit + 4);
          o += `<rect x="${bx}" y="${y + 26}" width="${Math.max(4, unit)}" height="16" rx="2" fill="${r.col}"/>`;
        }
        o += `</g>`;
      }
    });

    const bot = y0 + rows.length * rowH + 10;
    f.draw(o, bot);
    if (hot) {
      const el = f.svg.querySelector(`[data-bars="${st}"]`);
      if (el) f.anim(el, [{ opacity: 0.2, transform: 'translateX(-14px)' }, { opacity: 1, transform: 'none' }], { duration: 400 });
    }
  }

  function drawEject(hot, v) {
    const W = f.W;
    const st = v.item.stage;
    const col = st === 0 ? 'var(--warn)' : 'var(--ok)';
    let o = txt(2, 20, `UTC ${v.item.t} · mix 异常点驱逐`, 'h', { f: col, z: W < 500 ? 13.5 : 16 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // 上半：可用池（good 一直在，bad 在第 2/3 步移入「已请出区」）
    const gap = 14, lw = Math.floor((W - 8 - gap) * 0.56), rw = W - 8 - gap - lw;
    const xL = 4, xR = xL + lw + gap, yBox = 38, hBox = 112;

    o += `<rect x="${xL}" y="${yBox}" width="${lw}" height="${hBox}" rx="4" fill="var(--sea)" stroke="var(--ok)" stroke-width="1.3"/>`;
    o += txt(xL + 10, yBox + 20, 'web 代理可用名单', 's', { f: 'var(--ok)', w: 600, z: W < 500 ? 11 : 12 });

    o += `<rect x="${xR}" y="${yBox}" width="${rw}" height="${hBox}" rx="4" fill="var(--sea)" stroke="${st >= 1 ? 'var(--bad)' : 'var(--rule)'}" stroke-width="1.3" stroke-dasharray="4 3"/>`;
    o += txt(xR + 10, yBox + 20, '已请出 (FAILED)', 's', { f: st >= 1 ? 'var(--bad)' : 'var(--ink-3)', w: 600, z: W < 500 ? 11 : 12 });

    // good 卡片
    o += `<rect x="${xL + 10}" y="${yBox + 30}" width="${lw - 20}" height="30" rx="3" fill="var(--shoal)" stroke="var(--ok)"/>`;
    o += txt(xL + lw / 2, yBox + 49, 'good (200 OK)', 's', { a: 'middle', f: 'var(--ok)', w: 600, z: W < 500 ? 10.5 : 12 });

    // bad 卡片：stage 0 在左侧，stage 1/2 滑入右侧请出区
    const badInRight = st >= 1;
    const bx = badInRight ? xR + 10 : xL + 10;
    const bw = badInRight ? rw - 20 : lw - 20;
    const by = badInRight ? yBox + 46 : yBox + 68;
    const badText = st === 0 ? 'bad (一半 500)' : st === 1 ? 'bad 请出 ~11s' : 'bad 请出 ~22s';
    o += `<g data-bad>`;
    o += `<rect x="${bx}" y="${by}" width="${bw}" height="32" rx="3" fill="var(--shoal)" stroke="var(--bad)" stroke-width="1.6"/>`;
    o += txt(bx + bw / 2, by + 20, badText, 's', { a: 'middle', f: 'var(--bad)', w: 600, z: W < 500 ? 10.5 : 11.5 });
    o += `</g>`;

    // 下半：两张表对照（K8s EndpointSlice vs web 代理）
    const yCmp = yBox + hBox + 14;
    o += `<rect x="4" y="${yCmp}" width="${W - 8}" height="42" rx="4" fill="var(--shoal)" stroke="var(--rule)"/>`;
    o += txt(14, yCmp + 26, 'K8s EndpointSlice：good=Ready, bad=Ready', 's', { f: 'var(--ink-2)', z: W < 500 ? 10.5 : 12 });
    if (W >= 600) {
      o += txt(W - 14, yCmp + 26, st >= 1 ? '仅 web 代理本地标记 bad=FAILED' : '尚未驱逐', 's', { a: 'end', f: st >= 1 ? 'var(--warn)' : 'var(--ink-3)', w: 600, z: 11.5 });
    }

    const bot = yCmp + 54;
    f.draw(o, bot);
    if (hot && st >= 1) {
      const el = f.svg.querySelector('[data-bad]');
      if (el) {
        const dx = st === 1 ? -(xR - xL) : -10;
        f.anim(el, [{ opacity: 0.3, transform: `translateX(${dx}px)` }, { opacity: 1, transform: 'none' }], { duration: 460 });
      }
    }
  }

  function draw(hot) {
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (v.mode === 'push') drawPush(hot, v);
    else if (v.mode === 'retry') drawRetry(hot, v);
    else drawEject(hot, v);
  }

  draw(false);
  f.say(view(s).item.say);
  return { update() {}, destroy: () => f.destroy() };
}
