// runc 容器生命周期状态机：create、start、进程退出、kill、delete 与 run 的可达状态与可观察痕迹。
import { h, opsOf, legend, matchFocus } from './core.js';

const VOCAB = new Set(['create', 'start', 'exit', 'kill', 'delete', 'run']);
const STATES = ['none', 'created', 'running', 'stopped'];
const LABEL = { none: '未创建 / 已删除', created: 'created', running: 'running', stopped: 'stopped' };

export function step(state, op) {
  switch (op) {
    case 'create':
      return state === 'none' ? { to: 'created' } : { error: 'container with id exists: lab' };
    case 'run':
      return state === 'none' ? { to: 'running' } : { error: 'container with id exists: lab' };
    case 'start':
      if (state === 'created') return { to: 'running' };
      if (state === 'running') return { error: 'cannot start an already running container' };
      if (state === 'stopped') return { error: 'cannot start a container that has stopped' };
      return { error: 'container does not exist' };
    case 'exit':
      return state === 'running' ? { to: 'stopped' } : { error: '业务进程还没运行或已经退出' };
    case 'kill':
      if (state === 'created' || state === 'running') return { to: 'stopped' };
      if (state === 'stopped') return { error: 'container not running' };
      return { error: 'container does not exist' };
    case 'delete':
      if (state === 'stopped' || state === 'created') return { to: 'none' };
      if (state === 'running') return { error: 'cannot delete container lab that is not stopped: running' };
      return { error: 'container does not exist' };
    default:
      return { error: '无法识别这个操作' };
  }
}

export function runcModel(p) {
  let state = 'none';
  let bad = -1;
  let last = null;
  p.ops.forEach((op, i) => {
    const r = step(state, op);
    if (r.error) {
      if (bad < 0) bad = i;
      return;
    }
    last = { op, from: state, to: r.to };
    state = r.to;
  });
  const obs = {
    none: {
      status: 'runc state：container does not exist（rc=1）',
      proc: '无',
      fifo: '无',
      dir: '无',
      cg: '无',
    },
    created: {
      status: 'status=created',
      proc: 'runc init 已进入新 Namespace，正等在 exec.fifo',
      fifo: '存在',
      dir: '存在',
      cg: '1 个进程',
    },
    running: {
      status: 'status=running',
      proc: '同一 PID 已 exec 成 /lab-init（容器内 PID 1）',
      fifo: '已移除',
      dir: '存在',
      cg: '1 个进程',
    },
    stopped: { status: 'status=stopped', proc: '已退出', fifo: '无', dir: '仍在，需执行 delete', cg: '空' },
  }[state];
  return { state, bad, last, obs, deleted: state === 'none' && p.ops.length > 0 };
}

const EDGES = [
  { op: 'create', from: 'none', to: 'created' },
  { op: 'start', from: 'created', to: 'running' },
  { op: 'exit', from: 'running', to: 'stopped', label: '进程退出 / kill' },
  { op: 'kill', from: 'created', to: 'stopped' },
  { op: 'delete', from: 'stopped', to: 'none' },
  { op: 'delete', from: 'created', to: 'none', id: 'delete-created' },
  { op: 'run', from: 'none', to: 'running' },
];

function draw(R, variant, m) {
  const g = R.kit(variant);
  const hot = matchFocus(R.item, R.ctx.focus, {
    created: ['create', 'created'],
    running: ['start', 'running', 'run'],
    stopped: ['退出', 'stopped', 'kill', 'exit'],
    none: ['delete', '删除'],
  });
  const lastId = m.last
    ? `${m.last.op === 'kill' && m.last.from === 'running' ? 'exit' : m.last.op}:${m.last.from}`
    : '';
  const isHot = (e) => `${e.op}:${e.from}` === lastId;
  const label = `runc 生命周期：当前 ${LABEL[m.state]}${m.last ? `，上一步 ${m.last.op}` : ''}。`;
  const tone = (st) =>
    st === m.state
      ? st === 'running'
        ? 'green'
        : st === 'stopped'
          ? 'amber'
          : st === 'none'
            ? 'gray'
            : 'blue'
      : 'unknown';
  const kids = [];
  if (variant === 'w') {
    const X = { none: 16, created: 236, running: 456, stopped: 676 };
    const y = 112;
    STATES.forEach((st) =>
      kids.push(
        g.box(X[st], y, 150, 60, {
          tone: tone(st),
          title: LABEL[st],
          sub: st === m.state ? ['当前状态'] : [],
          hot: hot === st,
          dash: st !== m.state,
        })
      )
    );
    const e = (op, from) => EDGES.find((x) => x.op === op && x.from === from);
    const edge = (d, ed, lbl, lx, ly) =>
      kids.push(
        g.arrow(d, 'control', { label: lbl, lx, ly, hot: isHot(ed), dim: !isHot(ed) && m.last !== null })
      );
    edge('M166 142H232', e('create', 'none'), 'create', 199, 134);
    edge('M386 142H452', e('start', 'created'), 'start', 419, 134);
    edge('M606 142H672', e('exit', 'running'), '退出/kill', 639, 134);
    edge('M100 112V70Q100 58 112 58H528Q540 58 540 70V108', e('run', 'none'), 'run = create + start', 320, 50);
    edge('M320 172V200Q320 210 330 210H750Q760 210 760 200V176', e('kill', 'created'), 'kill', 540, 202);
    edge('M760 172V246Q760 256 750 256H110Q100 256 100 246V176', e('delete', 'stopped'), 'delete', 430, 274);
    edge(
      'M290 172V226Q290 234 282 234H130Q122 234 122 226V176',
      EDGES.find((x) => x.id === 'delete-created'),
      'delete',
      206,
      228
    );
    return g.root(860, 290, label, kids);
  }
  const Y = { none: 14, created: 120, running: 226, stopped: 332 };
  STATES.forEach((st) =>
    kids.push(
      g.box(70, Y[st], 190, 56, {
        tone: tone(st),
        title: LABEL[st],
        sub: st === m.state ? ['当前状态'] : [],
        hot: hot === st,
        dash: st !== m.state,
      })
    )
  );
  const e = (op, from) => EDGES.find((x) => x.op === op && x.from === from);
  const edge = (d, ed, lbl, lx, ly, anchor = 'start') =>
    kids.push(
      g.arrow(d, 'control', { label: lbl, lx, ly, anchor, hot: isHot(ed), dim: !isHot(ed) && m.last !== null })
    );
  edge('M165 70V116', e('create', 'none'), 'create', 173, 98);
  edge('M165 176V222', e('start', 'created'), 'start', 173, 204);
  edge('M165 282V328', e('exit', 'running'), '退出/kill', 173, 310);
  edge('M260 42H300Q310 42 310 52V244Q310 254 300 254H264', e('run', 'none'), 'run', 304, 150, 'end');
  edge('M70 148H46Q36 148 36 158V350Q36 360 46 360H66', e('kill', 'created'), 'kill', 30, 260, 'end');
  edge('M260 360H318Q324 360 324 354V36Q324 30 318 30H264', e('delete', 'stopped'), '', 0, 0);
  edge(
    'M70 132H22Q14 132 14 124V50Q14 42 22 42H66',
    EDGES.find((x) => x.id === 'delete-created'),
    'delete',
    20,
    90
  );
  return g.root(330, 400, label, kids);
}

export default {
  kind: 'runc',
  title: 'runc 生命周期',
  ids: ['runc-life'],
  previewLabels: [
    '未创建 / 已删除',
    'created',
    'running',
    'stopped',
    'create',
    'start',
    '退出/kill',
    'run = create + start',
    'kill',
    'delete',
    'run',
  ],
  schema() {
    return { ops: opsOf((op) => VOCAB.has(op), 12) };
  },
  check(item, values) {
    return runcModel({ ops: values.ops || [] }).bad < 0;
  },
  defaults() {
    return { ops: [] };
  },
  lessonFrame(index, item) {
    const step = item.steps?.[index];
    if (!step || index > 4) return null;
    const ops = ['create', 'start', 'exit', 'delete'].slice(0, index);
    return {
      values: { ops },
      schematic: index === 0,
      caption: [
        '从独立的 state root 开始，此时没有容器对象。',
        'create 后，对象处于 created，用户程序还没启动。FIFO 和 cgroup 只作状态机机制示意。',
        'start 后，对象进入 running，程序打印了 started 和内部 PID。FIFO 仍只作机制示意。',
        '进程退出后，对象变为 stopped。日志中的 exitCode=0 是程序自报，尚未取得独立 wait 结果。',
        'delete 后，state 查不到对象，独立 list 也为空。外部资源是否回收，还要另查。',
      ][index],
      readouts: [
        [
          ['独立 list', '[]'],
          ['对象', '尚未创建'],
        ],
        [
          ['runc state', 'status=created'],
          ['用户入口', '尚未启动'],
        ],
        [
          ['runc state', 'status=running'],
          ['程序日志', 'phase=started'],
          ['程序内 PID / PPID', '1 / 0'],
        ],
        [
          ['runc state', 'status=stopped'],
          ['程序日志', 'phase=exiting、exitCode=0'],
          ['独立 wait', '未取得'],
        ],
        [
          ['runc state', '查无对象，rc=1'],
          ['独立 list', '[]'],
        ],
      ][index].map(([label, value], i) => ({ k: `observation-${i}`, label, value, tone: 'blue' })),
    };
  },
  compute: runcModel,
  op(op, params, state) {
    if (op === 'pop') {
      if (!params.ops.length) return { error: '还没有操作可回退' };
      return { params: { ops: params.ops.slice(0, -1) }, text: '已回退一步' };
    }
    if (!VOCAB.has(op)) return null;
    const r = step(state.state, op);
    if (r.error)
      return {
        error: `runc ${op === 'exit' ? '（进程退出）' : op}：${r.error}。状态仍为 ${LABEL[state.state]}`,
      };
    if (params.ops.length >= 12) return { error: '已记满 12 条，先回退或还原再试' };
    return {
      params: { ops: [...params.ops, op] },
      text: `${op === 'exit' ? '业务进程退出' : `runc ${op}`}：${LABEL[state.state]} → ${LABEL[r.to]}`,
    };
  },
  render(R) {
    const m = R.state;
    const acts = [
      ['create', 'runc create'],
      ['start', 'runc start'],
      ['exit', '进程自行退出'],
      ['kill', 'runc kill KILL'],
      ['delete', 'runc delete'],
      ['run', 'runc run'],
    ];
    return {
      wide: draw(R, 'w', m),
      narrow: draw(R, 'n', m),
      legend: legend([
        { line: 'control', text: '命令或事件改变状态' },
        { tone: 'blue', text: '当前：created' },
        { tone: 'green', text: '当前：running' },
        { tone: 'amber', text: '当前：stopped' },
        { tone: 'unknown', dash: true, text: '非当前状态' },
      ]),
      controls: [
        h(
          'div',
          { class: 'ka-model-acts' },
          acts.map(([op, t]) =>
            R.act(op, t, {
              primary: step(m.state, op).to !== undefined,
              title: step(m.state, op).error || null,
            })
          ),
          R.act('pop', '回退一步', { disabled: !R.params.ops.length })
        ),
        h('p', {
          class: 'ka-model-note',
          text: '也可以试试当前不允许的命令。模型会显示 runc 的拒绝原因，并保留当前状态。',
        }),
      ],
      readouts: [
        {
          k: 'status',
          label: 'runc state',
          value: m.obs.status,
          tone: m.state === 'running' ? 'green' : m.state === 'none' ? 'gray' : 'blue',
        },
        { k: 'proc', label: '进程', value: m.obs.proc, tone: 'gray' },
        { k: 'fifo', label: 'exec.fifo', value: m.obs.fifo, tone: 'gray' },
        {
          k: 'dir',
          label: '状态目录（--root）',
          value: m.obs.dir,
          tone: m.state === 'stopped' ? 'amber' : 'gray',
        },
        { k: 'cg', label: '容器 cgroup', value: m.obs.cg, tone: 'gray' },
      ],
      extra: R.params.ops.length
        ? h(
            'ol',
            { class: 'ka-model-log', 'aria-label': '已执行命令' },
            R.params.ops.map((op) => h('li', { text: op === 'exit' ? '进程退出' : `runc ${op}` }))
          )
        : null,
      boundary:
        '状态和报错来自对 runc 1.3 的归纳，措辞会随版本变化。模型未包含 pause/resume、checkpoint 与 --force。2026-12-15 实测走过 create、start、退出与 delete 四步。',
    };
  },
};
