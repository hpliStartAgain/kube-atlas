// SPDX-License-Identifier: MIT
import { device } from './devices.js';
import { sceneReading } from './scene-readings.js';
import { probeCommand } from '../state.js';
import { probeObservation } from './workspace.js';

const NS = 'http://www.w3.org/2000/svg';
let instances = 0;
const crops = {
  terminal: [-100, -140, 200, 202],
  service: [-127, -161, 254, 243],
  layers: [-78, -76, 156, 128],
  chip: [-125, -106, 250, 182],
  pod: [-95, -106, 190, 168],
  threads: [-100, -118, 200, 184],
  disk: [-96, -91, 192, 154],
  network: [-97, -80, 194, 144],
  clock: [-94, -83, 188, 146],
  folder: [-78, -75, 156, 127],
  bundle: [-77, -77, 154, 130],
  engine: [-105, -115, 210, 184],
  registry: [-102, -102, 204, 168],
  control: [-100, -85, 200, 150],
  memory: [-100, -123, 200, 190],
};
// Positions are bases in the same isometric world. Mobile positions are composed
// independently; HTML labels keep their actual CSS font size at every width.
const layouts = {
  service: [
    [138, 269],
    [428, 265],
    [208, 91],
    [797, 132],
    [797, 323],
  ],
  resources: [
    [123, 219],
    [331, 100],
    [479, 310],
    [665, 117],
    [824, 278],
  ],
  control: [
    [148, 115],
    [445, 223],
    [745, 111],
    [778, 304],
    [169, 330],
  ],
  storage: [
    [133, 173],
    [344, 288],
    [557, 119],
    [779, 215],
    [574, 325],
  ],
  placement: [
    [132, 244],
    [331, 116],
    [472, 288],
    [697, 95],
    [808, 302],
  ],
  runtime: [
    [124, 153],
    [336, 293],
    [477, 126],
    [698, 292],
    [818, 105],
  ],
  network: [
    [120, 248],
    [340, 285],
    [462, 85],
    [793, 127],
    [793, 315],
  ],
  rollout: [
    [128, 147],
    [352, 275],
    [495, 119],
    [724, 282],
    [819, 85],
  ],
};
const mobile = {
  service: [
    [145, 309],
    [465, 242],
    [172, 90],
    [814, 92],
    [814, 315],
  ],
  resources: [
    [145, 276],
    [199, 83],
    [480, 230],
    [801, 83],
    [805, 309],
  ],
  control: [
    [169, 89],
    [476, 226],
    [795, 88],
    [800, 307],
    [160, 309],
  ],
  storage: [
    [154, 102],
    [160, 303],
    [482, 221],
    [804, 88],
    [805, 311],
  ],
  placement: [
    [157, 295],
    [176, 86],
    [483, 219],
    [802, 86],
    [802, 306],
  ],
  runtime: [
    [162, 85],
    [158, 306],
    [480, 218],
    [803, 306],
    [804, 83],
  ],
  network: [
    [149, 308],
    [479, 230],
    [161, 84],
    [811, 84],
    [810, 308],
  ],
  rollout: [
    [161, 86],
    [160, 309],
    [480, 219],
    [802, 307],
    [803, 85],
  ],
};
// These are presentation choices for the original nodes, never evidence values.
const scenes = {
  'service-selector': {
    layout: 'service',
    positions: [
      [138, 325],
      [428, 265],
      [208, 91],
      [797, 122],
      [797, 332],
    ],
    kinds: ['terminal', 'service', 'layers', 'pod', 'pod'],
    title: '服务与后端',
    short: ['客户端', 'Service', 'EndpointSlice', 'Pod · web-a', 'Pod · web-b'],
    explain: [
      '分别访问服务名和 Pod IP，比较返回。',
      '读 selector 和端口映射。',
      '这里记录后端地址，数据包不会经过这份清单。',
      '看标签和 Ready，再单独试一次直连。',
      '看标签和 Ready，再单独试一次直连。',
    ],
  },
  'cpu-latency': {
    layout: 'resources',
    kinds: ['terminal', 'threads', 'chip', 'clock', 'layers'],
    title: '线程与调度预算',
    short: ['请求', '应用线程', 'CPU 配额', 'CFS 调度器', '节点内核'],
    explain: [
      '把 p99 和 p50 放在一起看。',
      '分别看 CPU 用量、线程数和 GC。',
      '比较两次限流计数，算出期间的增量。',
      '多条线程会共同消耗一个周期内的 CPU 配额。',
      '记下内核版本和 CPU 数。',
    ],
  },
  'api-storm': {
    layout: 'control',
    kinds: ['control', 'service', 'disk', 'network', 'pod'],
    title: '控制面与业务',
    short: ['遥测代理', 'kube-apiserver', 'etcd', 'CoreDNS', '业务服务'],
    explain: [
      '在审计里找客户端，再对上变更时间。',
      '请求量与被拒次数要一起看。',
      '存储耗时在 API 指标检查里，能与请求量作对照。',
      '先查解析应答，再看这个副本的同步日志。',
      '从客户端连续请求，数一数拿到了几次响应。',
    ],
  },
  'cni-fail': {
    layout: 'runtime',
    kinds: ['control', 'engine', 'network', 'chip', 'folder'],
    title: 'Pod 网络的装配',
    short: ['kubelet', 'containerd CRI', 'bridge 插件', 'host-local IPAM', '地址记录目录'],
    explain: [
      '先看哪些 Pod 没能启动。',
      '列出运行时真正持有的 Sandbox。',
      '从事件里读出网络插件的报错。',
      '逐条对照地址记录、Sandbox 和 API 中的 IP。',
      '数地址文件，再查它们分别属于谁。',
    ],
  },
  'cri-timeout': {
    layout: 'runtime',
    kinds: ['control', 'clock', 'engine', 'registry', 'bundle'],
    title: '创建请求与生命周期',
    short: ['kubelet SyncPod', 'CRI 客户端', 'containerd CRI', '容器名保留表', '容器与 Task'],
    explain: [
      '看 Pod 状态，再查导出请求的耗时。',
      '客户端等待有时限，超时与服务端结束是两个时刻。',
      '把同一次创建请求的开始和返回连起来看。',
      '创建时先保留名字，结束或清理时才会释放。',
      'Created 和 Running 是不同阶段，按 Attempt 区分实例。',
    ],
  },
  'disk-pressure': {
    layout: 'storage',
    kinds: ['threads', 'layers', 'disk', 'control', 'clock'],
    title: '写入、空间与驱逐',
    short: ['pdf-render 进程', '容器可写层', '节点磁盘 /var', '驱逐管理器', '调度器'],
    explain: [
      '数临时文件，再看渲染请求。',
      '拆开镜像、快照和日志的空间用量。',
      '确认 /var 的已用与可用空间。',
      '对上磁盘压力条件和驱逐事件。',
      '带 NoSchedule 污点的节点会影响新 Pod 放置。',
    ],
  },
  'dns-delay': {
    layout: 'network',
    positions: [
      [138, 310],
      [208, 91],
      [428, 265],
      [797, 132],
      [797, 323],
    ],
    mobilePositions: [
      [145, 309],
      [172, 90],
      [465, 242],
      [814, 92],
      [814, 315],
    ],
    kinds: ['terminal', 'network', 'service', 'pod', 'pod'],
    title: '解析器与节点网络',
    short: ['Pod 解析器', 'conntrack / DNAT', 'kube-dns', 'CoreDNS · 1', 'CoreDNS · 2'],
    explain: [
      '记下慢请求的时间，再读解析器配置。',
      '用节点计数和报文核对同一时间窗口。',
      'Service 给解析器一个稳定的 DNS 地址。',
      '这项指标是服务端汇总，不能代表每一次请求。',
      '单个副本是否收到这条查询，要另看报文。',
    ],
  },
  'missing-rule': {
    layout: 'network',
    kinds: ['terminal', 'network', 'control', 'layers', 'pod'],
    title: '主机路由的选择',
    short: ['外部客户端', '网卡 ens5', '策略路由规则', 'local 路由表', 'Pod 网络空间'],
    explain: [
      '从集群外访问 NodePort，记下请求结果。',
      'main 表里的路由与节点心跳分开看。',
      '看查表顺序，再对照网络服务的配置和启动时间。',
      '让内核告诉你：访问本机地址会走哪张表。',
      'Pod 网络空间有自己的接口与路由。',
    ],
  },
  'mount-fail': {
    layout: 'storage',
    kinds: ['control', 'pod', 'engine', 'layers', 'disk'],
    title: '卷与工作负载的装配',
    short: ['Deployment wiki', '新旧 Pod', 'attach / detach', 'VolumeAttachment', 'wiki-data 卷'],
    explain: [
      '看副本数与更新策略，再查上传请求。',
      '把旧 Pod 和新 Pod 的节点放在一起看。',
      '找到卷挂接失败或成功的那条事件。',
      '这份对象记录卷当前挂接在哪个节点。',
      '核对 PVC 的访问模式与容量。',
    ],
  },
  'oom-restart': {
    layout: 'resources',
    kinds: ['bundle', 'threads', 'memory', 'chip', 'control'],
    title: '队列、内存与重启',
    short: ['任务队列', 'worker 进程', 'memory.max', 'OOM killer', 'kubelet'],
    explain: [
      '看排队量和上一小时的成功、失败数。',
      '当前能运行，不代表过去没有重启。',
      '内存用量是一张快照，事件计数会保留触顶记录。',
      '内核日志会记下被终止的进程。',
      '先找 Last State、Reason 和 Exit Code。',
    ],
  },
  'pending-fit': {
    layout: 'placement',
    kinds: ['bundle', 'pod', 'clock', 'memory', 'chip'],
    title: '资源申请与节点放置',
    short: ['报表队列', 'report-worker', '调度器', '通用节点', 'GPU 节点'],
    explain: [
      '看有多少任务在等 worker。',
      '比较 Pod 的资源声明与实际状态。',
      '事件会列出哪些条件挡住了调度。',
      '实际使用量与已申请量是两个口径。',
      'GPU 节点的污点会影响普通工作负载放置。',
    ],
  },
  'policy-deny': {
    layout: 'network',
    kinds: ['terminal', 'pod', 'control', 'network', 'disk'],
    title: '应用出口与依赖',
    short: ['购物车 API', 'cart Pod', '出口策略', 'CoreDNS', 'redis'],
    explain: [
      '访问购物车接口，记录状态码与耗时。',
      '从应用日志判断失败卡在解析还是连接。',
      '列策略，再读作用对象、目标与端口。',
      '从两个位置解析同一个 Redis 名称。',
      '直接访问 Redis Pod 的端口，单独确认 TCP 可达。',
    ],
  },
  'priority-chain': {
    layout: 'placement',
    kinds: ['layers', 'clock', 'pod', 'registry', 'control'],
    title: '优先级与副本控制',
    short: ['PriorityClass', '调度器', '新租户 Pod', '生产 ingester', 'ReplicaSet'],
    explain: [
      '看哪一类被设为全局默认。',
      '把调度事件与节点内存请求占比放在一起看。',
      '按 UID、命名空间和优先级区分名字相近的 Pod。',
      '就绪副本数与写入请求分别检查。',
      '副本减少后，ReplicaSet 会继续尝试补足。',
    ],
  },
  'probe-loop': {
    layout: 'resources',
    mobilePositions: [
      [145, 309],
      [199, 83],
      [805, 309],
      [801, 83],
      [480, 230],
    ],
    kinds: ['control', 'pod', 'clock', 'network', 'service'],
    title: '启动、探针与服务',
    short: ['kubelet 探针', '容器进程', '启动预热', 'HTTP · 8080', 'Service 后端'],
    explain: [
      '看上次终止原因，再读 startup 与 liveness 配置。',
      '比较当前就绪、重启次数与内存。',
      '看启动日志里的预热进度和信号。',
      '探针访问的是进程真正监听的 HTTP 端口。',
      '最后从 Service 访问订单接口。',
    ],
  },
  'pull-fail': {
    layout: 'placement',
    kinds: ['control', 'clock', 'chip', 'engine', 'registry'],
    title: '节点架构与镜像',
    short: ['report-api', '调度器', 'arm64 kubelet', 'containerd', '镜像仓库'],
    explain: [
      '用一次导出请求确认用户看到的影响。',
      '调度器选定节点后，kubelet 才会拉取镜像。',
      '对上 Pod 所在节点与 CPU 架构。',
      '把业务镜像与对照镜像的拉取结果分开看。',
      '找 Platform 字段，区分运行镜像与证明材料。',
    ],
  },
  'pvc-pending': {
    layout: 'storage',
    kinds: ['pod', 'bundle', 'engine', 'disk', 'clock'],
    title: '存储供应与调度',
    short: ['report-cache', 'PVC', 'CSI 供应器', 'PV 节点亲和', '调度器'],
    explain: [
      '先看 Pod 是否落到节点，再访问汇总页。',
      'PVC 的 Bound 只说明卷已经绑定。',
      '绑定模式决定何时为声明准备卷。',
      '读取 PV 要求的可用区。',
      '对照调度事件与节点的可用区标签。',
    ],
  },
  'rollout-stuck': {
    layout: 'rollout',
    kinds: ['terminal', 'control', 'registry', 'network', 'folder'],
    title: '发布、就绪与配置',
    short: ['发布流水线', 'Deployment', '新 ReplicaSet', '就绪检查', 'web-config'],
    explain: [
      '从促销页读状态码和版本。',
      'Available 和 Progressing 要分别读。',
      '比较新旧集合的期望、当前与就绪副本数。',
      '容器启动后，就绪检查仍可能失败。',
      '把日志中的文件路径与 ConfigMap 的键对上。',
    ],
  },
};

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const put = (node, value) => {
  if (node.textContent !== value) node.textContent = value;
};
const path = (d, cls) => {
  const node = document.createElementNS(NS, 'path');
  node.setAttribute('d', d);
  node.setAttribute('class', cls);
  return node;
};
function probesFor(item, index) {
  return item.probes.filter(
    (probe) =>
      probe.focus === index ||
      (item.id === 'service-selector' && index === 4 && ['pods', 'direct'].includes(probe.id)) ||
      (item.id === 'api-storm' && index === 2 && probe.id === 'api-metrics')
  );
}
function currentOutput(item, state, probe) {
  if (!probe || state.mode === 'model') return null;
  if (!(state.fixed ? state.afterSeen : state.seen)?.includes(probe.id)) return null;
  const actual = probeObservation(state, probe);
  return actual ? { ...actual, probe } : null;
}
const summarize = (item, probe, output, index) => sceneReading(item.id, probe.id, output, index);

export function createScene() {
  const identity = `scene-${++instances}`;
  const element = el('section', 'atlas-scene');
  element.setAttribute('aria-label', '现场对象与检查结果');
  const stage = el('div', 'scene-stage');
  const makeWires = (cls) => {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 940 430');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add(cls);
    return svg;
  };
  const wires = makeWires('scene-wires'),
    narrowWires = makeWires('scene-wires-mobile');
  narrowWires.setAttribute('preserveAspectRatio', 'none');
  narrowWires.append(
    path(
      'M170 304 C20 330 20 425 180 425 L880 425 Q932 425 932 360 L932 110 Q932 67 755 67',
      'scene-direct-line scene-direct-a'
    ),
    path(
      'M170 304 C20 330 20 425 180 425 L880 425 Q932 425 932 360 Q932 291 755 291',
      'scene-direct-line scene-direct-b'
    )
  );
  stage.append(wires, narrowWires);
  const legend = el('div', 'scene-legend');
  const key = el('span', 'scene-key', '对象关系');
  const pair = el('div', 'scene-pair');
  pair.hidden = true;
  const svcLabel = el('span', 'scene-pair-field');
  svcLabel.append(el('small', null, 'Service selector'));
  const svcValue = el('strong');
  svcLabel.append(svcValue);
  const podLabel = el('span', 'scene-pair-field');
  podLabel.append(el('small', null, 'Pod 标签'));
  const podValue = el('strong');
  podLabel.append(podValue);
  const operator = el('b', 'scene-pair-operator');
  pair.append(svcLabel, operator, podLabel);
  const detailsToggle = el('button', 'scene-details-toggle', '检查与读数');
  detailsToggle.type = 'button';
  const explain = el('button', 'scene-explain', '看原理图');
  explain.type = 'button';
  legend.append(key, pair, detailsToggle, explain);
  const inspector = el('div', 'scene-inspector');
  inspector.hidden = true;
  inspector.id = `${identity}-readings`;
  detailsToggle.setAttribute('aria-controls', inspector.id);
  const title = el('strong', 'scene-inspector-title'),
    status = el('span', 'scene-inspector-status');
  const readout = el('p', 'scene-readout');
  const chooser = el('details', 'scene-probes'),
    chooserTitle = el('summary', null, '换一项检查');
  const options = el('div', 'scene-probe-options');
  chooser.append(chooserTitle, options);
  const evidence = el('div', 'scene-evidence');
  const source = el('p', 'scene-source'),
    readings = el('ul', 'scene-reading-lines');
  const previousSource = el('p', 'scene-source'),
    previousReadings = el('ul', 'scene-reading-lines');
  evidence.append(source, readings, previousSource, previousReadings);
  inspector.append(title, status, chooser, readout, evidence);
  const live = el('span', 'scene-live');
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  element.append(stage, legend, inspector, live);
  let ctx,
    itemId,
    config,
    objects = [],
    chosen = -1,
    optionIndex = -1,
    lastProbe,
    lastFeedback = '',
    disposed = false;
  const animations = new Set();
  const setLines = (node, lines) => {
    const text = lines.join('\n');
    if (node.dataset.text === text) return;
    node.dataset.text = text;
    node.replaceChildren(...lines.map((line) => el('li', null, line)));
  };
  function paintLinks(item) {
    wires.replaceChildren();
    const base = config.positions ?? layouts[config.layout];
    narrowWires.querySelectorAll('.scene-mobile-relation').forEach((p) => p.remove());
    const service = item.id === 'service-selector';
    const edges = service ? [] : (item.topology?.edges ?? []);
    for (const edge of edges) {
      const [x, y] = base[edge.from],
        [tx, ty] = base[edge.to];
      const p = path(
        `M${x} ${y} Q${(x + tx) / 2} ${(y + ty) / 2 - 36} ${tx} ${ty}`,
        `scene-relation scene-relation-${edge.kind}`
      );
      p.dataset.from = String(edge.from);
      p.dataset.to = String(edge.to);
      wires.append(p);
    }
    if (service) {
      const relation = (d, kind) => path(d, `scene-relation scene-relation-${kind}`);
      wires.append(
        relation('M138 325 L268 258 Q278 253 288 258 L428 265', 'request'),
        relation('M438 256 L551 198 Q561 193 571 198 L610 218 L797 122', 'backend'),
        relation('M610 218 L797 332', 'backend'),
        relation('M208 91 L305 140 L305 190 L428 253', 'control')
      );
      for (const [d, kind] of [
        ['M170 304 L310 262 L465 225', 'request'],
        ['M465 225 C600 210 665 67 755 67', 'backend'],
        ['M465 225 C600 225 650 291 755 291', 'backend'],
        ['M172 55 L330 110 L330 170 L465 225', 'control'],
      ]) {
        narrowWires.append(path(d, `scene-mobile-relation scene-relation scene-relation-${kind}`));
      }
    }
    if (item.id === 'service-selector') {
      const direct = document.createElementNS(NS, 'g');
      direct.classList.add('scene-direct');
      direct.append(
        path('M138 325 C30 285 30 30 120 16 C300 8 700 8 797 122', 'scene-direct-line scene-direct-a'),
        path(
          'M138 325 C30 285 30 30 120 16 C360 8 920 8 920 210 C920 280 875 309 797 332',
          'scene-direct-line scene-direct-b'
        )
      );
      wires.append(direct);
    }
    stage.dataset.links = String(service || edges.length > 0);
    put(key, service ? '访问目标 · 端点清单' : '对象关系');
    key.setAttribute(
      'aria-label',
      service ? '蓝线表示访问目标，紫色虚线表示端点清单关系。连通性需要分别检查。' : '线条表示对象之间的关系。'
    );
  }
  function build(item) {
    itemId = item.id;
    config = scenes[item.id] ?? {
      layout: 'resources',
      kinds: ['terminal', 'layers', 'chip', 'clock', 'pod'],
      short: item.nodes,
      explain: item.nodes.map((name) => `选择 ${name} 的检查。`),
    };
    element.dataset.scene = item.id;
    stage.dataset.layout = config.layout;
    objects.forEach((o) => o.button.remove());
    objects = [];
    paintLinks(item);
    item.nodes.forEach((name, index) => {
      const kind = config.kinds[index],
        crop = crops[kind];
      const button = el('button', 'scene-object');
      button.type = 'button';
      button.dataset.sceneObject = String(index);
      button.dataset.kind = kind;
      const art = device(kind, `${identity}-${index}`);
      art.setAttribute('viewBox', crop.join(' '));
      const full = el('span', 'scene-object-name', name),
        compact = el('span', 'scene-object-short', config.short[index]),
        tag = el('span', 'scene-object-tag');
      const [x, y] = (config.positions ?? layouts[config.layout])[index],
        [mx, my] = (config.mobilePositions ?? mobile[config.layout])[index];
      const scale =
        item.id === 'service-selector' && kind === 'terminal'
          ? 0.86
          : item.id === 'cpu-latency' && ['threads', 'chip'].includes(kind)
            ? 0.9
            : item.id === 'service-selector' && kind === 'pod'
              ? 0.88
              : config.layout === 'service' || config.layout === 'resources'
                ? 1
                : 0.86;
      const width = crop[2] * scale;
      button.style.setProperty('--object-x', `${x / 9.4}%`);
      button.style.setProperty('--object-y', `${Math.max(0, y + crop[1] * scale) / 4.3}%`);
      button.style.setProperty('--object-w', `${width / 9.4}%`);
      button.style.setProperty('--mobile-x', `${Math.max(170, Math.min(mx, 755)) / 9.4}%`);
      const row = my < 150 ? 'top' : my > 260 ? 'bottom' : 'center';
      button.dataset.mobileRow = row;
      button.style.setProperty('--mobile-y', row === 'top' ? '0px' : row === 'bottom' ? '130px' : '65px');
      button.style.setProperty('--mobile-w', `${(width * 1.1) / 9.4}%`);
      const selection = document.createElementNS(NS, 'g');
      selection.classList.add('scene-selection');
      const radius = crop[2] * 0.47;
      selection.append(
        path(
          `M${-radius + 18} -9 L${-radius} 0 L${-radius + 18} 9 M${radius - 18} -9 L${radius} 0 L${radius - 18} 9 M-16 ${radius * 0.51 - 7} L0 ${radius * 0.51} L16 ${radius * 0.51 - 7}`,
          'scene-selection-path'
        )
      );
      art.insertBefore(selection, art.querySelector('defs').nextSibling);
      button.append(art, full, compact, tag);
      button.addEventListener('click', () => {
        chosen = index;
        optionIndex = -1;
        const probes = probesFor(ctx.item, index),
          target = probes.find((p) => p.id === ctx.state.probe) ?? probes[0];
        if (target) ctx.onSelect?.(target.id);
        else inspector.hidden = false;
        render();
      });
      stage.append(button);
      objects.push({ button, art, tag, index });
    });
    chosen = -1;
    optionIndex = -1;
    lastFeedback = '';
    inspector.hidden = true;
  }
  function render() {
    if (!ctx || disposed) return;
    const { item, state } = ctx,
      active = state.probe;
    if (chosen < 0) chosen = Number.isInteger(state.focus) ? state.focus : 0;
    const inspectable = probesFor(item, chosen);
    if (optionIndex !== chosen) {
      options.replaceChildren();
      optionIndex = chosen;
      for (const probe of inspectable) {
        const option = el('button', 'scene-probe-option', probe.label);
        option.type = 'button';
        option.dataset.sceneProbe = probe.id;
        option.addEventListener('click', () => {
          ctx.onSelect?.(probe.id);
          chooser.open = false;
        });
        options.append(option);
      }
    }
    options
      .querySelectorAll('button')
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sceneProbe === active)));
    chooser.hidden = inspectable.length < 2;
    put(chooserTitle, `换一项检查（${inspectable.length}）`);
    detailsToggle.setAttribute('aria-expanded', String(!inspector.hidden));
    put(
      detailsToggle,
      !inspector.hidden
        ? '收起详情'
        : inspectable.length > 1
          ? `可查 ${inspectable.length} 项`
          : inspectable.length === 1
            ? '查看读数'
            : '看说明'
    );
    explain.hidden = Boolean(element.closest('.diagram')?.querySelector('.scene-tools'));
    for (const obj of objects) {
      const candidates = probesFor(item, obj.index),
        selected =
          state.mode !== 'model' &&
          (obj.index === chosen ||
            (inspectable.some((p) => p.id === active) && candidates.some((p) => p.id === active)));
      obj.button.setAttribute('aria-pressed', String(selected));
      const results = candidates
          .map((p) => currentOutput(item, state, p))
          .filter(Boolean)
          .sort((a, b) => b.seq - a.seq),
        current = results.find((v) => v.probe.id === active) ?? results[0];
      const note = current ? summarize(item, current.probe, current.output, obj.index) : null;
      const tag =
        note?.chip ??
        (state.mode === 'model' ? '模型' : candidates.length ? (state.fixed ? '待复查' : '未检查') : '看机制');
      put(obj.tag, tag);
      obj.button.dataset.observed = String(Boolean(current));
      obj.button.dataset.health = note?.health ?? 'unknown';
      obj.button.setAttribute(
        'aria-label',
        `${item.nodes[obj.index]}。${current ? `${state.fixed ? '修复后' : '修复前'}读数：${tag}` : tag}。${candidates.length ? '选择检查' : '查看机制'}`
      );
      obj.button.title = [
        item.nodes[obj.index],
        tag,
        ...(note?.lines ?? []),
        ...(current ? [probeCommand(current.probe, state)] : []),
      ].join('；');
    }
    const outputs = inspectable
        .map((p) => currentOutput(item, state, p))
        .filter(Boolean)
        .sort((a, b) => b.seq - a.seq),
      result = outputs.find((o) => o.probe.id === active) ?? outputs[0];
    const note = result ? summarize(item, result.probe, result.output, chosen) : null;
    put(title, config.short[chosen] ?? item.nodes[chosen]);
    put(
      status,
      state.mode === 'model'
        ? '模型'
        : result
          ? state.fixed
            ? '修复后'
            : '修复前'
          : inspectable.length
            ? state.fixed
              ? '待复查'
              : '未检查'
            : '机制'
    );
    put(readout, note?.chip ?? config.explain[chosen] ?? '选择这项检查，再运行命令。');
    const previousProbe =
      state.fixed && state.mode !== 'model'
        ? (result?.probe ?? inspectable.find((p) => p.id === active) ?? inspectable[0])
        : null;
    const previous = previousProbe ? probeObservation(state, previousProbe, false) : null;
    const before = previous && previousProbe ? summarize(item, previousProbe, previous.output, chosen) : null;
    evidence.hidden = !result && !before;
    source.hidden = !result;
    readings.hidden = !result;
    previousSource.hidden = !before;
    previousReadings.hidden = !before;
    put(
      source,
      result ? `${state.fixed ? '修复后' : '修复前'} · ${result.probe.label} · ${result.command}` : ''
    );
    setLines(readings, note?.lines ?? []);
    put(previousSource, before ? `修复前：${before.chip} · ${previous.command}` : '');
    setLines(previousReadings, before?.lines ?? []);
    const direct = currentOutput(
      item,
      state,
      item.probes.find((p) => p.id === 'direct')
    );
    const replies = direct?.output.match(/^atlas-web-[ab]$/gm) ?? [];
    stage.dataset.direct = String(item.id === 'service-selector' && active === 'direct' && replies.length > 0);
    stage.dataset.directA = String(replies.includes('atlas-web-a'));
    stage.dataset.directB = String(replies.includes('atlas-web-b'));
    pair.hidden = true;
    pair.dataset.match = 'unknown';
    put(svcValue, '');
    put(podValue, '');
    put(operator, '');
    if (item.id === 'service-selector' && state.mode !== 'model') {
      const pods = currentOutput(
          item,
          state,
          item.probes.find((p) => p.id === 'pods')
        ),
        svc = currentOutput(
          item,
          state,
          item.probes.find((p) => p.id === 'svc')
        );
      if (pods && svc) {
        const selector = svc.output.match(/^Selector:\s*(\S+)$/m)?.[1],
          labels = ['a', 'b'].map(
            (name) => pods.output.match(new RegExp(`^web-${name}\\s+[^\\n]*\\s(app=[\\w.-]+)$`, 'm'))?.[1]
          );
        if (selector && labels.every(Boolean)) {
          const equal = labels.every((v) => v === selector);
          put(svcValue, selector);
          put(podValue, uniqueLabels(labels));
          put(operator, equal ? '＝' : '≠');
          operator.setAttribute('aria-label', equal ? '匹配' : '不匹配');
          pair.dataset.match = equal ? 'pass' : 'fail';
          pair.hidden = false;
        }
      }
    }
    key.hidden = pair.hidden ? stage.dataset.links !== 'true' : true;
  }
  const uniqueLabels = (labels) => [...new Set(labels)].join(' / ');
  function feedback(probeId) {
    if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    for (const obj of objects.filter((o) => probesFor(ctx.item, o.index).some((p) => p.id === probeId))) {
      if (!obj.art.animate) continue;
      const a = obj.art.animate(
        [{ filter: 'brightness(1)' }, { filter: 'brightness(1.25)' }, { filter: 'brightness(1)' }],
        { duration: 300, iterations: 1 }
      );
      animations.add(a);
      a.onfinish = () => animations.delete(a);
    }
  }
  detailsToggle.addEventListener('click', () => {
    inspector.hidden = !inspector.hidden;
    render();
  });
  explain.addEventListener('click', () => ctx?.onExplain?.());
  return {
    element,
    update(next) {
      if (disposed) return;
      ctx = next;
      if (!next?.item?.nodes?.length || !Array.isArray(next.item.probes)) return;
      if (itemId !== next.item.id) build(next.item);
      if (next.state.probe !== lastProbe || next.reason === 'select' || next.reason === 'probe') {
        const focus = next.item.probes.find((p) => p.id === next.state.probe)?.focus;
        if (!probesFor(next.item, chosen).some((p) => p.id === next.state.probe))
          chosen = focus ?? next.state.focus ?? 0;
      }
      lastProbe = next.state.probe;
      render();
      const last = next.state.observations?.at(-1),
        token = `${last?.seq ?? 0}:${last?.at ?? ''}`;
      if (
        next.reason === 'probe' ||
        (token !== lastFeedback && ['处置前证据', '处置后复验'].includes(last?.kind))
      ) {
        const p = next.item.probes.find((p) => p.id === (next.probeId ?? next.state.probe)),
          current = p ? currentOutput(next.item, next.state, p) : null;
        if (current) {
          feedback(p.id);
          const value = summarize(next.item, p, current.output, p.focus);
          put(live, `${p.label}：${value.chip}。`);
        }
      }
      lastFeedback = token;
    },
    destroy() {
      disposed = true;
      animations.forEach((a) => a.cancel());
      animations.clear();
      ctx = null;
      objects = [];
      element.replaceChildren();
      element.remove();
    },
  };
}
