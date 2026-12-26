// dns-path：画外部域名查询按 search 列表逐轮发问（每轮 A 和 AAAA 两个包）、加末尾点省掉三轮，以及丢一个包干等 5 秒的实测比例时间轴。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  search: {
    label: '外部域名（8 个包）',
    steps: [
      {
        name: '第 1 轮：点数少于 5，先补 demo.svc.cluster.local',
        short: '第 1 轮：补 demo.svc.cluster.local',
        round: 1,
        say: 'www.example.com 只有 2 个点，少于 ndots:5。glibc 先补上第一段后缀，同端口紧挨着发出 A 和 AAAA 两个问题，CoreDNS 直接回 NXDomain。',
      },
      {
        name: '第 2 轮：再补 svc.cluster.local，又是 NXDomain',
        short: '第 2 轮：补 svc.cluster.local',
        round: 2,
        say: '第一轮没找到，接着试第二段后缀 svc.cluster.local，又是 A 和 AAAA 两个包，CoreDNS 再次回复不存在。累计已发出 4 个问题。',
      },
      {
        name: '第 3 轮：再补 cluster.local，白跑第三轮',
        short: '第 3 轮：补 cluster.local',
        round: 3,
        say: '继续试完第三段后缀 cluster.local，依然是 NXDomain。前三轮 6 个问题全在集群内由 CoreDNS 回答，没有发往外网。',
      },
      {
        name: '第 4 轮：终于按原名问上游，共 8 个问题（4 毫秒）',
        short: '第 4 轮：按原名命中（共 8 包）',
        round: 4,
        say: '三段后缀全部失败后，第 4 轮才查真正的 www.example.com.，CoreDNS 问上游拿到 192.0.2.80。一次访问发出 8 个问题。',
      },
    ],
  },
  dot: {
    label: '加末尾点（2 个包）',
    steps: [
      {
        name: '写 www.example.com. 或改 ndots:1：跳过三段后缀',
        short: '加末尾点：跳过三段后缀',
        round: 1,
        say: '域名末尾加一个点表示这已是完整名字（或 Pod 设 ndots:1），解析库不再尝试三段 search 后缀，直接发 1 对 A 和 AAAA。',
      },
      {
        name: 'CoreDNS 直接问上游，共 2 个问题（2 毫秒）',
        short: '直接命中上游（共 2 包）',
        round: 2,
        say: 'CoreDNS 转发给上游拿到 192.0.2.80，总共只发 2 个问题、用时 2 毫秒，把查询量压回四分之一。',
      },
    ],
  },
  drop5s: {
    label: '丢 1 包等 5 秒',
    steps: [
      {
        name: '01:57:07.198 同端口发 A 和 AAAA，AAAA 被丢',
        short: '07.198 发两包，AAAA 丢失',
        cut: 0.4,
        say: '01:57:07.198 同端口紧挨着发出 A 和 AAAA。A 的回答 1 毫秒内到达（203.0.113.178），但 AAAA 包离开网卡后被丢弃，app 自己不知道。',
      },
      {
        name: 'UDP 没有确认机制，glibc 干等 5 秒超时',
        short: 'UDP 无确认，干等 5 秒',
        cut: 3.0,
        say: '程序同时要 IPv4 和 IPv6 答案，A 到了却迟迟等不来 AAAA。UDP 不会主动重传，glibc 只能一直等到 5 秒默认超时。',
      },
      {
        name: '01:57:12.201 超时重问，5005 毫秒才返回',
        short: '12.201 重问，共 5005 毫秒',
        cut: 5.2,
        say: '满 5 秒后在 12.201 把 A 和 AAAA 重新问了一遍，随后收齐回答，总用时 5005 毫秒。装 NodeLocal DNSCache 用 NOTRACK 和 TCP 可避开老内核的并发丢包。',
      },
    ],
  },
};

export const init = () => ({ mode: 'search', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'search';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('dns-path', '.fig-dns-path.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-dns-path.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-dns-path.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'dns-path', { label: 'DNS 按 search 列表逐轮发问与丢包等 5 秒时间轴', render: draw, onSay: ctx.onSay });

  f.seg('场景', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'search', (m) => {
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

  function animHot() {
    const el = f.svg.querySelector('[data-hot]');
    if (el) f.anim(el, [{ opacity: 0.25 }, { opacity: 1 }], { duration: 360 });
  }

  function drawSearch(W, N, v, skipMode) {
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: skipMode || v.round === 4 ? 'var(--ok)' : 'var(--route)', z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // 图例 + 计数器
    const qCount = skipMode ? 2 : v.round * 2;
    o += `<line x1="2" y1="38" x2="24" y2="38" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;
    o += txt(30, 42, 'A (IPv4)', 's', { f: 'var(--ink-2)', z: N ? 10.5 : 11.5 });
    o += `<line x1="${N ? 96 : 108}" y1="38" x2="${N ? 118 : 130}" y2="38" stroke="var(--route)" stroke-width="1.6" stroke-dasharray="4 3" marker-end="${f.arrow('route')}"/>`;
    o += txt(N ? 124 : 136, 42, 'AAAA (IPv6)', 's', { f: 'var(--ink-2)', z: N ? 10.5 : 11.5 });
    o += txt(W, 42, `已发 ${qCount} 个问题`, 's', { a: 'end', f: qCount > 2 ? 'var(--bad)' : 'var(--ok)', w: 600 });

    // 三条生命线：app (.51) | CoreDNS (.113.10:53) | 上游 DNS (lab)
    const xA = N ? 28 : 88;
    const xC = N ? Math.round(W * 0.64) : Math.round(W * 0.60);
    const xU = W - (N ? 36 : 92);
    const yHead = 54, hHead = 36;
    const bwA = N ? 54 : 148, bwC = N ? 88 : 164, bwU = N ? 70 : 156;

    const headBox = (cx, bw, t1, t2) =>
      `<rect x="${cx - bw / 2}" y="${yHead}" width="${bw}" height="${hHead}" rx="3" fill="var(--sea)" stroke="var(--ink-2)"/>`
      + txt(cx, yHead + 15, t1, 'm', { a: 'middle', w: 600, z: N ? 11 : 12.5 })
      + txt(cx, yHead + 30, t2, 's', { a: 'middle', f: 'var(--ink-2)', z: N ? 9.5 : 10.5 });

    o += headBox(xA, bwA, 'app', N ? '.51' : '198.51.100.51');
    o += headBox(xC, bwC, 'CoreDNS', N ? '.113.10' : '203.0.113.10:53');
    o += headBox(xU, bwU, N ? '上游' : '上游 DNS', N ? 'lab' : 'lab (192.0.2.14)');

    const rounds = [
      { q: N ? 'www...demo.svc.cluster.local' : 'www.example.com.demo.svc.cluster.local.', hit: false, res: 'NXDomain' },
      { q: N ? 'www...svc.cluster.local' : 'www.example.com.svc.cluster.local.', hit: false, res: 'NXDomain' },
      { q: N ? 'www...cluster.local' : 'www.example.com.cluster.local.', hit: false, res: 'NXDomain' },
      { q: 'www.example.com.', hit: true, res: '192.0.2.80' },
    ];

    const rowH = N ? 58 : 60, yStart = yHead + hHead + 18;
    const bot = yStart + rounds.length * rowH;

    // 竖向生命线
    [xA, xC, xU].forEach((x) => {
      o += `<line x1="${x}" y1="${yHead + hHead}" x2="${x}" y2="${bot}" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
    });

    rounds.forEach((r, idx) => {
      const ry = yStart + idx * rowH;
      const skipped = skipMode && idx < 3;
      const shown = skipMode ? idx === 3 : idx < v.round;
      const isCur = skipMode ? idx === 3 : idx === v.round - 1;

      if (skipped) {
        o += txt((xA + xC) / 2, ry + 22, N ? `跳过第 ${idx + 1} 段后缀` : `跳过第 ${idx + 1} 轮：${r.q}`, 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 10 : 11 });
        return;
      }
      if (!shown) {
        o += txt((xA + xC) / 2, ry + 22, `第 ${idx + 1} 轮待发`, 's', { a: 'middle', f: 'var(--ink-3)', z: 10.5 });
        return;
      }

      const col = r.hit ? 'ok' : 'bad';
      const yQ1 = ry + 14, yQ2 = ry + 22, yAns = ry + 35;
      o += `<g${isCur ? ' data-hot' : ''}>`;
      // 查询域名标注放在箭头上方
      o += txt((xA + xC) / 2, yQ1 - 4, `${idx + 1}. ${r.q}`, 's', { a: 'middle', f: r.hit ? 'var(--ok)' : 'var(--ink)', w: isCur ? 600 : 400, z: N ? 10 : 11.5 });
      // A (实线) + AAAA (虚线) 紧挨着发出
      o += `<line x1="${xA + 2}" y1="${yQ1}" x2="${xC - 5}" y2="${yQ1}" stroke="var(--route)" stroke-width="1.8" marker-end="${f.arrow('route')}"/>`;
      o += `<line x1="${xA + 2}" y1="${yQ2}" x2="${xC - 5}" y2="${yQ2}" stroke="var(--route)" stroke-width="1.4" stroke-dasharray="4 3" marker-end="${f.arrow('route')}"/>`;

      // 第 4 轮或加点模式：CoreDNS 转发给上游 lab
      if (r.hit && (!skipMode || v.round === 2)) {
        o += `<line x1="${xC + 2}" y1="${yQ1 + 4}" x2="${xU - 5}" y2="${yQ1 + 4}" stroke="var(--ok)" stroke-width="1.8" marker-end="${f.arrow('ok')}"/>`;
        o += `<line x1="${xU - 2}" y1="${yAns}" x2="${xC + 5}" y2="${yAns}" stroke="var(--ok)" stroke-width="1.8" marker-end="${f.arrow('ok')}"/>`;
        o += txt((xC + xU) / 2, yQ1, '问上游', 's', { a: 'middle', f: 'var(--ok)', z: N ? 9.5 : 11 });
      }

      // 回答返回 app
      if (!skipMode || v.round === 2 || !r.hit) {
        o += `<line x1="${xC - 2}" y1="${yAns}" x2="${xA + 5}" y2="${yAns}" stroke="var(--${col})" stroke-width="1.8" marker-end="${f.arrow(col)}"/>`;
        o += txt((xA + xC) / 2, yAns + 11, r.hit ? 'A 192.0.2.80 · AAAA 空' : '2 × NXDomain（未出集群）', 's', { a: 'middle', f: `var(--${col})`, w: 600, z: N ? 10 : 11 });
      }
      o += `</g>`;
    });

    f.draw(o, bot + 14);
  }

  function drawDrop5s(W, N, v) {
    // 实测时间轴：0 .. 5.2s 对应 01:57:07.198 .. 01:57:12.398（实验 7）
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: v.cut >= 5.0 ? 'var(--ok)' : 'var(--bad)', z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const x0 = N ? 62 : 112, x1 = W - 12, span = 5.2;
    const sx = (t) => x0 + ((x1 - x0) * Math.min(span, Math.max(0, t))) / span;
    const cutX = sx(v.cut);
    const lh = 30, gap = 12, top = 50;
    const lanes = [
      N ? 'A (v4)' : 'A? (IPv4)',
      N ? 'AAAA' : 'AAAA? (IPv6)',
      N ? 'glibc' : 'glibc 等待状态',
    ];
    const bot = top + lanes.length * (lh + gap);

    lanes.forEach((lb, i) => {
      const y = top + i * (lh + gap);
      o += txt(0, y + lh / 2 + 4, lb, 's', { f: 'var(--ink)', w: 600, z: N ? 11 : 12 });
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh}" fill="var(--sea)" stroke="var(--rule)"/>`;
    });

    // 泳道 0：A 查询在 0s 发送并 1ms 返回；5.003s 重发并 1ms 返回
    const y0 = top + lh / 2;
    o += `<circle cx="${sx(0.05)}" cy="${y0}" r="6" fill="var(--ok)"/>`;
    o += txt(sx(0.05) + 12, y0 + 4, N ? '1ms 拿到 .113.178' : '07.199 拿到 A 203.0.113.178（1ms）', 's', { f: 'var(--ok)', w: 600, z: N ? 10 : 11 });
    if (v.cut >= 5.0) {
      o += `<circle cx="${sx(5.0)}" cy="${y0}" r="6" fill="var(--ok)"/>`;
      o += txt(sx(5.0) - 10, y0 + 4, '重问并答', 's', { a: 'end', f: 'var(--ok)', w: 600, z: N ? 10 : 11 });
    }

    // 泳道 1：AAAA 在 0s 被规则丢掉 -> 5 秒空白等待 -> 5.004s 重问收齐
    const y1 = top + (lh + gap) + lh / 2;
    o += `<circle cx="${sx(0.05)}" cy="${y1}" r="6" fill="var(--bad)"/>`;
    const waitEnd = Math.min(5.0, v.cut);
    if (waitEnd > 0.1) {
      const xA = sx(0.12), xB = sx(waitEnd), w = Math.max(4, xB - xA);
      o += `<rect x="${xA}" y="${top + (lh + gap) + 3}" width="${w}" height="${lh - 6}" fill="${f.hatch}"/>`;
      const lbl = N ? '丢包无回音，等 5 秒' : 'AAAA 丢包无确认，干等 5 秒超时';
      if (w > (N ? 110 : 190)) o += txt(xA + w / 2, y1 + 4, lbl, 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 10 : 11 });
    }
    if (v.cut >= 5.0) {
      o += `<circle data-hot cx="${sx(5.02)}" cy="${y1}" r="6" fill="var(--ok)"/>`;
      o += txt(sx(5.02) - 10, y1 + 4, '重问收到', 's', { a: 'end', f: 'var(--ok)', w: 600, z: N ? 10 : 11 });
    }

    // 泳道 2：glibc 阻塞等待条
    const gEnd = Math.min(5.01, v.cut);
    const gxA = sx(0), gxB = sx(gEnd), gw = Math.max(4, gxB - gxA);
    o += `<rect x="${gxA}" y="${top + 2 * (lh + gap) + 3}" width="${gw}" height="${lh - 6}" fill="${v.cut >= 5.01 ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="var(--${v.cut >= 5.01 ? 'ok' : 'bad'})"/>`;
    const gLb = v.cut >= 5.01 ? (N ? '总用时 5005 毫秒' : '12.203 收齐返回，总耗时 5005 毫秒') : (N ? '阻塞等 AAAA' : '阻塞等待两个回答凑齐');
    if (gw > (N ? 90 : 160)) o += txt(gxA + gw / 2, top + 2 * (lh + gap) + lh / 2 + 4, gLb, 's', { a: 'middle', f: v.cut >= 5.01 ? 'var(--ok)' : 'var(--bad)', w: 600, z: N ? 10 : 11 });

    // 时间刻度
    [[0, '0s (07.198)'], [1, '1s'], [2, '2s'], [3, '3s'], [4, '4s'], [5, '5s (12.201)']].forEach(([t, lb], i) => {
      if (N && (t === 1 || t === 3 || t === 4)) return;
      const x = sx(t);
      o += `<line x1="${x}" y1="${top - 4}" x2="${x}" y2="${bot}" stroke="var(--ink-3)" stroke-dasharray="2 4"/>`;
      o += txt(x, bot + 15, N && t === 0 ? '0s' : (N && t === 5 ? '5s 重试' : lb), 's', { a: i === 0 ? 'start' : (t === 5 ? 'end' : 'middle'), f: 'var(--ink-2)', z: N ? 10 : 11 });
    });

    o += `<line data-hot x1="${cutX}" y1="${top - 8}" x2="${cutX}" y2="${bot + 2}" stroke="var(--route)" stroke-width="2"/>`;
    f.draw(o, bot + 28);
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (v.mode === 'drop5s') drawDrop5s(W, N, v);
    else drawSearch(W, N, v, v.mode === 'dot');
    if (hot) animHot();
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
