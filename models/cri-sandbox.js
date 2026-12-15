// SPDX-License-Identifier: MIT
// CRI v1 / containerd 1.7.29：把 RunPodSandbox 内部阶段分步展示。
import { h, opsOf, legend } from './core.js';
import { lessonDiagram, lessonFrameOf, lessonLegend } from './journey.js';

const OPS = [
  'mode:pod',
  'mode:host',
  'cni:fail',
  'cni:ok',
  'sandbox',
  'network',
  'create',
  'start',
  'rebuild-container',
  'rebuild-sandbox',
];
const accept = (op) => OPS.includes(op);
const MAX = 48;

export function criSandboxModel(p = {}) {
  const podUID = 'pod-demo';
  let mode = 'pod';
  let cni = 'ok';
  let sandbox = null;
  let sandboxReady = false;
  let netns = null;
  let attachment = null;
  let container = null;
  let containerState = 'absent';
  let sandboxGeneration = 0;
  let containerGeneration = 0;
  let cniAttempts = 0;
  let cleanupCount = 0;
  let failed = false;
  let bad = -1;
  let error = '';
  let last = 'API Pod 已存在。先开始 RunPodSandbox，再完成网络和沙箱启动。';
  const history = [];
  const allocate = () => {
    sandboxGeneration += 1;
    sandbox = `sb-${sandboxGeneration}`;
    sandboxReady = false;
    netns = mode === 'host' ? 'host-netns' : `net-${sandboxGeneration}`;
    attachment = null;
    container = null;
    containerState = 'absent';
  };
  for (const [i, op] of (p.ops || []).entries()) {
    error = '';
    failed = false;
    if (!accept(op)) {
      bad = i;
      error = '无法识别这个 CRI 阶段操作。';
      break;
    }
    if (op === 'mode:pod' || op === 'mode:host') {
      const next = op.slice(5);
      if (sandboxGeneration > 0) error = '这个 Pod 已开始创建运行时环境，先还原，再试另一种网络模式。';
      else if (next === mode) error = '现在已经在用这个网络模式。';
      else {
        mode = next;
        last =
          mode === 'host'
            ? '已改为 hostNetwork，后续使用宿主网络空间，不调用本例 CNI ADD。'
            : '已改为普通 Pod 网络，后续会为沙箱建立独立网络附件。';
      }
    } else if (op === 'cni:fail' || op === 'cni:ok') {
      const next = op.slice(4);
      if (next === cni) error = '后续 CNI ADD 已经采用这个条件。';
      else {
        cni = next;
        last =
          cni === 'fail'
            ? '后续 CNI ADD 将失败，已有沙箱网络仍会保留。'
            : '后续 CNI ADD 条件已恢复，重新创建沙箱后再验证。';
      }
    } else if (op === 'sandbox') {
      if (sandbox) error = '沙箱已经存在，可以继续完成网络，也可以重建沙箱。';
      else {
        allocate();
        last = `RunPodSandbox 已开始，内部分配了 ${sandbox} 与 ${netns}，RPC 还没有成功返回。`;
      }
    } else if (op === 'network') {
      if (!sandbox || sandboxReady) error = '需要先准备沙箱，且这次 RunPodSandbox 尚未完成。';
      else if (mode === 'pod' && cni === 'fail') {
        cniAttempts += 1;
        cleanupCount += 1;
        failed = true;
        last = `${sandbox} 的 CNI ADD 失败，RunPodSandbox 返回错误。本次附件和沙箱已清理，没有业务容器。`;
        sandbox = null;
        netns = null;
        attachment = null;
        sandboxReady = false;
      } else {
        if (mode === 'pod') {
          cniAttempts += 1;
          attachment = `attachment-${sandboxGeneration}`;
        }
        sandboxReady = true;
        last =
          mode === 'pod'
            ? `CNI ADD 完成，沙箱基础进程已启动。${sandbox} Ready，RunPodSandbox 成功返回。`
            : `${sandbox} 使用 host-netns，跳过 CNI ADD。沙箱基础进程已启动，RunPodSandbox 成功返回。`;
      }
    } else if (op === 'create') {
      if (!sandboxReady) error = '要等 RunPodSandbox 成功返回后，再创建业务容器。';
      else if (container) error = '业务容器已存在，可以 start，也可以重建。';
      else {
        containerGeneration += 1;
        container = `ctr-${containerGeneration}`;
        containerState = 'created';
        last = `CreateContainer(${sandbox}) → ${container}，业务还没执行。`;
      }
    } else if (op === 'start') {
      if (!sandboxReady || containerState !== 'created') error = '需要先有 Ready 沙箱，再在其中创建业务容器。';
      else {
        containerState = 'running';
        last = `StartContainer(${container}) 成功，加入 ${netns}。业务是否监听、请求能否成功，还要另查。`;
      }
    } else if (op === 'rebuild-container') {
      if (!sandboxReady || !container) error = '业务容器还没创建，先创建，再试单容器重建。';
      else {
        const old = container;
        containerGeneration += 1;
        container = `ctr-${containerGeneration}`;
        containerState = 'created';
        last = `停止并移除 ${old}，重新 CreateContainer → ${container}；${sandbox}、${netns} 保持，等待 start。`;
      }
    } else if (op === 'rebuild-sandbox') {
      if (!sandbox) error = '现在没有沙箱可重建，先开始 RunPodSandbox。';
      else {
        const old = sandbox;
        cleanupCount += 1;
        allocate();
        last = `停止并移除 ${old} 及业务容器，回收旧附件；新建 ${sandbox}，仍属 ${podUID}，需重新完成网络。`;
      }
    } else error = '无法识别这个 CRI 阶段操作。';
    if (error) {
      bad = i;
      break;
    }
    history.push(last);
  }
  return {
    podUID,
    mode,
    cni,
    sandbox,
    sandboxReady,
    netns,
    attachment,
    container,
    containerState,
    sandboxGeneration,
    containerGeneration,
    cniAttempts,
    cleanupCount,
    failed,
    bad,
    error,
    last,
    history,
    running: containerState === 'running',
  };
}

export function criSandboxLessonFrame(index, item) {
  const r = (k, label, value, tone = 'blue') => ({ k, label, value, tone });
  const running = { ops: ['sandbox', 'network', 'create', 'start'] };
  return lessonFrameOf(index, item, 'cri-sandbox', [
    {
      values: {},
      caption: '先在教学对照中看各条命令对应的 API。这一步没有 sandbox 或业务容器的状态读数。',
      readouts: [
        r('crictl', 'crictl', 'CRI RuntimeService / ImageService'),
        r('ctr', 'ctr', 'containerd 原生 API'),
        r('docker', 'docker', 'Docker Engine API'),
      ],
    },
    {
      values: running,
      caption: '实测查到沙箱 Ready，内部业务容器 Running。图中只显示已验证的匹配关系，没有网络空间句柄或地址。',
      readouts: [
        r('state', '沙箱 / 业务容器', 'SANDBOX_READY / CONTAINER_RUNNING', 'green'),
        r('pod', 'Pod UID 关联', '匹配容器 label 与 sandbox metadata'),
        r('ids', 'Container ID / Sandbox ID', '不相等', 'amber'),
      ],
    },
    {
      values: running,
      caption: '这次从业务容器追到了 Task 和父 shim。这一步没有披露具体 ID、PID 和网络身份。',
      readouts: [
        r('id', '业务容器 ID / Task ID', '相等'),
        r('pid', 'Task PID / 容器进程 PID', '相等'),
        r('shim', 'shim 参数 / sandbox ID', '匹配', 'green'),
      ],
    },
    {
      values: running,
      caption: '源码中的普通 Linux 创建路径把网络调用放在 RunPodSandbox 内。hostNetwork 等分支要另行核对。',
      readouts: [
        r('sandbox', 'RunPodSandbox', '建立网络环境并调用 CNI'),
        r('create', 'CreateContainer', '引用 sandbox_id'),
        r('start', 'StartContainer', '启动已创建的业务容器'),
      ],
    },
    {
      values: { ops: ['cni:fail', 'sandbox', 'network'] },
      caption:
        '先看教学分支 A，CNI ADD 失败。分支 B 是另一个对照，沙箱已 Ready，CreateContainer 成功，但 StartContainer 入口失败。',
      readouts: [
        r('stage', '分支 A 的失败阶段', 'FailedCreatePodSandBox', 'red'),
        r('network', '网络设置', 'CNI ADD 失败', 'red'),
        r('task', '业务 Task', '无', 'amber'),
      ],
    },
  ]);
}

function draw(R, variant) {
  if (R.projected) return lessonDiagram(R, variant);
  const m = R.state;
  const k = R.kit(variant);
  const wide = variant === 'w';
  const kids = [];
  if (wide) {
    kids.push(k.zone(12, 12, 836, 206, `API 身份 · ${m.podUID}`, { tone: 'blue' }));
    kids.push(
      k.box(30, 60, 206, 102, {
        title: 'CRI PodSandbox',
        sub: [m.sandbox || '未创建', m.sandboxReady ? 'Ready' : m.sandbox ? 'RPC 进行中' : '无运行时环境'],
        tone: m.sandboxReady ? 'purple' : 'gray',
        key: 'sandbox',
      })
    );
    kids.push(
      k.box(326, 60, 206, 102, {
        title: '网络空间 / 附件',
        sub: [
          m.netns || '未分配',
          m.attachment || (m.mode === 'host' && m.sandbox ? '共享宿主网络' : '尚无附件'),
        ],
        tone: m.sandboxReady ? 'green' : 'gray',
        key: 'network',
      })
    );
    kids.push(
      k.box(628, 60, 202, 102, {
        title: '业务容器',
        sub: [m.container || '未创建', m.containerState],
        tone: m.running ? 'green' : 'gray',
        key: 'container',
      })
    );
    kids.push(
      k.arrow('M236 110H322', m.sandboxReady ? 'control' : 'muted', { label: '建立环境', lx: 280, ly: 100 })
    );
    kids.push(k.arrow('M628 110H536', m.container ? 'view' : 'muted', { label: '加入网络', lx: 580, ly: 100 }));
    kids.push(
      k.text(32, 193, `后续 CNI ADD：${m.cni === 'ok' ? '可成功' : '模拟失败'}；累计调用 ${m.cniAttempts} 次`, {
        cls: 'ka-model-t-sub',
      })
    );
  } else {
    kids.push(k.zone(4, 8, 302, 370, `Pod UID · ${m.podUID}`, { tone: 'blue' }));
    kids.push(
      k.box(16, 44, 278, 80, {
        title: 'CRI PodSandbox',
        sub: [m.sandbox || '未创建', m.sandboxReady ? 'Ready' : m.sandbox ? 'RPC 进行中' : '无运行时环境'],
        tone: m.sandboxReady ? 'purple' : 'gray',
        key: 'sandbox',
      })
    );
    kids.push(
      k.box(16, 160, 278, 80, {
        title: '网络空间 / 附件',
        sub: [
          m.netns || '未分配',
          m.attachment || (m.mode === 'host' && m.sandbox ? '共享宿主网络' : '尚无附件'),
        ],
        tone: m.sandboxReady ? 'green' : 'gray',
        key: 'network',
      })
    );
    kids.push(
      k.box(16, 276, 278, 80, {
        title: '业务容器',
        sub: [m.container || '未创建', m.containerState],
        tone: m.running ? 'green' : 'gray',
        key: 'container',
      })
    );
    kids.push(
      k.arrow('M155 124V156', m.sandboxReady ? 'control' : 'muted'),
      k.arrow('M155 276V244', m.container ? 'view' : 'muted')
    );
  }
  return k.root(
    wide ? 860 : 310,
    wide ? 230 : 390,
    `${m.podUID}；sandbox ${m.sandbox || '无'} ${m.sandboxReady ? 'Ready' : '未 Ready'}；网络 ${m.netns || '无'}；业务 ${m.container || '无'} ${m.containerState}。`,
    kids
  );
}

export default {
  kind: 'cri-sandbox',
  ids: ['cri-sandbox'],
  title: 'Pod、沙箱与业务容器',
  previewLabels: ['CRI PodSandbox', '网络空间 / 附件', '业务容器'],
  previewText: { 'API 身份 · pod-demo': 'Pod（示意）', 'Pod UID · pod-demo': 'Pod（示意）' },
  schema: () => ({ ops: opsOf(accept, MAX) }),
  defaults: () => ({ ops: [] }),
  lessonFrame: criSandboxLessonFrame,
  check: (_, v) => criSandboxModel(v).bad < 0,
  compute: criSandboxModel,
  op(op, p) {
    if (op === 'pop')
      return p.ops.length
        ? { params: { ops: p.ops.slice(0, -1) }, text: '已回退一步。' }
        : { error: '还没有操作可回退。' };
    if (!accept(op)) return null;
    if (p.ops.length >= MAX) return { error: '已记满 48 步，先回退或还原再试。' };
    const params = { ops: [...p.ops, op] };
    const m = criSandboxModel(params);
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
            { tone: 'blue', text: 'API 对象身份' },
            { tone: 'purple', text: '运行时沙箱' },
            { line: 'control', text: '建立环境' },
            { line: 'view', text: '加入的网络空间' },
          ]),
      controls: [
        h(
          'div',
          { class: 'ka-model-acts' },
          R.act('sandbox', '准备沙箱'),
          R.act('network', '完成网络和沙箱启动', { primary: true }),
          R.act('create', '创建业务容器'),
          R.act('start', '启动业务容器'),
          R.act('rebuild-container', '仅重建业务容器'),
          R.act('rebuild-sandbox', '重建沙箱'),
          R.act('pop', '回退一步', { disabled: !R.params.ops.length })
        ),
        h(
          'details',
          { class: 'ka-model-more' },
          h('summary', { text: '设置后续网络条件' }),
          h(
            'div',
            { class: 'ka-model-acts' },
            R.act(
              m.cni === 'ok' ? 'cni:fail' : 'cni:ok',
              m.cni === 'ok' ? '让后续 CNI ADD 失败' : '恢复 CNI ADD'
            ),
            R.act(
              m.mode === 'pod' ? 'mode:host' : 'mode:pod',
              m.mode === 'pod' ? '改用 hostNetwork' : '改用普通 Pod 网络',
              { disabled: m.sandboxGeneration > 0 }
            )
          )
        ),
      ],
      readouts: [
        {
          k: 'identity',
          label: 'Pod UID / Sandbox ID / Container ID',
          value: `${m.podUID} / ${m.sandbox || '无'} / ${m.container || '无'}`,
          tone: 'blue',
        },
        {
          k: 'network',
          label: '网络身份',
          value: `${m.netns || '未分配'}；${m.attachment || '无独立附件'}`,
          tone: m.sandboxReady ? 'green' : 'gray',
        },
        { k: 'calls', label: 'CNI ADD / 沙箱清理次数', value: `${m.cniAttempts} / ${m.cleanupCount}` },
        {
          k: 'state',
          label: '沙箱 / 业务状态',
          value: `${m.sandboxReady ? 'Ready' : '未 Ready'} / ${m.containerState}`,
          tone: m.running ? 'green' : 'gray',
        },
        { k: 'last', label: '刚才发生了什么', value: m.last, tone: m.failed ? 'red' : 'blue' },
      ],
      extra: R.projected
        ? null
        : h(
            'details',
            { class: 'ka-model-more' },
            h('summary', { text: '查看身份和重建记录' }),
            h('p', {
              text: '先核对 Pod UID、inspectp 的 sandbox ID、inspect 的业务 ID，再查网络空间句柄和附件结果。重建沙箱后，要重新查地址、路由和请求。地址可能复用，只看 IP 不能认定身份相同。',
            }),
            h(
              'ol',
              { class: 'ka-model-log' },
              m.history.map((text) => h('li', { text }))
            )
          ),
      boundary: R.projected
        ? '课堂图分别显示实测查到的关联和教学分支。没有采集的网络身份、CNI 次数与清理结果仍待查。调整控件后，可试单 Pod、单业务容器的串行创建过程，ID 代号和清理成功都是这个示例的假设。'
        : '这是按 CRI v1（v0.34.0）和 containerd 1.7.29 普通 Linux 分支设计的教学推演。这里只有一个 API Pod 和一个业务容器。准备与网络两个按钮拆开了同一次 RunPodSandbox 的内部阶段，成功返回时沙箱已 Ready。假定清理和基础进程启动成功，hostNetwork 跳过本例 CNI。管理器串行重建，ID 只是示例代号，模型不预测 IP、DNS、Service 或业务健康。',
    };
  },
};
