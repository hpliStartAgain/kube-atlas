// 通用图形：有 topology 的条目画分区与有向边（控制、转发、回包分开），可沿边前进、回溯、聚焦和还原；
// 其余条目用步骤与对象的对应关系标示读图线索和本轮观察。
import { h, s, intIn, legend, measure } from './core.js';
import { lessonScene, lessonSceneState, lessonObservation } from './lesson-scenes.js';

const KINDS = { control: 'control', forward: 'forward', return: 'return' };

function nodesOf(item) {
  return Array.isArray(item.nodes) ? item.nodes.map((n) => String(n)) : [];
}

function topoOf(item) {
  const nodes = nodesOf(item);
  const n = nodes.length;
  const t = item.topology && typeof item.topology === 'object' ? item.topology : {};
  const okIdx = (i) => Number.isInteger(i) && i >= 0 && i < n;
  const edges = (Array.isArray(t.edges) ? t.edges : [])
    .filter((e) => e && okIdx(e.from) && okIdx(e.to) && e.from !== e.to)
    .map((e) => ({
      from: e.from,
      to: e.to,
      kind: KINDS[e.kind] || 'forward',
      label: typeof e.label === 'string' ? e.label : '',
    }));
  const used = new Set();
  const zones = (Array.isArray(t.zones) ? t.zones : [])
    .filter((z) => z && Array.isArray(z.nodes))
    .map((z) => ({
      label: typeof z.label === 'string' ? z.label : '',
      nodes: z.nodes.filter((i) => okIdx(i) && !used.has(i) && used.add(i)),
    }))
    .filter((z) => z.nodes.length);
  const rest = nodes.map((_, i) => i).filter((i) => !used.has(i));
  if (rest.length) zones.push({ label: '', nodes: rest });
  return { nodes, zones, edges };
}

// 证据门控：演练中只有已取证的 probe 指向的节点才显示为「已查」。
function checkedNodes(R) {
  const n = nodesOf(R.item).length;
  if (!R.incident || (R.ctx.revealed && !R.ctx.inspecting))
    return new Set(Array.from({ length: n }, (_, i) => i));
  const seen = new Set(Array.isArray(R.ctx.seen) ? R.ctx.seen : []);
  const out = new Set();
  for (const p of Array.isArray(R.item.probes) ? R.item.probes : []) {
    if (p && seen.has(p.id) && Number.isInteger(p.focus)) out.add(p.focus);
  }
  return out;
}

// Incident edge labels are historical explanations, independent of inspected endpoints.
// The host's model mode also sets revealed, so it must not open the debrief gate.
function edgeExplanation(R, edge) {
  if (!edge.label) return '';
  if (!R.incident) return edge.label;
  if (!R.ctx.revealed || R.ctx.mode === 'model') return '';
  return `${edge.label.includes('修复后') ? '复盘中的修复后对照' : '故障时'}：${edge.label}`;
}

// 按估算像素宽度截断
function fit(label, px) {
  if (measure(label, 14.5) <= px) return label;
  let out = '';
  for (const ch of label) {
    if (measure(`${out}${ch}…`, 14.5) > px) break;
    out += ch;
  }
  return `${out}…`;
}

function nodeLines(label, width) {
  const qualifier = label.indexOf('（');
  if (qualifier > 0 && measure(label, 14.5) > width) {
    return [...nodeLines(label.slice(0, qualifier), width), ...nodeLines(label.slice(qualifier), width)];
  }
  const lines = [];
  let line = '';
  for (const ch of label) {
    if (line && measure(line + ch, 14.5) > width) {
      lines.push(line);
      line = '';
    }
    line += ch;
  }
  if (line) lines.push(line);
  return lines;
}

// A numbered badge masks crossing lines. Nearby labels move along the canvas,
// with a short leader retaining their association with the original arc.
function arcBadges(arcs, wide) {
  const placed = [];
  return arcs.map((a) => {
    const x = Math.max(15, Math.min(wide ? 845 : 294, a.lx));
    let y = a.ly;
    let offset = 0;
    while (placed.some((p) => Math.abs(p.x - x) < 26 && Math.abs(p.y - y) < 25)) {
      offset += 1;
      y = a.ly + (offset % 2 ? -1 : 1) * Math.ceil(offset / 2) * 26;
    }
    y = Math.max(15, y);
    const p = { x, y };
    placed.push(p);
    return p;
  });
}

// 节点按分区顺序排成一行（窄屏为一列），分区内按转发边的层次排序；
// 所有连线画成弧线绕开中间节点，按区间分层避免重叠。
function orderNodes(topo) {
  const n = topo.nodes.length;
  const rank = new Array(n).fill(0);
  for (let k = 0; k < n; k += 1) {
    for (const e of topo.edges)
      if (e.kind === 'forward' && rank[e.to] < rank[e.from] + 1) rank[e.to] = Math.min(n, rank[e.from] + 1);
  }
  // 只有控制关系的节点（如记录表、控制器）排在本分区末尾
  topo.nodes.forEach((_, i) => {
    if (!topo.edges.some((e) => e.kind !== 'control' && (e.from === i || e.to === i))) rank[i] = n + 1;
  });
  const order = [];
  topo.zones.forEach((z, zi) => {
    [...z.nodes].sort((a, b) => rank[a] - rank[b] || a - b).forEach((ni) => order.push({ ni, zi }));
  });
  return order;
}

function levels(topo, col) {
  const lv = [];
  const busy = [];
  const idx = topo.edges
    .map((e, i) => i)
    .sort((a, b) => {
      const ea = topo.edges[a];
      const eb = topo.edges[b];
      return Math.abs(col[ea.from] - col[ea.to]) - Math.abs(col[eb.from] - col[eb.to]) || a - b;
    });
  for (const i of idx) {
    const e = topo.edges[i];
    const lo = Math.min(col[e.from], col[e.to]);
    const hi = Math.max(col[e.from], col[e.to]);
    let l = 0;
    while ((busy[l] || []).some(([a, b]) => lo < b && a < hi)) l += 1;
    (busy[l] = busy[l] || []).push([lo, hi]);
    lv[i] = l;
  }
  return lv;
}

function ports(topo, col) {
  // 每个节点上的连接点：按另一端位置排序，均匀分布
  const at = topo.nodes.map(() => []);
  topo.edges.forEach((e, i) => {
    at[e.from].push({ i, end: 'from', other: col[e.to] });
    at[e.to].push({ i, end: 'to', other: col[e.from] });
  });
  const res = topo.edges.map(() => ({}));
  at.forEach((list) => {
    list.sort((a, b) => a.other - b.other || a.i - b.i);
    list.forEach((p, k) => {
      res[p.i][p.end] = (k + 1) / (list.length + 1);
    });
  });
  return res;
}

function layoutTopo(topo, wide) {
  const order = orderNodes(topo);
  const col = [];
  order.forEach((o, k) => {
    col[o.ni] = k;
  });
  const lv = levels(topo, col);
  const pt = ports(topo, col);
  const n = order.length;
  const zones = topo.zones.length;
  const pos = {};
  const zoneRects = [];
  if (wide) {
    const gap = 22;
    const zgap = 26;
    const w = Math.min(176, (844 - (n - 1) * gap - (zones - 1) * zgap) / n);
    const total = n * w + (n - 1) * gap + (zones - 1) * zgap;
    const arcH = (e, i) => 30 + lv[i] * 24 + (Math.abs(col[e.from] - col[e.to]) - 1) * 6;
    const maxH = Math.max(0, ...topo.edges.map(arcH));
    const top = 54 + maxH * 0.78;
    let x = (860 - total) / 2;
    order.forEach((o, k) => {
      if (k > 0 && order[k - 1].zi !== o.zi) x += zgap;
      pos[o.ni] = { x, y: top, w, h: 90 };
      x += w + gap;
    });
    topo.zones.forEach((z) => {
      const xs = z.nodes.map((ni) => pos[ni]);
      const x0 = Math.min(...xs.map((p) => p.x)) - 10;
      const x1 = Math.max(...xs.map((p) => p.x + p.w)) + 10;
      zoneRects.push({ x: x0, y: top - 12, w: x1 - x0, h: 90 + 50, label: z.label, labelAt: 'bottom' });
    });
    const arcs = topo.edges.map((e, i) => {
      const a = pos[e.from];
      const b = pos[e.to];
      const x1 = a.x + a.w * pt[i].from;
      const x2 = b.x + b.w * pt[i].to;
      const y = top;
      const hh = arcH(e, i);
      return {
        d: `M${x1.toFixed(1)} ${y}C${x1.toFixed(1)} ${y - hh} ${x2.toFixed(1)} ${y - hh} ${x2.toFixed(1)} ${y - 2}`,
        lx: (x1 + x2) / 2,
        ly: y - hh * 0.75 - 5,
      };
    });
    return { W: 860, H: top + 90 + 46, pos, zoneRects, arcs, wide };
  }
  const bx = 8;
  const bw = 196;
  const arcW = (e, i) => 24 + lv[i] * 18 + (Math.abs(col[e.from] - col[e.to]) - 1) * 4;
  let y = 8;
  order.forEach((o, k) => {
    const first = k === 0 || order[k - 1].zi !== o.zi;
    if (first) y += (k === 0 ? 0 : 12) + (topo.zones[o.zi].label ? 24 : 8);
    pos[o.ni] = { x: bx, y, w: bw, h: 78 };
    y += 78 + 14;
  });
  topo.zones.forEach((z) => {
    const ys = z.nodes.map((ni) => pos[ni]);
    const y0 = Math.min(...ys.map((p) => p.y)) - (z.label ? 26 : 8);
    const y1 = Math.max(...ys.map((p) => p.y + p.h)) + 8;
    zoneRects.push({ x: 6, y: y0, w: bw + 12, h: y1 - y0, label: z.label, labelAt: 'top' });
  });
  const arcs = topo.edges.map((e, i) => {
    const a = pos[e.from];
    const b = pos[e.to];
    const xr = bx + bw;
    const y1 = a.y + a.h * pt[i].from;
    const y2 = b.y + b.h * pt[i].to;
    const ww = Math.min(108, arcW(e, i));
    return {
      d: `M${xr} ${y1.toFixed(1)}C${xr + ww} ${y1.toFixed(1)} ${xr + ww} ${y2.toFixed(1)} ${xr + 2} ${y2.toFixed(1)}`,
      lx: xr + ww * 0.75 + 2,
      ly: (y1 + y2) / 2,
    };
  });
  return { W: 310, H: y - 6, pos, zoneRects, arcs, wide };
}

function drawTopo(R, variant, topo, st) {
  const g = R.kit(variant);
  const L = layoutTopo(topo, variant === 'w');
  const checked = checkedNodes(R);
  const kids = [];
  L.zoneRects.forEach((z, i) => {
    kids.push(
      g.zone(z.x, z.y, z.w, z.h, z.labelAt === 'top' ? z.label : '', { tone: i % 2 ? 'gray' : 'blue' })
    );
    if (z.labelAt === 'bottom' && z.label)
      kids.push(g.text(z.x + 12, z.y + z.h - 12, z.label, { cls: 'ka-model-t-zone' }));
  });
  const badges = arcBadges(L.arcs, L.wide);
  topo.edges.forEach((e, i) => {
    const explanation = edgeExplanation(R, e);
    const inPath = st.hop > 0 && i < st.hop;
    const current = st.hop > 0 && i === st.hop - 1;
    const a = L.arcs[i];
    const badge = badges[i];
    const arrow = g.arrow(a.d, e.kind, {
      hot: current,
      dim: st.hop > 0 && !inPath,
    });
    arrow.append(
      s('path', { d: `M${a.lx} ${a.ly + 5}L${badge.x} ${badge.y}`, class: 'ka-topology-badge-leader' })
    );
    arrow.append(s('circle', { cx: badge.x, cy: badge.y, r: 11, class: 'ka-topology-badge-bg' }));
    arrow.append(
      g.text(badge.x, badge.y + 5, String(i + 1), { anchor: 'middle', cls: 'ka-topology-badge-text' })
    );
    if (explanation) arrow.append(s('title', {}, `${i + 1} · ${explanation}`));
    kids.push(arrow);
  });
  topo.nodes.forEach((name, i) => {
    const p = L.pos[i];
    const known = checked.has(i);
    const curNode = st.hop > 0 && topo.edges[st.hop - 1].to === i;
    const lines = nodeLines(name, p.w - 18);
    const box = g.box(p.x, p.y, p.w, p.h, {
      tone: !known ? 'unknown' : curNode ? 'green' : 'blue',
      title: lines[0],
      sub: [...lines.slice(1), ...(!known ? ['未查'] : [])],
      hot: R.ctx.focus === i || st.pick === i,
      lh: 18,
    });
    box.append(s('title', {}, name));
    box.setAttribute('aria-label', name);
    box.setAttribute('data-ka-pick', `pick=${i}`);
    box.classList.add('ka-model-pickable');
    kids.push(box);
  });
  const label = `拓扑：${topo.nodes.length} 个节点，${topo.edges.length} 条连线${st.hop ? `；当前沿第 ${st.hop} 段到达 ${topo.nodes[topo.edges[st.hop - 1].to]}` : ''}。`;
  return g.root(L.W, L.H, label, kids);
}

// 每列代表一次独立观察。圆圈按 focus 定位对象，实心勾只对应本轮已操作的检查。
function drawGeneric(R, variant, nodes, st) {
  const g = R.kit(variant);
  const wide = variant === 'w';
  const rows = (R.incident ? R.item.probes : R.item.steps) ?? [];
  const seen = new Set(R.incident ? R.ctx.seen : R.ctx.executed);
  const W = wide ? 860 : 330;
  const header = wide ? 37 : 0;
  const stride = wide ? 49 : 67;
  const col = (i) => 504 + ((i + 0.5) * 340) / Math.max(1, rows.length);
  const kids = [];
  const heading = R.incident ? '检查' : '步骤';
  const describe = [];
  const current = st.pick >= 0 ? st.pick : R.ctx.focus;
  if (wide) {
    kids.push(
      g.text(23, 23, '观察对象', { cls: 'ka-model-t-zone' }),
      g.text(250, 23, '看什么', { cls: 'ka-model-t-zone' })
    );
    rows.forEach((_, i) => {
      kids.push(
        g.text(col(i), 23, String(i + 1).padStart(2, '0'), {
          anchor: 'middle',
          cls: 'ka-model-t-mono' + (i === R.ctx.activeIndex ? ' ka-index-current' : ' ka-index-idle'),
        })
      );
    });
  }
  nodes.forEach((name, i) => {
    const y = header + i * stride + 5;
    const h = stride - 9;
    const matches = rows.flatMap((row, j) => (row.focus === i ? [j] : []));
    const observed = (j) => seen.has(R.incident ? rows[j].id : j);
    const done = matches.filter(observed).length;
    const hot = current === i;
    const sub = R.item.contrast?.cues[i] || '';
    const group = s('g', {
      'data-ka-pick': 'pick=' + i,
      class: 'ka-model-pickable ka-index-line' + (hot ? ' current' : ''),
    });
    const status = matches.length ? `${done} / ${matches.length}` : '背景';
    describe.push(`${name}，${sub}，${heading} ${status}`);
    group.append(s('title', {}, `${name} · ${sub} · ${status}`));
    group.append(s('rect', { x: 6, y, width: W - 12, height: h, rx: 8, class: 'ka-index-row' }));
    group.append(
      g.text(22, y + (wide ? h / 2 + 5 : 23), fit(name, wide ? 207 : 222), { cls: 'ka-model-t-title' })
    );
    group.append(
      g.text(wide ? 250 : 22, y + (wide ? h / 2 + 5 : 45), fit(sub, wide ? 240 : 280), {
        cls: 'ka-model-t-sub',
      })
    );
    if (wide) {
      rows.forEach((row, j) => {
        const cx = col(j),
          cy = y + h / 2;
        if (row.focus !== i) {
          group.append(s('circle', { cx, cy, r: 2, class: 'ka-index-empty' }));
          return;
        }
        const known = observed(j);
        const point = s('g', { class: 'ka-index-point' + (known ? ' visited' : '') });
        point.append(
          s('title', {}, `${heading} ${j + 1} · ${row.label || row.title || name}`),
          s('circle', { cx, cy, r: 10 })
        );
        if (known) point.append(s('path', { d: `M${cx - 4.5} ${cy}l3 3 6-6` }));
        else if (j === R.ctx.activeIndex) point.append(s('circle', { cx, cy, r: 4, class: 'ka-index-core' }));
        group.append(point);
      });
    } else {
      group.append(g.text(307, y + 23, status, { anchor: 'end', cls: 'ka-model-t-note ka-model-t-mono' }));
    }
    kids.push(group);
  });
  return g.root(
    W,
    header + nodes.length * stride + 3,
    `${heading}与对象的关系。各对象的已执行数 / 关联总数：${describe.join('。')}。`,
    kids
  );
}

function related(R, i) {
  const rows = (R.incident ? R.item.probes : R.item.steps) ?? [];
  const seen = new Set(R.incident ? R.ctx.seen : R.ctx.executed);
  return rows.flatMap((row, index) => {
    if (row?.focus !== i) return [];
    const found = seen.has(R.incident ? row.id : index);
    const label = R.incident
      ? `${found ? '已取证' : '选择检查'} · ${row.label || row.id}`
      : `${found ? '回看' : '定位'}第 ${index + 1} 步 · ${row.title}`;
    if (typeof R.ctx.onLocate !== 'function') return [label];
    const action = h('button', { type: 'button', class: 'text-button ka-locate', text: label });
    action.addEventListener('click', () => R.ctx.onLocate(index));
    return [action];
  });
}

function pickControls(R, nodes) {
  return R.seg('pick', '选一个对象', [{ v: -1, t: '全部' }, ...nodes.map((n, i) => ({ v: i, t: n }))]);
}

function pickDetail(R, nodes) {
  const i = R.params.pick;
  if (i < 0) return null;
  const lines = related(R, i);
  return h(
    'div',
    { class: 'ka-model-detail' },
    h('b', { text: nodes[i] }),
    R.item.contrast?.cues[i] ? h('p', { class: 'ka-model-note', text: R.item.contrast.cues[i] }) : null,
    lines.length
      ? h(
          'ul',
          null,
          lines.map((t) => h('li', null, t))
        )
      : h('p', { class: 'ka-model-note', text: '这个对象用于说明关系，没有直接对应的操作。' })
  );
}

function edgeList(R, topo, checked, st) {
  const kindText = { control: '控制', forward: '转发', return: '回包' };
  return h(
    'ol',
    { class: 'ka-model-log ka-model-edges', 'aria-label': '连线' },
    topo.edges.map((e, i) => {
      const explanation = edgeExplanation(R, e);
      return h('li', {
        class: st.hop === i + 1 ? 'ka-model-step-on' : null,
        'aria-current': st.hop === i + 1 ? 'step' : null,
        text: `${topo.nodes[e.from]} → ${topo.nodes[e.to]}（${kindText[e.kind]}）${explanation ? ` · ${explanation}` : ''}`,
      });
    })
  );
}

const LINE_LEGEND = [
  { line: 'forward', text: '数据转发' },
  { line: 'return', text: '回包' },
  { line: 'control', text: '控制关系' },
];

export default {
  kind: 'topology',
  title: '对象与连线',
  ids: [],
  schema(item) {
    const n = nodesOf(item).length;
    const e = topoOf(item).edges.length;
    return { pick: intIn(-1, Math.max(-1, n - 1)), hop: intIn(0, e) };
  },
  defaults() {
    return { pick: -1, hop: 0 };
  },
  compute(p, item) {
    return { ...p, topo: topoOf(item) };
  },
  op(op, params, state) {
    const e = state.topo.edges;
    if (op === 'fwd') {
      if (params.hop >= e.length) return { error: '已到最后一段' };
      const hop = params.hop + 1;
      const ed = e[hop - 1];
      return {
        params: { ...params, hop },
        text: `第 ${hop} 段：${state.topo.nodes[ed.from]} → ${state.topo.nodes[ed.to]}`,
      };
    }
    if (op === 'back') {
      if (params.hop <= 0) return { error: '已回到起点' };
      return {
        params: { ...params, hop: params.hop - 1 },
        text: params.hop - 1 ? `回到第 ${params.hop - 1} 段` : '回到起点',
      };
    }
    return null;
  },
  render(R) {
    const st = R.state;
    const topo = st.topo;
    const checked = checkedNodes(R);
    const cur = st.hop > 0 ? topo.edges[st.hop - 1] : null;
    const kinds = [...new Set(topo.edges.map((e) => e.kind))];
    const curText = cur
      ? `${topo.nodes[cur.from]} → ${topo.nodes[cur.to]}（${{ control: '控制', forward: '转发', return: '回包' }[cur.kind]}）${edgeExplanation(R, cur) ? ` · ${edgeExplanation(R, cur)}` : ''}`
      : '还未前进';
    return {
      title: '对象与连线',
      wide: drawTopo(R, 'w', topo, st),
      narrow: drawTopo(R, 'n', topo, st),
      legend: legend([
        ...LINE_LEGEND.filter((l) => kinds.includes(l.line)),
        { tone: 'green', text: '当前读到的节点' },
        ...(R.incident ? [{ tone: 'unknown', dash: true, text: '未查对象' }] : []),
      ]),
      controls: [
        h(
          'div',
          { class: 'ka-model-acts' },
          R.act('back', '← 上一段', { disabled: st.hop <= 0 }),
          h('span', { class: 'ka-model-stepno', text: `${st.hop} / ${topo.edges.length} 段` }),
          R.act('fwd', '下一段 →', { primary: true, disabled: st.hop >= topo.edges.length })
        ),
        pickControls(R, topo.nodes),
      ],
      readouts: [
        { k: 'hop', label: '当前段', value: curText, tone: cur ? 'green' : 'gray' },
        R.incident
          ? { k: 'checked', label: '已查对象', value: `${checked.size} / ${topo.nodes.length}`, tone: 'gray' }
          : { k: 'checked', label: '图中对象', value: String(topo.nodes.length), tone: 'gray' },
      ],
      extra: [edgeList(R, topo, checked, st), pickDetail(R, topo.nodes)],
      boundary: R.incident
        ? '沿连线看对象关系。前进、回看只改变读图位置，检查结果仍看当前输出。故障时的关系说明在复盘中显示。'
        : '顺着箭头看对象关系，点对象可找到对应步骤。',
    };
  },
};

export const generic = {
  kind: 'generic',
  title: '观察对象',
  ids: [],
  schema(item) {
    return { pick: intIn(-1, Math.max(-1, nodesOf(item).length - 1)) };
  },
  defaults() {
    return { pick: -1 };
  },
  compute(p) {
    return { ...p };
  },
  render(R) {
    const nodes = nodesOf(R.item);
    if (!nodes.length) {
      return {
        wide: null,
        legend: null,
        controls: [h('p', { class: 'ka-model-note', text: '这项练习没有对象图。' })],
        readouts: [],
      };
    }
    const checked = checkedNodes(R);
    const scene = !R.incident && lessonSceneState(R.item, R.ctx, R.state.pick);
    return {
      badge: scene ? { t: '机制示意', tone: 'blue' } : undefined,
      title: scene ? scene.title : R.incident ? '检查与对象' : '步骤与对象',
      wide: scene ? lessonScene(R, 'w') : drawGeneric(R, 'w', nodes, R.state),
      narrow: scene ? lessonScene(R, 'n') : drawGeneric(R, 'n', nodes, R.state),
      legend: scene
        ? h(
            'div',
            { class: 'ka-lesson-legend' },
            h('span', { text: '点对象定位步骤' }),
            h('span', { text: '圆点记录已运行步骤' })
          )
        : h(
            'div',
            { class: 'ka-index-legend' },
            h('span', {}, h('b', { class: 'ka-index-icon' }), R.incident ? '还未检查' : '待观察'),
            h('span', {}, h('b', { class: 'ka-index-icon visited' }, '✓'), R.incident ? '本轮已查' : '已运行'),
            h('span', {}, R.incident ? '列号对应检查清单' : '列号对应课堂步骤')
          ),
      controls: [pickControls(R, nodes)],
      readouts: R.incident
        ? [{ k: 'checked', label: '已查对象', value: `${checked.size} / ${nodes.length}`, tone: 'gray' }]
        : [],
      extra: scene
        ? [
            lessonObservation(R),
            h(
              'details',
              { class: 'ka-lesson-index' },
              h('summary', { text: '展开步骤与对象索引' }),
              h(
                'div',
                { class: 'ka-lesson-index-fig ka-model-fig ka-model-fig-dual' },
                drawGeneric(R, 'w', nodes, R.state),
                drawGeneric(R, 'n', nodes, R.state)
              )
            ),
            pickDetail(R, nodes),
          ]
        : pickDetail(R, nodes),
      boundary: '点一行，查看对应检查或步骤。检查按主要观察对象归类，结果以本次输出为准。',
    };
  },
};
