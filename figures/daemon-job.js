// daemon-job：两个比例时间轴场景——（1）失败两次的 Job twice 实测退避时间轴（10s -> 20s -> 成功 -> 30s TTL 清理）；（2）CronJob 三种并发策略（Allow、Forbid、Replace）对照时间轴。
// 实测时刻取自课文 content/course/daemon-job.md（02:49:29.7 至 02:50:33.0，02:52:00 至 02:55:27）。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  job: {
    label: 'Job 退避与 TTL',
    steps: [
      {
        cut: 3.5,
        name: '02:49:29.7 Pod 1 (jqfg9) 启动 -> 31.4 失败，记失败 1 次',
        short: '1. Pod 1 失败，进入约 10 秒退避',
        say: '第一次运行在 02:49:31.4 退出失败。因为 restartPolicy: Never，旧 Pod 留着查日志；控制器先等第一轮约 10 秒退避。',
      },
      {
        cut: 15.0,
        name: '02:49:40.0（约 10 秒后）建 Pod 2 -> 42.4 又失败，退避翻倍到 20 秒',
        short: '2. Pod 2 失败，退避翻倍到 20 秒',
        say: '等约 10 秒后在 02:49:40.0 新建 twice-sb6s9，于 42.4 再次失败。失败计数升至 2，下次退避翻倍成 20 秒。',
      },
      {
        cut: 35.0,
        name: '02:50:00.0（约 20 秒后）建 Pod 3 -> 02.5 成功，03.5 Job Complete',
        short: '3. Pod 3 成功，Job Complete',
        say: '等约 20 秒后在 02:50:00.0 建出 twice-r8d8x，02:50:02.5 成功、03.5 Job 标记 Complete，进入 30 秒 TTL 倒计时。',
      },
      {
        cut: 65.0,
        name: '02:50:33.0（+30 秒 TTL）：Job 与全部三个 Pod 一并自动清理',
        short: '4. 30 秒 TTL 到期自动清理',
        say: '满 30 秒后，TTL 控制器在 02:50:33.0 自动删除 Job twice 及全部三个历史 Pod，etcd 不留积压。',
      },
    ],
  },
  cron: {
    label: 'CronJob 并发策略',
    steps: [
      {
        cut: 65,
        name: '第 1 分钟（02:53:00）：412 跑了 60 秒还没完，下一次点到了',
        short: '1. 02:53:00 第一次撞车',
        say: '每分钟触发、单次约跑 93 秒。02:53:00 撞车时：Allow 并发新起 413；Forbid 拦截等待；Replace 立刻杀掉 412 换 413。',
      },
      {
        cut: 125,
        name: '第 2 分钟（02:54:00）：Forbid 完后补起 413，Replace 再次杀旧',
        short: '2. 02:53:32 Forbid 补跑 413',
        say: 'Forbid 的 412 在约 02:53:32 跑完后立刻补起错过的 413。Replace 到 02:54:00 又把没跑完的 413 删掉换成 414。',
      },
      {
        cut: 210,
        name: '3 分钟汇总：Allow 堆 2 并发，Forbid 稳完 2 个，Replace 完成 0 个',
        short: '3. 三分钟汇总：Replace 0 完成',
        say: '到 02:55:27：Allow 完 2 个正并发 2 个；Forbid 完 2 个并跳过 414 跑 415；Replace 每次活不到 90 秒，一个也没做完。',
      },
    ],
  },
};

export const init = () => ({ mode: 'job', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'job';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

function textW(str, z) {
  return [...str].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e00 ? z : z * 0.64), 0);
}
function fitLabel(w, z, full, short = '') {
  if (full && textW(full, z) + 8 <= w) return full;
  if (short && textW(short, z) + 8 <= w) return short;
  return '';
}

export default function mount(host, ctx = {}) {
  css('daemon-job', '.fig-daemon-job.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-daemon-job.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-daemon-job.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'daemon-job', {
    label: 'Job 失败指数退避与 TTL 清理时间轴，以及 CronJob 三种并发策略对比',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('场景', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'job', (m) => {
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
    draw(false);
  });

  function drawJob(W, N, v) {
    const span = 65;
    const col = v.cut >= 33 ? 'var(--ok)' : 'var(--bad)';
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: col, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const x0 = N ? 62 : 128, x1 = W - 10;
    const sx = (t) => x0 + ((x1 - x0) * Math.min(span, Math.max(0, t))) / span;
    const cutX = sx(v.cut);
    const lh = 32, gap = 12, top = 46;
    const lanes = [
      N ? 'Pod 1' : 'Pod 1 (jqfg9)',
      N ? 'Pod 2' : 'Pod 2 (sb6s9)',
      N ? 'Pod 3' : 'Pod 3 (r8d8x)',
      N ? 'Job' : 'Job twice',
    ];
    const bot = top + lanes.length * (lh + gap);

    lanes.forEach((lb, i) => {
      const y = top + i * (lh + gap);
      o += txt(0, y + lh / 2 + 4, lb, 's', { f: 'var(--ink)', w: 600, z: N ? 10.5 : 12 });
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh}" fill="var(--sea)" stroke="var(--rule)"/>`;
    });

    const fz = N ? 9 : 10.5;
    const bar = (laneIdx, tA, tB, fill, stroke, fullLb, shortLb, textCol, hatch) => {
      if (v.cut <= tA) return '';
      const a = sx(tA), b = sx(Math.min(tB, v.cut)), w = Math.max(4, b - a);
      const y = top + laneIdx * (lh + gap) + 3;
      let r = `<rect x="${a}" y="${y}" width="${w}" height="${lh - 6}" fill="${hatch ? f.hatch : fill}" stroke="${stroke}" stroke-width="1.3"/>`;
      const lb = fitLabel(w, fz, fullLb, shortLb);
      if (lb) {
        r += txt(a + w / 2, y + (lh - 6) / 2 + 4, lb, 's', { a: 'middle', f: textCol, w: 600, z: fz });
      }
      return r;
    };

    // Pod 1
    o += bar(0, 0, 1.7, 'var(--bad)', 'var(--bad)', '', '', 'var(--bad)');
    o += bar(0, 1.7, 63.3, 'var(--shoal)', 'var(--ink-3)', N ? 'Failed 留日志' : 'Failed（保留日志至 TTL 清理）', 'Failed', 'var(--ink-2)');

    // Pod 2
    o += bar(1, 1.7, 10.3, 'var(--shoal)', 'var(--warn)', N ? '~10s' : '~10s 退避', '10s', 'var(--warn)', true);
    o += bar(1, 10.3, 12.7, 'var(--bad)', 'var(--bad)', '', '', 'var(--bad)');
    o += bar(1, 12.7, 63.3, 'var(--shoal)', 'var(--ink-3)', N ? 'Failed 留日志' : 'Failed（保留日志至 TTL 清理）', 'Failed', 'var(--ink-2)');

    // Pod 3
    o += bar(2, 12.7, 30.3, 'var(--shoal)', 'var(--warn)', N ? '~20s 退避' : '~20s 退避（翻倍）', '~20s', 'var(--warn)', true);
    o += bar(2, 30.3, 32.8, 'var(--ok)', 'var(--ok)', '', '', 'var(--ok)');
    o += bar(2, 32.8, 63.3, 'var(--route-wash)', 'var(--ok)', N ? 'Succeeded' : 'Succeeded（成功 1 次）', 'OK', 'var(--ok)');

    // Job 状态
    o += bar(3, 0, 12.7, 'var(--shoal)', 'var(--bad)', '失败=1', '败1', 'var(--bad)');
    o += bar(3, 12.7, 33.8, 'var(--shoal)', 'var(--bad)', N ? '失败=2' : '失败=2（退避中）', '败2', 'var(--bad)');
    o += bar(3, 33.8, 63.3, 'var(--route-wash)', 'var(--ok)', N ? 'Complete · 30s TTL' : 'Complete · 30s TTL 倒计时', 'Complete', 'var(--ok)');
    if (v.cut >= 63.3) {
      o += `<circle data-hot cx="${sx(63.3)}" cy="${top + 3 * (lh + gap) + lh / 2}" r="5.5" fill="var(--route)"/>`;
      o += txt(sx(63.3) - 8, top + 3 * (lh + gap) - 3, '已清理', 's', { a: 'end', f: 'var(--route)', w: 600, z: N ? 9 : 10 });
    }

    // 窄屏省去过近的 49:40 刻度，避免与 49:29 粘在一起
    const ticks = N
      ? [[0, '49:29'], [30.3, '50:00'], [63.3, '50:33']]
      : [[0, '49:29.7'], [10.3, '49:40 (+10s)'], [30.3, '50:00 (+20s)'], [63.3, '50:33 (+30s TTL)']];
    ticks.forEach(([t, lb], i) => {
      const x = sx(t);
      o += `<line x1="${x}" y1="${top - 4}" x2="${x}" y2="${bot}" stroke="var(--ink-3)" stroke-dasharray="2 4"/>`;
      o += txt(x, bot + 15, lb, 's', { a: i === 0 ? 'start' : (i === ticks.length - 1 ? 'end' : 'middle'), f: 'var(--ink-2)', z: N ? 9 : 10.5 });
    });

    o += `<line data-hot x1="${cutX}" y1="${top - 8}" x2="${cutX}" y2="${bot + 2}" stroke="var(--route)" stroke-width="2"/>`;
    f.draw(o, bot + 28);
  }

  function drawCron(W, N, v) {
    const span = 210;
    const col = v.cut >= 200 ? 'var(--route)' : 'var(--ink)';
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: col, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const x0 = N ? 62 : 112, x1 = W - 10;
    const sx = (t) => x0 + ((x1 - x0) * Math.min(span, Math.max(0, t))) / span;
    const cutX = sx(v.cut);
    const lh = 48, gap = 12, top = 46;
    const lanes = [
      { lb: 'Allow', sub: N ? '允许并发' : '允许并发 (默认)' },
      { lb: 'Forbid', sub: N ? '完后补最近' : '禁止并发 (完后补)' },
      { lb: 'Replace', sub: N ? '到点杀旧' : '到点杀旧 (0 完成)' },
    ];
    const bot = top + lanes.length * (lh + gap);

    lanes.forEach((ln, i) => {
      const y = top + i * (lh + gap);
      o += txt(0, y + 19, ln.lb, 'm', { f: 'var(--ink)', w: 600, z: N ? 11 : 12.5 });
      o += txt(0, y + 36, ln.sub, 's', { f: 'var(--ink-2)', z: N ? 9 : 10.5 });
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh}" fill="var(--sea)" stroke="var(--rule)"/>`;
    });

    const fz = N ? 8.5 : 10;
    const jobBar = (laneIdx, subRow, tA, tB, state, fullLb, shortLb) => {
      if (v.cut <= tA) return '';
      const end = Math.min(tB, v.cut);
      const a = sx(tA), b = sx(end), w = Math.max(4, b - a);
      const yBase = top + laneIdx * (lh + gap);
      const h = subRow === 'full' ? lh - 10 : 18;
      const y = subRow === 'full' ? yBase + 5 : (subRow === 0 ? yBase + 4 : yBase + 25);
      const finished = state !== 'run' && end >= tB;
      const stroke = state === 'kill' && finished ? 'var(--bad)' : state === 'ok' && finished ? 'var(--ok)' : 'var(--route)';
      const fill = state === 'kill' && finished ? 'var(--shoal)' : state === 'ok' && finished ? 'var(--route-wash)' : 'var(--shoal)';
      let r = `<rect x="${a}" y="${y}" width="${w}" height="${h}" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="1.3"${state === 'kill' && finished ? ' stroke-dasharray="3 2"' : ''}/>`;
      const lb = finished
        ? fitLabel(w, fz, fullLb, shortLb)
        : fitLabel(w, fz, N ? shortLb : `${shortLb} 运行中`, shortLb);
      if (lb) {
        r += txt(a + w / 2, y + h / 2 + 3.5, lb, 's', { a: 'middle', f: stroke, w: 600, z: fz });
      }
      if (state === 'kill' && finished) {
        r += `<line x1="${b - 4}" y1="${y + h / 2 - 4}" x2="${b + 4}" y2="${y + h / 2 + 4}" stroke="var(--bad)" stroke-width="2"/>`;
        r += `<line x1="${b + 4}" y1="${y + h / 2 - 4}" x2="${b - 4}" y2="${y + h / 2 + 4}" stroke="var(--bad)" stroke-width="2"/>`;
      }
      return r;
    };

    // Allow
    o += jobBar(0, 0, 0, 93, 'ok', '412 (93s)', '412');
    o += jobBar(0, 1, 60, 153, 'ok', '413 (93s)', '413');
    o += jobBar(0, 0, 120, 210, 'run', '414', '414');
    o += jobBar(0, 1, 180, 210, 'run', '415', '415');

    // Forbid
    o += jobBar(1, 'full', 0, 92, 'ok', N ? '412 完' : '412 Complete (92s)', '412');
    o += jobBar(1, 'full', 92, 186, 'ok', N ? '413 补跑完' : '413 补跑 Complete (94s)', '413');
    o += jobBar(1, 'full', 186, 210, 'run', '415', '415');

    // Replace
    o += jobBar(2, 'full', 0, 60, 'kill', N ? '412 杀' : '412 被杀', '412');
    o += jobBar(2, 'full', 60, 120, 'kill', N ? '413 杀' : '413 被杀', '413');
    o += jobBar(2, 'full', 120, 180, 'kill', N ? '414 杀' : '414 被杀', '414');
    o += jobBar(2, 'full', 180, 210, 'run', '415', '415');

    [[0, '02:52 (412)'], [60, '02:53 (413)'], [120, '02:54 (414)'], [180, '02:55 (415)']].forEach(([t, lb], i) => {
      const x = sx(t);
      o += `<line x1="${x}" y1="${top - 4}" x2="${x}" y2="${bot}" stroke="var(--ink-3)" stroke-dasharray="2 4"/>`;
      o += txt(x, bot + 15, N ? lb.slice(0, 5) : lb, 's', { a: i === 0 ? 'start' : 'middle', f: 'var(--ink-2)', z: N ? 9.5 : 10.5 });
    });

    o += `<line data-hot x1="${cutX}" y1="${top - 8}" x2="${cutX}" y2="${bot + 2}" stroke="var(--route)" stroke-width="2"/>`;
    f.draw(o, bot + 28);
  }

  function draw(hot) {
    const N = !f.wide;
    const W = f.W;
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (v.mode === 'job') drawJob(W, N, v);
    else drawCron(W, N, v);
    if (hot) {
      f.svg.querySelectorAll('[data-hot]').forEach((el) => {
        f.anim(el, [{ opacity: 0.25, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 380 });
      });
    }
  }

  draw(false);
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
