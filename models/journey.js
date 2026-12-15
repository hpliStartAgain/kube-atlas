// 一次 Deployment 提交的旅程：各组件只与 API server 交互，通过 watch 获知变化、写回对象。
import { h, oneOf, intIn, legend, matchFocus } from './core.js';

// 课堂观察卡采用课文读数；自由推演仍由各模型的计算函数驱动。
export function lessonDiagram(R, variant) {
  const g = R.kit(variant),
    wide = variant === 'w';
  const fields = R.frame.readouts || [];
  const cols = wide ? Math.min(3, fields.length || 1) : 1;
  const width = wide ? 272 : 282;
  const wrap = (text) => {
    const lines = [];
    let line = '',
      units = 0;
    for (const ch of String(text)) {
      const u = /[\u0000-\u00ff]/.test(ch) ? 0.56 : 1;
      if (ch === '\n' || units + u > 16) {
        lines.push(line);
        line = '';
        units = 0;
        if (ch === '\n') continue;
      }
      line += ch;
      units += u;
    }
    if (line) lines.push(line);
    return lines.length ? lines : ['—'];
  };
  const cards = fields.map((r) => ({ ...r, labels: wrap(r.label), lines: wrap(r.value) }));
  const kids = [g.text(14, 20, '这一步的对象和读数', { cls: 'ka-model-t-zone' })];
  let y = 34;
  for (let start = 0; start < cards.length; start += cols) {
    const row = cards.slice(start, start + cols);
    const height = Math.max(...row.map((r) => 34 + (r.labels.length + r.lines.length) * 19));
    row.forEach((r, i) => {
      const x = wide ? 10 + i * 284 : 14;
      kids.push(g.box(x, y, width, height, { tone: r.tone || 'blue', title: '', key: r.k }));
      kids.push(g.lines(x + 12, y + 24, r.labels, { cls: 'ka-model-t-title', gap: 19 }));
      kids.push(g.lines(x + 12, y + 28 + r.labels.length * 19, r.lines, { cls: 'ka-model-t-sub', gap: 19 }));
    });
    y += height + 16;
  }
  return g.root(
    wide ? 860 : 310,
    y,
    `${R.frame.caption}；${fields.map((r) => `${r.label}：${r.value}`).join('；')}`,
    kids
  );
}

export function lessonFrameOf(index, item, id, frames) {
  if (
    item?.id !== id ||
    item.group === 'incidents' ||
    Array.isArray(item.probes) ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= frames.length
  )
    return null;
  const frame = frames[index];
  return { schematic: true, ...frame };
}

export function lessonLegend() {
  return legend([
    { tone: 'blue', text: '对象与条件' },
    { tone: 'green', text: '正常读数' },
    { tone: 'amber', text: '受阶段或条件限制' },
  ]);
}

const STEPS = [
  {
    actor: 'kubectl',
    write: '创建 Deployment',
    watch: '',
    text: 'kubectl 提交 Deployment 后，API server 完成认证、准入和校验，再写入 etcd。',
  },
  {
    actor: 'deploy',
    write: '创建 ReplicaSet',
    watch: 'Deployment',
    text: 'Deployment 控制器 watch 到新对象后，按模板创建 ReplicaSet。',
  },
  {
    actor: 'rs',
    write: '创建 Pod',
    watch: 'ReplicaSet',
    text: 'ReplicaSet 控制器比较期望和实际副本数，再创建 Pod。此时 nodeName 仍为空。',
  },
  {
    actor: 'sched',
    write: '写入 Binding',
    watch: '未绑定 Pod',
    text: '调度器为未绑定的 Pod 过滤节点、打分，再写入 Binding，此时 nodeName=node-1。',
  },
  {
    actor: 'kubelet',
    write: '',
    watch: '绑定到本节点的 Pod',
    text: 'node-1 的 kubelet watch 到 Pod 后，经 CRI 创建 sandbox、拉取镜像，再创建并启动容器。',
  },
  {
    actor: 'kubelet',
    write: '更新 Pod status',
    watch: '',
    text: 'kubelet 把容器状态和探针结果写回 Pod status，显示 Running、Ready。',
  },
  {
    actor: 'eps',
    write: '更新 EndpointSlice',
    watch: 'Pod Ready',
    text: 'EndpointSlice 控制器加入 Ready 端点，Deployment 状态也更新 availableReplicas。',
  },
];

const FAULTS = {
  none: { at: 6, text: '' },
  admission: { at: 0, text: '请求被准入拒绝，对象没有写入 etcd，后续组件看不到变化。' },
  unschedulable: {
    at: 3,
    text: 'FailedScheduling：0/1 nodes are available，Pod 保持 Pending，nodeName 为空。',
  },
  image: {
    at: 5,
    text: 'kubelet 拉取镜像失败，出现 ErrImagePull → ImagePullBackOff。Pod 仍为 Pending，尚未 Ready。',
  },
};

export function journeyModel(p) {
  const f = FAULTS[p.fault];
  const t = Math.min(p.t, f.at);
  const blocked = p.fault !== 'none' && t === f.at;
  const n = p.replicas;
  const rejected = p.fault === 'admission';
  const objs = {
    deployment: rejected ? '未创建（请求被拒绝）' : `replicas=${n}${t >= 6 ? `，available=${n}` : ''}`,
    replicaset: !rejected && t >= 1 ? `replicas=${n}` : '—',
    pods: !rejected && t >= 2 ? `${n} 个` : '—',
    nodeName: t >= 3 && p.fault !== 'unschedulable' ? 'node-1' : t >= 2 ? '空' : '—',
    phase: '—',
    endpoints: t >= 6 ? `${n} 个 Ready 端点` : '—',
  };
  if (!rejected && t >= 2) {
    if (p.fault === 'unschedulable' && t >= 3) objs.phase = 'Pending · PodScheduled=False（Unschedulable）';
    else if (p.fault === 'image' && t >= 4)
      objs.phase = t >= 5 ? 'Pending · ImagePullBackOff' : 'Pending · 拉取镜像中';
    else if (t >= 5) objs.phase = 'Running · Ready';
    else if (t >= 4) objs.phase = 'Pending · ContainerCreating';
    else objs.phase = 'Pending';
  }
  return { t, maxT: f.at, blocked, step: STEPS[t], fault: f, objs };
}

export function journeyLessonFrame(index, item) {
  const r = (k, label, value, tone = 'blue') => ({ k, label, value, tone });
  return lessonFrameOf(index, item, 'pod-journey', [
    {
      values: { t: 4, replicas: 2, fault: 'none' },
      caption:
        '先看这份教学样例中 apply 后紧接着查到的列表。Deployment 与 RS 已创建两个 Pod，但它们处于不同阶段。图中分别显示列表里的状态，单一时间步不能代表两个对象的相同时刻。',
      readouts: [
        r('deployment', 'Deployment', 'READY 0/2 / UP-TO-DATE 2 / AVAILABLE 0'),
        r('replicaset', 'ReplicaSet', 'DESIRED 2 / CURRENT 2 / READY 0'),
        r('pod-a', 'Pod k2x9p', '0/1 ContainerCreating；IP <none>', 'amber'),
        r('pod-b', 'Pod t7m4q', '0/1 Pending；IP <none>', 'amber'),
      ],
    },
    {
      values: { t: 3, replicas: 2, fault: 'none' },
      caption:
        '这一步的教学样例查到了两个 Pod 的 node-1 绑定和三级归属，还没有这一步的 Ready 或 EndpointSlice 观察。',
      readouts: [
        r('owners', '对象归属', 'Deployment → ReplicaSet → 两个 Pod'),
        r('nodes', '两个 Pod 的 NODE', 'node-1', 'green'),
        r('generation', 'generation / observedGeneration', '1 / 1', 'green'),
      ],
    },
    {
      values: { t: 4, replicas: 2, fault: 'none' },
      caption:
        '这份教学样例的事件流先有 Scheduled，随后是 Pulled/Created/Started。图中选取已确认绑定的时刻。这一步没有读取 Ready，不能凭 Started 推断就绪。',
      readouts: [
        r('scheduled', 'PodScheduled / nodeName', 'True / node-1', 'green'),
        r('events', '事件顺序', 'ScalingReplicaSet → SuccessfulCreate → Scheduled → Pulled/Created/Started'),
        r('actors', '写入责任', '调度器写 Binding；kubelet 负责启动与状态回报'),
      ],
    },
    {
      values: { t: 5, replicas: 2, fault: 'none' },
      caption:
        '接着看教学样例中 describe 和列表都显示 Running、Ready 的时刻。本例没有配置 readiness 探针，也没有创建 Service，还不能判断端点情况。',
      readouts: [
        r(
          'conditions',
          'Pod 条件',
          'PodScheduled=True / Initialized=True / Ready=True / ContainersReady=True',
          'green'
        ),
        r('process', '容器状态', 'Running；Ready True；Restart Count 0', 'green'),
        r('pods', '两个 Pod', '192.0.2.21 / 192.0.2.22；node-1', 'green'),
      ],
    },
    {
      values: { t: 4, replicas: 2, fault: 'none' },
      caption:
        '这份教学样例停在删除之后，替代 Pod 正处于 ContainerCreating，一个原 Pod 仍为 Running。新 UID 表示新对象，原 Pod 并没有复活。',
      readouts: [
        r('remaining', '原 Pod t7m4q', 'Running；原 UID 3f6b8c1e-…', 'green'),
        r('replacement', '替代 Pod w9z2r', 'ContainerCreating；新 UID 8a2d4f7b-…', 'amber'),
        r('owner', '补位责任', 'ReplicaSet 保持期望副本 2'),
      ],
    },
  ]);
}

const ACTORS = {
  kubectl: '客户端 kubectl',
  deploy: 'Deployment 控制器',
  rs: 'ReplicaSet 控制器',
  sched: '调度器',
  eps: 'EndpointSlice 控制器',
  kubelet: 'kubelet（node-1）',
};

function offsetLine(x1, y1, x2, y2, off) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const ox = (-dy / len) * off;
  const oy = (dx / len) * off;
  return [x1 + ox, y1 + oy, x2 + ox, y2 + oy];
}

function draw(R, variant, m) {
  if (R.projected && R.frame?.schematic) return lessonDiagram(R, variant);
  const g = R.kit(variant);
  const p = R.params;
  const wide = variant === 'w';
  const hot = matchFocus(R.item, R.ctx.focus, {
    api: ['api', 'apiserver'],
    etcd: ['etcd'],
    sched: ['调度', 'sched'],
    kubelet: ['kubelet', '节点'],
    rs: ['replicaset', 'rs'],
    deploy: ['deployment'],
  });
  const L = wide
    ? {
        W: 860,
        H: 300,
        api: [330, 120, 200, 64],
        etcd: [395, 228, 70, 54],
        cri: [650, 228, 190, 54],
        a: {
          kubectl: [20, 124, 150, 56],
          deploy: [20, 14, 180, 52],
          rs: [230, 14, 180, 52],
          sched: [450, 14, 180, 52],
          eps: [660, 14, 190, 52],
          kubelet: [650, 124, 190, 56],
        },
        end: {
          kubectl: [
            [170, 152],
            [330, 152],
          ],
          deploy: [
            [150, 66],
            [350, 120],
          ],
          rs: [
            [320, 66],
            [400, 120],
          ],
          sched: [
            [540, 66],
            [470, 120],
          ],
          eps: [
            [700, 66],
            [515, 120],
          ],
          kubelet: [
            [650, 152],
            [530, 152],
          ],
        },
      }
    : {
        W: 330,
        H: 452,
        api: [80, 230, 170, 60],
        etcd: [20, 330, 64, 52],
        cri: [160, 396, 162, 48],
        a: {
          kubectl: [8, 10, 150, 46],
          deploy: [172, 10, 150, 46],
          rs: [8, 78, 150, 46],
          sched: [172, 78, 150, 46],
          eps: [8, 146, 150, 46],
          kubelet: [160, 318, 162, 48],
        },
        end: {
          kubectl: [
            [83, 56],
            [110, 230],
          ],
          deploy: [
            [247, 56],
            [220, 230],
          ],
          rs: [
            [100, 124],
            [140, 230],
          ],
          sched: [
            [230, 124],
            [190, 230],
          ],
          eps: [
            [90, 192],
            [120, 230],
          ],
          kubelet: [
            [241, 318],
            [215, 290],
          ],
        },
      };
  const cur = m.step.actor;
  const kids = [];
  const [ax, ay, aw, ah] = L.api;
  kids.push(
    g.box(ax, ay, aw, ah, {
      tone: 'purple',
      title: 'kube-apiserver',
      sub: [m.t === 0 && p.fault === 'admission' ? '准入拒绝' : '认证 · 准入 · 校验'],
      hot: hot === 'api',
    })
  );
  const [ex, ey, ew, eh] = L.etcd;
  kids.push(g.cyl(ex, ey, ew, eh, p.fault === 'admission' ? 'ka-model-tone-red' : 'ka-model-tone-green'));
  kids.push(
    g.text(ex + ew / 2, ey + eh / 2 + 8, 'etcd', {
      anchor: 'middle',
      cls: `ka-model-t-title${hot === 'etcd' ? ' ka-model-hot-t' : ''}`,
    })
  );
  kids.push(
    g.arrow(
      wide ? `M${ax + aw / 2} ${ay + ah}V${ey - 2}` : `M${ax + 20} ${ay + ah}V${ey + 10}H${ex + ew + 2}`,
      p.fault === 'admission' ? 'muted' : 'forward',
      { both: true, label: wide ? '持久化' : '', lx: ax + aw / 2 + 8, ly: ay + ah + 26, anchor: 'start' }
    )
  );
  for (const [key, box] of Object.entries(L.a)) {
    const active = key === cur;
    const tone = active ? (m.blocked ? 'red' : key === 'kubectl' ? 'blue' : 'green') : 'gray';
    kids.push(g.box(...box, { tone, title: ACTORS[key], sub: [], hot: active || hot === key, dim: !active }));
    const [[x1, y1], [x2, y2]] = L.end[key];
    if (!active) {
      kids.push(g.arrow(`M${x1} ${y1}L${x2} ${y2}`, 'muted', { noHead: true }));
      continue;
    }
    if (m.step.write) {
      const [a1, b1, a2, b2] = offsetLine(x1, y1, x2, y2, 5);
      const failWrite = m.blocked && (p.fault === 'admission' || p.fault === 'unschedulable');
      kids.push(g.arrow(`M${a1} ${b1}L${a2} ${b2}`, failWrite ? 'fail' : 'forward', {}));
    }
    if (m.step.watch) {
      const [a1, b1, a2, b2] = offsetLine(x2, y2, x1, y1, 5);
      kids.push(g.arrow(`M${a1} ${b1}L${a2} ${b2}`, 'control', {}));
    }
  }
  const [cx, cy, cw, ch] = L.cri;
  const criActive = m.t === 4;
  kids.push(
    g.box(cx, cy, cw, ch, {
      tone: criActive ? (p.fault === 'image' ? 'red' : 'green') : 'gray',
      title: 'containerd（CRI）',
      sub: [],
      dim: !criActive,
    })
  );
  const kb = L.a.kubelet;
  kids.push(
    g.arrow(
      wide
        ? `M${kb[0] + kb[2] / 2} ${kb[1] + kb[3]}V${cy - 2}`
        : `M${kb[0] + kb[2] / 2} ${kb[1] + kb[3]}V${cy - 2}`,
      criActive ? (p.fault === 'image' ? 'fail' : 'forward') : 'muted',
      { label: wide ? 'CRI 调用' : '', lx: kb[0] + kb[2] / 2 + 8, ly: kb[1] + kb[3] + 28, anchor: 'start' }
    )
  );
  if (m.blocked) {
    const bx =
      cur === 'kubelet' && p.fault === 'image'
        ? [cx + cw - 16, cy + 14]
        : [box0(L.a[cur])[0], box0(L.a[cur])[1]];
    kids.push(g.cross(bx[0], bx[1], 6));
  }
  const label = `Pod 旅程第 ${m.t + 1} 步：${m.step.text}${m.blocked ? ` ${m.fault.text}` : ''}`;
  return g.root(L.W, L.H, label, kids);
}

function box0(b) {
  return [b[0] + b[2] - 14, b[1] + 14];
}

export default {
  lessonFrame: journeyLessonFrame,
  kind: 'journey',
  title: 'Pod 怎样创建',
  ids: ['pod-journey'],
  schema() {
    return {
      t: intIn(0, 6),
      replicas: oneOf(1, 2, 3),
      fault: oneOf('none', 'admission', 'unschedulable', 'image'),
    };
  },
  check(item, values) {
    const fault = values.fault || 'none';
    return (values.t ?? 0) <= FAULTS[fault].at;
  },
  defaults() {
    return { t: 0, replicas: 2, fault: 'none' };
  },
  adjust(next) {
    return { ...next, t: Math.min(next.t, FAULTS[next.fault].at) };
  },
  compute: journeyModel,
  op(op, params, state) {
    if (op === 'next') {
      if (params.t >= state.maxT)
        return {
          error: state.blocked ? `已停在第 ${state.t + 1} 步：${state.fault.text}` : '已经到最后一步了',
        };
      const t = params.t + 1;
      const m = journeyModel({ ...params, t });
      return {
        params: { ...params, t },
        text: `第 ${t + 1} 步：${m.step.text}${m.blocked ? ` ${m.fault.text}` : ''}`,
      };
    }
    if (op === 'prev') {
      if (params.t <= 0) return { error: '现在就是第一步' };
      const t = params.t - 1;
      return { params: { ...params, t }, text: `回到第 ${t + 1} 步：${STEPS[t].text}` };
    }
    return null;
  },
  render(R) {
    const m = R.state;
    const p = R.params;
    const o = m.objs;
    const list = h(
      'ol',
      { class: 'ka-model-steps', 'aria-label': '步骤' },
      STEPS.slice(0, m.maxT + 1).map((st, i) =>
        h('li', {
          class: i === m.t ? 'ka-model-step-on' : i < m.t ? 'ka-model-step-done' : null,
          'aria-current': i === m.t ? 'step' : null,
          text: `${ACTORS[st.actor]}${st.write ? `：${st.write}` : '：经 CRI 启动容器'}`,
        })
      )
    );
    return {
      wide: draw(R, 'w', m),
      narrow: draw(R, 'n', m),
      legend: R.projected
        ? lessonLegend()
        : legend([
            { line: 'control', text: 'watch 通知（API → 组件）' },
            { line: 'forward', text: '写对象或发起调用' },
            { line: 'fail', text: '写入被拒或失败' },
            { line: 'muted', text: '其他组件也只连 API server' },
          ]),
      controls: [
        h(
          'div',
          { class: 'ka-model-acts' },
          R.act('prev', '← 上一步', { disabled: m.t <= 0 }),
          h('span', { class: 'ka-model-stepno', text: `第 ${m.t + 1} / ${m.maxT + 1} 步` }),
          R.act('next', '下一步 →', { primary: true, disabled: m.t >= m.maxT })
        ),
        R.seg('replicas', 'spec.replicas', [
          { v: 1, t: '1' },
          { v: 2, t: '2' },
          { v: 3, t: '3' },
        ]),
        R.seg('fault', '试改条件', [
          { v: 'none', t: '无' },
          { v: 'admission', t: '准入拒绝' },
          { v: 'unschedulable', t: '无节点可调度' },
          { v: 'image', t: '镜像拉取失败' },
        ]),
      ],
      readouts: [
        {
          k: 'step',
          label: `第 ${m.t + 1} 步`,
          value: m.blocked ? m.fault.text : m.step.text,
          tone: m.blocked ? 'red' : 'blue',
        },
        { k: 'dep', label: 'Deployment', value: o.deployment, tone: p.fault === 'admission' ? 'red' : 'gray' },
        { k: 'rs', label: 'ReplicaSet', value: o.replicaset, tone: 'gray' },
        {
          k: 'pods',
          label: 'Pod',
          value: o.pods === '—' ? '—' : `${o.pods}，nodeName ${o.nodeName}`,
          tone: 'gray',
        },
        {
          k: 'phase',
          label: 'Pod 状态',
          value: o.phase,
          tone: /Ready$/.test(o.phase) ? 'green' : /False|BackOff/.test(o.phase) ? 'red' : 'gray',
        },
        { k: 'eps', label: 'EndpointSlice', value: o.endpoints, tone: m.t >= 6 ? 'green' : 'gray' },
      ],
      extra: R.projected ? null : list,
      boundary:
        '各组件都通过 API server 读写对象，彼此不直接调用。图中只设一个节点 node-1，省略了 kube-controller-manager 进程边界、Lease 与事件对象。准入拒绝和镜像失败都属于教学分支。',
    };
  },
};
