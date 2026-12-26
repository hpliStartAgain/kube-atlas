// hpa-pdb：两个场景——（1）实测 1、2、6、8、4、1 自动伸缩曲线与每步公式；（2）三台节点、Pod 与 PDB 闸门：请走过闸门（预算 1 放行、预算 0 拦回 429），直接删除从闸门旁绕过。
// 实测时刻与读数取自课文 content/course/hpa-pdb.md（缩容窗口实验 60 秒、默认 300 秒）。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  hpa: {
    label: 'HPA 曲线与公式',
    steps: [
      {
        idx: 1,
        name: '03:11:48：1 -> 2 份（1 × 108 ÷ 60 = 1.80，向上取整 2）',
        short: '1. 11:48 扩到 2（1×108÷60=1.8）',
        formula: '1 × 108% ÷ 60% = 1.80 -> 向上取整 2',
        fShort: '11:48 (108%)：1×108÷60=1.8 -> 2',
        rule: '照公式扩容到 2 份（刚加压 15 秒，平均窗口刚抬起）',
        rShort: '照公式扩到 2 份',
        say: '03:11:33 启动加压。到 11:48 平均 CPU 54m（申请量 50m 的 108%），按 1 × 108 ÷ 60 = 1.80 向上取整扩到 2 份。',
      },
      {
        idx: 2,
        name: '03:12:03：2 -> 6 份（公式算 12，受速率上限 2+4=6 截断）',
        short: '2. 12:03 扩到 6（限速 2+4）',
        formula: '2 × 338% ÷ 60% = 11.27 -> 理论 12，速率截断为 6',
        fShort: '12:03 (338%)：2×338÷60=11.3 -> 限 6',
        rule: '默认 15 秒最多加 4 个或翻倍（取较大）：2 + 4 = 6',
        rShort: '15 秒最多加 4 或翻倍：2 + 4 = 6',
        say: '压力拉满后利用率达 338%，公式算出 11.27（要 12 份），受默认扩容速率限制（15 秒最多加 4 或翻倍）截断为 6 份。',
      },
      {
        idx: 3,
        name: '03:12:18：6 -> 8 份（公式算 28，受 maxReplicas: 8 封顶）',
        short: '3. 12:18 扩到 8（封顶）',
        formula: '6 × 272% ÷ 60% = 27.20 -> 理论 28，封顶 8',
        fShort: '12:18 (272%)：6×272÷60=27.2 -> 封顶 8',
        rule: '触及 maxReplicas: 8 上限；之后稳定在 68%/60%',
        rShort: '触及 maxReplicas: 8 上限',
        say: '6 份时利用率仍为 272%，公式算出 27.20，触及 maxReplicas: 8 封顶。到 12:29 八份就绪，最终停在 68%。',
      },
      {
        idx: 4,
        name: '03:14:49 撤压后：利用率跌到 4%，因 60 秒窗口（默认 300 秒）不动',
        short: '4. 14:49 跌到 4% 仍停 8',
        formula: '8 × 4% ÷ 60% = 0.53 -> 当次想缩 1，但 60 秒窗口最大=8',
        fShort: '14:49 (4%)：8×4÷60=0.53 -> 窗口最大 8',
        rule: '回看窗口（实验 60 秒，默认 300 秒）里还留着 14:19 的 10（封顶 8）',
        rShort: '60s 窗口（默认 300s）留着 14:19 的 8',
        say: '03:14:04 撤压后利用率跌到 4%。缩容前回看过去 60 秒（默认 300 秒）取最大建议，14:19 那次还没过期，所以不动。',
      },
      {
        idx: 5,
        name: '03:15:19：8 -> 4 份（窗口内最大降为 14:34 那次的 3.87）',
        short: '5. 15:19 缩到 4（回看 3.87）',
        formula: '窗口内最大：14:34 的 8 × 29% ÷ 60% = 3.87 -> 向上取整 4',
        fShort: '15:19：窗口最大 14:34 (3.87) -> 4',
        rule: '14:19 满 60 秒过期，窗口最大值降为 4',
        rShort: '14:19 过期，窗口最大值降为 4',
        say: '14:19 的高建议值滑出 60 秒窗口，此刻窗口最大的是 14:34 那次的 8 × 29 ÷ 60 = 3.87，向上取整缩到 4 份。',
      },
      {
        idx: 6,
        name: '03:15:34：4 -> 1 份（14:34 也过期，窗口内全为 1）',
        short: '6. 15:34 缩回 1 份',
        formula: '4 × 2% ÷ 60% = 0.13 -> 窗口内全为 1，缩回 minReplicas 1',
        fShort: '15:34 (2%)：窗口全为 1 -> 缩回 1',
        rule: '加得快、减得慢，避免流量短时抖动引发反复扩缩',
        rShort: '14:34 过期，缩回 minReplicas 1',
        say: '再过 15 秒，14:34 也滑出窗口，过去 60 秒建议值全为 1，副本缩回 minReplicas: 1。',
      },
    ],
  },
  pdb: {
    label: 'PDB 请走 vs 删除',
    steps: [
      {
        stage: 0,
        name: '3 份且 minAvailable: 2（预算 1）：drain 穿过闸门请走 node-3 上的 Pod',
        short: '1. 预算 1：过闸门请走 Pod',
        say: '场上 3 个健康 Pod，PDB 要求至少留 2 个，预算为 1。drain 经驱逐接口穿过闸门请走 node-3 的 kxs99，别处补出 wqgxf，预算降为 0。',
      },
      {
        stage: 1,
        name: '缩到 2 份（预算 0）：drain 在闸门前被拦住，返回 429',
        short: '2. 预算 0：闸门拦回 429',
        say: '缩成 2 份后可用预算变为 0。drain 再次请走 node-2 的 mxf9k 时被 PDB 闸门挡回 429，每 5 秒重试一次直到超时，机器排不空。',
      },
      {
        stage: 2,
        name: '预算仍为 0，直接 kubectl delete：从闸门旁边绕过去',
        short: '3. 直接 delete 绕开闸门',
        say: '直接 delete pod 不走驱逐接口，绕开 PDB 闸门删掉 mxf9k，控制器在可调度节点补出 57cjn（图中落点为示意）。断电、OOM 等非自愿中断同样拦不住。',
      },
    ],
  },
};

const CURVE = [
  { t: 2, lb: '11:27', rep: 1, u: '2%' },
  { t: 23, lb: '11:48', rep: 2, u: '108%' },
  { t: 38, lb: '12:03', rep: 6, u: '338%' },
  { t: 53, lb: '12:18', rep: 8, u: '272%' },
  { t: 204, lb: '14:49', rep: 8, u: '4%' },
  { t: 234, lb: '15:19', rep: 4, u: '2%' },
  { t: 249, lb: '15:34', rep: 1, u: '2%' },
];

export const init = () => ({ mode: 'hpa', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'hpa';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('hpa-pdb', '.fig-hpa-pdb.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-hpa-pdb.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-hpa-pdb.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'hpa-pdb', {
    label: 'HPA 实测 1-2-6-8-4-1 扩缩容曲线与三节点 PDB 闸门',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('场景', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'hpa', (m) => {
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

  function drawHpa(W, N, v) {
    const cur = CURVE[v.idx];
    const col = v.idx >= 5 ? 'var(--ok)' : v.idx === 4 ? 'var(--warn)' : 'var(--route)';
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: col, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const x0 = N ? 28 : 48, x1 = W - 12;
    const yTop = 60, yBot = N ? 198 : 218;
    const span = 270;
    const sx = (t) => x0 + ((x1 - x0) * t) / span;
    const sy = (r) => yBot - ((yBot - yTop) * r) / 9.2;

    const xLoadA = sx(8), xLoadB = sx(159);
    o += `<rect x="${xLoadA}" y="${yTop}" width="${xLoadB - xLoadA}" height="${yBot - yTop}" fill="var(--route-wash)"/>`;
    o += txt((xLoadA + xLoadB) / 2, yTop - 8, N ? '加压区间 (11:33-14:04)' : '加压区间（03:11:33 启动 -> 03:14:04 撤压）', 's', {
      a: 'middle',
      f: 'var(--route)',
      w: 600,
      z: N ? 9 : 10.5,
    });

    if (v.idx >= 4) {
      const wA = sx(Math.max(0, cur.t - 60)), wB = sx(cur.t);
      o += `<rect x="${wA}" y="${yTop + 22}" width="${wB - wA}" height="${yBot - yTop - 22}" fill="${f.hatch}" opacity="0.65"/>`;
      o += txt((wA + wB) / 2, yBot - 12, '回看 60s', 's', { a: 'middle', f: 'var(--warn)', w: 600, z: N ? 9 : 10 });
    }

    o += `<line x1="${x0}" y1="${sy(8)}" x2="${x1}" y2="${sy(8)}" stroke="var(--ink-3)" stroke-dasharray="4 3"/>`;
    o += txt(x1, sy(8) - 4, 'max=8', 's', { a: 'end', f: 'var(--ink-2)', z: N ? 9 : 10 });
    o += `<line x1="${x0}" y1="${yBot}" x2="${x1}" y2="${yBot}" stroke="var(--rule)"/>`;

    [0, 2, 4, 6, 8].forEach((r) => {
      o += txt(x0 - 6, sy(r) + 4, String(r), 's', { a: 'end', f: 'var(--ink-2)', z: N ? 9.5 : 11 });
    });

    const buildPath = (maxI) => {
      let d = `M${sx(CURVE[0].t)} ${sy(CURVE[0].rep)}`;
      for (let i = 1; i <= maxI; i++) {
        d += ` L${sx(CURVE[i].t)} ${sy(CURVE[i - 1].rep)} L${sx(CURVE[i].t)} ${sy(CURVE[i].rep)}`;
      }
      if (maxI === CURVE.length - 1) d += ` L${sx(265)} ${sy(CURVE[maxI].rep)}`;
      return d;
    };
    o += `<path d="${buildPath(CURVE.length - 1)}" fill="none" stroke="var(--rule)" stroke-width="1.6" stroke-dasharray="4 3"/>`;
    o += `<path data-curve d="${buildPath(v.idx)}" fill="none" stroke="${col}" stroke-width="2.6"/>`;

    // 每个节点数字避开竖直折线，绝不压线
    const offsets = {
      0: [0, -9, 'middle'],
      1: [-8, -8, 'end'],
      2: [-8, -7, 'end'],
      3: [-9, -7, 'end'],
      5: [-8, 15, 'end'],
      6: [8, -6, 'start'],
    };
    CURVE.forEach((pt, i) => {
      const shown = i <= v.idx;
      const isCur = i === v.idx;
      const cx = sx(pt.t), cy = sy(pt.rep);
      o += `<circle${isCur ? ' data-hot' : ''} cx="${cx}" cy="${cy}" r="${isCur ? 6 : 3.8}" fill="${isCur ? col : shown ? 'var(--ink)' : 'var(--rule)'}"/>`;
      if (shown && offsets[i]) {
        const [dx, dy, anc] = offsets[i];
        o += txt(cx + dx, cy + dy, String(pt.rep), 's', { a: anc, f: isCur ? col : 'var(--ink)', w: 600, z: N ? 9.5 : 11 });
      }
    });

    const xTicks = N
      ? [[2, '11:27'], [53, '12:18'], [159, '14:04 撤'], [249, '15:34']]
      : W < 860
        ? [[2, '11:27'], [53, '12:18'], [159, '14:04 撤压'], [249, '15:34']]
        : [[2, '11:27'], [23, '11:48'], [53, '12:18'], [159, '14:04 撤压'], [234, '15:19'], [249, '15:34']];
    xTicks.forEach(([t, lb], i) => {
      const x = sx(t);
      o += txt(x, yBot + 15, lb, 's', { a: i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle', f: 'var(--ink-2)', z: N ? 9 : 10.5 });
    });

    const yCard = yBot + 26;
    const M = W < 760;
    o += `<g data-hot>`;
    o += `<rect x="0" y="${yCard}" width="${W}" height="50" rx="4" fill="var(--sea)" stroke="${col}" stroke-width="1.6"/>`;
    o += txt(12, yCard + 19, N ? v.fShort : `时刻 ${cur.lb}（利用率 ${cur.u}）  |  ${v.formula}`, 'm', { f: col, w: 600, z: N ? 9.5 : M ? 10.5 : 12 });
    o += txt(12, yCard + 39, N ? v.rShort : v.rule, 's', { f: 'var(--ink-2)', z: N ? 9.5 : M ? 10 : 11 });
    o += `</g>`;

    f.draw(o, yCard + 60);
  }

  function drawPdb(W, N, v) {
    // 真实空间图：三台节点（node-1、node-2、node-3）与上面的 Pod + 一道 PDB 闸门（预算随可用数实时变）
    // stage 0：3 份 -> 预算 1 -> drain 穿过闸门请走 node-3 kxs99，node-2 补 wqgxf（0/1），预算降为 0
    // stage 1：2 份 -> 预算 0 -> drain 在闸门前被拦住（429），mxf9k 不动
    // stage 2：2 份 -> 预算 0 -> kubectl delete 从闸门旁绕过，直接删掉 node-2 mxf9k，补 57cjn
    const isPass = v.stage === 0;
    const isBlock = v.stage === 1;
    const isDel = v.stage === 2;
    const col = isPass ? 'var(--ok)' : isBlock ? 'var(--bad)' : 'var(--warn)';
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: col, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const budgetBefore = isPass ? 1 : 0;
    const gateCol = isPass ? 'ok' : 'bad';
    const stack = W < 920;

    if (stack) {
      // 窄屏与中屏（< 920）：上 动作 -> 中 PDB 闸门（delete 时从右侧绕过） -> 下 三台节点并排
      const yAct = 36, yGate = 94, yNodes = 178;
      const wGate = Math.min(260, Math.max(186, Math.round(W * 0.52))), xGate = 16;

      // 动作盒
      o += `<rect x="${xGate}" y="${yAct}" width="${wGate}" height="32" rx="3" fill="var(--sea)" stroke="var(--${isDel ? 'warn' : 'route'})" stroke-width="1.6"/>`;
      o += txt(xGate + wGate / 2, yAct + 20, isDel ? 'kubectl delete pod' : 'drain / POST eviction', 's', { a: 'middle', f: `var(--${isDel ? 'warn' : 'route'})`, w: 600, z: 10.5 });

      // PDB 闸门
      o += `<rect x="${xGate}" y="${yGate}" width="${wGate}" height="48" rx="4" fill="var(--shoal)" stroke="var(--${gateCol})" stroke-width="1.8"${isPass ? '' : ' stroke-dasharray="4 3"'}/>`;
      o += txt(xGate + wGate / 2, yGate + 18, 'PDB 闸门 (至少留 2)', 's', { a: 'middle', f: `var(--${gateCol})`, w: 600, z: 10 });
      o += txt(xGate + wGate / 2, yGate + 37, isPass ? '预算 1 -> 0（放行）' : '预算 0（关闸）', 's', { a: 'middle', f: `var(--${gateCol})`, w: 600, z: 10.5 });

      const cxG = xGate + wGate / 2;
      if (isPass) {
        o += `<line data-act x1="${cxG}" y1="${yAct + 32}" x2="${cxG}" y2="${yGate - 4}" stroke="var(--ok)" stroke-width="2" marker-end="${f.arrow('ok')}"/>`;
        o += `<line data-act x1="${cxG}" y1="${yGate + 48}" x2="${W - 46}" y2="${yNodes - 4}" stroke="var(--ok)" stroke-width="2" marker-end="${f.arrow('ok')}"/>`;
      } else if (isBlock) {
        o += `<line data-act x1="${cxG}" y1="${yAct + 32}" x2="${cxG}" y2="${yGate - 6}" stroke="var(--bad)" stroke-width="2" marker-end="${f.arrow('bad')}"/>`;
        o += txt(xGate + wGate + 12, yGate + 28, '回 429 拒绝', 's', { f: 'var(--bad)', w: 600, z: 11 });
      } else {
        // delete 从闸门右侧绕过去直达 node-2
        const xBy = xGate + wGate + 34;
        o += `<path data-act d="M${xGate + wGate} ${yAct + 16} Q${xBy + 18} ${yAct + 16} ${xBy} ${yGate + 24} Q${xBy - 14} ${yNodes - 24} ${W / 2} ${yNodes - 4}" fill="none" stroke="var(--warn)" stroke-width="2.2" marker-end="${f.arrow('route')}"/>`;
        o += txt(xBy + 8, yGate + 28, '绕过闸门', 's', { f: 'var(--warn)', w: 600, z: 10.5 });
      }

      // 下方三台节点并排（node-2 在第 2、3 步均保持禁止调度；57cjn 画在可调度节点并标示意）
      const g = N ? 6 : 12, nw = Math.floor((W - 4 - g * 2) / 3);
      const nodes = [
        { name: 'node-1', sub: 'Ready', pods: [{ id: 'plzgf', st: 'ok' }] },
        {
          name: 'node-2',
          sub: isBlock || isDel ? '禁止调度' : 'Ready',
          cordoned: isBlock || isDel,
          pods: isPass
            ? [{ id: 'mxf9k', st: 'ok' }, { id: 'wqgxf 0/1', st: 'route' }]
            : isBlock
              ? [{ id: 'mxf9k', st: 'ok' }]
              : [{ id: 'mxf9k 已删', st: 'gone' }],
        },
        {
          name: 'node-3',
          sub: isPass ? '已排空' : 'Ready',
          cordoned: isPass,
          pods: isPass
            ? [{ id: 'kxs99 离开', st: 'gone' }]
            : isDel
              ? [{ id: '57cjn(示意)', st: 'ok' }]
              : [],
        },
      ];
      nodes.forEach((nd, i) => {
        const nx = 2 + i * (nw + g);
        o += `<rect x="${nx}" y="${yNodes}" width="${nw}" height="104" rx="4" fill="var(--sea)" stroke="${nd.cordoned ? 'var(--warn)' : 'var(--rule)'}"/>`;
        o += txt(nx + nw / 2, yNodes + 16, nd.name, 's', { a: 'middle', w: 600, z: 10.5 });
        o += txt(nx + nw / 2, yNodes + 30, nd.sub, 's', { a: 'middle', f: nd.cordoned ? 'var(--warn)' : 'var(--ink-3)', z: 8.5 });
        nd.pods.forEach((p, j) => {
          const py = yNodes + 38 + j * 30;
          const pCol = p.st === 'ok' ? 'ok' : p.st === 'route' ? 'route' : 'bad';
          o += `<rect${p.st !== 'ok' || isDel ? ' data-hot' : ''} x="${nx + 6}" y="${py}" width="${nw - 12}" height="24" rx="3" fill="${p.st === 'gone' ? 'transparent' : 'var(--shoal)'}" stroke="var(--${pCol})"${p.st === 'gone' ? ' stroke-dasharray="3 3"' : ''}/>`;
          o += txt(nx + nw / 2, py + 15, p.id, 's', { a: 'middle', f: `var(--${pCol})`, w: 600, z: N ? 8.5 : 10 });
        });
        if (!nd.pods.length) o += txt(nx + nw / 2, yNodes + 68, '空', 's', { a: 'middle', f: 'var(--ink-3)', z: 10 });
      });

      f.draw(o, yNodes + 116);
      return;
    }

    // 宽屏（>= 920）：按比例排布 左 发起操作 -> 中 PDB 闸门 -> 右 三台节点
    const y0 = 44;
    const xAct = 0, wAct = Math.round(W * 0.17);
    const gap1 = Math.round(W * 0.055);
    const xGate = xAct + wAct + gap1, wGate = Math.round(W * 0.17);
    const gap2 = Math.round(W * 0.06);
    const xNodes = xGate + wGate + gap2, wNodes = W - xNodes;

    // 左侧动作
    const actY = isDel ? y0 + 116 : y0 + 36;
    o += `<rect x="${xAct}" y="${actY}" width="${wAct}" height="56" rx="4" fill="var(--sea)" stroke="var(--${isDel ? 'warn' : 'route'})" stroke-width="1.8"/>`;
    o += txt(xAct + wAct / 2, actY + 23, isDel ? '直接删除' : '自愿驱逐（请走）', 'm', { a: 'middle', f: `var(--${isDel ? 'warn' : 'route'})`, w: 600, z: 12.5 });
    o += txt(xAct + wAct / 2, actY + 43, isDel ? 'kubectl delete pod' : 'drain -> /eviction', 's', { a: 'middle', f: 'var(--ink-2)', z: 10.5 });

    // 中间 PDB 闸门（上方）
    o += `<rect x="${xGate}" y="${y0 + 16}" width="${wGate}" height="96" rx="5" fill="var(--shoal)" stroke="var(--${gateCol})" stroke-width="2"${isPass ? '' : ' stroke-dasharray="5 3"'}/>`;
    o += txt(xGate + wGate / 2, y0 + 40, 'PDB 闸门', 'm', { a: 'middle', f: `var(--${gateCol})`, w: 600, z: 13 });
    o += txt(xGate + wGate / 2, y0 + 62, 'minAvailable: 2', 's', { a: 'middle', f: 'var(--ink-2)', z: 11 });
    o += txt(xGate + wGate / 2, y0 + 88, isPass ? '预算：1 -> 0（放行）' : `预算：${budgetBefore}（关闸）`, 'm', { a: 'middle', f: `var(--${gateCol})`, w: 600, z: 12 });

    // 路径箭头
    if (isPass) {
      o += `<line data-act x1="${xAct + wAct + 2}" y1="${actY + 28}" x2="${xGate - 5}" y2="${y0 + 64}" stroke="var(--ok)" stroke-width="2.2" marker-end="${f.arrow('ok')}"/>`;
      o += `<line data-act x1="${xGate + wGate + 2}" y1="${y0 + 64}" x2="${xNodes - 5}" y2="${y0 + 64}" stroke="var(--ok)" stroke-width="2.2" marker-end="${f.arrow('ok')}"/>`;
    } else if (isBlock) {
      o += `<line data-act x1="${xAct + wAct + 2}" y1="${actY + 28}" x2="${xGate - 8}" y2="${y0 + 64}" stroke="var(--bad)" stroke-width="2.2" marker-end="${f.arrow('bad')}"/>`;
      o += `<circle cx="${xGate - 2}" cy="${y0 + 64}" r="6" fill="var(--bad)"/>`;
      o += txt((xAct + wAct + xGate) / 2, y0 + 44, '429 拒绝', 's', { a: 'middle', f: 'var(--bad)', w: 600, z: 11 });
    } else {
      // delete 从闸门下方绕过，直抵节点区
      o += `<path data-act d="M${xAct + wAct + 2} ${actY + 28} L${xNodes - 5} ${actY + 28}" fill="none" stroke="var(--warn)" stroke-width="2.4" marker-end="${f.arrow('route')}"/>`;
      o += txt(xGate + wGate / 2, actY + 18, '绕开 PDB 闸门直接删 Pod', 's', { a: 'middle', f: 'var(--warn)', w: 600, z: 11.5 });
    }

    // 右侧三台节点（node-1、node-2、node-3；node-2 第 2、3 步均禁止调度，57cjn 补在可调度节点并标示意）
    const ng = 12, nw = Math.floor((wNodes - ng * 2) / 3);
    const nodes = [
      { name: 'node-1', sub: 'Ready', pods: [{ id: 'plzgf 1/1', st: 'ok' }] },
      {
        name: 'node-2',
        sub: isBlock ? '禁止调度·卡住' : isDel ? '禁止调度' : 'Ready',
        warn: isBlock || isDel,
        pods: isPass
          ? [{ id: 'mxf9k 1/1', st: 'ok' }, { id: 'wqgxf 0/1 补', st: 'route' }]
          : isBlock
            ? [{ id: 'mxf9k 1/1 (留)', st: 'ok' }]
            : [{ id: 'mxf9k 已删', st: 'gone' }],
      },
      {
        name: 'node-3',
        sub: isPass ? '已排空' : 'Ready',
        warn: isPass,
        pods: isPass
          ? [{ id: 'kxs99 请走', st: 'gone' }]
          : isDel
            ? [{ id: '57cjn 补(示意)', st: 'ok' }]
            : [],
      },
    ];
    nodes.forEach((nd, i) => {
      const nx = xNodes + i * (nw + ng);
      o += `<rect x="${nx}" y="${y0}" width="${nw}" height="178" rx="4" fill="var(--sea)" stroke="${nd.warn ? 'var(--warn)' : 'var(--ink-2)'}"/>`;
      o += txt(nx + nw / 2, y0 + 21, nd.name, 'm', { a: 'middle', w: 600, z: 12.5 });
      o += txt(nx + nw / 2, y0 + 38, nd.sub, 's', { a: 'middle', f: nd.warn ? 'var(--warn)' : 'var(--ink-2)', z: 10.5 });
      nd.pods.forEach((p, j) => {
        const py = y0 + 52 + j * 44;
        const pCol = p.st === 'ok' ? 'ok' : p.st === 'route' ? 'route' : 'bad';
        o += `<rect${p.st !== 'ok' || isDel ? ' data-hot' : ''} x="${nx + 10}" y="${py}" width="${nw - 20}" height="34" rx="3" fill="${p.st === 'gone' ? 'transparent' : 'var(--shoal)'}" stroke="var(--${pCol})" stroke-width="1.5"${p.st === 'gone' ? ' stroke-dasharray="4 3"' : ''}/>`;
        o += txt(nx + nw / 2, py + 21, p.id, 's', { a: 'middle', f: `var(--${pCol})`, w: 600, z: 11 });
      });
      if (!nd.pods.length) o += txt(nx + nw / 2, y0 + 104, '无 notes', 's', { a: 'middle', f: 'var(--ink-3)', z: 11 });
    });

    // 底部一句短提醒
    o += txt(0, y0 + 198, '注：坏 Pod (0/1) 也会卡住排空，配 unhealthyPodEvictionPolicy: AlwaysAllow 可放行', 's', { f: 'var(--ink-2)', z: 10.5 });

    f.draw(o, y0 + 210);
  }

  function draw(hot) {
    const N = !f.wide;
    const W = f.W;
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });

    if (v.mode === 'hpa') drawHpa(W, N, v);
    else drawPdb(W, N, v);

    if (hot) {
      f.svg.querySelectorAll('[data-hot],[data-act]').forEach((el) => {
        f.anim(el, [{ opacity: 0.25, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 380 });
      });
    }
  }

  draw(false);
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
