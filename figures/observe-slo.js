// content/course/observe-slo.md
// 交互机制图：1) 双窗口燃烧率曲线与错误预算消耗；2) 直方图桶内线性插值误差（宽桶 vs 细桶）。
// 纯机制演示，数据来自实测会话（Prometheus v3.17.0 / Traefik v3.8.3）。

import { frame, txt } from './_kit.js';

// 实测 5 秒序列（10:58:00 至 11:00:35）：[标签, 2分钟窗口燃烧率, 20秒窗口燃烧率, 累计失败次数(按20rps*25%推算,终值467为实测)]
export const SERIES = [
  ['58:00',  0.0,  0.0,   0],
  ['58:05',  0.0,  0.0,  15],
  ['58:10',  0.0,  0.0,  40],
  ['58:15',  1.8, 11.4,  65],
  ['58:20',  2.8, 18.0,  90],
  ['58:25',  3.9, 25.3, 115],
  ['58:30',  4.9, 24.7, 140],
  ['58:35',  6.0, 25.3, 165],
  ['58:40',  7.0, 24.7, 190],
  ['58:45',  8.1, 25.3, 215],
  ['58:50',  9.1, 24.7, 240],
  ['58:55', 10.2, 25.3, 265],
  ['59:00', 11.2, 24.7, 290],
  ['59:05', 12.3, 25.3, 315],
  ['59:10', 13.3, 24.7, 340],
  ['59:15', 14.4, 25.3, 365],
  ['59:20', 15.4, 24.7, 390],
  ['59:25', 16.5, 25.3, 415],
  ['59:30', 17.5, 24.7, 440],
  ['59:35', 18.6, 25.3, 467],
  ['59:40', 19.4, 22.7, 467],
  ['59:45', 19.4, 14.7, 467],
  ['59:50', 19.3,  6.0, 467],
  ['59:55', 19.3,  0.0, 467],
  ['00:00', 19.3,  0.0, 467],
  ['00:05', 19.3,  0.0, 467],
  ['00:10', 18.2,  0.0, 467],
  ['00:15', 17.1,  0.0, 467],
  ['00:20', 16.0,  0.0, 467],
  ['00:25', 15.0,  0.0, 467],
  ['00:30', 13.8,  0.0, 467],
  ['00:35', 12.8,  0.0, 467],
];

export const THRESH = 14.4;
export const ALLOWED = 66;

export const BURN_STEPS = [
  {
    idx: 0,
    title: '1. 10:58:00 坏 Pod 刚就绪，双窗口归零',
    shortTitle: '1. 58:00 坏 Pod 就绪',
    say: '四个 notes 中放进一个目录不存在的 bad，/ready 探针全绿，10:58:02 起每四次请求失败一次（错误率 25% = 25 倍燃烧率）。',
  },
  {
    idx: 4,
    title: '2. 10:58:20 短窗口先冲过 14.4 倍（不响铃）',
    shortTitle: '2. 58:20 短窗先过线',
    say: '坏了 18 秒，20 秒短窗口已达 18.0 倍，但 2 分钟长窗口只有 2.8 倍；长窗口挡住了短抖动，此时两条告警都不响。',
  },
  {
    idx: 15,
    title: '3. 10:59:15 长窗口过线，双告警同时响起',
    shortTitle: '3. 59:15 长窗过线齐响',
    say: '持续坏了 73 秒，长窗口触及 14.4 倍，LongOnly 与 LongAndShort 同时响起；这 5 分半允许的 66 次错误预算早已超支。',
  },
  {
    idx: 22,
    title: '4. 10:59:50 撤下 15 秒，双窗口先安静',
    shortTitle: '4. 59:50 双窗口先停',
    say: '10:59:35 撤下坏 Pod 后用户立刻恢复，15 秒后短窗口跌到 6.0 倍，LongAndShort 马上停响；LongOnly 还背着历史错误继续吵。',
  },
  {
    idx: 30,
    title: '5. 11:00:30 修好 55 秒后，单长窗口才停',
    shortTitle: '5. 00:30 单长窗才停',
    say: '故障结束整整 55 秒后长窗口才降到 13.8 倍，LongOnly 终于停响。放到正式的 1 小时配 5 分钟，这就是多响几十分钟与几分钟的差别。',
  },
];

// 实测直方图累计桶（毫秒 -> 累计请求数）
export const WIDE_BUCKETS = [
  [100, 1255],
  [300, 1255],
  [1200, 1255],
  [5000, 1255],
];

export const FINE_BUCKETS = [
  [0.5, 251],
  [1.0, 1267],
  [1.5, 1282],
  [2.0, 1286],
  [3.0, 1289],
  [4.0, 1291],
  [6.0, 1293],
];

// 与 Prometheus promql/quantile.go:153-172 一致的桶内线性插值
export function interpQuantile(q, buckets) {
  const total = buckets[buckets.length - 1][1];
  const rank = q * total;
  let lo = 0;
  let below = 0;
  for (const [le, n] of buckets) {
    if (n >= rank) {
      return n === below ? lo : lo + (le - lo) * ((rank - below) / (n - below));
    }
    lo = le;
    below = n;
  }
  return buckets[buckets.length - 1][0];
}

export function budgetStats(fails, allowed = ALLOWED) {
  return { fails, allowed, pct: Math.round((fails / allowed) * 100), rem: allowed - fails };
}

export const HIST_STEPS = [
  {
    title: '1. 默认宽桶 [0, 100ms]：1255 个请求全挤在最左边',
    shortTitle: '1. 默认宽桶：全挤在最左',
    say: '实测 1200 个请求在代理侧真实 p95 只有 0.80 毫秒，全部落进默认第一格 [0, 100ms] 内，右侧 98% 以上其实空无一物。',
  },
  {
    title: '2. 线性插值把请求摊平：0.80ms 被估成 95.00ms',
    shortTitle: '2. 线性插值估出 95ms',
    say: '直方图只记得格子里有 1255 个（按 increase 估算，实发 1200），假定格内均匀分布后，第 95% 个自然落在 0.95 × 100 = 95.00 毫秒，与真值差了一百多倍。',
  },
  {
    title: '3. 换成细桶（0.5 / 1.0 / 1.5ms）：误差压回一格内',
    shortTitle: '3. 换细桶：误差缩回一格',
    say: '把边界细分到毫秒级后，p95 落进 [0.5, 1.0ms] 格内，插值给出 0.98 毫秒，贴近真值 0.84 毫秒；p99 估出 1.46 对真值 1.45 毫秒。',
  },
];

export default function mount(host, ctx = {}) {
  const s = { mode: 'burn', step: 0 };

  const f = frame(host, 'observe-slo', {
    label: '双窗口燃烧率曲线、错误预算消耗与直方图插值误差机制图',
    onSay: ctx.onSay,
    render: () => draw(false),
  });

  const modeSeg = f.seg('场景', [
    ['burn', '双窗口燃烧率'],
    ['hist', '直方图插值误差'],
  ], s.mode, (v) => {
    if (s.mode === v) return;
    s.mode = v;
    s.step = 0;
    draw(true);
    f.say(curStep().say);
  });

  const bNext = f.btn('下一步', () => {
    const list = curList();
    if (s.step < list.length - 1) {
      s.step++;
      draw(true);
      f.say(curStep().say);
    }
  });

  const bReset = f.btn('重来', () => {
    if (s.step !== 0) {
      s.step = 0;
      draw(true);
      f.say(curStep().say);
    }
  });

  const curList = () => (s.mode === 'burn' ? BURN_STEPS : HIST_STEPS);
  const curStep = () => curList()[s.step];

  function drawBurn(W, N) {
    const st = BURN_STEPS[s.step];
    const idx = st.idx;
    const row = SERIES[idx];
    const label = row[0], longVal = row[1], shortVal = row[2], fails = row[3];
    const fireLong = longVal >= THRESH - 0.05;
    const fireBoth = fireLong && shortVal >= THRESH - 0.05;
    const bStat = budgetStats(fails);
    const colHead = fireBoth ? 'var(--bad)' : fireLong ? 'var(--warn)' : 'var(--route)';

    let o = '';
    o += txt(2, 18, N ? st.shortTitle : st.title, 'h', { f: colHead, z: N ? 13 : 15 });
    o += txt(W - 2, 18, `${s.step + 1} / ${BURN_STEPS.length}`, 's', { a: 'end', f: 'var(--ink-3)', z: 11 });

    // 曲线区
    const gx = N ? 32 : 46;
    const gy = N ? 34 : 38;
    const gw = N ? W - gx - 6 : Math.round(W * 0.62);
    const gh = N ? 156 : 272;
    const maxY = 30;
    const xOf = (i) => gx + (i / (SERIES.length - 1)) * gw;
    const yOf = (v) => gy + gh - (Math.min(maxY, v) / maxY) * gh;

    o += `<rect x="${gx}" y="${gy}" width="${gw}" height="${gh}" rx="5" fill="var(--sea)" stroke="var(--rule)"/>`;

    // 故障阴影区（10:58:02 ~ 10:59:35）
    const fx1 = xOf(0.4), fx2 = xOf(19);
    o += `<rect x="${fx1.toFixed(1)}" y="${gy + 1}" width="${(fx2 - fx1).toFixed(1)}" height="${gh - 2}" fill="var(--bad)" fill-opacity="0.1"/>`;
    o += txt((fx1 + fx2) / 2, gy + 14, N ? '坏Pod在线(25%)' : '坏 Pod 在线：每 4 次失败 1 次（25 倍）', 's', { a: 'middle', f: 'var(--bad)', z: N ? 9 : 10.5 });

    // Y 轴参考线
    for (const v of [0, 10, 20, 25]) {
      const yy = yOf(v);
      o += `<line x1="${gx}" y1="${yy.toFixed(1)}" x2="${gx + gw}" y2="${yy.toFixed(1)}" stroke="var(--rule)" opacity="0.5"/>`;
      o += txt(gx - 5, yy + 3.5, `${v}x`, 's', { a: 'end', f: 'var(--ink-3)', z: 9.5 });
    }

    // 14.4 倍告警红线
    const yTh = yOf(THRESH);
    o += `<line x1="${gx}" y1="${yTh.toFixed(1)}" x2="${gx + gw}" y2="${yTh.toFixed(1)}" stroke="var(--bad)" stroke-width="1.5" stroke-dasharray="5 4"/>`;
    o += txt(gx + gw * 0.82, yTh + 14, N ? '14.4x线' : '告警线 14.4 倍', 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 9 : 10.5 });

    // 撤下时刻竖线
    o += `<line x1="${fx2.toFixed(1)}" y1="${gy}" x2="${fx2.toFixed(1)}" y2="${gy + gh}" stroke="var(--ok)" stroke-width="1.2" stroke-dasharray="3 3" opacity="0.85"/>`;
    o += txt(fx2 + 4, gy + gh - 7, N ? '撤下' : '59:35 撤下', 's', { f: 'var(--ok)', z: N ? 9 : 10 });

    // X 轴时间点
    const ticks = N ? [0, 15, 19, 30] : [0, 4, 15, 19, 22, 30];
    for (const ti of ticks) {
      const xx = xOf(ti);
      o += `<line x1="${xx.toFixed(1)}" y1="${gy + gh}" x2="${xx.toFixed(1)}" y2="${gy + gh + 4}" stroke="var(--ink-3)"/>`;
      o += txt(xx, gy + gh + 15, SERIES[ti][0], 's', { a: 'middle', f: ti === idx ? 'var(--route)' : 'var(--ink-3)', w: ti === idx ? 600 : 400, z: N ? 9 : 10 });
    }

    // 已走过的双曲线
    const shortPts = [], longPts = [];
    for (let i = 0; i <= idx; i++) {
      shortPts.push(`${xOf(i).toFixed(1)},${yOf(SERIES[i][2]).toFixed(1)}`);
      longPts.push(`${xOf(i).toFixed(1)},${yOf(SERIES[i][1]).toFixed(1)}`);
    }
    if (idx >= 1) {
      o += `<polyline data-act points="${shortPts.join(' ')}" fill="none" stroke="var(--warn)" stroke-width="2.4" stroke-linejoin="round"/>`;
      o += `<polyline data-act points="${longPts.join(' ')}" fill="none" stroke="var(--route)" stroke-width="2.6" stroke-linejoin="round"/>`;
    }

    // 当前播放头与双圆点
    const px = xOf(idx);
    o += `<line x1="${px.toFixed(1)}" y1="${gy}" x2="${px.toFixed(1)}" y2="${gy + gh}" stroke="var(--ink-2)" stroke-width="1" opacity="0.45"/>`;
    o += `<circle data-hot cx="${px.toFixed(1)}" cy="${yOf(shortVal).toFixed(1)}" r="4.5" fill="var(--warn)" stroke="var(--sea)" stroke-width="1.5"/>`;
    o += `<circle data-hot cx="${px.toFixed(1)}" cy="${yOf(longVal).toFixed(1)}" r="4.8" fill="var(--route)" stroke="var(--sea)" stroke-width="1.5"/>`;

    // 图例
    const legY = gy + gh + 31;
    o += `<line x1="${gx}" y1="${legY - 4}" x2="${gx + 14}" y2="${legY - 4}" stroke="var(--warn)" stroke-width="2.5"/>`;
    o += txt(gx + 18, legY, N ? `20s窗 ${shortVal.toFixed(1)}x` : `20 秒短窗口：${shortVal.toFixed(1)} 倍`, 's', { f: 'var(--warn)', w: 600, z: N ? 9.5 : 11 });
    const leg2X = N ? gx + 122 : gx + 205;
    o += `<line x1="${leg2X}" y1="${legY - 4}" x2="${leg2X + 14}" y2="${legY - 4}" stroke="var(--route)" stroke-width="2.5"/>`;
    o += txt(leg2X + 18, legY, N ? `2m窗 ${longVal.toFixed(1)}x` : `2 分钟长窗口：${longVal.toFixed(1)} 倍`, 's', { f: 'var(--route)', w: 600, z: N ? 9.5 : 11 });

    // 告警状态灯 + 错误预算消耗条
    const rx = N ? 2 : gx + gw + 18;
    const rw = N ? W - 4 : W - rx - 2;

    if (!N) {
      // 宽屏右侧面板：告警灯
      const fullTime = (label.startsWith('00:') ? '11:' : '10:') + label;
      o += `<rect x="${rx}" y="${gy}" width="${rw}" height="142" rx="6" fill="var(--sea)" stroke="var(--rule)"/>`;
      o += txt(rx + 12, gy + 21, `告警状态（${fullTime}）`, 'm', { f: 'var(--ink)', w: 600, z: 12 });

      const b1y = gy + 32;
      const c1 = fireBoth ? 'var(--bad)' : 'var(--ok)';
      o += `<rect data-hot x="${rx + 10}" y="${b1y}" width="${rw - 20}" height="44" rx="4" fill="var(--shoal)" stroke="${c1}" stroke-width="1.4"/>`;
      o += `<circle cx="${rx + 25}" cy="${b1y + 22}" r="5.5" fill="${c1}"/>`;
      o += txt(rx + 38, b1y + 18, 'LongAndShort（双窗口）', 's', { f: 'var(--ink)', w: 600, z: 11.5 });
      o += txt(rx + 38, b1y + 34, fireBoth ? '响铃中：长短均 > 14.4x' : idx >= 22 ? '安静（撤下 15 秒后停）' : '安静', 's', { f: c1, z: 10 });

      const b2y = gy + 84;
      const c2 = fireLong ? 'var(--warn)' : 'var(--ok)';
      o += `<rect data-hot x="${rx + 10}" y="${b2y}" width="${rw - 20}" height="44" rx="4" fill="var(--shoal)" stroke="${c2}" stroke-width="1.4"/>`;
      o += `<circle cx="${rx + 25}" cy="${b2y + 22}" r="5.5" fill="${c2}"/>`;
      o += txt(rx + 38, b2y + 18, 'LongOnly（仅长窗口）', 's', { f: 'var(--ink)', w: 600, z: 11.5 });
      o += txt(rx + 38, b2y + 34, fireLong ? (idx >= 22 ? '拖尾响铃中（用户已好）' : '响铃中：长窗 > 14.4x') : '安静', 's', { f: c2, z: 10 });

      // 错误预算面板
      const ey = gy + 154, eh = 118;
      const over = bStat.fails > ALLOWED;
      o += `<rect x="${rx}" y="${ey}" width="${rw}" height="${eh}" rx="6" fill="var(--sea)" stroke="${over ? 'var(--bad)' : 'var(--rule)'}"/>`;
      o += txt(rx + 12, ey + 21, '5.5 分钟预算（99% 目标）', 'm', { f: 'var(--ink)', w: 600, z: 11.5 });
      o += txt(rx + 12, ey + 39, `允许 66 次 · 推算已错 ${bStat.fails} 次`, 's', { f: over ? 'var(--bad)' : 'var(--ink-2)', z: 10.5 });

      const bx = rx + 12, by = ey + 52, bw = rw - 24, bh = 22;
      const fillW = Math.min(bw, (bStat.fails / 500) * bw);
      const allowX = bx + (ALLOWED / 500) * bw;
      o += `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="3" fill="var(--shoal)" stroke="var(--rule)"/>`;
      if (fillW > 0) {
        o += `<rect data-act x="${bx}" y="${by}" width="${fillW.toFixed(1)}" height="${bh}" rx="3" fill="${over ? 'var(--bad)' : 'var(--warn)'}" opacity="0.82"/>`;
      }
      o += `<line x1="${allowX.toFixed(1)}" y1="${by - 4}" x2="${allowX.toFixed(1)}" y2="${by + bh + 4}" stroke="var(--ok)" stroke-width="1.8"/>`;
      o += txt(allowX + 5, by - 3, '100%额度', 's', { f: 'var(--ok)', z: 9.5 });
      o += txt(rx + 12, ey + 94, over ? `已烧掉 ${bStat.pct}%（超支 ${bStat.fails - ALLOWED} 次）` : `已用 ${bStat.pct}%（还剩 ${bStat.rem} 次）`, 's', { f: over ? 'var(--bad)' : 'var(--ok)', w: 600, z: 11 });
      o += txt(rx + 12, ey + 110, '按 30 天整月算 467 次仅占 0.09%', 's', { f: 'var(--ink-3)', z: 9.5 });

      f.draw(o, legY + 14);
    } else {
      // 窄屏：双告警灯并排 + 预算条
      const ay = legY + 12;
      const aw = Math.floor((rw - 8) / 2);
      const c1 = fireBoth ? 'var(--bad)' : 'var(--ok)';
      o += `<rect data-hot x="${rx}" y="${ay}" width="${aw}" height="48" rx="4" fill="var(--sea)" stroke="${c1}" stroke-width="1.3"/>`;
      o += `<circle cx="${rx + 13}" cy="${ay + 17}" r="4.5" fill="${c1}"/>`;
      o += txt(rx + 23, ay + 21, '双窗口告警', 's', { f: 'var(--ink)', w: 600, z: 10.5 });
      o += txt(rx + 10, ay + 39, fireBoth ? '响铃中' : '安静', 's', { f: c1, z: 9.5 });

      const rx2 = rx + aw + 8;
      const c2 = fireLong ? 'var(--warn)' : 'var(--ok)';
      o += `<rect data-hot x="${rx2}" y="${ay}" width="${aw}" height="48" rx="4" fill="var(--sea)" stroke="${c2}" stroke-width="1.3"/>`;
      o += `<circle cx="${rx2 + 13}" cy="${ay + 17}" r="4.5" fill="${c2}"/>`;
      o += txt(rx2 + 23, ay + 21, '单长窗告警', 's', { f: 'var(--ink)', w: 600, z: 10.5 });
      o += txt(rx2 + 10, ay + 39, fireLong ? (idx >= 22 ? '拖尾响铃中' : '响铃中') : '安静', 's', { f: c2, z: 9.5 });

      const ey = ay + 58;
      const over = bStat.fails > ALLOWED;
      o += `<rect x="${rx}" y="${ey}" width="${rw}" height="72" rx="4" fill="var(--sea)" stroke="${over ? 'var(--bad)' : 'var(--rule)'}"/>`;
      o += txt(rx + 10, ey + 18, `5.5m 预算(限66次)：已错 ${bStat.fails} 次(推算)`, 's', { f: 'var(--ink)', w: 600, z: 10 });

      const bx = rx + 10, by = ey + 27, bw = rw - 20, bh = 16;
      const fillW = Math.min(bw, (bStat.fails / 500) * bw);
      const allowX = bx + (ALLOWED / 500) * bw;
      o += `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="3" fill="var(--shoal)" stroke="var(--rule)"/>`;
      if (fillW > 0) {
        o += `<rect data-act x="${bx}" y="${by}" width="${fillW.toFixed(1)}" height="${bh}" rx="3" fill="${over ? 'var(--bad)' : 'var(--warn)'}" opacity="0.82"/>`;
      }
      o += `<line x1="${allowX.toFixed(1)}" y1="${by - 3}" x2="${allowX.toFixed(1)}" y2="${by + bh + 3}" stroke="var(--ok)" stroke-width="1.6"/>`;
      o += txt(rx + 10, ey + 61, over ? `已烧掉 ${bStat.pct}%（超支）` : `已用 ${bStat.pct}%（还剩 ${bStat.rem} 次）`, 's', { f: over ? 'var(--bad)' : 'var(--ok)', w: 600, z: 10 });

      f.draw(o, ey + 80);
    }
  }

  function drawHist(W, N) {
    const st = HIST_STEPS[s.step];
    const colHead = s.step === 1 ? 'var(--bad)' : s.step === 2 ? 'var(--ok)' : 'var(--route)';
    let o = '';
    o += txt(2, 18, N ? st.shortTitle : st.title, 'h', { f: colHead, z: N ? 13 : 15 });
    o += txt(W - 2, 18, `${s.step + 1} / ${HIST_STEPS.length}`, 's', { a: 'end', f: 'var(--ink-3)', z: 11 });

    const bx = N ? 8 : 24;
    const bw = W - bx * 2;
    const by = N ? 56 : 62;
    const bh = N ? 116 : 148;

    if (s.step < 2) {
      // 默认宽桶 [0, 100ms]
      o += txt(bx, by - 10, N ? '默认第一格 le="0.1"（0 ~ 100ms）' : '默认第一格 le="0.1"（0 ~ 100 毫秒，估算共 1255 个）', 's', { f: 'var(--ink-2)', z: N ? 10 : 12 });
      o += `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="5" fill="var(--sea)" stroke="var(--rule)" stroke-width="1.3"/>`;

      for (const ms of [0, 25, 50, 75, 100]) {
        const xx = bx + (ms / 100) * bw;
        o += `<line x1="${xx.toFixed(1)}" y1="${by + bh}" x2="${xx.toFixed(1)}" y2="${by + bh + 5}" stroke="var(--ink-3)"/>`;
        o += txt(xx, by + bh + 17, `${ms}ms`, 's', { a: ms === 0 ? 'start' : ms === 100 ? 'end' : 'middle', f: 'var(--ink-3)', z: 9.5 });
      }

      // 真实请求集中在最左 0~1.5ms
      const realW = Math.max(8, (1.5 / 100) * bw);
      o += `<rect x="${bx + 1}" y="${by + 16}" width="${realW.toFixed(1)}" height="${bh - 17}" rx="2" fill="var(--ok)" opacity="${s.step === 1 ? '0.55' : '0.9'}"/>`;

      if (s.step === 1) {
        // 线性插值把请求摊平到整格 0~100ms
        const spreadH = Math.round(bh * 0.44);
        o += `<rect data-act x="${bx + 1}" y="${by + bh - spreadH - 1}" width="${bw - 2}" height="${spreadH}" rx="2" fill="var(--bad)" fill-opacity="0.22" stroke="var(--bad)" stroke-width="1.3" stroke-dasharray="5 3"/>`;
        o += txt(bx + bw * 0.48, by + bh - Math.round(spreadH * 0.42), N ? '假定格内均匀分布' : '直方图只知总数 1255，假定格内均匀排开', 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 10 : 12 });

        // 估出 p95 = 95ms 标线
        const estX = bx + 0.95 * bw;
        o += `<line data-hot x1="${estX.toFixed(1)}" y1="${by + 12}" x2="${estX.toFixed(1)}" y2="${by + bh}" stroke="var(--bad)" stroke-width="2.4"/>`;
        o += `<circle data-hot cx="${estX.toFixed(1)}" cy="${by + 30}" r="4.5" fill="var(--bad)"/>`;
        o += txt(estX - 8, by + 34, N ? '估 p95=95ms' : '估出 p95 = 95.00ms（差百倍）', 's', { a: 'end', f: 'var(--bad)', w: 600, z: N ? 10 : 12 });
      }

      // 真实 p95 = 0.80ms 标线
      const realX = bx + Math.max(6, (0.8 / 100) * bw);
      o += `<line x1="${realX.toFixed(1)}" y1="${by}" x2="${realX.toFixed(1)}" y2="${by + bh}" stroke="var(--ok)" stroke-width="2"/>`;
      o += txt(realX + 6, by + 16, N ? '真 p95=0.80ms' : '真实 p95 = 0.80ms', 's', { f: 'var(--ok)', w: 600, z: N ? 10 : 11.5 });
    } else {
      // 换细桶：放大到 0 ~ 2.0ms，按实测 4 个细格画柱
      o += txt(bx, by - 10, N ? '放大 0~2.0ms（细桶 1293 次）' : '放大到 0 ~ 2.0 毫秒：换细桶后各格的请求数（估算共 1293 个）', 's', { f: 'var(--ok)', z: N ? 10 : 12 });
      o += `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="5" fill="var(--sea)" stroke="var(--rule)" stroke-width="1.3"/>`;

      const bins = [
        { hi: 0.5, n: 251 },
        { hi: 1.0, n: 1016, hit: true },
        { hi: 1.5, n: 15 },
        { hi: 2.0, n: 4 },
      ];
      const cellW = bw / 4;
      for (let i = 0; i < bins.length; i++) {
        const b = bins[i];
        const cx = bx + i * cellW;
        const barH = Math.max(5, (b.n / 1016) * (bh - 48));
        if (i > 0) {
          o += `<line x1="${cx.toFixed(1)}" y1="${by}" x2="${cx.toFixed(1)}" y2="${by + bh}" stroke="var(--rule)" stroke-dasharray="3 3"/>`;
        }
        const col = b.hit ? 'var(--route)' : 'var(--ok)';
        o += `<rect data-act x="${(cx + 6).toFixed(1)}" y="${(by + bh - barH - 1).toFixed(1)}" width="${(cellW - 12).toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="${col}" fill-opacity="${b.hit ? '0.36' : '0.28'}" stroke="${col}" stroke-width="1.3"/>`;
        const lblY = b.hit ? by + bh - Math.round(barH * 0.45) : by + bh - barH - 6;
        o += txt(cx + cellW / 2, lblY, `${b.n}个`, 's', { a: 'middle', f: b.hit ? 'var(--ink)' : 'var(--ink)', w: 600, z: N ? 9.5 : 11 });
        o += txt(cx + cellW, by + bh + 17, `${b.hi.toFixed(1)}ms`, 's', { a: i === 3 ? 'end' : 'middle', f: 'var(--ink-3)', z: 9.5 });
      }
      o += txt(bx, by + bh + 17, '0ms', 's', { f: 'var(--ink-3)', z: 9.5 });

      // 真值 0.84ms vs 估出 0.98ms
      const xReal = bx + (0.84 / 2.0) * bw;
      const xEst = bx + (0.98 / 2.0) * bw;
      o += `<line data-hot x1="${xReal.toFixed(1)}" y1="${by + 4}" x2="${xReal.toFixed(1)}" y2="${by + bh}" stroke="var(--ok)" stroke-width="2.2"/>`;
      o += txt(xReal - 6, by + 18, N ? '真0.84' : '真 p95 = 0.84ms', 's', { a: 'end', f: 'var(--ok)', w: 600, z: N ? 9.5 : 11 });
      o += `<line data-hot x1="${xEst.toFixed(1)}" y1="${by + 20}" x2="${xEst.toFixed(1)}" y2="${by + bh}" stroke="var(--warn)" stroke-width="2.2"/>`;
      o += txt(xEst + 6, by + 34, N ? '估0.98ms' : '估出 p95 = 0.98ms', 's', { f: 'var(--warn)', w: 600, z: N ? 9.5 : 11 });
    }

    // 底部三张对照卡
    const cy = by + bh + 32;
    const cards = s.step < 2
      ? [
          { k: '代理逐条记（真值）', v: 'p95 = 0.80ms', sub: 'p50 0.60 · p99 1.12', col: 'var(--ok)' },
          { k: '默认宽桶估出', v: s.step === 0 ? '待插值计算' : 'p95 = 95.00ms', sub: s.step === 0 ? '全落进 [0, 100ms]' : 'p50 50 · p99 99（差百倍）', col: s.step === 1 ? 'var(--bad)' : 'var(--ink-3)' },
          { k: '平均耗时（_sum/_count）', v: '0.62ms（准）', sub: '不依赖分桶，但看不见慢尾巴', col: 'var(--route)' },
        ]
      : [
          { k: '代理逐条记（真值）', v: 'p95 = 0.84ms', sub: 'p50 0.61 · p99 1.45', col: 'var(--ok)' },
          { k: '细桶插值估出', v: 'p95 = 0.98ms', sub: 'p50 0.69 · p99 1.46（误差<1格）', col: 'var(--warn)' },
          { k: '平均耗时（_sum/_count）', v: '0.65ms（准）', sub: '边界贴着 SLO 即可精确计数', col: 'var(--route)' },
        ];

    if (!N) {
      const cw = (bw - 24) / 3;
      for (let i = 0; i < 3; i++) {
        const cx = bx + i * (cw + 12);
        const card = cards[i];
        o += `<rect x="${cx.toFixed(1)}" y="${cy}" width="${cw.toFixed(1)}" height="80" rx="6" fill="var(--sea)" stroke="${card.col}" stroke-opacity="0.75"/>`;
        o += txt(cx + 12, cy + 21, card.k, 's', { f: 'var(--ink-2)', z: 11 });
        o += txt(cx + 12, cy + 47, card.v, 'm', { f: card.col, w: 600, z: 15 });
        o += txt(cx + 12, cy + 67, card.sub, 's', { f: 'var(--ink-3)', z: 10.5 });
      }
      f.draw(o, cy + 92);
    } else {
      for (let i = 0; i < 3; i++) {
        const card = cards[i];
        const ry = cy + i * 48;
        o += `<rect x="${bx}" y="${ry}" width="${bw}" height="42" rx="5" fill="var(--sea)" stroke="${card.col}" stroke-opacity="0.7"/>`;
        o += txt(bx + 10, ry + 16, card.k, 's', { f: 'var(--ink-2)', z: 10 });
        o += txt(bx + bw - 10, ry + 18, card.v, 'm', { a: 'end', f: card.col, w: 600, z: 11.5 });
        o += txt(bx + 10, ry + 34, card.sub, 's', { f: 'var(--ink-3)', z: 9.5 });
      }
      f.draw(o, cy + 3 * 48 + 4);
    }
  }

  function draw(hot) {
    const N = !f.wide;
    const W = f.W;
    const list = curList();
    const done = s.step >= list.length - 1;
    modeSeg.set(s.mode);
    bNext.set({ disabled: done, text: done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: s.step === 0 });

    if (s.mode === 'burn') drawBurn(W, N);
    else drawHist(W, N);

    if (hot) {
      f.svg.querySelectorAll('[data-hot],[data-act]').forEach((el) => {
        f.anim(el, [{ opacity: 0.25, transform: 'translateX(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 360 });
      });
    }
  }

  draw(false);
  f.say(curStep().say);
  return { update() {}, destroy: () => f.destroy() };
}
