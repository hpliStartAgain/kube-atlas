// probes：按实测时刻画横向比例时间轴：冻住与解冻六条泳道、慢启动双轨对照、删除时摘流与停进程并行、存活探针误查 db。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  freeze: {
    label: '冻住与解冻',
    steps: [
      {
        name: '22:38:15.131 冻住进程，集群还没发现',
        cut: 4.8,
        say: '22:38:15.131 给 notes-a 发了 kill -STOP。进程已经不动了，但探针失败还没凑满 3 次，Ready 仍是 True，分给它的请求全部超时。',
      },
      {
        name: '22:38:21.000 第 3 次失败，42 毫秒完成摘流',
        cut: 11.5,
        say: '冻住 5.87 秒后第 3 次探针失败，Pod Ready 变为 False；1 毫秒后名单更新，42 毫秒后 iptables 摘干净，之后 22 次请求全部 200。',
      },
      {
        name: '22:38:28.572 解冻，1 次成功即刻恢复',
        cut: 16.0,
        say: '22:38:28.572 解冻 notes-a。因为 successThreshold 是 1，29.000 探针成功一次，25 毫秒内就重新加回转发规则。',
      },
    ],
  },
  startup: {
    label: '慢启动对照',
    steps: [
      {
        name: '第 10 秒：slow-1 刚加载一半就被杀掉',
        cut: 12,
        say: '应用加载需要 20 秒。slow-1 只配了存活探针（每 3 秒一次、失败 3 次），不到 10 秒就被杀掉重启；slow-2 有启动探针，还在加载。',
      },
      {
        name: '第 22 秒：slow-2 加载完成，slow-1 再次被杀',
        cut: 24,
        say: '第 20 秒 slow-2 加载完成，启动探针通过，存活探针这时才开始问；同一时刻 slow-1 已经第二次被杀，又得从头加载。',
      },
      {
        name: '第 45 秒：slow-1 第 3 次重启，slow-2 零重启',
        cut: 45,
        say: '第三次被杀以后，slow-1 先在 BackOff 里等了约 12 秒，才第 3 次重启，又从头开始加载。slow-2 一次也没有重启。',
      },
    ],
  },
  delete: {
    label: '删除 Pod 赛跑',
    steps: [
      {
        name: '22:39:53.267 发出 delete，两条线同时起跑',
        cut: 0.6,
        say: '执行 kubectl delete 后，控制面摘流量与节点停进程不是一前一后，而是从 53.267 这一刻同时出发。',
      },
      {
        name: '0.16 秒摘完转发规则，preStop 仍在缓冲',
        cut: 3.0,
        say: '0.10 秒时 EndpointSlice 标出 terminating，0.16 秒时 iptables 已摘除 notes-c；此时容器还在执行 5 秒 preStop 休眠，没关监听端口。',
      },
      {
        name: '5.10 秒后才收到 SIGTERM，随后退出',
        cut: 6.4,
        say: '直到 58.367 进程才收到 SIGTERM，3 毫秒后打印 bye 退出。如果没有这 5 秒，进程会马上关掉端口，而规则还没摘完，仍有请求送过来。',
      },
    ],
  },
  avalanche: {
    label: '误查 db 连锁重启',
    steps: [
      {
        name: '22:40:18 冻住 db，10 秒后三份一起重启',
        cut: 13,
        say: '三份 notes 的存活探针都去查同一个 db。db 冻住 10 秒后，三份同时连续失败、在 40:28 一起重启。',
      },
      {
        name: '20 秒时三份全部掉进 CrashLoopBackOff',
        cut: 30,
        say: '重启 notes 治不好卡住的 db。到 40:38 时，三份 notes 全部陷入 CrashLoopBackOff，整个服务没有了可用后端。',
      },
      {
        name: 'db 恢复 16 秒后，仍有副本卡在退避里',
        cut: 61,
        say: '退避结束后，notes 一启动又被杀。41:03 解冻 db，两份留了下来；中间那份刚又被杀，到 41:19 还在等退避。存活探针不要去查外部依赖。',
      },
    ],
  },
};

export const init = () => ({ mode: 'freeze', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'freeze';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('probes', '.fig-probes.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-probes.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-probes.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'probes', { label: '探针、慢启动、优雅退出与误查外部依赖的时间轴', render: draw, onSay: ctx.onSay });

  f.seg('场景', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'freeze', (m) => {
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

  function drawFreeze(W, N, v) {
    // 时间轴 0 .. 16s 对应 22:38:14.0 .. 22:38:30.0
    const x0 = N ? 66 : 112, x1 = W - 10, span = 16;
    const sx = (t) => x0 + ((x1 - x0) * Math.min(span, Math.max(0, t))) / span;
    const cutX = sx(v.cut);
    const lh = N ? 24 : 26, gap = 8, top = 46;
    const lanes = [
      N ? '进程' : '进程状态',
      N ? '探针' : '探针提问',
      'Pod Ready',
      N ? '名单' : 'EndpointSlice',
      N ? '规则' : '转发规则',
      N ? '请求' : '请求结果',
    ];
    let o = txt(0, 20, v.name, 'h', { f: v.step === 2 ? 'var(--ok)' : 'var(--route)', z: N ? 13.5 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // 关键竖向参考线：1.131 冻住, 7.000 摘流, 14.572 解冻
    const tStop = 1.131, tOff = 7.0, tCont = 14.572, tOn = 15.0;
    const bot = top + lanes.length * (lh + gap);

    lanes.forEach((lb, i) => {
      const y = top + i * (lh + gap);
      o += txt(0, y + lh / 2 + 4, lb, 's', { f: 'var(--ink)', w: 600, z: N ? 11 : 12 });
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh}" fill="var(--sea)" stroke="var(--rule)"/>`;
    });

    const segBar = (lane, a, b, fill, label, textCol = 'var(--ink)') => {
      if (a >= v.cut) return '';
      const bb = Math.min(b, v.cut);
      const y = top + lane * (lh + gap) + 2, xA = sx(a), xB = sx(bb), w = Math.max(2, xB - xA);
      let s1 = `<rect x="${xA}" y="${y}" width="${w}" height="${lh - 4}" fill="${fill}"/>`;
      if (label && w > (N ? 36 : 56)) s1 += txt(xA + w / 2, y + (lh - 4) / 2 + 4, label, 's', { a: 'middle', f: textCol, w: 600, z: N ? 10 : 11 });
      return s1;
    };

    // 泳道 0：进程状态
    o += segBar(0, 0, tStop, 'var(--ok)', '');
    o += segBar(0, tStop, tCont, f.hatch, N ? '冻住 T' : '冻住 T（前 5.87s 仍接流）', 'var(--bad)');
    o += segBar(0, tCont, 16, 'var(--ok)', '');

    // 泳道 1：探针提问（每 2s 一次）
    const probes = [
      [0.4, true, '通'],
      [3.0, false, '1'],
      [5.0, false, '2'],
      [7.0, false, '3'],
      [9.0, false, ''],
      [11.0, false, ''],
      [13.0, false, ''],
      [15.0, true, '通'],
    ];
    const py1 = top + 1 * (lh + gap) + lh / 2;
    probes.forEach(([t, ok, lb]) => {
      if (t > v.cut) return;
      const cx = sx(t), col = ok ? 'var(--ok)' : 'var(--bad)';
      o += `<circle cx="${cx}" cy="${py1}" r="${N ? 6 : 7}" fill="${col}"/>`;
      if (lb) o += txt(cx, py1 + 3.5, lb, 's', { a: 'middle', f: 'var(--sea)', w: 600, z: 9.5 });
    });

    // 泳道 2：Pod Ready
    o += segBar(2, 0, tOff, 'var(--ok)', 'True', 'var(--sea)');
    o += segBar(2, tOff, tOn, 'var(--bad)', 'False', 'var(--sea)');
    o += segBar(2, tOn, 16, 'var(--ok)', '');

    // 泳道 3：EndpointSlice 名单（+1ms）
    o += segBar(3, 0, 7.001, 'var(--ok)', N ? 'a, b' : 'notes-a, notes-b', 'var(--sea)');
    o += segBar(3, 7.001, 15.003, 'var(--route-wash)', N ? '仅 b' : '仅 notes-b (+1ms)', 'var(--route)');
    o += segBar(3, 15.003, 16, 'var(--ok)', '');

    // 泳道 4：转发规则（+42ms）
    o += segBar(4, 0, 7.042, 'var(--ok)', N ? 'a, b' : '101 + 153', 'var(--sea)');
    o += segBar(4, 7.042, 15.025, 'var(--route-wash)', N ? '仅 b' : '仅 153 (+42ms)', 'var(--route)');
    o += segBar(4, 15.025, 16, 'var(--ok)', '');

    // 泳道 5：请求结果
    o += segBar(5, 0, tStop, 'var(--ok)', '');
    o += segBar(5, tStop, 7.042, f.hatch, N ? '5 次超时' : '5 次 000 + 14 次 200', 'var(--bad)');
    o += segBar(5, 7.042, 16, 'var(--ok)', N ? '全 200' : '22 次全 200', 'var(--sea)');

    // 刻度与实测时间标注
    const marks = N
      ? [[tStop, '15.1'], [tOff, '21.0'], [tCont, '28.6']]
      : [[tStop, '22:38:15.1 冻住'], [tOff, '22:38:21.0 摘流'], [tCont, '22:38:28.6 解冻']];
    marks.forEach(([t, lb], i) => {
      const x = sx(t);
      o += `<line x1="${x}" y1="${top - 4}" x2="${x}" y2="${bot}" stroke="var(--ink-3)" stroke-dasharray="3 3"/>`;
      o += txt(x, bot + 16, lb, 's', { a: i === 2 ? 'end' : (i === 0 ? 'start' : 'middle'), f: 'var(--ink-2)', z: N ? 10.5 : 11.5 });
    });

    // 当前推进游标
    o += `<line data-cur x1="${cutX}" y1="${top - 8}" x2="${cutX}" y2="${bot + 2}" stroke="var(--route)" stroke-width="2"/>`;

    f.draw(o, bot + 28);
  }

  function drawStartup(W, N, v) {
    const x0 = N ? 62 : 104, x1 = W - 10, span = 45;
    const sx = (t) => x0 + ((x1 - x0) * Math.min(span, Math.max(0, t))) / span;
    const cutX = sx(v.cut);
    const lh = 34, gap = 18, top = 66;
    const rows = [
      { lb: 'slow-1', sub: '无启动探针' },
      { lb: 'slow-2', sub: '有启动探针' },
    ];
    let o = txt(0, 20, v.name, 'h', { f: 'var(--route)', z: N ? 13.5 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const bot = top + rows.length * (lh + gap);
    rows.forEach((r, i) => {
      const y = top + i * (lh + gap);
      o += txt(0, y + 15, r.lb, 'm', { w: 600, z: N ? 12 : 13 });
      o += txt(0, y + 30, r.sub, 's', { f: 'var(--ink-2)', z: N ? 10 : 11 });
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh}" fill="var(--sea)" stroke="var(--rule)"/>`;
    });

    // 20s 加载完成线
    const x20 = sx(20);
    o += `<line x1="${x20}" y1="${top - 20}" x2="${x20}" y2="${bot}" stroke="var(--ok)" stroke-dasharray="4 3"/>`;
    o += txt(x20, top - 24, '加载需 20 秒', 's', { a: 'middle', f: 'var(--ok)' });

    const bar = (row, a, b, fill, lb, tc = 'var(--ink)') => {
      if (a >= v.cut) return '';
      const bb = Math.min(b, v.cut), y = top + row * (lh + gap) + 3;
      const xA = sx(a), w = Math.max(2, sx(bb) - xA);
      let s1 = `<rect x="${xA}" y="${y}" width="${w}" height="${lh - 6}" fill="${fill}"/>`;
      const est = lb ? [...lb].reduce((ac, ch) => ac + (ch.charCodeAt(0) > 127 ? 11 : 6.8), 0) : 0;
      if (lb && w >= est + 10) s1 += txt(xA + w / 2, y + (lh - 6) / 2 + 4, lb, 's', { a: 'middle', f: tc, w: 600, z: N ? 10 : 11 });
      return s1;
    };

    // slow-1：每次加载约 9 秒就被杀；第三次之后退避到 41 秒才再启动（实测 14:39:28 启动，即第 41 秒）
    o += bar(0, 0, 9, 'var(--route-wash)', N ? '加载' : '加载中', 'var(--route)');
    o += bar(0, 10, 19, 'var(--route-wash)', N ? '重启1' : '重启再加载', 'var(--route)');
    o += bar(0, 20, 29, 'var(--route-wash)', N ? '重启2' : '重启再加载', 'var(--route)');
    o += bar(0, 29.4, 41, f.hatch, N ? 'BackOff' : 'BackOff 退避', 'var(--bad)');
    o += bar(0, 41, 45, 'var(--route-wash)', '重启3', 'var(--route)');
    [9, 19, 29].forEach((tk) => {
      if (tk <= v.cut) {
        const x = sx(tk), y = top + lh / 2;
        o += `<circle cx="${x}" cy="${y}" r="5" fill="var(--bad)"/>`;
        o += txt(x, top - 3, '杀', 's', { a: 'middle', f: 'var(--bad)', w: 600, z: 10 });
      }
    });

    // slow-2：0-20 启动探针护航加载，20-45 存活探针接管平稳运行
    o += bar(1, 0, 20, 'var(--route-wash)', N ? '启动探针护航 20s' : '启动探针宽限期（存活探针挂起）', 'var(--route)');
    o += bar(1, 20, 45, 'var(--ok)', N ? '0 次重启运行' : '加载完成 · 存活探针接管（0 次重启）', 'var(--sea)');

    // 底部时间刻度
    [0, 10, 20, 30, 45].forEach((t) => {
      const x = sx(t);
      o += txt(x, bot + 14, `${t}s`, 's', { a: t === 0 ? 'start' : (t === 45 ? 'end' : 'middle'), f: 'var(--ink-2)' });
    });
    o += `<line data-cur x1="${cutX}" y1="${top - 6}" x2="${cutX}" y2="${bot}" stroke="var(--route)" stroke-width="2"/>`;
    f.draw(o, bot + 26);
  }

  function drawDelete(W, N, v) {
    // 0 .. 6.4s 对应 22:39:53.267 .. 22:39:59.667
    const x0 = N ? 68 : 134, x1 = W - 10, span = 6.4;
    const sx = (t) => x0 + ((x1 - x0) * Math.min(span, Math.max(0, t))) / span;
    const cutX = sx(v.cut);
    const lh = 34, gap = 22, top = 54;
    const bot = top + 2 * lh + gap;

    let o = txt(0, 20, v.name, 'h', { f: 'var(--route)', z: N ? 13.5 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const tracks = [
      [N ? '摘流量' : '线 1 控制面', 'EndpointSlice / 规则'],
      [N ? '停进程' : '线 2 节点', 'preStop / SIGTERM'],
    ];
    tracks.forEach(([t, sub], i) => {
      const y = top + i * (lh + gap);
      o += txt(0, y + 15, t, 's', { f: 'var(--ink)', w: 600, z: N ? 11.5 : 12.5 });
      o += txt(0, y + 30, N ? '' : sub, 's', { f: 'var(--ink-2)', z: 10.5 });
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh}" fill="var(--sea)" stroke="var(--rule)"/>`;
    });

    // 起点 delete 竖线
    o += `<line x1="${x0}" y1="${top - 10}" x2="${x0}" y2="${bot + 4}" stroke="var(--route)" stroke-width="2"/>`;
    o += txt(x0 + 4, top - 14, '53.267 delete', 's', { f: 'var(--route)', w: 600 });

    const bar = (row, a, b, fill, lb, tc = 'var(--ink)') => {
      if (a >= v.cut) return '';
      const bb = Math.min(b, v.cut), y = top + row * (lh + gap) + 3;
      const xA = sx(a), w = Math.max(3, sx(bb) - xA);
      let s1 = `<rect x="${xA}" y="${y}" width="${w}" height="${lh - 6}" fill="${fill}"/>`;
      const est = lb ? [...lb].reduce((ac, ch) => ac + (ch.charCodeAt(0) > 127 ? 11.5 : 7), 0) : 0;
      if (lb && w >= est + 12) s1 += txt(xA + w / 2, y + (lh - 6) / 2 + 4, lb, 's', { a: 'middle', f: tc, w: 600, z: N ? 10 : 11 });
      return s1;
    };

    // 上路：0..0.16s 摘流，0.16..6.4 已无新流量进入
    o += bar(0, 0, 0.16, 'var(--bad)', '');
    o += bar(0, 0.16, 6.03, 'var(--ok)', N ? '0.16s 已摘流，不再派新请求' : '0.16s 规则已删干净，不再派新请求', 'var(--sea)');

    // 下路：0..5.10s preStop 休眠缓冲，5.10s SIGTERM 退出
    o += bar(1, 0, 5.10, 'var(--route-wash)', N ? 'preStop 睡 5 秒缓冲' : 'preStop 休眠 5 秒（继续处理在途请求）', 'var(--route)');
    o += bar(1, 5.10, 6.03, 'var(--land)', N ? '退出' : '58.37 bye', 'var(--ink)');

    if (v.cut >= 5.10) {
      const xSig = sx(5.10);
      o += `<line x1="${xSig}" y1="${top + lh + gap - 6}" x2="${xSig}" y2="${bot + 4}" stroke="var(--bad)" stroke-width="1.6"/>`;
      o += txt(xSig, bot + 16, N ? '58.37 SIGTERM' : '58.367 SIGTERM → bye', 's', { a: 'end', f: 'var(--bad)', w: 600 });
    }
    o += txt(sx(0.16), bot + 16, '+0.16s 摘完', 's', { a: 'start', f: 'var(--ok)' });

    o += `<line data-cur x1="${cutX}" y1="${top - 6}" x2="${cutX}" y2="${bot}" stroke="var(--route)" stroke-width="2"/>`;
    f.draw(o, bot + 28);
  }

  function drawAvalanche(W, N, v) {
    // 0 .. 61s 对应 22:40:18 .. 22:41:19
    const x0 = N ? 62 : 96, x1 = W - 10, span = 61;
    const sx = (t) => x0 + ((x1 - x0) * Math.min(span, Math.max(0, t))) / span;
    const cutX = sx(v.cut);
    const lh = 26, gap = 10, top = 46;
    const lanes = ['db', 'notes-1', 'notes-2', 'notes-3'];
    const bot = top + lanes.length * (lh + gap);

    let o = txt(0, 20, v.name, 'h', { f: v.step >= 1 ? 'var(--bad)' : 'var(--route)', z: N ? 13.5 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    lanes.forEach((lb, i) => {
      const y = top + i * (lh + gap);
      o += txt(0, y + lh / 2 + 4, lb, 'm', { w: 600, z: N ? 11.5 : 12.5 });
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh}" fill="var(--sea)" stroke="var(--rule)"/>`;
    });

    const bar = (row, a, b, fill, lb, tc = 'var(--ink)') => {
      if (a >= v.cut) return '';
      const bb = Math.min(b, v.cut), y = top + row * (lh + gap) + 2;
      const xA = sx(a), w = Math.max(2, sx(bb) - xA);
      let s1 = `<rect x="${xA}" y="${y}" width="${w}" height="${lh - 4}" fill="${fill}"/>`;
      const est = lb ? [...lb].reduce((ac, ch) => ac + (ch.charCodeAt(0) > 127 ? 11 : 6.8), 0) : 0;
      if (lb && w >= est + 8) s1 += txt(xA + w / 2, y + (lh - 4) / 2 + 4, lb, 's', { a: 'middle', f: tc, w: 600, z: N ? 10 : 11 });
      return s1;
    };

    // db：0..45s 冻住，45..61s 恢复
    o += bar(0, 0, 45, f.hatch, 'db 冻住 45 秒', 'var(--bad)');
    o += bar(0, 45, 61, 'var(--ok)', '恢复', 'var(--sea)');

    // 3 份 notes（每 5 秒取样）：10..20 重启 1、2 -> 20..35 CrashLoopBackOff -> 35..45 重启 3、4 -> 45 以后 1、3 运行，2 又在退避
    [1, 2, 3].forEach((r) => {
      o += bar(r, 0, 10, 'var(--route-wash)', N ? '' : '探针失败', 'var(--route)');
      o += bar(r, 10, 20, 'var(--bad)', N ? '重启' : '重启1→2', 'var(--sea)');
      o += bar(r, 20, 35, f.hatch, N ? '退避' : 'CrashLoopBackOff', 'var(--bad)');
      o += bar(r, 35, 45, 'var(--bad)', N ? '重启' : '重启3→4', 'var(--sea)');
      if (r === 2) o += bar(r, 45, 61, f.hatch, N ? '退避' : 'CrashLoopBackOff', 'var(--bad)');
      else o += bar(r, 45, 61, 'var(--ok)', '1/1', 'var(--sea)');
    });

    const marks = N
      ? [[0, '40:18'], [20, '40:38'], [45, '41:03'], [61, '41:19']]
      : [[0, '40:18 db冻住'], [10, '40:28 重启1'], [20, '40:38 全崩溃'], [45, '41:03 db恢复'], [61, '41:19']];
    marks.forEach(([t, lb], i) => {
      const x = sx(t);
      o += `<line x1="${x}" y1="${top - 4}" x2="${x}" y2="${bot}" stroke="var(--ink-3)" stroke-dasharray="2 4"/>`;
      o += txt(x, bot + 16, lb, 's', { a: i === 0 ? 'start' : (i === marks.length - 1 ? 'end' : 'middle'), f: 'var(--ink-2)', z: N ? 10 : 11 });
    });
    o += `<line data-cur x1="${cutX}" y1="${top - 6}" x2="${cutX}" y2="${bot}" stroke="var(--route)" stroke-width="2"/>`;
    f.draw(o, bot + 28);
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, v = view(s);
    if (v.mode === 'startup') drawStartup(W, N, v);
    else if (v.mode === 'delete') drawDelete(W, N, v);
    else if (v.mode === 'avalanche') drawAvalanche(W, N, v);
    else drawFreeze(W, N, v);

    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (hot) {
      const el = f.svg.querySelector('[data-cur]');
      if (el) f.anim(el, [{ opacity: 0.2 }, { opacity: 1 }], { duration: 360 });
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
