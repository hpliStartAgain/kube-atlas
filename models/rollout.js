// Deployment 理想化串行调谐：Pod 创建、就绪和可用分别推进。
import { h, oneOf, opsOf, legend } from './core.js';
import { lessonDiagram, lessonFrameOf, lessonLegend } from './journey.js';
const ACCEPT = (op) => ['start', 'tick', 'repair'].includes(op);
const DEFAULT = {
  replicas: 1,
  strategy: 'safe',
  fault: 'readiness',
  minReady: 0,
  deadline: 30,
  route: 'ok',
  ops: [],
};

export function rolloutModel(input = {}) {
  const p = { ...DEFAULT, ...input },
    n = p.replicas;
  const surge = p.strategy === 'safe' ? 1 : 0,
    unavailable = p.strategy === 'safe' ? 0 : 1;
  let old = n,
    fresh = [],
    active = false,
    target = 'new',
    time = 0,
    progressAt = 0,
    bad = -1;
  let last = '旧 ReplicaSet 已就绪，可以开始发布';
  let condition = 'NewReplicaSetAvailable';
  const history = [];
  const counts = () => {
    const readyNew = fresh.filter((x) => x >= 0).length;
    const availableNew = fresh.filter((x) => x >= p.minReady).length;
    return {
      readyNew,
      availableNew,
      ready: old + readyNew,
      available: old + availableNew,
      total: old + fresh.length,
    };
  };
  p.ops.forEach((op, i) => {
    if (bad >= 0) return;
    if (!ACCEPT(op) || (op === 'start' ? active : !active) || (op === 'repair' && target === 'old')) {
      bad = i;
      return;
    }
    if (op === 'start') {
      active = true;
      condition = 'ReplicaSetUpdated';
      last = 'v2 模板已提交，下一步让控制器调谐';
    } else if (op === 'repair') {
      target = 'old';
      progressAt = time;
      condition = 'ReplicaSetUpdated';
      last = '已明确恢复原模板，复用旧 ReplicaSet，下一步再调谐';
    } else {
      time += 10;
      const before = { old, fresh: fresh.slice(), ...counts() };
      // 一步内先完成既有 Pod 的采样，再做扩缩容；新建 Pod 下步才可能 Ready。
      fresh = fresh.map((x) => (p.fault === 'readiness' ? -1 : x < 0 ? 0 : x + 10));
      let c = counts();
      const minAvailable = n - unavailable;
      if (target === 'new') {
        const room = Math.max(0, n + surge - c.total);
        const made = Math.min(n - fresh.length, room);
        for (let k = 0; k < made; k += 1) fresh.push(-1);
        c = counts();
        // 旧 Pod 均可用，删除量必须由可用预算约束。
        old -= Math.min(old, Math.max(0, c.available - minAvailable));
      } else {
        // 先回收目标之外的不可用 Pod；可用 Pod 的删除仍遵守预算。
        fresh = fresh.filter((x) => x >= p.minReady);
        c = counts();
        old += Math.min(n - old, Math.max(0, n + surge - c.total));
        c = counts();
        const remove = Math.min(fresh.length, Math.max(0, c.available - minAvailable));
        if (remove) fresh.splice(fresh.length - remove, remove);
      }
      c = counts();
      const complete =
        target === 'new'
          ? fresh.length === n && c.availableNew === n && old === 0
          : old === n && fresh.length === 0;
      const progress =
        old !== before.old ||
        fresh.length !== before.fresh.length ||
        c.ready > before.ready ||
        c.available > before.available;
      if (progress) progressAt = time;
      condition = complete
        ? 'NewReplicaSetAvailable'
        : time - progressAt > p.deadline
          ? 'ProgressDeadlineExceeded'
          : 'ReplicaSetUpdated';
      last = complete
        ? '目标模板的副本已全部可用，发布完成'
        : condition === 'ProgressDeadlineExceeded'
          ? '超过无进展期限，记录失败条件，副本仍保持现状'
          : progress
            ? '这一轮的副本数、就绪或可用状态有了进展'
            : '这一轮没有进展，继续等探针或人工修复';
    }
    history.push({ time, old, fresh: fresh.length, ...counts(), condition, target });
  });
  const c = counts(),
    updated = !active || target === 'old' ? old : fresh.length;
  const complete = condition === 'NewReplicaSetAvailable';
  const reachable = c.ready > 0 && p.route === 'ok';
  return {
    ...c,
    old,
    fresh,
    active,
    target,
    updated,
    time,
    progressAt,
    condition,
    complete,
    reachable,
    bad,
    last,
    history,
    surge,
    unavailable,
    endpoints: c.ready,
    availableCondition: c.available >= n - unavailable,
    generation: !active ? 1 : target === 'old' ? 3 : 2,
  };
}

export function rolloutLessonFrame(index, item) {
  const r = (k, label, value, tone = 'blue') => ({ k, label, value, tone });
  const healthy = { replicas: 2, strategy: 'safe', fault: 'none', minReady: 0, deadline: 600 };
  return lessonFrameOf(index, item, 'rollout', [
    {
      values: { ...healthy, ops: [] },
      caption: '先看教学样例中 rollout status 成功后的双副本基线。这一步没有创建 Service，还不能判断请求结果。',
      readouts: [
        r('desired', '期望副本', '2'),
        r('complete', 'rollout status', 'deployment "atlas-web" successfully rolled out', 'green'),
        r('strategy', '滚动预算', 'maxSurge=1，maxUnavailable=0'),
      ],
    },
    {
      values: { ...healthy, ops: ['start', 'tick', 'tick', 'tick', 'tick'] },
      caption:
        '这份教学样例列出了 v2 更新完成后的 ReplicaSet。两个新副本已 Ready，旧 RS 仍保留，副本数已缩到 0。',
      readouts: [
        r('old', '旧 ReplicaSet', 'DESIRED 0 / CURRENT 0 / READY 0'),
        r('new', '新版 ReplicaSet', 'DESIRED 2 / CURRENT 2 / READY 2', 'green'),
        r('revision', '修订', 'revision: 2'),
      ],
    },
    {
      values: { ...healthy, ops: ['start', 'tick', 'tick', 'tick', 'tick'] },
      caption:
        '这份教学样例显示稳定后的 2 2 2 读数。发布中短暂出现的 3 个端点来自另一个时刻。看这组端点前，需要已按 lab 创建 Service。',
      readouts: [
        r('counts', '期望 / 已更新 / 可用', '2 / 2 / 2', 'green'),
        r('endpoints', '稳定时就绪端点', '两个 ready=true 端点', 'green'),
        r('transient', '发布中的另一个时刻', '短暂出现 3 个端点', 'amber'),
      ],
    },
    {
      values: { ...healthy, fault: 'readiness', ops: ['start', 'tick'] },
      caption:
        '这份教学样例展示超过 progressDeadlineSeconds 默认 600 秒后的失败条件，此时旧副本仍提供正文。20 秒的 rollout status 客户端等待超时，不能单独证明这个条件已经出现。课文没有给出故障 RS 的完整计数，图中也不补出数量。',
      readouts: [
        r('progress', 'Progressing 条件示例', 'False / ProgressDeadlineExceeded', 'red'),
        r('ready', '故障分支', '新 Pod Running，但 readiness 持续失败', 'amber'),
        r('service', '本步请求观察', 'Service 仍返回旧版本正文', 'green'),
        r('timeout', '客户端等待', 'error: timed out waiting for the condition', 'amber'),
      ],
    },
    {
      values: { ...healthy, ops: ['start', 'tick', 'repair', 'tick'] },
      caption:
        '接着看教学样例中明确执行 rollout undo 后的完成状态和请求结果，修订仍继续递增。可调模型通过恢复原模板表示这个分支，双副本计数属于对照条件。',
      readouts: [
        r('revision', '修订历史', '1、2、3；模板回到修订 1'),
        r('complete', 'rollout status', 'deployment "atlas-web" successfully rolled out', 'green'),
        r('request', '业务验证正文', 'atlas-web', 'green'),
      ],
    },
  ]);
}

function draw(R, variant) {
  if (R.projected && R.frame?.schematic) return lessonDiagram(R, variant);
  const m = R.state,
    p = R.params,
    g = R.kit(variant),
    wide = variant === 'w',
    kids = [];
  const rows = [
    ['旧 ReplicaSet', m.old, m.old, 'green'],
    ['新版 ReplicaSet', m.fresh.length, m.readyNew, p.fault === 'readiness' ? 'amber' : 'blue'],
  ];
  kids.push(
    g.text(14, 20, `目标 ${p.replicas} · surge ${m.surge} · unavailable ${m.unavailable}`, {
      cls: 'ka-model-t-zone',
    })
  );
  rows.forEach(([name, count, ready, tone], i) => {
    const y = 40 + i * 98;
    kids.push(
      g.box(14, y, wide ? 220 : 152, 72, { title: name, sub: [`实际 ${count} · Ready ${ready}`], tone })
    );
    const x = wide ? 270 : 180;
    for (let k = 0; k < count; k += 1) {
      const px = x + k * (wide ? 58 : 36);
      kids.push(
        g.box(px, y + 12, wide ? 44 : 30, 42, {
          title: String(k + 1),
          tone: k < ready ? 'green' : 'amber',
          rx: 7,
        })
      );
    }
  });
  const sx = wide ? 620 : 14,
    sy = wide ? 55 : 250;
  if (wide)
    kids.push(
      g.arrow('M500 76H595V110H616', 'control'),
      g.arrow('M500 174H595V110', 'control', { noHead: true })
    );
  else kids.push(g.arrow('M155 220v26', 'control'));
  kids.push(
    g.box(sx, sy, wide ? 222 : 282, 74, {
      title: 'Service 就绪后端',
      sub: [`${m.endpoints} 个 · ${m.reachable ? '请求成功' : '请求失败'}`],
      tone: m.reachable ? 'green' : 'red',
    })
  );
  kids.push(
    g.text(wide ? 620 : 14, wide ? 156 : 348, `updated ${m.updated} / available ${m.available}`, {
      cls: 'ka-model-t-sub',
    })
  );
  kids.push(
    g.text(wide ? 620 : 14, wide ? 181 : 372, `t=${m.time}s · 无进展 ${m.time - m.progressAt}s`, {
      cls: 'ka-model-t-sub',
    })
  );
  return g.root(
    wide ? 860 : 310,
    wide ? 238 : 394,
    `旧副本 ${m.old}，新版 ${m.fresh.length}，更新 ${m.updated}，可用 ${m.available}，就绪后端 ${m.endpoints}，请求${m.reachable ? '成功' : '失败'}；${m.condition}`,
    kids
  );
}

export default {
  lessonFrame: rolloutLessonFrame,
  kind: 'rollout',
  ids: ['rollout'],
  title: '发布到哪了，请求通了吗',
  defaults: () => ({ ...DEFAULT, ops: [] }),
  schema: () => ({
    replicas: oneOf(1, 2, 3),
    strategy: oneOf('safe', 'replace'),
    fault: oneOf('readiness', 'none'),
    minReady: oneOf(0, 20),
    deadline: oneOf(30, 60, 600),
    route: oneOf('ok', 'broken'),
    ops: opsOf(ACCEPT, 32),
  }),
  check: (item, values) => rolloutModel(values).bad < 0,
  adjust(p, key) {
    return key === 'route' ? p : { ...p, ops: [] };
  },
  compute: rolloutModel,
  op(op, p) {
    if (op === 'pop')
      return p.ops.length
        ? { params: { ...p, ops: p.ops.slice(0, -1) }, text: '已回退一步' }
        : { error: '还没有时间步可回退' };
    if (!ACCEPT(op)) return null;
    if (p.ops.length >= 32) return { error: '已记满 32 步，先回退或还原再试' };
    const next = { ...p, ops: [...p.ops, op] },
      n = rolloutModel(next);
    return n.bad < 0
      ? { params: next, text: n.last }
      : { error: '先开始发布。每次试验只能提交新版和恢复原模板各一次' };
  },
  render(R) {
    const p = R.params,
      m = R.state;
    return {
      wide: draw(R, 'w'),
      narrow: draw(R, 'n'),
      legend: R.projected
        ? lessonLegend()
        : legend([
            { tone: 'green', text: 'Ready 副本' },
            { tone: 'amber', text: '未 Ready 副本' },
            { line: 'control', text: '就绪状态筛选' },
          ]),
      controls: [
        h(
          'div',
          { class: 'ka-model-acts' },
          R.act('start', '开始发布 v2', { disabled: m.active }),
          R.act('tick', '推进 10 s →', { primary: true }),
          R.act('repair', '恢复原模板', { disabled: !m.active || m.target === 'old' }),
          R.act('pop', '回退一步', { disabled: !p.ops.length })
        ),
        R.seg('strategy', '滚动策略（更改会清空本轮已记录步骤）', [
          { v: 'safe', t: 'surge 1 / unavailable 0' },
          { v: 'replace', t: 'surge 0 / unavailable 1' },
        ]),
        R.seg(
          'replicas',
          '期望副本',
          [1, 2, 3].map((v) => ({ v, t: `${v} 个` }))
        ),
        R.seg('fault', '新版 readiness', [
          { v: 'readiness', t: '持续失败' },
          { v: 'none', t: '可以成功' },
        ]),
        R.seg(
          'minReady',
          'minReadySeconds',
          [0, 20].map((v) => ({ v, t: `${v} s` }))
        ),
        R.seg(
          'deadline',
          'progressDeadlineSeconds',
          [30, 60, 600].map((v) => ({ v, t: `${v} s` }))
        ),
        R.seg('route', '请求转发条件', [
          { v: 'ok', t: '转发正常' },
          { v: 'broken', t: '转发故障' },
        ]),
      ],
      readouts: [
        {
          k: 'progress',
          label: 'Progressing 条件',
          value: `${m.condition === 'ProgressDeadlineExceeded' ? 'False' : 'True'} / ${m.condition}`,
          tone: m.condition === 'ProgressDeadlineExceeded' ? 'red' : 'blue',
        },
        {
          k: 'counts',
          label: '实际 / 已更新 / 可用',
          value: `${m.total} / ${m.updated} / ${m.available}`,
          tone: m.complete ? 'green' : 'amber',
        },
        {
          k: 'request',
          label: 'Ready 后端 / 独立请求',
          value: `${m.endpoints} / ${m.reachable ? '成功' : '失败'}`,
          tone: m.reachable ? 'green' : 'red',
        },
        { k: 'last', label: `t=${m.time} s · generation ${m.generation}`, value: m.last },
      ],
      extra: R.projected
        ? null
        : h(
            'details',
            { class: 'ka-model-more' },
            h('summary', { text: '看单副本实测' }),
            h('p', {
              text: '这份 Kubernetes v1.34.10 独立样例使用 surge=1、unavailable=0、deadline=30 s。发布停滞时，实际 2、updated 1、available 1，旧副本仍能回包。超时后故障模板保留，明确恢复原探针后复用原 ReplicaSet。图中按相同条件推演机制，时间步并非实测采样。',
            })
          ),
      boundary:
        '每步推进 10 s，按理想条件串行调谐。旧副本始终健康，新建 Pod 要到下步才可能 Ready，持续就绪满 minReadySeconds 才计为可用。模型省略调度、配额、终止宽限期与异步采样，旧副本恢复时立即可用。deadline 从最后一次进展起算，超过期限才判定超时，随后保留副本并继续调谐。恢复按钮会明确还原原模板，请求能否成功还要看转发条件。',
    };
  },
};
