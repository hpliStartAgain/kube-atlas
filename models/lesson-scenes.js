// SPDX-License-Identifier: MIT
// Lesson-specific mechanism drawings. State is a read-only projection of the host's
// executed steps; choosing an object continues through topology's existing pick controls.
import { h, s, measure } from './core.js';
import { device } from '../ui/devices.js';

const LESSONS = {
  'ns-handles': ['进程的视图，由哪些句柄决定？', 5],
  signals: ['程序、信号与退出状态', 5],
  'mount-propagation': ['挂载入口与传播方向', 5],
  'pids-limit': ['一个进程，可以占几个任务名额？', 5],
  'memory-oom': ['页从哪里来，记到哪个组？', 5],
  'page-cache': ['文件长度与驻留内存是两回事', 5],
  'root-switch': ['切换根目录，仍共用一个内核', 5],
  capabilities: ['分别核对五种权限边界', 5],
  'cni-ipam': ['一次网络附件的材料与归属', 5],
  'volume-mount': ['容器里这条路径，实际来自哪里？', 5],
  'api-admission': ['一次 API 请求要经过哪些门？', 6],
  'kubelet-sync': ['期望、运行对象与资源层级', 6],
  'pvc-csi': ['绑定、关联到节点、挂载到 Pod', 6],
  'ingress-tls': ['路由配置与 HTTPS 请求分开看', 6],
  'node-pressure': ['失联与资源压力，各走一条路径', 6],
  'hpa-pdb': ['扩缩副本与自愿驱逐，各自判断', 6],
  'management-plane': ['管理通道与下游业务分开检查', 6],
  'observe-slo': ['从每个请求，读到窗口与分布', 6],
  'cluster-ops': ['维护前，逐项确认操作条件', 6],
};

// Roles describe the object, independently of whether its related steps ran.
const ROLES = {
  'ns-handles': ['提供对照视图', '关联内核对象', '核对隔离视图', '映射内外身份', '定位资源控制'],
  signals: ['启动应用程序', '接收停止信号', '执行业务逻辑', '读取退出状态', '记录容器状态'],
  'mount-propagation': ['承载子挂载', '关联传播成员', '记录空间挂载', '映射同一来源', '限定挂载范围'],
  'pids-limit': ['占用任务名额', '申请任务名额', '约束后代总数', '核对拒绝来源', '读取成员计数'],
  'memory-oom': ['申请私有页', '按组统计用量', '释放可回收页', '选择受害任务', '核对终止原因'],
  'page-cache': ['生成文件数据', '暂存未写回页', '写入后备存储', '释放可回收页', '核对页类用量'],
  'root-switch': ['提供原有文件', '提供新用户态', '改变路径根', '保留打开对象', '实现系统调用'],
  capabilities: ['映射用户编号', '划分特权能力', '限制执行增权', '过滤系统调用', '核对可写范围'],
  'cni-ipam': ['发起附件调用', '配置网络链路', '分配回收地址', '容纳网络视图', '承载地址路由'],
  'volume-mount': ['提供初始文件', '接收根层写入', '连接容器路径', '承载挂载数据', '关联容器与卷'],
  'api-admission': [
    '发出对象请求',
    '处理资源请求',
    '识别请求身份',
    '核对动作权限',
    '检查对象约束',
    '持久保存对象',
  ],
  'kubelet-sync': [
    '提供期望对象',
    '协调节点状态',
    '感知容器变化',
    '管理运行对象',
    '维系容器进程',
    '限制资源用量',
  ],
  'pvc-csi': ['申请存储空间', '定义并供应卷', '提供存储卷', '关联卷与节点', '协调卷的挂载', '执行节点挂载'],
  'ingress-tls': [
    '发出域名请求',
    '处理入口请求',
    '声明路由规则',
    '提供证书材料',
    '选择后端端点',
    '响应业务请求',
  ],
  'node-pressure': [
    '报告节点状态',
    '保存节点心跳',
    '判断节点失联',
    '量化资源压力',
    '参与驱逐排序',
    '约束调度驻留',
  ],
  'hpa-pdb': ['计算副本推荐', '提供用量指标', '读写期望副本', '维持目标副本', '约束自愿中断', '受理自愿驱逐'],
  'management-plane': [
    '代理管理请求',
    '连接管理通道',
    '处理下游请求',
    '协调下游对象',
    '运行业务程序',
    '验证业务响应',
  ],
  'observe-slo': [
    '记录单次请求',
    '计算成功比例',
    '限定失败额度',
    '描述延迟分布',
    '对照服务资源',
    '查找影响证据',
  ],
  'cluster-ops': [
    '核对组件版本',
    '核对信任期限',
    '提供集群控制',
    '预演维护动作',
    '约束维护中断',
    '准备恢复依据',
  ],
};

// Each prompt points into the current raw output, without supplying its answer.
const READINGS = {
  'ns-handles': [
    '按类型读取 Namespace 链接。',
    '逐类对照 same 与 different。',
    '对照 Pid、PPid 与 NSpid。',
    '比较 inside 与 outside 的主机名。',
    '对照 UID 映射三列与 cgroup 路径。',
  ],
  signals: [
    '先看 PID、PPID 与 CMD。',
    '对照 my_pid 与进程列表中的 PPID。',
    '分别读 TERM 与 KILL 后的记录。',
    '先看 State，再找 PPid。',
    '对照共享进程空间与停止宽限时间。',
  ],
  'mount-propagation': [
    '在可选字段中找 shared 标记。',
    '比较 inherited 与 new 两行的父挂载。',
    '对照 source 写入与 view 读回。',
    '按两个事件方向读传播关系。',
    '核对挂载点与 hostOwnedMounts。',
  ],
  'pids-limit': [
    '分开读取各窗口的 pids.max。',
    '按创建顺序看返回码与重试。',
    '对照 pids.current 与两份成员列表。',
    '比较任务数、线程数与进程集合。',
    '对照 join 后的三项成员计数。',
    '对照退出码、成员数与事件增量。',
    '按用户、系统与组范围查限制。',
  ],
  'memory-oom': [
    '先按组和版本核对限制。',
    '对照 anon、file、shmem 的前后差。',
    '比较关闭映射后的页记账。',
    '按顺序读申请量与退出状态。',
    '把日志中的组路径与受害任务对上。',
    '分开读瞬时值与事件增量。',
    '对照返回 ENOMEM 与被杀退出的证据。',
  ],
  'page-cache': [
    '对照文件字节数与组上限。',
    '分别读 usage、cache 与 inactive_file。',
    '核对相减的两个输入及单位。',
    '把 memory 与 memsw 计数并排看。',
    '记录文件操作前的 file 与 anon。',
    '比较 fsync 后的 file 与基线。',
    '对照 unlink 后的 file 与用量。',
    '分别看成员、页记账与事件增量。',
    '先核对文件系统与回写条件。',
  ],
  'root-switch': [
    '分别读 os-release 与内核版本。',
    '核对 new_root 的挂载关系。',
    '对照 PID、procfs 与用户态记录。',
    '分别读程序身份与根挂载字段。',
    '把 root、cwd 与 FD 分开核对。',
  ],
  capabilities: [
    '分别读 Uid、CapEff、NoNewPrivs 与 Seccomp。',
    '按历史版本解码两份能力位图。',
    '把能力、增权标志与过滤状态分开读。',
    '对照 before 与 after 的各个字段。',
    '为每项配置寻找独立运行证据。',
  ],
  'cni-ipam': [
    '先核对附件身份、netns 与接口名。',
    '区分 bridge 与 host-local 的职责。',
    '把接口下标对到地址和路由。',
    '对照接口、地址、路由与 prevResult。',
    '分别核对接口与地址分配记录。',
  ],
  'volume-mount': [
    '将 /data 的路径对到实际挂载。',
    '分别找根层与卷内写入的归属。',
    '先对照 Pod UID，再对照容器 ID。',
    '对照新旧 UID、卷类型与 PVC 引用。',
    '分开读回收策略与卸载关系。',
  ],
  'api-admission': [
    '先看 USERNAME，再看 Resources 与 Verbs。',
    '对照 can-i 与 Forbidden 的身份和动作。',
    '逐项看拒绝字段与 server dry-run 标记。',
    '按用户、动作和资源核对审计记录。',
    '把授权答复与 dry-run 结果分开看。',
  ],
  'kubelet-sync': [
    '对照 Pod UID、容器标签与 sandbox 元数据。',
    '核对 task PID、shim 参数与容器 ID。',
    '按层级读 cpu.max、memory.max 与 pids。',
    '分开读 Conditions 与各个事件来源。',
    '分别核对 task、cgroup 与 CRI 残留。',
  ],
  'pvc-csi': [
    '先看绑定模式，再看 PVC 阶段与事件。',
    '把 PVC 的 VOLUME 对到 PV 的 CLAIM。',
    '分别读 ATTACHED 与 Pod 事件。',
    '对照文件读回与 finalizer。',
    '比较 Delete 与 Retain 的回收范围。',
  ],
  'ingress-tls': [
    '对照 IngressClass 与 CONTROLLER。',
    '分别读 host、path、Secret 与后端端口。',
    '核对 Secret 类型与公开证书键。',
    '分开读直连、握手与 HTTP 响应。',
    '先确认资源类型是否存在，再找监听与路由。',
  ],
  'node-pressure': [
    '分开读 Conditions 与 Allocatable。',
    '按时间对照 Lease 与 lastHeartbeatTime。',
    '从事件与消息中辨认资源信号。',
    '把 QoS、优先级与完整 requests 对上。',
    '对照 effect、容忍时间与计时起点。',
  ],
  'hpa-pdb': [
    '先区分指标可用与缺失分支。',
    '对照 ratio、desiredReplicas 与容差判断。',
    '把 CPU requests 对到 HPA 条件和事件。',
    '分别读 behavior、窗口与 conditions。',
    '对照健康数、目标健康数与可驱逐量。',
  ],
  'management-plane': [
    '先区分管理代理与下游直连上下文。',
    '分别读 readyz、Node 与 Pod 状态。',
    '核对响应正文是否来自目标后端。',
    '区分 release 状态与 dry-run 渲染。',
    '对照 agent 状态与隧道连接日志。',
  ],
  'observe-slo': [
    '核对成功数与同窗口总请求数。',
    '并排看允许失败、实际失败与剩余预算。',
    '根据代码与十个样本，逐行复算原报告。',
    '把累计桶边界与估计值对照。',
    '把燃烧率、预算窗口与持续时间对上。',
  ],
  'cluster-ops': [
    '把客户端、服务端与节点版本并排看。',
    '核对证书签发关系与剩余时间。',
    '分别看 readyz 与组件 Pod 状态。',
    '区分预算判断与 drain 预演。',
    '从 plan 中记录版本路径与组件建议。',
  ],
};

export const lessonSceneIds = Object.freeze(Object.keys(LESSONS));

// No DOM access at module load, including the optional device library. Sparse or
// malformed host observations never create an implicit observation of another step.
export function lessonSceneState(item, ctx = {}, pick = -1) {
  const spec = LESSONS[item?.id];
  if (!spec || !Array.isArray(item.steps) || item.nodes?.length !== spec[1]) return null;
  const steps = item.steps;
  const executed = new Set(
    (Array.isArray(ctx.executed) ? ctx.executed : []).filter(
      (i) => Number.isInteger(i) && i >= 0 && i < steps.length
    )
  );
  const step = Number.isInteger(ctx.lessonStep) && executed.has(ctx.lessonStep) ? ctx.lessonStep : -1;
  const active =
    Number.isInteger(ctx.activeIndex) && ctx.activeIndex >= 0 && ctx.activeIndex < steps.length
      ? ctx.activeIndex
      : -1;
  const selected = Number.isInteger(pick) && pick >= 0 && pick < item.nodes.length ? pick : -1;
  return {
    title: spec[0],
    step,
    active,
    selected,
    output: step < 0 ? '' : String(steps[step].output ?? ''),
    reading: step < 0 ? '' : READINGS[item.id][step] || '对照当前命令，逐项核对输出。',
    evidence:
      step < 0
        ? ''
        : String(
            steps[step].evidence ||
              (item.id === 'observe-slo' && step === 2
                ? '纠错练习：保留原报告，请根据代码与样本复算四行结果。'
                : '课堂教学推演；不是本次现场采样。')
          ),
    nodes: item.nodes.map((name, i) => {
      const related = steps.flatMap((row, j) => (row.focus === i ? [j] : []));
      const done = related.filter((j) => executed.has(j)).length;
      return {
        name,
        role: ROLES[item.id][i],
        related,
        done,
        progress: related.length
          ? done === 0
            ? 'unrun'
            : done === related.length
              ? 'complete'
              : 'partial'
          : null,
        progressLabel: related.length ? `已运行 ${done} / ${related.length} 个关联步骤` : '',
        current: steps[active]?.focus === i,
        selected: selected === i,
      };
    }),
    // A previous result is available only when actually executed and not beyond
    // the currently viewed observation. Rewinding never reveals a future frame.
    has: (i) => step >= i && executed.has(i),
  };
}

function wrap(text, width, size = 14.5) {
  const blocks = String(text).split('\n');
  if (blocks.length > 1) return blocks.flatMap((block) => wrap(block, width, size));
  const lines = [];
  let line = '';
  for (const char of String(text)) {
    if (line && measure(line + char, size) > width) {
      lines.push(line);
      line = '';
    }
    line += char;
  }
  if (line) lines.push(line);
  return lines;
}

// Every selectable region has an equivalent named radio in the host. SVG groups
// route clicks to those controls; keyboard focus stays in the native selector.
function canvas(R, variant, state, height) {
  const narrow = variant === 'n';
  const W = narrow ? 310 : 860;
  const g = R.kit(variant);
  const kids = [];
  const text = (x, y, value, cls = '', anchor = 'start') => {
    const el = g.text(x, y, value, { cls: `ka-ls-text ${cls}`, anchor });
    kids.push(el);
    return el;
  };
  const rect = (x, y, w, ht, cls = '', rx = 12) => {
    const el = s('rect', { x, y, width: w, height: ht, rx, class: `ka-ls-surface ${cls}` });
    kids.push(el);
    return el;
  };
  const path = (d, cls = '') => {
    const el = s('path', { d, class: `ka-ls-wire ${cls}` });
    kids.push(el);
    return el;
  };
  const line = (x1, y1, x2, y2, cls = '') => path(`M${x1} ${y1}L${x2} ${y2}`, cls);
  const link = (x1, y1, x2, y2, label = '', control = false) => {
    kids.push(g.arrow(`M${x1} ${y1}L${x2} ${y2}`, control ? 'control' : 'view'));
    if (label) text((x1 + x2) / 2, (y1 + y2) / 2 - 8, label, 'ka-ls-note', 'middle');
  };
  const zone = (x, y, w, ht, label) => {
    rect(x, y, w, ht, 'ka-ls-zone');
    text(x + 12, y + 23, label, 'ka-ls-caption');
  };
  const progress = (node, x, y) => {
    if (!node.done) return null;
    return s(
      'g',
      { class: `ka-ls-progress ${node.progress}`, 'aria-hidden': 'true' },
      node.related.map((_, j) =>
        s('circle', { cx: x + j * 9, cy: y, r: 2.2, class: j < node.done ? 'is-run' : null })
      )
    );
  };
  const object = (i, x, y, w, ht, label = state.nodes[i]?.name) => {
    const node = state.nodes[i];
    const description = [node.name, node.role, node.progressLabel].filter(Boolean).join('。');
    const gr = s('g', {
      class: `ka-ls-object ka-model-pickable${node.selected ? ' is-selected' : ''}${node.current ? ' is-current' : ''}`,
      'data-ka-pick': `pick=${i}`,
      'aria-label': description,
      'data-scene-node': i,
      'data-step-progress': node.progress,
    });
    gr.append(s('title', {}, description));
    gr.append(s('rect', { x, y, width: w, height: ht, rx: 10, class: 'ka-ls-object-bg' }));
    const lines = wrap(label, w - 24, narrow ? 15.1 : 14.5);
    const roleY = y + ht - 15;
    const y0 = roleY - 22 - (lines.length - 1) * 19;
    lines.forEach((l, k) =>
      gr.append(g.text(x + 12, y0 + k * 19, l, { cls: 'ka-ls-text ka-ls-object-label' }))
    );
    gr.append(g.text(x + 12, roleY, node.role, { cls: 'ka-ls-text ka-ls-role' }));
    const dots = progress(node, x + 14, y + ht - 5);
    if (dots) gr.append(dots);
    kids.push(gr);
    return gr;
  };
  const art = (kind, i, x, y, size = 140) => {
    const gr = s('g', {
      'data-ka-pick': `pick=${i}`,
      class: 'ka-model-pickable ka-ls-device',
      'aria-label': state.nodes[i].name,
    });
    const svg = device(kind, `${R.pfx}-${variant}-${i}`);
    svg.setAttribute('x', x);
    svg.setAttribute('y', y);
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    gr.append(svg);
    kids.push(gr);
  };
  const tiles = (x, y, count, cols, cell = 15, cls = '') => {
    for (let i = 0; i < count; i++)
      rect(
        x + (i % cols) * (cell + 5),
        y + Math.floor(i / cols) * (cell + 5),
        cell,
        cell,
        `ka-ls-cell ${cls}`,
        3
      );
  };
  return {
    W,
    n: narrow,
    g,
    kids,
    text,
    rect,
    path,
    line,
    link,
    zone,
    object,
    art,
    tiles,
    progress,
    finish: () => {
      const svg = g.root(
        W,
        height,
        `${state.title}。简化机制示意。${state.step < 0 ? '尚未执行课堂步骤，读数待观察。' : `当前显示第 ${state.step + 1} 步的原始输出。`}点选对象后可定位关联步骤。`,
        kids
      );
      svg.classList.add('ka-lesson-scene');
      svg.setAttribute('data-lesson-scene', R.item.id);
      return svg;
    },
  };
}

function namespaces(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 510 : 370);
  const { n, object, text, rect, path } = c;
  const left = n ? 8 : 35,
    right = n ? 164 : 625,
    pw = n ? 138 : 200;
  c.art('threads', 0, left + (n ? 20 : 40), 0, n ? 100 : 125);
  c.art('pod', 2, right + (n ? 20 : 40), 0, n ? 100 : 125);
  object(0, left, 90, pw, 64);
  object(2, right, 90, pw, 64);
  const types = ['ipc', 'mnt', 'net', 'pid', 'uts', 'user', 'cgroup'];
  const x0 = n ? 18 : 267,
    y0 = n ? 194 : 41,
    w = n ? 274 : 320;
  const handleStart = c.kids.length;
  rect(x0 - 8, y0 - 28, w + 16, 7 * 30 + 44, 'ka-ls-zone');
  text(x0 + 4, y0 - 8, st.has(0) ? 'Linux 4.9 · 7 类句柄' : '逐项枚举 Namespace 句柄', 'ka-ls-caption');
  if (st.has(0))
    types.forEach((type, j) => {
      const y = y0 + j * 30;
      const same = j >= 5;
      if (!n) {
        path(`M${left + pw} 124H${x0 - 15}V${y + 10}H${x0}`, 'ka-ls-dashed');
        path(`M${right} 124H${x0 + w + 15}V${y + 10}H${x0 + w}`, 'ka-ls-dashed');
      }
      const gr = s('g', { 'data-ka-pick': 'pick=1', class: 'ka-model-pickable ka-ls-handle' });
      gr.append(
        s('rect', {
          x: x0,
          y,
          width: w,
          height: 25,
          rx: 6,
          class: `ka-ls-handle-bg${st.has(1) ? (same ? ' shared' : ' separate') : ''}`,
        })
      );
      gr.append(c.g.text(x0 + 12, y + 18, st.has(0) ? type : '句柄待枚举', { cls: 'ka-ls-text ka-ls-mono' }));
      gr.append(
        c.g.text(x0 + w - 12, y + 18, st.has(1) ? (same ? '两进程相同' : '两进程不同') : '待比较', {
          cls: 'ka-ls-text ka-ls-note',
          anchor: 'end',
        })
      );
      c.kids.push(gr);
    });
  if (!st.has(0)) {
    c.art('layers', 1, x0 + w / 2 - 65, y0 + 22, 130);
    text(x0 + w / 2, y0 + 172, '运行第 1 步，枚举自身句柄', 'ka-ls-note', 'middle');
  }
  if (n) {
    text(x0 + 4, y0 + 7 * 30 + 10, st.nodes[1].role, 'ka-ls-role');
    const dots = c.progress(st.nodes[1], x0 + w - 28, y0 + 7 * 30 + 5);
    if (dots) c.kids.push(dots);
  }
  const handleGroup = s(
    'g',
    {
      'data-ka-pick': 'pick=1',
      'aria-label': [st.nodes[1].name, st.nodes[1].role, st.nodes[1].progressLabel].join('。'),
      'data-scene-node': n ? 1 : null,
      'data-step-progress': st.nodes[1].progress,
      class: `ka-model-pickable ka-ls-namespace${st.nodes[1].current ? ' is-current' : ''}${st.nodes[1].selected ? ' is-selected' : ''}`,
    },
    s('title', {}, [st.nodes[1].name, st.nodes[1].role, st.nodes[1].progressLabel].join('。')),
    c.kids.splice(handleStart)
  );
  c.kids.push(handleGroup);
  if (n) path('M77 154V160H233V154', 'ka-ls-dashed');
  if (n) {
    object(3, 8, 421, 138, 80);
    object(4, 164, 421, 138, 80);
  } else {
    object(1, 267, 293, 320, 64);
    object(3, left, 260, pw, 86);
    object(4, right, 260, pw, 86);
  }
  return c.finish();
}

function tasks(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 474 : 340);
  const { n, object, zone, text, tiles } = c;
  zone(
    8,
    8,
    n ? 294 : 550,
    n ? 296 : 270,
    st.has(3) ? 'pids 层级 · 线程也按任务计数' : 'pids 层级 · 对照任务与进程计数'
  );
  object(2, 24, 42, n ? 262 : 518, 64);
  zone(24, 118, n ? 262 : 518, n ? 170 : 144, '受测叶组 · 组外读取');
  const count = { 2: 1, 3: 4, 4: 1, 5: 0 }[st.step];
  const known = count !== undefined;
  if (known && count) tiles(n ? 42 : 50, 163, count, 4, n ? 38 : 48, 'ka-ls-filled');
  if (!known) {
    c.rect(n ? 42 : 50, 160, n ? 206 : 352, 46, 'ka-ls-empty');
    text(n ? 145 : 226, 189, '?', 'ka-ls-mono', 'middle');
  }
  text(
    n ? 42 : 50,
    n ? 231 : 237,
    known ? `任务 ${count} · 进程 ${count ? 1 : 0}` : '任务数与进程数待采样',
    'ka-ls-mono'
  );
  object(0, n ? 8 : 584, n ? 316 : 12, n ? 140 : 254, 68);
  object(1, n ? 162 : 584, n ? 316 : 94, n ? 140 : 254, 68);
  object(3, n ? 8 : 584, n ? 394 : 176, n ? 140 : 254, 68);
  object(4, n ? 162 : 584, n ? 394 : 258, n ? 140 : 254, 68);
  return c.finish();
}

function memory(R, v, st, file = false) {
  const c = canvas(R, v, st, v === 'n' ? 526 : 344);
  const { n, object, text, zone, rect, link } = c;
  const names = file ? ['file', 'anon', 'shmem'] : ['anon', 'file', 'shmem'];
  c.art(file ? 'folder' : 'memory', 0, n ? 8 : 10, 3, n ? 100 : 155);
  object(0, n ? 120 : 22, n ? 25 : 166, n ? 181 : 195, 76);
  const x = n ? 8 : 263,
    y = n ? 128 : 20,
    w = n ? 294 : 330;
  zone(x, y, w, 177, file ? '页缓存 · 可回写文件系统' : 'memcg · 页类型分别记账');
  names.forEach((name, i) => {
    const colw = (w - 36) / 3;
    rect(x + 12 + i * (colw + 6), y + 43, colw, 88, 'ka-ls-memory-bank');
    for (let k = 0; k < 6; k++)
      rect(x + 21 + i * (colw + 6) + (k % 2) * 20, y + 55 + Math.floor(k / 2) * 19, 13, 12, 'ka-ls-cell', 2);
    text(x + 12 + i * (colw + 6) + colw / 2, y + 156, name, 'ka-ls-mono', 'middle');
  });
  if (!n) link(218, 100, 260, 100);
  text(
    n ? 20 : 277,
    n ? 326 : 222,
    file && st.step === 5
      ? 'file = 8388608 B'
      : !file && st.step === 1
        ? 'Δanon = 9400320 B'
        : file && (st.step === 6 || st.step === 7)
          ? 'file = 0 B'
          : '方块表示页类型，不表示容量',
    'ka-ls-note'
  );
  const positions = n
    ? [
        [8, 352, 140],
        [162, 352, 140],
        [8, 438, 140],
        [162, 438, 140],
      ]
    : [
        [269, 250, 152],
        [435, 250, 152],
        [627, 20, 211],
        [627, 169, 211],
      ];
  [1, 4, file ? 2 : 3, file ? 3 : 2].forEach((i, j) => object(i, ...positions[j], 76));
  if (file && !n) {
    c.art('disk', 2, 682, 237, 100);
    link(591, 106, 625, 106);
  }
  return c.finish();
}

function mounts(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 472 : 350);
  const { n, object, zone, text, path } = c;
  const w = n ? 140 : 242,
    ax = n ? 8 : 32,
    bx = n ? 162 : 582;
  zone(ax, 8, w, 221, '源侧挂载视图');
  zone(bx, 8, w, 221, '目标侧挂载视图');
  object(0, ax + 8, 43, w - 16, 79);
  object(2, bx + 8, 43, w - 16, 79);
  c.art('folder', 0, ax + (n ? 15 : 62), 126, n ? 105 : 120);
  c.art('folder', 3, bx + (n ? 15 : 62), 126, n ? 105 : 120);
  if (!n) {
    path('M275 80H580', st.has(3) ? '' : 'ka-ls-dashed');
    text(430, 65, st.has(3) ? 'peer ↔ / master → slave' : '传播关系待核对', 'ka-ls-note', 'middle');
    object(1, 316, 111, 228, 76);
  } else object(1, 8, 244, 294, 65);
  const fy = n ? 330 : 258;
  path(`M${ax + w / 2} 225V${fy + 26}H${bx + w / 2}V225`, st.has(2) ? '' : 'ka-ls-dashed');
  text(
    n ? 155 : 430,
    fy + 20,
    st.has(2) ? 'source / view：同一文件' : 'bind 前后，读取同一位置',
    'ka-ls-note',
    'middle'
  );
  object(3, n ? 8 : 32, n ? 388 : 287, n ? 140 : 242, 70);
  object(4, n ? 162 : 582, n ? 388 : 287, n ? 140 : 242, 70);
  return c.finish();
}

function rootSwitch(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 465 : 386);
  const { n, object, zone, text, link } = c;
  zone(8, 8, n ? 294 : 844, n ? 330 : 246, 'Mount Namespace 中的根挂载');
  const xs = n ? [20, 165] : [30, 344];
  c.art('disk', 0, xs[0], 28, 125);
  c.art('folder', 1, xs[1], 28, 125);
  object(0, xs[0], 156, n ? 125 : 222, 80);
  object(1, xs[1], 156, n ? 125 : 222, 80);
  if (!n) {
    link(256, 104, 346, 104);
    text(301, 79, 'pivot_root', 'ka-ls-mono', 'middle');
    object(2, 599, 64, 225, 80);
  } else object(2, 20, 251, 270, 69);
  text(
    n ? 20 : 30,
    n ? 365 : 287,
    st.has(2) ? '根入口已切换；旧引用需另查' : '新用户态，内核身份仍需分别读取',
    'ka-ls-note'
  );
  object(3, n ? 8 : 344, n ? 389 : 306, n ? 140 : 222, 70);
  object(4, n ? 162 : 599, n ? 389 : 306, n ? 140 : 225, 70);
  return c.finish();
}

function signals(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 444 : 340);
  const { n, object, text, link, path } = c;
  const y = n ? [10, 116, 222] : [45, 45, 45];
  const x = n ? [60, 60, 60] : [24, 327, 630];
  [0, 1, 2].forEach((i) => object(i, x[i], y[i], n ? 190 : 207, 80));
  if (n) {
    link(155, 90, 155, 116);
    link(155, 196, 155, 222);
  } else {
    link(231, 85, 325, 85, 'exec');
    link(534, 85, 628, 85, '子进程');
  }
  if (!n) {
    path('M730 126V195H429V128', 'ka-ls-dashed');
    text(580, 185, '退出状态，由 wait 消费', 'ka-ls-note', 'middle');
  }
  text(
    n ? 10 : 26,
    n ? 332 : 237,
    st.step === 2
      ? '对照输出中的 TERM / KILL 记录'
      : st.step === 3
        ? 'Z：已退出，等待父进程回收状态'
        : '进程关系示意；存在不等于已转发或已回收',
    'ka-ls-note'
  );
  object(3, n ? 8 : 327, n ? 355 : 256, n ? 140 : 207, 80);
  object(4, n ? 162 : 630, n ? 355 : 256, n ? 140 : 207, 80);
  return c.finish();
}

function permissions(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 414 : 342);
  const { n, object, text, zone } = c;
  zone(8, 8, n ? 294 : 844, n ? 118 : 107, '一项操作，有多个独立约束');
  c.art('control', 1, n ? 11 : 20, 24, n ? 96 : 122);
  text(n ? 118 : 181, 67, '身份、能力、exec', 'ka-ls-caption');
  text(n ? 118 : 181, 92, '过滤、可写范围', 'ka-ls-note');
  const pos = n
    ? [
        [8, 143, 140],
        [162, 143, 140],
        [8, 233, 140],
        [162, 233, 140],
        [8, 323, 294],
      ]
    : [
        [18, 136, 250],
        [304, 136, 250],
        [590, 136, 250],
        [158, 246, 250],
        [451, 246, 250],
      ];
  pos.forEach((p, i) => object(i, ...p, 78));
  return c.finish();
}

function cni(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 469 : 348);
  const { n, object, text, link, zone } = c;
  object(0, n ? 8 : 18, 12, n ? 294 : 211, 77);
  const y = n ? 112 : 12;
  zone(n ? 8 : 272, y, n ? 294 : 290, 200, '网络附件 · 身份由调用材料给定');
  object(1, n ? 20 : 285, y + 38, n ? 268 : 264, 66);
  object(2, n ? 20 : 285, y + 121, n ? 268 : 264, 66);
  if (!n) {
    link(231, 54, 270, 54, '', true);
    link(564, 118, 611, 118);
  }
  const by = n ? 334 : 232;
  zone(n ? 8 : 611, n ? 334 : 12, n ? 294 : 232, n ? 127 : 200, '已准备的 netns');
  object(3, n ? 20 : 624, n ? 369 : 46, n ? 125 : 206, n ? 80 : 66);
  object(4, n ? 161 : 624, n ? 369 : 128, n ? 127 : 206, n ? 80 : 66);
  if (!n) {
    text(
      23,
      by + 31,
      st.step === 4
        ? 'DEL · 同一附件，可重复清理'
        : st.step === 3
          ? 'CHECK · 检查已有附件'
          : 'ADD / CHECK / DEL · 各有前置条件',
      'ka-ls-caption'
    );
    text(
      23,
      by + 61,
      st.has(2) ? '结果的 interface 是数组下标，端到端还需另验' : '地址、接口下标与路由，执行后再看结果',
      'ka-ls-note'
    );
  }
  return c.finish();
}

function volumes(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 537 : 360);
  const { n, object, text, zone, rect, path } = c;
  zone(8, 8, n ? 294 : 844, n ? 332 : 238, '容器路径剖面 · /data');
  const x = n ? 22 : 35,
    w = n ? 266 : 442;
  rect(x + 14, st.has(0) ? 74 : 132, w - 14, st.has(0) ? 126 : 68, 'ka-ls-layer-back');
  text(x + 28, 185, st.has(0) ? '镜像：/data/default.txt 仍在下层' : '镜像路径 · 可见内容待检查', 'ka-ls-note');
  rect(x, 53, w - 14, st.has(0) ? 111 : 69, 'ka-ls-layer-front');
  text(x + 15, 82, st.has(0) ? '挂载后的 /data 视图' : '卷目录 · 待观察挂载', 'ka-ls-caption');
  text(
    x + 15,
    111,
    st.step === 0 || st.step === 3
      ? 'emptyDir：当前输出为空目录'
      : st.step === 2
        ? '同一 Pod 卷的 marker 仍在'
        : '运行后核对当前目录内容',
    'ka-ls-note'
  );
  if (n) {
    object(2, 22, 223, 124, 96);
    object(3, 160, 223, 128, 96);
    c.link(148, 271, 158, 271);
    object(0, 8, 359, 140, 88);
    object(1, 162, 359, 140, 88);
    object(4, 8, 460, 294, 68);
    return c.finish();
  }
  object(0, 515, 40, 310, 75);
  object(1, 515, 136, 310, 75);
  c.link(272, 306, 307, 306);
  object(2, 30, 267, 240, 78);
  object(3, 309, 267, 240, 78);
  object(4, 588, 267, 240, 78);
  return c.finish();
}

function api(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 492 : 329);
  const { n, object, link, text, rect } = c;
  object(0, n ? 8 : 12, 12, n ? 140 : 170, 75);
  object(1, n ? 162 : 12, n ? 12 : 197, n ? 140 : 170, 75);
  const gates = n
    ? [
        [24, 123, 262],
        [24, 220, 262],
        [24, 317, 262],
      ]
    : [
        [237, 70, 163],
        [435, 70, 163],
        [633, 70, 208],
      ];
  gates.forEach(([x, y, w], j) => {
    rect(x - 5, y - 16, w + 10, 113, 'ka-ls-gate');
    object(j + 2, x, y, w, 79);
    if (j < 2) {
      if (n) link(x + w / 2, y + 96, x + w / 2, y + 113);
      else link(x + w + 5, y + 40, gates[j + 1][0] - 7, y + 40);
    }
  });
  if (!n) {
    link(182, 51, 232, 107);
    text(
      435,
      229,
      st.step === 1
        ? '403：当前请求被授权检查拒绝'
        : st.step === 2
          ? 'server dry-run：经过准入，不持久化'
          : '认证身份、动作权限与对象准入分别判断',
      'ka-ls-caption',
      'middle'
    );
  }
  object(5, n ? 24 : 633, n ? 418 : 244, n ? 262 : 208, 64);
  return c.finish();
}

// Two physically separate lanes keep resource scaling independent of voluntary
// eviction. Lines describe only relationships stated in the lesson's explanation.
function autoscale(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 619 : 426);
  const { n, object, zone, link, text } = c;
  zone(8, 8, n ? 294 : 844, n ? 384 : 230, '副本调节 · HPA');
  const p = n
    ? [
        [20, 45],
        [164, 45],
        [20, 176],
        [164, 176],
      ]
    : [
        [24, 53],
        [238, 53],
        [452, 53],
        [666, 53],
      ];
  [1, 0, 2, 3].forEach((i, j) => object(i, ...p[j], n ? 126 : 168, 88));
  if (n) {
    link(146, 88, 162, 88);
    link(227, 135, 83, 171);
    link(146, 219, 162, 219);
  } else [0, 1, 2].forEach((j) => link(p[j][0] + 170, 97, p[j + 1][0] - 3, 97));
  const rowY = n ? 310 : 176;
  text(24, rowY, st.has(1) ? '第 2 步的原始推荐 · 教学样例' : '执行公式这一步，再看副本推荐', 'ka-ls-note');
  if (st.has(1)) {
    for (let i = 0; i < 8; i++) {
      const x = (n ? 25 : 393) + i * (n ? 31 : 42);
      c.rect(x, rowY + 13, 22, 22, 'ka-ls-filled', 4);
      c.path(`M${x + 5} ${rowY + 24}h12m-6 -6v12`, 'ka-ls-replica-mark');
    }
  }
  zone(8, n ? 416 : 263, n ? 294 : 844, n ? 191 : 151, '自愿驱逐 · Eviction API 核对 PDB');
  object(5, n ? 20 : 238, n ? 458 : 307, n ? 126 : 235, 88);
  object(4, n ? 164 : 599, n ? 458 : 307, n ? 126 : 235, 88);
  link(n ? 146 : 475, n ? 502 : 350, n ? 162 : 597, n ? 502 : 350, n ? '' : '检查可驱逐量', true);
  if (n)
    text(20, 580, st.step === 4 ? 'PDB 样例：disruptionsAllowed=1' : '本路径的许可需单独读取', 'ka-ls-note');
  return c.finish();
}

function ingress(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 498 : 364);
  const { n, object, link, zone, text } = c;
  zone(8, 8, n ? 294 : 844, 117, '配置关系 · 供控制器读取');
  object(2, n ? 20 : 245, 44, n ? 127 : 252, 69);
  object(3, n ? 164 : 583, 44, n ? 126 : 252, 69);
  zone(8, 150, n ? 294 : 844, n ? 337 : 199, '请求路径 · TLS 在控制器处终止');
  const p = n
    ? [
        [20, 188],
        [164, 188],
        [20, 357],
        [164, 357],
      ]
    : [
        [22, 226],
        [237, 226],
        [452, 226],
        [667, 226],
      ];
  [0, 1, 4, 5].forEach((i, j) => object(i, ...p[j], n ? 126 : 168, 90));
  if (n) {
    link(146, 232, 162, 232);
    link(227, 280, 83, 352);
    link(146, 401, 162, 401);
    link(82, 125, 198, 184, '', true);
  } else {
    [0, 1, 2].forEach((j) => link(p[j][0] + 170, 270, p[j + 1][0] - 3, 270));
    link(370, 114, 320, 224, '', true);
    link(708, 114, 320, 224, '', true);
  }
  if (n) text(20, 321, st.step === 3 ? '已比较直连与 HTTPS 请求' : '握手与后端响应需分别检查', 'ka-ls-note');
  return c.finish();
}

function kubelet(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 565 : 372);
  const { n, object, link, zone, text } = c;
  object(0, n ? 8 : 18, 12, n ? 294 : 194, 78);
  zone(n ? 8 : 250, n ? 120 : 8, n ? 294 : 594, n ? 430 : 353, n ? '节点' : '节点 · 运行对象与资源');
  object(1, n ? 20 : 270, n ? 158 : 48, n ? 126 : 244, 88);
  object(2, n ? 164 : 560, n ? 158 : 48, n ? 126 : 264, 88);
  object(3, n ? 14 : 270, n ? 280 : 168, n ? 140 : 244, 92, n ? 'CRI\n（containerd）' : st.nodes[3].name);
  object(4, n ? 164 : 560, n ? 280 : 168, n ? 126 : 264, 92);
  object(5, n ? 20 : 270, n ? 416 : 279, n ? 270 : 554, n ? 110 : 78);
  if (n) {
    link(83, 91, 83, 155, '', true);
    link(105, 155, 105, 93, '', true);
    text(165, 111, '期望 / 回报', 'ka-ls-note');
    link(162, 201, 148, 201, '', true);
    link(83, 248, 83, 278, '', true);
    link(154, 326, 162, 326);
    link(227, 374, 227, 414);
  } else {
    link(214, 65, 267, 65, '期望', true);
    c.kids.push(c.g.arrow('M267 111H240V103L214 85', 'control'));
    text(237, 133, '回报', 'ka-ls-note', 'middle');
    link(558, 92, 517, 92, '', true);
    link(392, 138, 392, 166, '', true);
    link(516, 212, 558, 212);
    link(690, 262, 690, 277);
    text(33, 165, st.has(0) ? 'UID / ID 对应关系' : '对象身份待核对', 'ka-ls-note');
    text(33, 189, '对照下方原始输出', 'ka-ls-note');
  }
  return c.finish();
}

function storage(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 527 : 372);
  const { n, object, zone, link, text } = c;
  zone(8, 8, n ? 294 : 844, n ? 210 : 135, '控制面 · 供应与绑定');
  object(1, n ? 20 : 297, 42, n ? 270 : 260, 73);
  object(0, n ? 20 : 24, n ? 132 : 42, n ? 126 : 220, 73);
  object(2, n ? 164 : 610, n ? 132 : 42, n ? 126 : 220, 73);
  if (n) link(148, 169, 161, 169, '', true);
  else {
    link(247, 79, 294, 79, '', true);
    link(559, 79, 607, 79, '', true);
  }
  zone(8, n ? 240 : 164, n ? 294 : 844, n ? 275 : 195, '节点侧 · Attach 与 Mount 分开');
  object(3, n ? 20 : 24, n ? 280 : 211, n ? 270 : 220, 77);
  object(4, n ? 20 : 297, n ? 386 : 211, n ? 126 : 260, n ? 110 : 77);
  object(5, n ? 164 : 610, n ? 386 : 211, n ? 126 : 220, n ? 110 : 77);
  if (!n) {
    link(558, 248, 607, 248, '', true);
    text(
      24,
      328,
      st.step === 1 ? 'Bound 只到绑定层，挂载与读写另验' : '卷与节点的关联，不等于容器内已经可读写',
      'ka-ls-note'
    );
  } else link(148, 441, 161, 441, '', true);
  return c.finish();
}

function pressure(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 509 : 369);
  const { n, object, zone, link, text } = c;
  zone(8, 8, n ? 294 : 844, n ? 248 : 160, '失联路径 · 心跳与控制器');
  const p = n
    ? [
        [20, 45],
        [164, 45],
        [20, 150],
        [164, 150],
      ]
    : [
        [24, 55],
        [237, 55],
        [450, 55],
        [663, 55],
      ];
  [0, 1, 2, 5].forEach((i, j) => object(i, ...p[j], n ? 126 : 170, n ? 87 : 93));
  if (n) {
    link(148, 88, 162, 88, '', true);
    link(226, 134, 83, 146, '', true);
    link(148, 194, 162, 194, '', true);
  } else [0, 1, 2].forEach((j) => link(p[j][0] + 173, 101, p[j + 1][0] - 2, 101, '', true));
  zone(8, n ? 280 : 194, n ? 294 : 844, n ? 217 : 161, '本地压力路径 · kubelet 依据资源信号');
  object(3, n ? 20 : 24, n ? 320 : 236, n ? 126 : 234, 102);
  object(4, n ? 164 : 598, n ? 320 : 236, n ? 126 : 234, 102);
  link(
    n ? 148 : 261,
    n ? 370 : 285,
    n ? 162 : 594,
    n ? 370 : 285,
    n ? '' : '按用量、requests 与优先级排序',
    true
  );
  if (n)
    text(
      20,
      463,
      st.step === 4 ? '失联容忍窗口不替代本地驱逐判断' : '字节与 inode 是不同的压力信号',
      'ka-ls-note'
    );
  return c.finish();
}

function management(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 597 : 368);
  const { n, object, zone, link, text } = c;
  zone(8, 8, n ? 294 : 272, n ? 114 : 344, '管理层');
  object(0, n ? 20 : 25, 45, n ? 270 : 236, 67);
  zone(n ? 8 : 322, n ? 169 : 8, n ? 294 : 530, n ? 416 : 344, '下游集群 · 独立 API 与运行层');
  const p = n
    ? [
        [20, 211],
        [164, 211],
        [20, 450],
        [164, 450],
      ]
    : [
        [339, 49],
        [619, 49],
        [339, 237],
        [619, 237],
      ];
  [2, 3, 5, 4].forEach((i, j) => object(i, ...p[j], n ? 126 : 216, n ? 89 : 80));
  object(1, n ? 20 : 619, n ? 322 : 145, n ? 270 : 216, n ? 86 : 76);
  // The cluster agent runs downstream and opens a tunnel toward management.
  c.kids.push(c.g.arrow(n ? 'M20 366H2V78H18' : 'M617 182H300V83H264', 'control'));
  if (n) {
    text(12, 151, '隧道连向管理层', 'ka-ls-note');
    link(148, 494, 162, 494);
    text(20, 568, '管理通道与业务请求分别验证', 'ka-ls-note');
  } else {
    link(557, 276, 615, 276);
    text(354, 210, '直连 API 与业务请求分别取证', 'ka-ls-caption');
  }
  return c.finish();
}

function slo(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 566 : 398);
  const { n, object, zone, text, rect } = c;
  const known = st.has(2);
  zone(8, 8, n ? 294 : 844, n ? 259 : 212, '延迟样本 · 排序后逐个辨认 · ms');
  const values = [40, 55, 60, 80, 90, 120, 150, 200, 350, 900];
  if (known)
    values.forEach((value, i) => {
      const x = n ? 20 + (i % 5) * 55 : 34 + i * 80;
      const y = n ? 50 + Math.floor(i / 5) * 103 : 51;
      const height = known ? Math.max(4, (value / 900) * (n ? 43 : 94)) : 7;
      const gr = s('g', {
        'data-ka-pick': 'pick=0',
        'data-sample': i,
        class: 'ka-model-pickable ka-ls-sample',
      });
      gr.append(
        s('rect', {
          x: x - 6,
          y: y - 4,
          width: n ? 51 : 69,
          height: n ? 96 : 155,
          rx: 6,
          class: 'ka-ls-sample-bg',
        })
      );
      gr.append(
        s('rect', {
          x: x + 9,
          y: y + (n ? 48 : 102) - height,
          width: n ? 22 : 32,
          height,
          rx: 3,
          class: 'ka-ls-bar',
        })
      );
      gr.append(
        c.g.text(x + (n ? 19 : 25), y + (n ? 70 : 126), known ? String(value) : '?', {
          cls: 'ka-ls-text ka-ls-mono',
          anchor: 'middle',
        })
      );
      gr.append(
        c.g.text(x + (n ? 19 : 25), y + (n ? 89 : 148), `#${i + 1}`, {
          cls: 'ka-ls-text ka-ls-note',
          anchor: 'middle',
        })
      );
      c.kids.push(gr);
    });
  if (!known) {
    c.art('clock', 0, n ? 94 : 365, 35, 120);
    text(n ? 155 : 430, n ? 207 : 181, '执行分位数步骤后，逐个展开样本', 'ka-ls-note', 'middle');
  }
  const by = n ? 285 : 239;
  const pos = n
    ? [
        [8, by, 140],
        [162, by, 140],
        [8, by + 92, 140],
        [162, by + 92, 140],
        [8, by + 184, 140],
        [162, by + 184, 140],
      ]
    : [
        [12, by, 262],
        [299, by, 262],
        [586, by, 262],
        [12, by + 84, 262],
        [299, by + 84, 262],
        [586, by + 84, 262],
      ];
  pos.forEach((p, i) => object(i, ...p, 78));
  return c.finish();
}

function operations(R, v, st) {
  const c = canvas(R, v, st, v === 'n' ? 457 : 359);
  const { n, object, zone, text } = c;
  zone(8, 8, n ? 294 : 844, 107, '版本、信任、健康与恢复，各自留证');
  c.art('control', 2, n ? 12 : 31, 24, n ? 95 : 118);
  text(n ? 124 : 205, 65, '维护前的检查清单', 'ka-ls-caption');
  text(n ? 124 : 205, 91, 'dry-run 不执行升级', 'ka-ls-note');
  const pos = n
    ? [
        [8, 137, 140],
        [162, 137, 140],
        [8, 241, 140],
        [162, 241, 140],
        [8, 345, 140],
        [162, 345, 140],
      ]
    : [
        [18, 137, 252],
        [304, 137, 252],
        [590, 137, 252],
        [18, 252, 252],
        [304, 252, 252],
        [590, 252, 252],
      ];
  pos.forEach((p, i) => object(i, ...p, 99));
  return c.finish();
}

const DRAW = {
  'ns-handles': namespaces,
  'pids-limit': tasks,
  'memory-oom': memory,
  'page-cache': (r, v, st) => memory(r, v, st, true),
  'mount-propagation': mounts,
  'root-switch': rootSwitch,
  signals,
  capabilities: permissions,
  'cni-ipam': cni,
  'volume-mount': volumes,
  'api-admission': api,
  'hpa-pdb': autoscale,
  'ingress-tls': ingress,
  'kubelet-sync': kubelet,
  'pvc-csi': storage,
  'node-pressure': pressure,
  'management-plane': management,
  'observe-slo': slo,
  'cluster-ops': operations,
};

export function lessonScene(R, variant) {
  const state = lessonSceneState(R.item, R.ctx, R.state.pick);
  return state ? DRAW[R.item.id](R, variant, state) : null;
}

export function lessonObservation(R) {
  const st = lessonSceneState(R.item, R.ctx, R.state.pick);
  if (!st) return null;
  const step = st.step >= 0 ? R.item.steps[st.step] : null;
  const attrs = {
    class: `ka-lesson-observation${step ? '' : ' is-waiting'}`,
    'aria-label': '图中观察依据',
    'data-observed-step': st.step,
  };
  if (!step)
    return h('section', attrs, h('p', { class: 'ka-lesson-waiting', text: '运行这一步，再来核对输出。' }));
  return h(
    'section',
    attrs,
    h(
      'div',
      { class: 'ka-lesson-observation-head' },
      h('b', { text: `第 ${st.step + 1} 步 · ${step.title}` }),
      h('span', { text: st.reading }),
      st.active >= 0 && st.active !== st.step
        ? h('span', { text: `当前定位第 ${st.active + 1} 步，图中保留已运行的第 ${st.step + 1} 步输出` })
        : null
    ),
    h('pre', { text: st.output, 'aria-label': `第 ${st.step + 1} 步原始输出` }),
    h('p', { class: 'ka-lesson-source', text: st.evidence })
  );
}
