// CFS 带宽控制（cgroup v2 cpu.max）模型：固定周期内的配额、可运行线程、耗尽时刻与节流计数。
import { h, s, oneOf, legend, matchFocus } from './core.js';

const WINDOW = 2000; // 与实测一致的 2 秒有界计算

export function cpuModel(p) {
  const { quota, period, threads, work } = p;
  const cores = quota / period;
  const throttled = quota < threads * period;
  const share = Math.min(period, quota / threads); // 每线程每周期可运行时长（ms）
  const exhaust = throttled ? quota / threads : null;
  const throttledPerPeriod = throttled ? threads * period - quota : 0; // 各 CPU 运行队列累加
  const periods = Math.round(WINDOW / period);
  const nrThrottled = throttled ? periods : 0;
  const throttledUsec = Math.round(periods * throttledPerPeriod * 1000);
  const usedMs = Math.min(cores, threads) * WINDOW;
  let latency;
  if (!throttled) latency = work;
  else {
    const k = Math.ceil(work / share);
    latency = (k - 1) * period + (work - (k - 1) * share);
  }
  return {
    cores,
    throttled,
    share,
    exhaust,
    throttledPerPeriod,
    periods,
    nrThrottled,
    throttledUsec,
    usedMs,
    latency: Math.round(latency * 10) / 10,
    cpuMax: `${quota * 1000} ${period * 1000}`,
    measured: quota === 20 && period === 100 && threads === 1,
    baseline: quota === 100 && period === 100 && threads === 1,
  };
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

function draw(R, variant, m) {
  const g = R.kit(variant);
  const p = R.params;
  const wide = variant === 'w';
  const W = wide ? 860 : 330;
  const x0 = wide ? 132 : 70;
  const x1 = wide ? 836 : 318;
  const span = 3 * p.period;
  const sx = (t) => x0 + ((x1 - x0) * t) / span;
  const laneH = wide ? 24 : 20;
  const gap = wide ? 34 : 30;
  const budgetTop = 46;
  const budgetH = wide ? 60 : 52;
  const laneTop = budgetTop + budgetH + 20;
  const lanes = p.threads;
  const reqY = laneTop + lanes * gap + 10;
  const axisY = reqY + (wide ? 30 : 46);
  const Hh = axisY + 26;
  const hatch = `${R.pfx}-${variant}-hatch`;
  const hot = matchFocus(R.item, R.ctx.focus, {
    budget: ['cpu.max', 'quota', '配额', 'period', '周期'],
    lanes: ['线程', 'thread', '节流', 'throttle', 'cpu.stat'],
  });

  const kids = [
    s(
      'defs',
      null,
      s(
        'pattern',
        { id: hatch, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
        s('rect', { width: 6, height: 6, class: 'ka-model-hatch-bg' }),
        s('path', { d: 'M0 0V6', class: 'ka-model-hatch-line' })
      )
    ),
    g.text(12, 22, `cpu.max = "${m.cpuMax}"（${fmt(m.cores)} 核）`, {
      cls: 'ka-model-t-title ka-model-t-mono',
    }),
  ];

  // 配额余量折线：每周期开头补满，按可运行线程数线性消耗
  const by = (v) => budgetTop + budgetH - (budgetH * v) / p.quota;
  let d = '';
  for (let k = 0; k < 3; k += 1) {
    const t0 = k * p.period;
    const tEnd = m.throttled ? t0 + m.exhaust : t0 + p.period;
    const vEnd = m.throttled ? 0 : p.quota - p.threads * p.period;
    d += `${k === 0 ? 'M' : 'L'}${sx(t0)} ${by(p.quota)}L${sx(tEnd)} ${by(Math.max(0, vEnd))}`;
    if (m.throttled) d += `L${sx(t0 + p.period)} ${by(0)}`;
  }
  kids.push(g.text(x0 - 10, budgetTop + 12, '配额余量', { anchor: 'end', cls: 'ka-model-t-sub' }));
  kids.push(s('path', { d: `M${x0} ${by(0)}H${x1}`, class: 'ka-model-axis-faint' }));
  kids.push(s('path', { d, class: `ka-model-budget${hot === 'budget' ? ' ka-model-hot' : ''}`, fill: 'none' }));

  for (let i = 0; i < lanes; i += 1) {
    const y = laneTop + i * gap;
    kids.push(g.text(x0 - 10, y + laneH - 6, `线程 ${i + 1}`, { anchor: 'end', cls: 'ka-model-t-sub' }));
    for (let k = 0; k < 3; k += 1) {
      const t0 = k * p.period;
      kids.push(
        s('rect', {
          x: sx(t0),
          y,
          width: sx(t0 + m.share) - sx(t0),
          height: laneH,
          class: `ka-model-run${hot === 'lanes' ? ' ka-model-hot' : ''}`,
        })
      );
      if (m.throttled) {
        kids.push(
          s('rect', {
            x: sx(t0 + m.share),
            y,
            width: sx(t0 + p.period) - sx(t0 + m.share),
            height: laneH,
            fill: `url(#${hatch})`,
            class: 'ka-model-throttle',
          })
        );
      }
    }
  }
  // 周期边界与刻度
  for (let k = 0; k <= 3; k += 1) {
    const x = sx(k * p.period);
    kids.push(s('path', { d: `M${x} ${budgetTop - 4}V${axisY}`, class: 'ka-model-axis-tick' }));
    kids.push(
      g.text(x, axisY + 18, `${k * p.period}`, { anchor: 'middle', cls: 'ka-model-t-mono ka-model-t-sub' })
    );
  }
  kids.push(g.text(x0 - 10, axisY + 18, '时间 ms', { anchor: 'end', cls: 'ka-model-t-note' }));
  if (m.throttled) {
    const xe = sx(m.exhaust);
    kids.push(
      s('path', { d: `M${xe} ${budgetTop - 4}V${laneTop + lanes * gap - 6}`, class: 'ka-model-exhaust' })
    );
    kids.push(g.text(xe + 5, budgetTop + 8, `${fmt(m.exhaust)} ms 耗尽`, { cls: 'ka-model-t-bad' }));
  }
  // 单个请求（在线程 1 上运行）：从 0 到完成的墙钟区间
  kids.push(g.text(x0 - 10, reqY + 10, '单个请求', { anchor: 'end', cls: 'ka-model-t-sub' }));
  const xr = sx(Math.min(m.latency, span));
  kids.push(s('path', { d: `M${sx(0)} ${reqY + 5}H${xr}`, class: 'ka-model-req-line' }));
  kids.push(s('path', { d: `M${sx(0)} ${reqY - 1}v12`, class: 'ka-model-req-line' }));
  if (m.latency <= span) {
    kids.push(s('path', { d: `M${xr} ${reqY - 1}v12`, class: 'ka-model-req-line' }));
    const txt = `${p.work} ms CPU → 墙钟 ${fmt(m.latency)} ms`;
    if (!wide) kids.push(g.text(x0, reqY + 28, txt, { cls: 'ka-model-t-req' }));
    else {
      const right = xr + 8 + txt.length * 7 < x1;
      kids.push(
        g.text(right ? xr + 8 : xr - 8, reqY + 10, txt, {
          anchor: right ? 'start' : 'end',
          cls: 'ka-model-t-req',
        })
      );
    }
  } else {
    kids.push(s('path', { d: `M${x1 - 8} ${reqY}l8 5l-8 5`, class: 'ka-model-req-line' }));
    kids.push(
      g.text(
        wide ? x1 - 12 : x0,
        wide ? reqY - 6 : reqY + 28,
        `${p.work} ms CPU → 墙钟 ${fmt(m.latency)} ms，超出图示`,
        { anchor: wide ? 'end' : 'start', cls: 'ka-model-t-req' }
      )
    );
  }
  const label = `CPU 配额。每 ${p.period} ms 周期配额 ${p.quota} ms，${p.threads} 个可运行线程。${m.throttled ? `${fmt(m.exhaust)} ms 时耗尽，节流至周期结束` : '未耗尽，不节流'}。单个 ${p.work} ms 请求的墙钟时间为 ${fmt(m.latency)} ms。`;
  return g.root(W, Hh, label, kids);
}

export default {
  kind: 'cpu',
  title: 'CPU 配额周期',
  ids: ['cpu-quota'],
  previewText: { 'cpu.max = "20000 100000"（0.2 核）': 'cpu.max：对照条件' },
  previewLabels: ['配额余量', '线程 1', '单个请求', '时间 ms', '0', '100', '200', '300'],
  schema() {
    return {
      quota: oneOf(10, 20, 50, 100, 200, 400),
      period: oneOf(50, 100),
      threads: oneOf(1, 2, 4),
      work: oneOf(10, 50, 150),
    };
  },
  defaults() {
    return { quota: 20, period: 100, threads: 1, work: 50 };
  },
  lessonFrame(index, item) {
    const step = item.steps?.[index];
    if (!step || index > 4) return null;
    const captions = [
      '先确认使用 cgroup v1/v2 中哪套接口。曲线暂用 0.2 核作示意，本轮还没有负载样本。',
      '这份历史 0.2 核样本的计数取自约 5 秒窗口。曲线只画理想周期，请求耗时来自模型输入。',
      '先看 1 核基线，课堂读数取自 2 秒单线程样本。曲线只画理想周期，请求耗时来自模型输入。',
      '改到 0.2 核后，课堂记录了 21 个节流周期。曲线按完整周期简化，请求耗时来自模型输入。',
      '恢复到 1 核后，课堂记录的节流增量为零。曲线只画理想周期，请求耗时来自模型输入。',
    ];
    return {
      values: { quota: index === 2 || index === 4 ? 100 : 20, period: 100, threads: 1, work: 50 },
      caption: captions[index],
      schematic: index < 2,
      readouts: [
        [
          ['cgroup 接口', 'v1：quota / period；v2：cpu.max'],
          ['路径', '需结合挂载根与 Namespace'],
        ],
        [
          ['核当量', '0.2'],
          ['历史墙钟', '5.05 s'],
          ['历史节流周期', '51 / 51'],
          ['历史节流时间', '4024684812 ns'],
        ],
        [
          ['核当量', '1'],
          ['CPU 用户时间', '2.016603 s'],
          ['节流周期', '0 / 21'],
          ['节流时间', '0 μs'],
        ],
        [
          ['核当量', '0.2'],
          ['CPU 用户时间', '约 0.426671 s'],
          ['节流周期', '21 / 21'],
          ['节流时间', '1632851 μs'],
        ],
        [
          ['核当量', '1'],
          ['CPU 用户时间', '2.018397 s'],
          ['节流周期', '0 / 20'],
          ['清理', '全部样本组为空'],
        ],
      ][index].map(([label, value], i) => ({ k: `observation-${i}`, label, value, tone: 'blue' })),
    };
  },
  compute: cpuModel,
  say(p, m) {
    return m.throttled
      ? `每个周期在 ${fmt(m.exhaust)} ms 耗尽配额，请求用时 ${fmt(m.latency)} ms`
      : `未节流，请求用时 ${fmt(m.latency)} ms`;
  },
  render(R) {
    const m = R.state;
    const p = R.params;
    const controls = [
      R.seg(
        'quota',
        '配额（每周期 ms）',
        [10, 20, 50, 100, 200, 400].map((v) => ({ v, t: String(v) }))
      ),
      R.seg('period', '周期（ms）', [
        { v: 50, t: '50' },
        { v: 100, t: '100' },
      ]),
      R.seg('threads', '可运行线程', [
        { v: 1, t: '1' },
        { v: 2, t: '2' },
        { v: 4, t: '4' },
      ]),
      R.seg('work', '每次请求用 CPU（ms）', [
        { v: 10, t: '10' },
        { v: 50, t: '50' },
        { v: 150, t: '150' },
      ]),
    ];
    const readouts = [
      {
        k: 'cores',
        label: '配额折合核数',
        value: `${fmt(m.cores)} 核；需求 ${p.threads} 核`,
        tone: m.throttled ? 'amber' : 'green',
      },
      {
        k: 'exhaust',
        label: '配额何时耗尽',
        value: m.throttled ? `第 ${fmt(m.exhaust)} ms` : '不耗尽',
        tone: m.throttled ? 'red' : 'green',
      },
      {
        k: 'tpp',
        label: '每周期节流（各 CPU 累加）',
        value: `${fmt(m.throttledPerPeriod)} ms`,
        tone: m.throttled ? 'red' : 'gray',
      },
      {
        k: 'nr',
        label: '2 秒内 nr_throttled',
        value: `约 ${m.nrThrottled} / ${m.periods}`,
        tone: m.throttled ? 'red' : 'gray',
      },
      {
        k: 'usec',
        label: '2 秒内 throttled_usec',
        value: `约 ${m.throttledUsec}`,
        tone: m.throttled ? 'red' : 'gray',
      },
      {
        k: 'lat',
        label: `单个 ${p.work} ms 请求墙钟`,
        value: `${fmt(m.latency)} ms${m.latency > p.work ? `（×${(m.latency / p.work).toFixed(1)}）` : ''}`,
        tone: m.latency > p.work ? 'red' : 'green',
      },
    ];
    let extra;
    if (m.measured) {
      extra = h(
        'p',
        { class: 'ka-model-anchor' },
        h('b', { text: '对应实测' }),
        ' 2026-12-15 的 cgroup v2 单线程实测取了 2 秒，得到 Δnr_periods=21，Δnr_throttled=21，Δthrottled_usec=1632851。模型算出约 20 次与 1600000，差异来自窗口两端的不完整周期。'
      );
    } else if (m.baseline) {
      extra = h(
        'p',
        { class: 'ka-model-anchor' },
        h('b', { text: '对应实测' }),
        ' 2026-12-15 的 1 核基线测得 Δnr_throttled=0，Δthrottled_usec=0。'
      );
    } else {
      extra = h('p', { class: 'ka-model-note', text: '这组条件还没有实测样本，眼前的计数由模型算出。' });
    }
    if (R.projected) extra = null;
    return {
      wide: draw(R, 'w', m),
      narrow: draw(R, 'n', m),
      legend: legend([
        { tone: 'green', text: '线程运行' },
        { tone: 'red', text: '节流（斜线）' },
        { tone: 'blue', text: '剩余配额曲线' },
        { tone: 'amber', text: '一次请求的墙钟时间' },
      ]),
      controls,
      readouts,
      extra,
      boundary:
        '曲线和请求墙钟时间按理想条件计算。假设线程都为 CPU 密集型，各占一个 CPU，且没有其他争用。计算忽略 5 ms 本地运行时切片、跨 CPU 余量回收与 cpu.max.burst。节流时长仍按各 CPU 运行队列累加，课堂读数沿用原样本的窗口与计数。',
    };
  },
};
