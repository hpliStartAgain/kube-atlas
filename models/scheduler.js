// 调度模型：按默认插件顺序逐节点过滤（污点、节点选择、资源），再对可行节点按 LeastAllocated 打分。
import { s, oneOf, legend, matchFocus } from './core.js';
import { lessonDiagram, lessonFrameOf, lessonLegend } from './journey.js';

export const NODES = [
  { name: 'node-a', cpu: 2000, mem: 4096, ucpu: 1500, umem: 1024, disk: 'hdd', taint: null },
  { name: 'node-b', cpu: 4000, mem: 8192, ucpu: 1000, umem: 6656, disk: 'ssd', taint: null },
  {
    name: 'node-c',
    cpu: 4000,
    mem: 8192,
    ucpu: 500,
    umem: 2048,
    disk: 'ssd',
    taint: { key: 'dedicated', value: 'infra' },
  },
  {
    name: 'node-d',
    cpu: 2000,
    mem: 4096,
    ucpu: 800,
    umem: 1536,
    disk: 'ssd',
    taint: { key: 'node-role.kubernetes.io/control-plane', value: '' },
  },
];

const taintText = (t) => `{${t.key}: ${t.value}}`;
const SHORT = {
  'node(s) had untolerated taint': '未容忍污点',
  "node(s) didn't match Pod's node affinity/selector": '节点标签不匹配',
  'Insufficient cpu': 'CPU 不足',
  'Insufficient memory': '内存不足',
};

export function schedModel(p) {
  const rows = NODES.map((n) => {
    let reason = '';
    let plugin = '';
    if (n.taint && !(p.tolerate === 'infra' && n.taint.key === 'dedicated')) {
      plugin = 'TaintToleration';
      reason = `node(s) had untolerated taint ${taintText(n.taint)}`;
    } else if (p.selector === 'ssd' && n.disk !== 'ssd') {
      plugin = 'NodeAffinity';
      reason = "node(s) didn't match Pod's node affinity/selector";
    } else if (n.ucpu + p.cpu > n.cpu) {
      plugin = 'NodeResourcesFit';
      reason = 'Insufficient cpu';
    } else if (n.umem + p.mem > n.mem) {
      plugin = 'NodeResourcesFit';
      reason = 'Insufficient memory';
    }
    const fit = !reason;
    const score = fit
      ? Math.round((((n.cpu - n.ucpu - p.cpu) / n.cpu + (n.mem - n.umem - p.mem) / n.mem) / 2) * 100)
      : null;
    return { ...n, fit, reason, plugin, score };
  });
  const feasible = rows.filter((r) => r.fit);
  let chosen = '';
  if (feasible.length) {
    const best = Math.max(...feasible.map((r) => r.score));
    chosen = feasible.find((r) => r.score === best).name;
  }
  let message = '';
  if (!chosen) {
    const counts = new Map();
    rows.forEach((r) => counts.set(r.reason, (counts.get(r.reason) || 0) + 1));
    const parts = [...counts.entries()].map(([r, c]) => `${c} ${r}`).sort();
    message = `0/${rows.length} nodes are available: ${parts.join(', ')}.`;
  }
  return { rows, feasible: feasible.length, chosen, message };
}

export function schedulerLessonFrame(index, item) {
  const r = (k, label, value, tone = 'blue') => ({ k, label, value, tone });
  const healthy = { cpu: 500, mem: 1024, selector: 'none', tolerate: 'none' };
  return lessonFrameOf(index, item, 'scheduler', [
    {
      values: healthy,
      caption:
        '这一步实测查到独立 Pod schedule-check 已绑定且 Running，还没有节点名或调度得分。可调图里的四个节点和资源数值属于另一组教学条件。',
      readouts: [
        r('pod', '对象', '独立 Pod schedule-check'),
        r('phase', 'phase', 'Running', 'green'),
        r('bound', 'bound', 'true', 'green'),
      ],
    },
    {
      values: { ...healthy, selector: 'ssd', mem: 2048 },
      caption:
        '这一步按不存在的 atlas.example/zone=nonexistent 删除重建，单节点过滤失败，并未原地迁移。四节点模型没有这个标签条件，控件起点只是另一组没有可行节点的独立对照。',
      readouts: [
        r('selector', 'nodeSelector', 'atlas.example/zone: nonexistent'),
        r('phase', 'phase / bound', 'Pending / false', 'amber'),
        r('condition', 'PodScheduled', 'False / Unschedulable', 'red'),
        r(
          'event',
          '过滤事件',
          "0/1 nodes are available: 1 node(s) didn't match Pod's node affinity/selector.",
          'red'
        ),
      ],
    },
    {
      values: { ...healthy, selector: 'ssd', mem: 2048 },
      caption:
        '实测中 schedule-check 仍为 Pending，这一步还查了两个 web 后端和独立请求。它调度失败，不能据此认定 Service 也发生了故障。',
      readouts: [
        r('pod', 'schedule-check', '0/1 Pending；IP <none>', 'amber'),
        r('backends', '已运行的 web 后端', 'web-a / web-b：1/1 Running', 'green'),
        r('slice', 'EndpointSlice', 'web-a(ready=true), web-b(ready=true)', 'green'),
        r('request', '经 Service 请求', 'atlas-web-b', 'green'),
      ],
    },
    {
      values: healthy,
      caption:
        '去掉 nodeSelector 并删除重建后，实测查到新 UID 的 Pod 已 Running，请求也成功了。这一步没有采集调度得分或具体绑定节点名。',
      readouts: [
        r('phase', 'phase / bound', 'Running / true', 'green'),
        r('request', '从重建 Pod 请求 Service', 'rc=0；body=atlas-web-a', 'green'),
        r('identity', '对象身份', '新 UID，与故障 Pod 不同'),
      ],
    },
    {
      values: healthy,
      caption:
        '这一步用教学样例对照标签不匹配的 FailedScheduling 和资源视图，不是恢复后重测得到的新故障。1900m / 3Gi 只属于示例单节点，四节点评分仍用于独立推演。',
      readouts: [
        r(
          'event',
          'FailedScheduling 示例',
          "0/1 nodes are available: 1 node(s) didn't match Pod's node affinity/selector.",
          'amber'
        ),
        r('taints', '示例节点 Taints', '<none>'),
        r('resources', '示例节点 allocatable', 'cpu 1900m，memory 3Gi'),
        r('comparison', '资源过滤比较', 'Pod requests 之和与 allocatable'),
      ],
    },
  ]);
}

function bar(g, x, y, w, used, req, total, label) {
  const k = w / total;
  const over = used + req > total;
  const reqW = Math.min(req * k, w * 0.45 + Math.max(0, total - used) * k);
  const kids = [
    s('rect', { x, y, width: w, height: 12, rx: 3, class: 'ka-model-bar-bg' }),
    s('rect', { x, y, width: Math.min(used * k, w), height: 12, rx: 3, class: 'ka-model-bar-used' }),
    s('rect', {
      x: x + Math.min(used * k, w),
      y,
      width: reqW,
      height: 12,
      class: over ? 'ka-model-bar-over' : 'ka-model-bar-req',
    }),
    s('path', { d: `M${x + w} ${y - 3}V${y + 15}`, class: 'ka-model-bar-cap' }),
    g.text(x, y - 5, label, { cls: 'ka-model-t-note' }),
  ];
  return s('g', null, kids);
}

function draw(R, variant, m) {
  if (R.projected && R.frame?.schematic) return lessonDiagram(R, variant);
  const g = R.kit(variant);
  const p = R.params;
  const wide = variant === 'w';
  const hot = matchFocus(R.item, R.ctx.focus, {
    filter: ['过滤', 'filter', 'taint', '污点', 'selector', '亲和'],
    score: ['打分', 'score'],
    bind: ['绑定', 'bind'],
  });
  const kids = [];
  m.rows.forEach((r, i) => {
    const x = wide ? 10 + i * 212 : 6;
    const y = wide ? 10 : 8 + i * 134;
    const w = wide ? 200 : 318;
    const hgt = wide ? 270 : 124;
    const tone = r.name === m.chosen ? 'green' : r.fit ? 'blue' : 'red';
    kids.push(
      g.box(x, y, w, hgt, {
        tone,
        title: '',
        sub: [],
        hot:
          (hot === 'bind' && r.name === m.chosen) || (hot === 'filter' && !r.fit) || (hot === 'score' && r.fit),
      })
    );
    kids.push(g.text(x + 12, y + 24, r.name, { cls: 'ka-model-t-title ka-model-t-mono' }));
    kids.push(
      g.text(x + w - 12, y + 24, `disk=${r.disk}`, { anchor: 'end', cls: 'ka-model-t-sub ka-model-t-mono' })
    );
    const bw = wide ? w - 24 : 140;
    const bx = x + 12;
    const by = y + (wide ? 76 : 66);
    kids.push(bar(g, bx, by, bw, r.ucpu, p.cpu, r.cpu, `CPU ${r.ucpu}+${p.cpu}/${r.cpu}m`));
    kids.push(
      bar(g, bx, by + (wide ? 42 : 36), bw, r.umem, p.mem, r.mem, `内存 ${r.umem}+${p.mem}/${r.mem}Mi`)
    );
    const vx = wide ? x + 12 : x + 170;
    const vy = wide ? y + 170 : y + 62;
    if (r.taint)
      kids.push(
        g.text(x + 12, y + 44, `污点 ${r.taint.key === 'dedicated' ? 'dedicated=infra' : 'control-plane'}`, {
          cls: 'ka-model-t-note',
        })
      );
    if (r.fit) {
      kids.push(g.tick(vx + 8, vy - 4, 6));
      kids.push(g.text(vx + 24, vy + 1, '通过过滤', { cls: 'ka-model-t-good' }));
      const sw = wide ? w - 24 : 130;
      kids.push(s('rect', { x: vx, y: vy + 14, width: sw, height: 10, rx: 3, class: 'ka-model-bar-bg' }));
      kids.push(
        s('rect', {
          x: vx,
          y: vy + 14,
          width: (sw * Math.max(0, r.score)) / 100,
          height: 10,
          rx: 3,
          class: 'ka-model-bar-score',
        })
      );
      kids.push(g.text(vx, vy + 44, `得分 ${r.score}`, { cls: 'ka-model-t-sub' }));
      if (r.name === m.chosen)
        kids.push(g.pill(x + w - 64, wide ? y + hgt - 18 : vy + 40, '绑定', 'green', { w: 52 }));
    } else {
      kids.push(g.cross(vx + 8, vy - 4, 6));
      kids.push(g.text(vx + 24, vy + 1, SHORT[r.reason.split(' {')[0]] || r.reason, { cls: 'ka-model-t-bad' }));
      kids.push(g.text(vx, vy + 24, r.plugin, { cls: 'ka-model-t-note ka-model-t-mono' }));
    }
  });
  const label = `调度：${m.chosen ? `${m.feasible} 个节点可行，绑定 ${m.chosen}` : m.message}`;
  return g.root(wide ? 860 : 330, wide ? 290 : 4 * 134 + 4, label, kids);
}

export default {
  lessonFrame: schedulerLessonFrame,
  kind: 'scheduler',
  title: '调度过滤与打分',
  ids: ['scheduler'],
  schema() {
    return {
      cpu: oneOf(250, 500, 1000, 2000),
      mem: oneOf(256, 1024, 2048),
      tolerate: oneOf('none', 'infra'),
      selector: oneOf('none', 'ssd'),
    };
  },
  defaults() {
    return { cpu: 500, mem: 1024, tolerate: 'none', selector: 'ssd' };
  },
  compute: schedModel,
  say(p, m) {
    return m.chosen ? `${m.feasible} 个节点可行，绑定 ${m.chosen}` : 'Pending，没有节点通过过滤';
  },
  render(R) {
    const m = R.state;
    const best = m.rows.find((r) => r.name === m.chosen);
    return {
      wide: draw(R, 'w', m),
      narrow: draw(R, 'n', m),
      legend: R.projected
        ? lessonLegend()
        : legend([
            { tone: 'gray', text: '已有资源请求' },
            { tone: 'blue', text: '本 Pod 请求（可容纳）' },
            { tone: 'red', text: '超出可分配或被过滤' },
            { tone: 'green', text: '最高得分，写入绑定' },
          ]),
      controls: [
        R.seg(
          'cpu',
          'requests.cpu',
          [250, 500, 1000, 2000].map((v) => ({ v, t: `${v}m` }))
        ),
        R.seg(
          'mem',
          'requests.memory',
          [256, 1024, 2048].map((v) => ({ v, t: `${v}Mi` }))
        ),
        R.seg('selector', 'nodeSelector', [
          { v: 'none', t: '无' },
          { v: 'ssd', t: 'disk=ssd' },
        ]),
        R.seg('tolerate', 'tolerations', [
          { v: 'none', t: '无' },
          { v: 'infra', t: 'dedicated=infra' },
        ]),
      ],
      readouts: [
        {
          k: 'res',
          label: '结果',
          value: m.chosen ? `绑定到 ${m.chosen}（得分 ${best.score}）` : 'Pending · PodScheduled=False',
          tone: m.chosen ? 'green' : 'red',
        },
        {
          k: 'feasible',
          label: '可行节点',
          value: `${m.feasible} / ${m.rows.length}`,
          tone: m.feasible ? 'blue' : 'red',
        },
        {
          k: 'msg',
          label: 'FailedScheduling 事件',
          value: m.message || '无',
          tone: m.message ? 'red' : 'gray',
        },
      ],
      boundary:
        '先按默认顺序 TaintToleration → NodeAffinity → NodeResourcesFit 过滤，每个节点只记第一个失败原因。再用 LeastAllocated 计算 CPU 和内存的平均剩余比例。模型省略 BalancedAllocation、拓扑分布与抢占，节点容量只作示例。',
    };
  },
};
