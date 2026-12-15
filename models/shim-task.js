// SPDX-License-Identifier: MIT
// containerd 1.7.29、runc v2：独立容器的配置与执行生命周期。
import { h, oneOf, opsOf, legend } from './core.js';
import { lessonDiagram, lessonFrameOf, lessonLegend } from './journey.js';

const OPS = ['register', 'create', 'start', 'exit:0', 'exit:1', 'delete-task', 'delete-meta'];
const accept = (op) => OPS.includes(op);
const MAX = 40;

export function shimTaskModel(p = {}) {
  let metadata = false;
  let task = 'absent';
  let exitCode = null;
  let receipt = null;
  let generation = 0;
  let bad = -1;
  let error = '';
  let last = '先注册配置，再创建 Task。只有配置，应用还不会执行。';
  let runc = '尚未调用';
  const history = [];
  for (const [i, op] of (p.ops || []).entries()) {
    error = '';
    if (op === 'register') {
      if (metadata) error = '配置已经存在，接着创建 Task 即可。';
      else {
        metadata = true;
        last = 'Container 配置已注册，还没有 Task、shim 或应用进程。';
      }
    } else if (op === 'create') {
      if (!metadata) error = '还没注册 Container 配置，先注册再试。';
      else if (task !== 'absent') error = 'Task 还在，先退出并回收它，再创建新 Task。';
      else {
        generation += 1;
        task = 'created';
        exitCode = null;
        runc = 'create 已返回';
        last = 'shim 已建立，runc create 已返回。init 正在等 start，应用还没执行。';
      }
    } else if (op === 'start') {
      if (task !== 'created') error = 'Task 处于 created 时才能 start。';
      else {
        task = 'running';
        runc = 'start 已返回';
        last = '应用开始执行了。shim 继续监督，runc start 已返回。';
      }
    } else if (op === 'exit:0' || op === 'exit:1') {
      if (task !== 'running') error = '应用还没运行，无法记录它的退出。';
      else {
        task = 'stopped';
        exitCode = Number(op.slice(-1));
        receipt = { generation, exitCode };
        last = `应用退出，Wait 得到 exit=${exitCode}。Task 和配置还在，shim 等待回收。`;
      }
    } else if (op === 'delete-task') {
      if (task === 'absent') error = '现在没有 Task 可回收。';
      else if (task === 'running') error = '应用仍在运行，先模拟退出，再回收 Task。';
      else {
        const neverStarted = task === 'created';
        task = 'absent';
        exitCode = null;
        runc = 'delete 已返回';
        last = `已回收 Task 和本例独占 shim，配置仍在。${neverStarted ? '本次未 start，没有应用退出码。' : '已采集的退出回执保留在操作记录中。'}`;
      }
    } else if (op === 'delete-meta') {
      if (!metadata) error = '现在没有配置可回收。';
      else if (task !== 'absent') error = 'Task 还在，先回收它，再回收 Container 配置。';
      else {
        metadata = false;
        last = '配置已回收，之前的退出回执仍可查看。这次操作不回收镜像和快照。';
      }
    } else error = '无法识别这个生命周期操作。';
    if (error) {
      bad = i;
      break;
    }
    history.push(last);
  }
  return {
    metadata,
    task,
    exitCode,
    receipt,
    generation,
    bad,
    error,
    last,
    runc,
    history,
    shim: task !== 'absent',
    initAlive: task === 'created' || task === 'running',
    executing: task === 'running',
    canStart: task === 'created',
    runcAlive: false,
  };
}

export function shimTaskLessonFrame(index, item) {
  const r = (k, label, value, tone = 'blue') => ({ k, label, value, tone });
  return lessonFrameOf(index, item, 'shim-task', [
    {
      values: {},
      caption: '这里节选了版本接口实测。这一步只查二进制和服务端，没有创建 Task。',
      readouts: [
        r('binary', 'containerd 二进制', '1.7.29'),
        r('versions', 'ctr Client / Server', 'v1.7.29 / v1.7.29'),
        r('rc', '接口退出码', 'rc=0', 'green'),
      ],
    },
    {
      values: { ops: ['register', 'create', 'start'] },
      caption: '实测查到 Task 为 RUNNING。图中只保留 ID 和 PID 的匹配关系，具体数值未公开。',
      readouts: [
        r('task', 'Task 状态', 'RUNNING', 'green'),
        r('id', '业务容器 ID / Task ID', '相等'),
        r('pid', 'Task PID / 容器进程 PID', '相等'),
      ],
    },
    {
      values: { ops: ['register', 'create', 'start'] },
      caption: '实测追到父进程后，shim 参数匹配 sandbox ID，不匹配业务容器 ID。不能据此认定每个容器独占 shim。',
      readouts: [
        r('shim', '父进程二进制', 'containerd-shim-runc-v2'),
        r('sandbox', 'shim 参数 / sandbox ID', '匹配', 'green'),
        r('container', 'shim 参数 / 业务容器 ID', '不匹配', 'amber'),
      ],
    },
    {
      values: { ops: ['register'] },
      caption:
        '换个教学条件看，同一 ID 的配置还在，Task 已不在。这一步没有实测 containers info，也没有退出码。',
      readouts: [
        r('metadata', 'Container 配置', 'Spec / Runtime / SnapshotKey'),
        r('task', 'tasks ls 中的该 ID', '无对象', 'amber'),
      ],
    },
    {
      values: {},
      caption:
        '这里保留了实测的两个时刻。先读资源限制，再查清理后的 Task 和 cgroup。清理结果不能说明 Container 元数据是否保留。',
      readouts: [
        r('cpu', '清理前 cpu.max', '10000 100000'),
        r('memory', '清理前 memory.max', '33554432'),
        r('cleanup', '清理后 Task / cgroup', '0 个 / 不存在', 'green'),
      ],
    },
  ]);
}

function draw(R, variant) {
  if (R.projected) return lessonDiagram(R, variant);
  const m = R.state;
  const k = R.kit(variant);
  const wide = variant === 'w';
  const width = wide ? 860 : 310;
  const B = wide
    ? [
        [12, 30, 190, 76],
        [234, 30, 190, 76],
        [456, 30, 190, 76],
        [678, 30, 170, 76],
      ]
    : [
        [8, 28, 138, 76],
        [164, 28, 138, 76],
        [8, 144, 138, 76],
        [164, 144, 138, 76],
      ];
  const cards = [
    {
      title: 'Container 配置',
      sub: m.metadata ? ['已注册', 'Spec / Runtime'] : ['未注册'],
      tone: m.metadata ? 'blue' : 'gray',
    },
    {
      title: 'shim 服务',
      sub: m.shim ? ['监督 Task', '等待 / 事件 / I/O'] : ['未运行'],
      tone: m.shim ? 'purple' : 'gray',
    },
    {
      title: 'Task / init',
      sub: [m.task, m.executing ? '应用执行中' : m.initAlive ? 'init 等待 start' : 'init 未存活'],
      tone: m.executing ? 'green' : m.task === 'stopped' ? 'amber' : 'gray',
    },
    {
      title: '当前退出状态',
      sub: m.exitCode === null ? ['未产生'] : [`exit=${m.exitCode}`, '可由 Wait 获取'],
      tone: m.exitCode === null ? 'gray' : m.exitCode === 0 ? 'green' : 'red',
    },
  ];
  const kids = B.map((b, i) => k.box(...b, { ...cards[i], key: ['metadata', 'shim', 'task', 'exit'][i] }));
  if (wide) {
    kids.push(
      k.arrow('M202 68H230', 'control'),
      k.arrow('M424 68H452', 'control'),
      k.arrow('M646 68H674', 'control')
    );
    kids.push(k.box(234, 142, 190, 62, { title: '短时 runc 调用', sub: [m.runc], tone: 'gray' }));
    kids.push(k.arrow('M329 106V138', 'control'));
    kids.push(k.lines(456, 162, ['观察时 runc 已返回', 'Task 存在时 shim 仍在'], { cls: 'ka-model-t-sub' }));
  } else {
    kids.push(
      k.arrow('M146 66H160', 'control'),
      k.arrow('M233 104V124H77V140', 'control'),
      k.arrow('M146 182H160', 'control')
    );
    kids.push(k.box(8, 252, 294, 60, { title: '短时 runc 调用', sub: [m.runc], tone: 'gray' }));
  }
  return k.root(
    width,
    wide ? 222 : 328,
    `配置${m.metadata ? '存在' : '不存在'}；shim ${m.shim ? '运行' : '未运行'}；Task ${m.task}。应用${m.executing ? '执行中' : '未执行'}；${m.exitCode === null ? '无当前退出码' : `退出码 ${m.exitCode}`}。`,
    kids
  );
}

export default {
  kind: 'shim-task',
  ids: ['shim-task'],
  title: '配置、Task 与退出回执',
  previewLabels: ['Container 配置', 'shim 服务', 'Task / init', '当前退出状态', '短时 runc 调用'],
  schema: () => ({ exitCode: oneOf(0, 1), ops: opsOf(accept, MAX) }),
  defaults: () => ({ exitCode: 0, ops: [] }),
  lessonFrame: shimTaskLessonFrame,
  check: (_, values) => shimTaskModel(values).bad < 0,
  compute: shimTaskModel,
  op(op, p) {
    if (op === 'pop')
      return p.ops.length
        ? { params: { ...p, ops: p.ops.slice(0, -1) }, text: '已回退一步，可以重新试。' }
        : { error: '还没有操作可回退。' };
    if (op === 'exit') op = `exit:${p.exitCode}`;
    if (!accept(op)) return null;
    if (p.ops.length >= MAX) return { error: '已记满 40 步，先回退或还原再试。' };
    const params = { ...p, ops: [...p.ops, op] };
    const m = shimTaskModel(params);
    return m.bad < 0 ? { params, text: m.last } : { error: m.error };
  },
  render(R) {
    const m = R.state;
    return {
      wide: draw(R, 'w'),
      narrow: draw(R, 'n'),
      legend: R.projected
        ? lessonLegend()
        : legend([
            { tone: 'blue', text: '持久配置' },
            { tone: 'purple', text: '监督服务' },
            { line: 'control', text: '调用或状态关联' },
          ]),
      controls: [
        h(
          'div',
          { class: 'ka-model-acts' },
          R.act('register', '注册配置'),
          R.act('create', '创建 Task'),
          R.act('start', '开始执行', { primary: true }),
          R.act('exit', '模拟进程退出'),
          R.act('delete-task', '回收 Task'),
          R.act('delete-meta', '回收配置')
        ),
        R.seg('exitCode', '下一次应用退出码', [
          { v: 0, t: '0 · 正常' },
          { v: 1, t: '1 · 失败' },
        ]),
        h('div', { class: 'ka-model-acts' }, R.act('pop', '回退一步', { disabled: !R.params.ops.length })),
      ],
      readouts: [
        {
          k: 'task',
          label: '当前 Task',
          value: `Task ${m.task}；第 ${m.generation} 次创建`,
          tone: m.executing ? 'green' : 'gray',
        },
        {
          k: 'objects',
          label: '还在的对象',
          value:
            [m.metadata && '配置', m.shim && 'shim', m.task !== 'absent' && 'Task']
              .filter(Boolean)
              .join('、') || '均已回收',
        },
        {
          k: 'receipt',
          label: '之前采集的退出回执',
          value: m.receipt ? `第 ${m.receipt.generation} 次 Task：exit=${m.receipt.exitCode}` : '尚未采集',
          tone: m.receipt ? 'blue' : 'gray',
        },
        { k: 'last', label: '刚才发生了什么', value: m.last, tone: 'blue' },
      ],
      extra: R.projected
        ? null
        : h(
            'details',
            { class: 'ka-model-more' },
            h('summary', { text: '查看依据和操作记录' }),
            h('p', {
              text: '可以对照 containers info、tasks ls、Wait / 退出事件和父进程关系。这里显示的是操作历史留下的回执，不表示删除后的 Task 仍可查询。',
            }),
            h(
              'ol',
              { class: 'ka-model-log' },
              m.history.map((text) => h('li', { text }))
            )
          ),
      boundary: R.projected
        ? '课堂只显示这一步的读数和可公开的匹配关系，未采样的对象仍待查。调整控件后，就进入独立容器的生命周期模型。创建序号、退出码和独占 shim 都是这个对照中的设定。'
        : '这是按 containerd 1.7.29 的 runc v2 设计的教学推演。这里只有一个独立容器，没有 exec、重启策略或共享 shim。创建后 init 等待 start，回收 Task 时也会结束本例独占的 shim。实际 CRI 可以按 sandbox 共享 shim，runc 则只在生命周期调用期间短时运行。',
    };
  },
};
