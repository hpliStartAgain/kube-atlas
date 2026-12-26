// rollout：三个场景——（1）按实测时刻画新旧两个 ReplicaSet 副本数此消彼长，标出总数上限 5、可用下限 3；（2）退出时请求落点时间线（示意，对比有 preStop 与无 preStop）；（3）坏版本 v3 卡在新 2 旧 3。
// 实测时刻与读数取自课文 content/course/rollout.md（03:04:38.8 至 03:04:57.0；进展期限实验 20 秒，默认 600 秒）。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  normal: {
    label: '正常滚动发布',
    steps: [
      {
        idx: 0,
        name: '03:04:38.8 发布前：旧 4 个全部可用，新 0 个',
        short: '1. 04:38.8 旧 4 新 0',
        say: '4 副本默认 25% 策略定下两条红线：总数最多 5，可用最少 3。发布前旧 ReplicaSet 稳稳跑着 4 个第一版。',
      },
      {
        idx: 1,
        name: '03:04:41.4 第一波：旧减到 3、新加到 2，顶满两条红线',
        short: '2. 04:41.4 顶上限 5 压下限 3',
        say: '控制器先新加 1、旧减 1、新再加 1，合计到 5、可用到 3。之后约 12 秒不动，等新 Pod 就绪并稳过 3 秒。',
      },
      {
        idx: 2,
        name: '03:04:53.0 新版 1 个可用：旧减到 2，新加到 3',
        short: '3. 04:53.0 旧 2 新 3',
        say: '首个新 Pod 稳过 3 秒变为可用，按 5 − 3 − 1 = 1 旧的减到 2，新的顺势加到 3。',
      },
      {
        idx: 3,
        name: '03:04:54.0 新版 2 个可用：旧减到 1，新加到 4',
        short: '4. 04:54.0 旧 1 新 4',
        say: '第 2 个新 Pod 变为可用，旧的减到 1、新的加满 4。全程合计从未超过 5，可用从未低于 3。',
      },
      {
        idx: 4,
        name: '03:04:57.0 新版 4 个全可用：旧的清零，发布完成',
        short: '5. 04:57.0 新 4 旧 0 完成',
        say: '四个新副本全部稳过 3 秒成为可用，最后一个旧副本缩为 0，发布完成。',
      },
    ],
  },
  grace: {
    label: '退出时请求去向',
    steps: [
      {
        idx: 0,
        name: '有就绪探针 + preStop 3 秒（示意）：规则改完前旧 Pod 照接请求',
        short: '1. 有准备（示意）：3252 全 200',
        say: '旧 Pod 收到删除后，preStop 原地多等一会儿，直到各节点规则摘干净才退出。实测 3252 次请求全部 200。',
      },
      {
        idx: 1,
        name: '无探针、无 preStop（示意）：进程先退、规则未改完，中间的请求失败',
        short: '2. 无准备（示意）：1065 丢 3 次',
        say: '进程收到信号立刻退出，但各节点规则还没改完，落在中间窗口的请求直接失败。实测 1065 次里丢了 3 次，会丢请求。',
      },
    ],
  },
  badv3: {
    label: '坏版本 v3 被挡住',
    steps: [
      {
        idx: 0,
        name: '发布坏镜像 v3：新 2 个始终 0/1，旧 3 个继续服务',
        short: '1. v3 卡在新 2 旧 3',
        say: 'v3 容器 Running 但 /ready 一直 503。总数顶到 5、可用压到 3 后发布停住，3 个老副本照常回答 270 次全 200。',
      },
      {
        idx: 1,
        name: '20 秒无进展（默认 600 秒）：报超时，不自动回滚',
        short: '2. 超时报警，等人工回滚',
        say: '超过进展期限后 rollout status 以退出码 1 报警，Deployment 不自动回滚；执行 rollout undo 拿旧模板再发一次。',
      },
    ],
  },
};

const POINTS = [
  { lb: '04:38.8', old: 4, nw: 0, nAvail: 0, tot: 4, avail: 4 },
  { lb: '04:41.4', old: 3, nw: 2, nAvail: 0, tot: 5, avail: 3 },
  { lb: '04:53.0', old: 2, nw: 3, nAvail: 1, tot: 5, avail: 3 },
  { lb: '04:54.0', old: 1, nw: 4, nAvail: 2, tot: 5, avail: 3 },
  { lb: '04:57.0', old: 0, nw: 4, nAvail: 4, tot: 4, avail: 4 },
];

export const init = () => ({ mode: 'normal', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'normal';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('rollout', '.fig-rollout.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-rollout.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-rollout.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'rollout', {
    label: '滚动发布新旧副本此消彼长、退出时请求去向与坏版本拦截',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('场景', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'normal', (m) => {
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

  function drawNormal(W, N, v) {
    const cur = POINTS[v.idx];
    const col = v.idx === 4 ? 'var(--ok)' : 'var(--route)';
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: col, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const yLeg = 38;
    o += `<rect x="2" y="${yLeg - 7}" width="12" height="10" rx="2" fill="var(--shoal-2)" stroke="var(--ink-2)"/>`;
    o += txt(18, yLeg + 2, '旧版', 's', { f: 'var(--ink-2)', z: N ? 10 : 11 });
    const xL2 = N ? 62 : 76;
    o += `<rect x="${xL2}" y="${yLeg - 7}" width="12" height="10" rx="2" fill="var(--route-wash)" stroke="var(--ok)"/>`;
    o += txt(xL2 + 16, yLeg + 2, '新可用', 's', { f: 'var(--ok)', z: N ? 10 : 11 });
    const xL3 = N ? 128 : 150;
    o += `<rect x="${xL3}" y="${yLeg - 7}" width="12" height="10" rx="2" fill="${f.hatch}" stroke="var(--route)"/>`;
    o += txt(xL3 + 16, yLeg + 2, '新启动中', 's', { f: 'var(--route)', z: N ? 10 : 11 });
    o += txt(W, yLeg + 2, N ? '柱顶:合/用' : '柱顶：合计/可用', 's', { a: 'end', f: 'var(--ink-2)', z: N ? 9.5 : 11 });

    // 右侧留出独立标签区，避免「上限 5 / 下限 3」压在最后一根柱子上
    const x0 = N ? 24 : 46;
    const xPlotEnd = W - (N ? 52 : 164);
    const yTop = 58, yBot = N ? 202 : 222;
    const sy = (n) => yBot - ((yBot - yTop) * n) / 5.5;

    o += `<line x1="${x0}" y1="${sy(5)}" x2="${xPlotEnd}" y2="${sy(5)}" stroke="var(--bad)" stroke-width="1.3" stroke-dasharray="5 3"/>`;
    o += txt(xPlotEnd + 6, sy(5) + 4, N ? '上限 5' : '总数上限 5 (4+1)', 's', { f: 'var(--bad)', w: 600, z: N ? 9.5 : 11 });
    o += `<line x1="${x0}" y1="${sy(3)}" x2="${xPlotEnd}" y2="${sy(3)}" stroke="var(--ok)" stroke-width="1.3" stroke-dasharray="5 3"/>`;
    o += txt(xPlotEnd + 6, sy(3) + 4, N ? '下限 3' : '可用下限 3 (4-1)', 's', { f: 'var(--ok)', w: 600, z: N ? 9.5 : 11 });
    o += `<line x1="${x0}" y1="${yBot}" x2="${xPlotEnd}" y2="${yBot}" stroke="var(--rule)"/>`;

    [0, 1, 2, 3, 4, 5].forEach((n) => {
      o += txt(x0 - 6, sy(n) + 4, String(n), 's', { a: 'end', f: n === 5 ? 'var(--bad)' : n === 3 ? 'var(--ok)' : 'var(--ink-2)', w: n === 5 || n === 3 ? 600 : 400, z: N ? 9.5 : 11 });
    });

    const slotW = (xPlotEnd - x0) / POINTS.length;
    const bw = Math.min(N ? 34 : 80, slotW * 0.62);
    POINTS.forEach((pt, i) => {
      const cx = x0 + slotW * (i + 0.5);
      const bx = cx - bw / 2;
      const shown = i <= v.idx;
      const isCur = i === v.idx;
      o += txt(cx, yBot + 16, N ? pt.lb.slice(3) : pt.lb, 's', { a: 'middle', f: isCur ? 'var(--ink)' : 'var(--ink-2)', w: isCur ? 600 : 400, z: N ? 9 : 11 });

      if (!shown) {
        o += `<rect x="${bx}" y="${sy(4)}" width="${bw}" height="${yBot - sy(4)}" fill="none" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
        return;
      }

      const nNotAvail = pt.nw - pt.nAvail;
      o += `<g${isCur ? ' data-hot' : ''}>`;
      if (pt.old > 0) {
        const yA = sy(pt.old), h = yBot - yA;
        o += `<rect x="${bx}" y="${yA}" width="${bw}" height="${h}" fill="var(--shoal-2)" stroke="var(--ink-2)" stroke-width="${isCur ? 1.6 : 1}"/>`;
        if (h > 16) o += txt(cx, yA + h / 2 + 4, `旧${pt.old}`, 's', { a: 'middle', f: 'var(--ink)', w: 600, z: N ? 9.5 : 11 });
      }
      if (pt.nAvail > 0) {
        const yA = sy(pt.old + pt.nAvail), yB = sy(pt.old), h = yB - yA;
        o += `<rect x="${bx}" y="${yA}" width="${bw}" height="${h}" fill="var(--route-wash)" stroke="var(--ok)" stroke-width="${isCur ? 1.8 : 1.2}"/>`;
        if (h > 16) o += txt(cx, yA + h / 2 + 4, `新${pt.nAvail}`, 's', { a: 'middle', f: 'var(--ok)', w: 600, z: N ? 9.5 : 11 });
      }
      if (nNotAvail > 0) {
        const yA = sy(pt.tot), yB = sy(pt.old + pt.nAvail), h = yB - yA;
        o += `<rect x="${bx}" y="${yA}" width="${bw}" height="${h}" fill="${f.hatch}" stroke="var(--route)" stroke-width="${isCur ? 1.8 : 1.2}"/>`;
        if (h > 16) o += txt(cx, yA + h / 2 + 4, `+${nNotAvail}`, 's', { a: 'middle', f: 'var(--route)', w: 600, z: N ? 9.5 : 11 });
      }
      o += txt(cx, sy(pt.tot) - 5, `${pt.tot}/${pt.avail}`, 's', { a: 'middle', f: isCur ? 'var(--ink)' : 'var(--ink-2)', w: isCur ? 600 : 400, z: N ? 9 : 10.5 });
      o += `</g>`;
    });

    const yBar = yBot + 28;
    const eq = v.idx === 0
      ? '发布前：旧 4、新 0（合计 4，可用 4）'
      : v.idx === 1
        ? '04:41.4：合计 5 到顶，可用 3 到底，等新 Pod 稳过 3 秒'
        : v.idx === 2
          ? '04:53.0：新可用 1 -> 旧可减 5−3−1 = 1 -> 旧 2 新 3'
          : v.idx === 3
            ? '04:54.0：新可用 2 -> 旧减到 1、新加到 4'
            : '04:57.0：新 4 全可用 -> 旧清零（全程合计 ≤ 5，可用 ≥ 3）';
    o += `<rect x="0" y="${yBar}" width="${W}" height="30" rx="4" fill="var(--shoal)" stroke="${col}"/>`;
    o += txt(W / 2, yBar + 19, N ? `旧 ${cur.old} · 新 ${cur.nw}（可用 ${cur.nAvail}）· 合计 ${cur.tot} ≤ 5` : eq, 's', {
      a: 'middle',
      f: col,
      w: 600,
      z: N ? 9.5 : 11.5,
    });

    f.draw(o, yBar + 40);
  }

  function drawGrace(W, N, v) {
    // 时间线示意（不标具体毫秒数，显式标注「示意」）：
    // 上轨：旧 Pod 进程（正常 -> 收到删除 -> preStop 缓冲 / 立刻退出 -> 已退出）
    // 中轨：各节点转发规则（仍在名单 -> 同步摘除中 -> 已摘净）
    // 下轨：新 Pod（通过 /ready 接替）
    // 请求是一个个圆点沿时间落到对应目标上
    const safe = v.idx === 0;
    const col = safe ? 'var(--ok)' : 'var(--bad)';
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: col, z: N ? 13 : 16 })
      + txt(W, 20, `示意 · ${v.step + 1} / ${v.total}`, 's', { a: 'end', f: 'var(--ink-2)' });

    const x0 = N ? 62 : 122, x1 = W - 12;
    const X = (p) => x0 + (x1 - x0) * p;
    const pDel = 0.24;     // 发出删除命令的时刻
    const pRuleEnd = 0.62; // 各节点转发规则全部摘干净的时刻
    const pExit = safe ? 0.78 : 0.30; // 旧进程真正退出停服务的时刻

    const yReq = 46;  // 顶部请求流
    const yOld = 86;  // 旧 Pod 轨
    const yRule = 142; // 规则轨
    const yNew = 192; // 新 Pod 轨
    const lh = 32;
    let late = ''; // 有请求线穿过的字，最后画，底下垫一圈底色

    // 轨道底框
    const lane = (y, lb) =>
      txt(0, y + lh / 2 + 4, lb, 's', { f: 'var(--ink)', w: 600, z: N ? 10 : 12 })
      + `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh}" fill="var(--sea)" stroke="var(--rule)"/>`;
    o += txt(0, yReq + 4, N ? '请求' : '持续请求', 's', { f: 'var(--ink-2)', w: 600, z: N ? 10 : 11.5 });
    o += lane(yOld, N ? '旧 Pod' : '旧 Pod 进程');
    o += lane(yRule, N ? '节点规则' : '各节点转发规则');
    o += lane(yNew, N ? '新 Pod' : '新 Pod 进程');

    // 旧 Pod 状态条（文字放下半，顶边留给请求落点，不交叉）
    const yOldTxt = yOld + lh - 8;
    o += `<rect x="${X(0)}" y="${yOld + 3}" width="${X(pDel) - X(0)}" height="${lh - 6}" fill="var(--route-wash)" stroke="var(--ok)"/>`;
    o += txt((X(0) + X(pDel)) / 2, yOldTxt, '正常', 's', { a: 'middle', f: 'var(--ok)', w: 600, z: N ? 9.5 : 11 });

    if (safe) {
      o += `<rect x="${X(pDel)}" y="${yOld + 3}" width="${X(pExit) - X(pDel)}" height="${lh - 6}" fill="var(--shoal)" stroke="var(--warn)" stroke-width="1.6"/>`;
      o += txt((X(pDel) + X(pExit)) / 2, yOldTxt, N ? 'preStop 缓冲' : 'preStop 缓冲等待（照常回 200）', 's', { a: 'middle', f: 'var(--warn)', w: 600, z: N ? 9.5 : 11 });
    } else {
      o += `<rect x="${X(pDel)}" y="${yOld + 3}" width="${X(pExit) - X(pDel)}" height="${lh - 6}" fill="var(--shoal)" stroke="var(--bad)"/>`;
    }
    o += `<rect x="${X(pExit)}" y="${yOld + 3}" width="${X(1) - X(pExit)}" height="${lh - 6}" fill="var(--shoal)" stroke="var(--ink-3)" stroke-dasharray="3 3"/>`;
    late += txt((X(pExit) + X(1)) / 2, yOldTxt, '进程已退出', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 9.5 : 11 });

    // 节点规则状态条
    o += `<rect x="${X(0)}" y="${yRule + 3}" width="${X(pDel) - X(0)}" height="${lh - 6}" fill="var(--route-wash)" stroke="var(--ok)"/>`;
    o += txt((X(0) + X(pDel)) / 2, yRule + lh / 2 + 4, '在名单', 's', { a: 'middle', f: 'var(--ok)', z: N ? 9 : 10.5 });
    o += `<rect x="${X(pDel)}" y="${yRule + 3}" width="${X(pRuleEnd) - X(pDel)}" height="${lh - 6}" fill="${f.hatch}" stroke="var(--route)"/>`;
    o += txt((X(pDel) + X(pRuleEnd)) / 2, yRule + lh / 2 + 4, N ? '同步摘除中' : '各节点同步摘除中（仍会转来请求）', 's', { a: 'middle', f: 'var(--route)', w: 600, z: N ? 9 : 10.5 });
    o += `<rect x="${X(pRuleEnd)}" y="${yRule + 3}" width="${X(1) - X(pRuleEnd)}" height="${lh - 6}" fill="var(--shoal)" stroke="var(--ok)"/>`;
    late += txt((X(pRuleEnd) + X(1)) / 2, yRule + lh / 2 + 4, '已摘净', 's', { a: 'middle', f: 'var(--ok)', w: 600, z: N ? 9.5 : 11 });

    // 新 Pod 轨（文字放下半，顶边留给落点）
    const pNewOk = safe ? pRuleEnd : 0.48;
    o += `<rect x="${X(pNewOk)}" y="${yNew + 3}" width="${X(1) - X(pNewOk)}" height="${lh - 6}" fill="var(--route-wash)" stroke="var(--ok)"/>`;
    o += txt((X(pNewOk) + X(1)) / 2, yNew + lh - 8, safe ? '通过 /ready 接替' : '接替', 's', { a: 'middle', f: 'var(--ok)', w: 600, z: N ? 9.5 : 11 });

    // 危险窗口红框（无 preStop 时：进程已退但规则未改完）
    if (!safe) {
      o += `<rect data-hot x="${X(pExit)}" y="${yOld - 4}" width="${X(pRuleEnd) - X(pExit)}" height="${yRule + lh - yOld + 8}" fill="none" stroke="var(--bad)" stroke-width="2" stroke-dasharray="4 3"/>`;
    }

    // 关键时刻竖虚线：删除命令 & 规则摘净
    o += `<line x1="${X(pDel)}" y1="${yReq + 10}" x2="${X(pDel)}" y2="${yNew + lh + 4}" stroke="var(--ink-3)" stroke-dasharray="2 3"/>`;
    o += txt(X(pDel), yNew + lh + 18, '删旧 Pod', 's', { a: 'middle', f: 'var(--ink-2)', z: N ? 9.5 : 10.5 });
    o += `<line x1="${X(pRuleEnd)}" y1="${yReq + 10}" x2="${X(pRuleEnd)}" y2="${yNew + lh + 4}" stroke="var(--ink-3)" stroke-dasharray="2 3"/>`;
    o += txt(X(pRuleEnd), yNew + lh + 18, '规则改完', 's', { a: 'middle', f: 'var(--ink-2)', z: N ? 9.5 : 10.5 });

    // 请求小点沿着时间落到对应目标顶边
    const reqs = [0.08, 0.17, 0.36, 0.47, 0.57, 0.72, 0.85, 0.94];
    o += '<g data-dots>';
    reqs.forEach((p) => {
      const rx = X(p);
      const toNew = p >= pRuleEnd;
      const hitFail = !safe && p > pExit && p < pRuleEnd;
      const targetY = toNew ? yNew + 6 : yOld + 6;
      const dotCol = hitFail ? 'bad' : 'ok';
      o += `<line x1="${rx}" y1="${yReq + 5}" x2="${rx}" y2="${targetY - 2}" stroke="var(--${dotCol})" stroke-width="1.3" stroke-dasharray="${toNew ? '3 2' : ''}" opacity="0.7"/>`;
      o += `<circle cx="${rx}" cy="${yReq}" r="4.5" fill="var(--${dotCol})"/>`;
      if (hitFail) {
        o += `<line x1="${rx - 3.5}" y1="${yOld + 5}" x2="${rx + 3.5}" y2="${yOld + 12}" stroke="var(--bad)" stroke-width="2"/>`;
        o += `<line x1="${rx + 3.5}" y1="${yOld + 5}" x2="${rx - 3.5}" y2="${yOld + 12}" stroke="var(--bad)" stroke-width="2"/>`;
      } else {
        o += `<circle cx="${rx}" cy="${targetY + 2}" r="3.2" fill="var(--ok)"/>`;
      }
    });
    o += '</g>';
    o += `<g stroke="var(--shoal)" stroke-width="4" stroke-linejoin="round" style="paint-order:stroke">${late}</g>`;

    // 底部实测结论条
    const yRes = yNew + lh + 28;
    o += `<rect x="0" y="${yRes}" width="${W}" height="30" rx="4" fill="var(--shoal)" stroke="${col}"/>`;
    o += txt(W / 2, yRes + 19, safe ? '实测：3252 次请求全部 200（0 失败）' : '实测：1065 次请求里丢了 3 次（会丢请求）', 's', { a: 'middle', f: col, w: 600, z: N ? 10 : 11.5 });

    f.draw(o, yRes + 40);
  }

  function drawBadV3(W, N, v) {
    const timedOut = v.idx === 1;
    const col = 'var(--bad)';
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: col, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const y0 = 42;
    const wHalf = N ? W - 4 : Math.floor((W - 24) / 2);
    const xOld = N ? 2 : 0;
    const xNew = N ? 2 : wHalf + 24;
    const yNew = N ? y0 + 114 : y0;

    o += `<rect x="${xOld}" y="${y0}" width="${wHalf}" height="102" rx="4" fill="var(--sea)" stroke="var(--ok)" stroke-width="1.8"/>`;
    o += txt(xOld + 12, y0 + 21, '旧 RS（第二版）', 'm', { f: 'var(--ok)', w: 600, z: N ? 11.5 : 12.5 });
    const pw = Math.floor((wHalf - 44) / 3);
    for (let i = 0; i < 3; i++) {
      const px = xOld + 12 + i * (pw + 10);
      o += `<rect x="${px}" y="${y0 + 32}" width="${pw}" height="36" rx="3" fill="var(--route-wash)" stroke="var(--ok)"/>`;
      o += txt(px + pw / 2, y0 + 54, `旧#${i + 1} 1/1`, 's', { a: 'middle', f: 'var(--ok)', w: 600, z: N ? 9.5 : 11 });
    }
    o += txt(xOld + 12, y0 + 88, '守住下限 3 个，270 次全 200', 's', { f: 'var(--ok)', w: 600, z: N ? 10 : 11 });

    o += `<g data-hot>`;
    o += `<rect x="${xNew}" y="${yNew}" width="${wHalf}" height="102" rx="4" fill="var(--sea)" stroke="var(--bad)" stroke-width="1.8" stroke-dasharray="5 3"/>`;
    o += txt(xNew + 12, yNew + 21, '新 RS（坏 v3）', 'm', { f: 'var(--bad)', w: 600, z: N ? 11.5 : 12.5 });
    const nw = Math.floor((wHalf - 34) / 2);
    for (let i = 0; i < 2; i++) {
      const px = xNew + 12 + i * (nw + 10);
      o += `<rect x="${px}" y="${yNew + 32}" width="${nw}" height="36" rx="3" fill="var(--shoal)" stroke="var(--bad)"/>`;
      o += txt(px + nw / 2, yNew + 54, `v3#${i + 1} 0/1`, 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 9.5 : 11 });
    }
    o += txt(xNew + 12, yNew + 88, '顶到总数 5，/ready 503 不接客', 's', { f: 'var(--bad)', w: 600, z: N ? 10 : 11 });
    o += `</g>`;

    const yBot = (N ? yNew : y0) + 116;
    o += `<rect x="0" y="${yBot}" width="${W}" height="34" rx="4" fill="var(--shoal)" stroke="${timedOut ? 'var(--bad)' : 'var(--route)'}"/>`;
    const msg = timedOut
      ? (N ? '20s 超时（默认 600s）-> 报警不回滚' : '超过 progressDeadlineSeconds 20 秒（默认 600 秒）-> 报超时，不自动回滚')
      : (N ? '合计 3+2=5 到顶，可用 3 到底 -> 停住' : '合计 3 + 2 = 5 到顶，可用 3 到底 -> 发布停在半路，老版本照常服务');
    o += txt(W / 2, yBot + 21, msg, 's', { a: 'middle', f: timedOut ? 'var(--bad)' : 'var(--route)', w: 600, z: N ? 9.5 : 11.5 });

    f.draw(o, yBot + 44);
  }

  function draw(hot) {
    const N = !f.wide;
    const W = f.W;
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });

    if (v.mode === 'normal') drawNormal(W, N, v);
    else if (v.mode === 'grace') drawGrace(W, N, v);
    else drawBadV3(W, N, v);

    if (hot) {
      const el = f.svg.querySelector('[data-hot],[data-dots]');
      if (el) f.anim(el, [{ opacity: 0.2, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 400 });
    }
  }

  draw(false);
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
