// OCI bundle 组装模型：config.json 与 rootfs 决定 runc create 在哪个检查点停下，以及 start 后的进程身份。
import { oneOf, legend, matchFocus } from './core.js';

const STAGES = [
  { key: 'spec', title: '校验进程配置', sub: 'cwd、args' },
  { key: 'tty', title: '检查终端选项', sub: 'terminal 与 console socket' },
  { key: 'rootfs', title: '校验 rootfs', sub: 'root.path 必须存在' },
  { key: 'init', title: 'runc init 准备', sub: 'Namespace、挂载、切根' },
  { key: 'exec', title: '查找可执行文件', sub: '在新根中解析 args[0]' },
  { key: 'created', title: 'created', sub: '等待 runc start' },
];

export function ociModel(p) {
  const argv = { 'lab-init': '/lab-init', sh: '/bin/sh', empty: '' }[p.args];
  let fail = '';
  let error = '';
  if (p.cwd === 'rel') {
    fail = 'spec';
    error = 'Cwd must be an absolute path';
  } else if (p.args === 'empty') {
    fail = 'spec';
    error = 'args must not be empty';
  } else if (p.terminal === 'yes') {
    fail = 'tty';
    error = 'cannot allocate tty if runc will detach without setting console socket';
  } else if (p.rootfs === 'missing') {
    fail = 'rootfs';
    error = 'invalid rootfs: stat <bundle>/rootfs: no such file or directory';
  } else if (p.args === 'sh') {
    fail = 'exec';
    error =
      'runc create failed: unable to start container process: exec: "/bin/sh": stat /bin/sh: no such file or directory';
  }
  const failIndex = fail ? STAGES.findIndex((s2) => s2.key === fail) : -1;
  const created = !fail;
  const uid = p.user === 'root' ? 0 : 65534;
  return {
    argv,
    fail,
    failIndex,
    error,
    created,
    uid,
    start: created
      ? `running，/lab-init 以 UID ${uid} 运行，根文件系统${p.readonly === 'yes' ? '只读' : '可写'}`
      : '还没有对象可启动',
  };
}

function draw(R, variant, m) {
  const g = R.kit(variant);
  const p = R.params;
  const hot = matchFocus(R.item, R.ctx.focus, {
    config: ['config', 'spec', 'json', '配置'],
    rootfs: ['rootfs', '根文件', 'lab-init'],
    runc: ['runc', 'create', '创建'],
  });
  const frame = R.projected ? R.frame : null;
  const pending = frame && frame.lifecycle === 'none';
  const deleted = frame && frame.lifecycle === 'deleted';
  const label = pending
    ? 'OCI bundle 还在准备输入，尚未执行 runc create。'
    : deleted
      ? 'OCI bundle 已走完启动、退出和删除，当前 list 为空。'
      : `OCI bundle：${m.created ? 'runc create 成功，进入 created；start 为后续操作示意' : `在「${STAGES[m.failIndex].title}」失败：${m.error}`}。`;
  const cfg =
    frame?.configReady === false
      ? ['config.json：尚未写入']
      : [
          '"process": {',
          `  "args": [${m.argv ? `"${m.argv}"` : ''}],`,
          `  "cwd": "${p.cwd === 'abs' ? '/' : 'work'}",`,
          `  "terminal": ${p.terminal === 'yes'},`,
          `  "user": {"uid": ${m.uid}}`,
          '},',
          '"root": {',
          '  "path": "rootfs",',
          `  "readonly": ${p.readonly === 'yes'} }`,
        ];
  const tree = [
    'bundle/',
    frame?.configReady === false ? '├─ （尚未写 config.json）' : '├─ config.json',
    p.rootfs === 'ready' ? '└─ rootfs/' : '└─ （缺少 rootfs/）',
    p.rootfs === 'ready' ? '   └─ lab-init' : '',
  ];
  const stageTone = (i) => {
    if (pending) return 'unknown';
    if (m.failIndex === i) return 'red';
    if (m.failIndex >= 0 && i > m.failIndex) return 'unknown';
    return i === STAGES.length - 1 ? 'green' : 'blue';
  };
  const wide = variant === 'w';
  const kids = [];
  if (wide) {
    const tb = g.box(12, 12, 290, 96, {
      tone: p.rootfs === 'ready' ? 'gray' : 'red',
      title: '',
      sub: [],
      hot: hot === 'rootfs',
    });
    tb.append(g.lines(26, 36, tree.filter(Boolean), { cls: 'ka-model-t-mono ka-model-t-sub', gap: 19 }));
    kids.push(tb);
    const cb = g.box(12, 118, 290, 204, {
      tone: m.failIndex === 0 || m.failIndex === 1 ? 'red' : 'gray',
      title: '',
      sub: [],
      hot: hot === 'config',
    });
    cb.append(g.text(26, 140, 'config.json（节选）', { cls: 'ka-model-t-title' }));
    cb.append(g.lines(26, 164, cfg, { cls: 'ka-model-t-mono ka-model-t-sub', gap: 17 }));
    kids.push(cb);
    kids.push(g.arrow('M302 150H346', 'view', { label: '组装', lx: 324, ly: 142 }));
    kids.push(g.text(360, 24, 'runc create 依次经过', { cls: 'ka-model-t-zone' }));
    STAGES.forEach((st, i) => {
      const y = 34 + i * 43;
      kids.push(
        g.box(360, y, 300, 34, {
          tone: stageTone(i),
          title: '',
          sub: [],
          dash: stageTone(i) === 'unknown',
          hot: hot === 'runc' && i === Math.max(0, m.failIndex),
          rx: 8,
        })
      );
      kids.push(
        g.text(376, y + 22, `${i + 1}. ${deleted && st.key === 'created' ? 'created（已结束）' : st.title}`, {
          cls: 'ka-model-t-title',
        })
      );
      if (i < STAGES.length - 1)
        kids.push(
          g.arrow(`M510 ${y + 34}V${y + 41}`, stageTone(i + 1) === 'unknown' ? 'muted' : 'forward', {})
        );
      if (m.failIndex === i) {
        kids.push(g.cross(684, y + 17, 7));
      } else if (!pending && (m.failIndex < 0 || i < m.failIndex)) kids.push(g.tick(684, y + 17, 7));
    });
    if (m.created) {
      kids.push(
        g.arrow('M660 266H716V303H726', pending || frame?.lifecycle === 'created' ? 'muted' : 'control', {
          label: pending ? '待 create' : frame?.lifecycle === 'created' ? '待 start' : 'start',
          lx: 692,
          ly: 258,
        })
      );
      kids.push(
        g.box(730, 282, 118, 42, {
          tone: deleted ? 'gray' : frame ? 'unknown' : 'green',
          title: deleted ? '已删除' : frame ? '入口未启动' : 'running',
          sub: [],
          dash: Boolean(frame && !deleted),
        })
      );
    } else {
      kids.push(g.box(708, 34 + m.failIndex * 43, 140, 34, { tone: 'red', title: 'create 失败', rx: 8 }));
    }
    return g.root(860, 330, label, kids);
  }
  const tb = g.box(6, 6, 318, 84, {
    tone: p.rootfs === 'ready' ? 'gray' : 'red',
    title: '',
    sub: [],
    hot: hot === 'rootfs',
  });
  tb.append(g.lines(18, 28, tree.filter(Boolean), { cls: 'ka-model-t-mono ka-model-t-sub', gap: 18 }));
  kids.push(tb);
  const cb = g.box(6, 100, 318, 184, {
    tone: m.failIndex === 0 || m.failIndex === 1 ? 'red' : 'gray',
    title: '',
    sub: [],
    hot: hot === 'config',
  });
  cb.append(g.lines(18, 122, cfg, { cls: 'ka-model-t-mono ka-model-t-sub', gap: 17 }));
  kids.push(cb);
  kids.push(g.arrow('M165 284V304', 'view', {}));
  STAGES.forEach((st, i) => {
    const y = 308 + i * 42;
    kids.push(
      g.box(6, y, 318, 34, { tone: stageTone(i), title: '', sub: [], dash: stageTone(i) === 'unknown', rx: 8 })
    );
    kids.push(
      g.text(18, y + 22, `${i + 1}. ${deleted && st.key === 'created' ? 'created（已结束）' : st.title}`, {
        cls: 'ka-model-t-title',
      })
    );
    if (m.failIndex === i) kids.push(g.cross(304, y + 17, 6));
    else if (!pending && (m.failIndex < 0 || i < m.failIndex)) kids.push(g.tick(304, y + 17, 6));
    if (i < STAGES.length - 1)
      kids.push(g.arrow(`M165 ${y + 34}V${y + 40}`, stageTone(i + 1) === 'unknown' ? 'muted' : 'forward', {}));
  });
  if (deleted)
    kids.push(g.text(165, 584, '当前对象已删除 · list=[]', { anchor: 'middle', cls: 'ka-model-t-note' }));
  return g.root(330, 308 + 6 * 42 + (deleted ? 36 : 4), label, kids);
}

export default {
  kind: 'oci',
  title: 'OCI bundle 组装',
  ids: ['oci-bundle'],
  previewText: {
    'bundle/': 'bundle/',
    '├─ config.json': '├─ config.json',
    '└─ rootfs/': '└─ rootfs/',
    '   └─ lab-init': '   └─ 程序文件',
    '"process": {': '"process": {',
    '  "args": ["/lab-init"],': '  "args": [?],',
    '  "cwd": "/",': '  "cwd": ?,',
    '  "terminal": false,': '  "terminal": ?,',
    '  "user": {"uid": 65534}': '  "user": {"uid": ?}',
    '},': '},',
    '"root": {': '"root": {',
    '  "path": "rootfs",': '  "path": ?,',
    '  "readonly": true }': '  "readonly": ? }',
  },
  previewLabels: [
    'config.json（节选）',
    'runc create 依次经过',
    '1. 校验进程配置',
    '2. 检查终端选项',
    '3. 校验 rootfs',
    '4. runc init 准备',
    '5. 查找可执行文件',
    '6. created',
  ],
  schema() {
    return {
      rootfs: oneOf('ready', 'missing'),
      args: oneOf('lab-init', 'sh', 'empty'),
      cwd: oneOf('abs', 'rel'),
      terminal: oneOf('no', 'yes'),
      user: oneOf('nobody', 'root'),
      readonly: oneOf('yes', 'no'),
    };
  },
  defaults() {
    return { rootfs: 'ready', args: 'lab-init', cwd: 'abs', terminal: 'no', user: 'nobody', readonly: 'yes' };
  },
  lessonFrame(index, item) {
    const step = item.steps?.[index];
    if (!step || index > 5) return null;
    return {
      values: {
        rootfs: 'ready',
        args: 'lab-init',
        cwd: 'abs',
        terminal: 'no',
        user: 'nobody',
        readonly: 'yes',
      },
      lifecycle: index < 4 ? 'none' : index === 4 ? 'created' : 'deleted',
      configReady: index > 0,
      schematic: index < 4,
      caption: [
        'rootfs 中已有静态 lab-init，还没写入配置。控件列出了接下来组装时可试的条件。',
        '配置已写入，bundle 的输入备齐了，还没有执行 runc create。',
        '先对照隔离项。图中检查点只说明机制，配置里有这些字段，还不能证明内核隔离已生效。',
        '已检查 JSON 和程序，还没有执行 runc create。',
        'create 后读到 status=created，资源文件与配置相符。用户入口还没启动。',
        '依次经过 running → stopped → delete 后，当前 list=[]，bundle 输入仍可保留。',
      ][index],
      readouts: [
        [
          ['rootfs 输入', 'lab-init、proc/、dev/'],
          ['程序', '静态 Linux 可执行文件'],
        ],
        [
          ['OCI 配置', 'ociVersion=1.2.0；root.path=rootfs'],
          ['入口 / 工作目录', '/lab-init；/'],
          ['运行用户', '65534:65534'],
        ],
        [
          ['Namespace', 'pid / mount / uts / ipc / network / cgroup'],
          ['挂载', 'proc 与 tmpfs'],
          ['内存 / 任务上限', '134217728 字节 / 32'],
        ],
        [
          ['JSON', '可解析'],
          ['程序', 'Linux amd64 静态可执行文件'],
          ['create', '尚未执行'],
        ],
        [
          ['生命周期', 'created'],
          ['cpu.max', '100000 100000'],
          ['memory.max / pids.max', '134217728 / 32'],
        ],
        [
          ['生命周期', 'running → stopped → 已删除'],
          ['程序内 PID / PPID', '1 / 0'],
          ['权限读回', 'CapEff=0；NoNewPrivs=1；Seccomp=0'],
          ['独立 list', '[]'],
        ],
      ][index].map(([label, value], i) => ({ k: `observation-${i}`, label, value, tone: 'blue' })),
    };
  },
  compute: ociModel,
  say(p, m) {
    return m.created ? 'create 已成功，可以继续 start' : `create 失败：${m.error}`;
  },
  render(R) {
    const m = R.state;
    return {
      wide: draw(R, 'w', m),
      narrow: draw(R, 'n', m),
      legend: legend([
        { line: 'view', text: 'bundle 交给 runc' },
        { line: 'forward', text: '检查已通过' },
        { line: 'control', text: 'runc start' },
        { tone: 'red', text: '检查在此失败' },
        { tone: 'unknown', dash: true, text: '未执行' },
      ]),
      controls: [
        R.seg('rootfs', 'rootfs 目录', [
          { v: 'ready', t: '含 lab-init' },
          { v: 'missing', t: '缺失' },
        ]),
        R.seg('args', 'process.args', [
          { v: 'lab-init', t: '/lab-init' },
          { v: 'sh', t: '/bin/sh' },
          { v: 'empty', t: '空' },
        ]),
        R.seg('cwd', 'process.cwd', [
          { v: 'abs', t: '/' },
          { v: 'rel', t: 'work（相对）' },
        ]),
        R.seg('terminal', 'process.terminal', [
          { v: 'no', t: 'false' },
          { v: 'yes', t: 'true' },
        ]),
        R.seg('user', 'process.user.uid', [
          { v: 'nobody', t: '65534' },
          { v: 'root', t: '0' },
        ]),
        R.seg('readonly', 'root.readonly', [
          { v: 'yes', t: 'true' },
          { v: 'no', t: 'false' },
        ]),
      ],
      readouts: [
        {
          k: 'create',
          label: 'runc create',
          value: m.created ? '已成功，status=created' : m.error,
          tone: m.created ? 'green' : 'red',
        },
        { k: 'start', label: 'runc start', value: m.start, tone: m.created ? 'green' : 'gray' },
        {
          k: 'id',
          label: '进程身份',
          value: m.created
            ? m.uid === 0
              ? 'UID 0，需用能力集和只读根收紧权限'
              : 'UID 65534，与实测一致'
            : '—',
          tone: m.created ? (m.uid === 0 ? 'amber' : 'green') : 'gray',
        },
      ],
      boundary:
        '这组检查点和报错来自对 runc 1.3 的归纳，措辞会随版本变化。最小 rootfs 只放了静态程序 /lab-init，没有 /bin/sh。模型未包含 seccomp、user namespace、cgroup 写入失败与 hooks。',
    };
  },
};
