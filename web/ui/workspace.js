// SPDX-License-Identifier: MIT
import { el } from './dom.js';
import { sceneReading } from './scene-readings.js';
import { probeCommand } from '../state.js';

// Focus follows a control's meaning across an evidence update.
function controlKey(node) {
  if (!node) return null;
  for (const attr of [
    'data-focus-key',
    'data-scene-object',
    'data-probe-id',
    'data-testid',
    'data-ka-key',
    'data-step',
    'data-column',
    'data-assembly',
    'id',
    'name',
  ]) {
    if (node.hasAttribute?.(attr)) return [attr, node.getAttribute(attr)];
  }
  if (node.matches?.('button, a, summary'))
    return ['label', `${node.tagName}:${node.getAttribute('aria-label') || node.textContent.trim()}`];
  return null;
}
export function captureFocus(root) {
  const node = document.activeElement;
  if (!root.contains(node)) return null;
  return { key: controlKey(node), start: node.selectionStart, end: node.selectionEnd };
}
export function restoreFocus(root, saved) {
  if (!saved?.key) return;
  const [attr, value] = saved.key;
  const node =
    attr === 'label'
      ? [...root.querySelectorAll('button,a,summary')].find((n) => controlKey(n)?.[1] === value)
      : [...root.querySelectorAll(`[${attr}]`)].find((n) => n.getAttribute(attr) === value);
  node?.focus({ preventScroll: true });
  if (node?.setSelectionRange && typeof saved.start === 'number') {
    try {
      node.setSelectionRange(saved.start, saved.end);
    } catch {}
  }
}
export function questionTitle(text) {
  const split = text.lastIndexOf('，');
  return split > 0 ? [text.slice(0, split + 1), el('em', {}, text.slice(split + 1))] : text;
}
export function recordChannels(catalog, done, practiced) {
  const labels = { kernel: 'Linux 内核', runtime: '容器运行时', cluster: 'Kubernetes', incidents: '值班演练' };
  return el(
    'section',
    { class: 'record-channels', 'aria-label': `${catalog.size} 项学习进度` },
    Object.entries(labels).map(([group, label]) => {
      const items = [...catalog.values()].filter((i) => i.group === group).sort((a, b) => a.order - b.order);
      return el(
        'div',
        { class: 'record-channel', 'data-group': group },
        el(
          'div',
          { class: 'record-bar', role: 'list', 'aria-label': label },
          items.map((item) =>
            el('i', {
              class: done.has(item.id) ? 'done' : practiced.has(item.id) ? 'wip' : '',
              role: 'listitem',
              'data-item-id': item.id,
              title: `${item.title} · ${done.has(item.id) ? '已完成' : practiced.has(item.id) ? '练习中' : '未开始'}`,
              'aria-label': `${item.title}：${done.has(item.id) ? '已完成' : practiced.has(item.id) ? '练习中' : '未开始'}`,
            })
          )
        ),
        el(
          'div',
          { class: 'record-labels' },
          el('strong', {}, label),
          el('span', {}, `${items.filter((i) => done.has(i.id)).length} / ${items.length}`)
        )
      );
    })
  );
}

// The scene owns its DOM. Reattaching it does not construct another scene.
export function sceneController(load = () => import('./scene.js')) {
  let key = null,
    instance = null,
    module = null,
    pending = null,
    context = null,
    host = null;
  function destroy() {
    instance?.destroy();
    instance = null;
    key = null;
    host = null;
    context = null;
  }
  function paint() {
    if (!host?.isConnected || !context || !module) return;
    try {
      instance ??= module.createScene();
      host.replaceChildren(instance.element);
      instance.update(context);
    } catch {
      instance?.destroy();
      instance = null;
      host.replaceChildren(
        el(
          'p',
          { class: 'scene-fallback', role: 'status' },
          '现场图没有打开。仍可选择检查项、运行命令或切到原理图。'
        )
      );
    }
  }
  return {
    attach(nextKey, nextHost, ctx) {
      if (key !== nextKey) {
        destroy();
        key = nextKey;
      }
      host = nextHost;
      context = ctx;
      if (module) {
        paint();
        return;
      }
      host.replaceChildren(el('p', { class: 'scene-loading', role: 'status' }, '正在打开现场图……'));
      if (!pending)
        pending = load()
          .then((value) => {
            if (typeof value.createScene !== 'function') throw new Error('scene interface');
            module = value;
            paint();
          })
          .catch(() => {
            if (host?.isConnected)
              host.replaceChildren(
                el(
                  'p',
                  { class: 'scene-fallback', role: 'status' },
                  '现场图没有载入。仍可运行检查，或切到原理图。'
                )
              );
          })
          .finally(() => {
            pending = null;
          });
    },
    release(nextKey = null) {
      if (key !== nextKey) destroy();
    },
    destroy,
  };
}

// Summaries quote fields from the selected observation, never its interpretation.
export function evidenceLines(item, probeId, output) {
  if (item.group === 'incidents') {
    const reading = sceneReading(item.id, probeId, String(output));
    return reading.matched ? [...new Set([reading.chip, ...reading.lines])] : ['结果已返回，请看完整输出。'];
  }
  const lines = String(output)
    .split('\n')
    .filter((line) => line.trim());
  return lines.length <= 4 && lines.every((line) => line.length <= 100)
    ? lines
    : [`本步返回 ${lines.length} 行输出。`];
}
export function selectedProbe(item, state) {
  const list = state.phase === 'verify' ? item.probes.filter((p) => item.verify.includes(p.id)) : item.probes;
  return list.find((p) => p.id === state.probe) ?? list[0];
}
export function probeObservation(state, probe, fixed = state.fixed) {
  const kind = fixed ? '处置后复验' : '处置前证据';
  const command = probeCommand(probe, { fixed });
  return [...(state.observations ?? [])]
    .reverse()
    .find((o) => o.kind === kind && o.command === command && (!fixed || o.seq > state.fixSeq));
}
export { sceneReading };

const probeNames = {
  'service-selector': {
    pods: 'Pod 标签',
    svc: 'Service 配置',
    slice: '端点',
    direct: '直连 Pod',
    request: '发起请求',
  },
  'api-storm': {
    'svc-errors': '业务请求',
    kubectl: '节点列表',
    'api-metrics': 'API 指标',
    'audit-ua': '审计日志',
    dns: 'DNS 查询',
    'coredns-log': 'DNS 日志',
    'change-log': '配置变更',
  },
  'missing-rule': {
    nodes: '节点状态',
    'ip-route': '路由表',
    'ip-rule': '路由规则',
    'route-get': '内核选路',
    journal: '升级日志',
    'networkd-conf': '网络配置',
    business: '业务请求',
  },
  'dns-delay': {
    latency: '解析耗时',
    coredns: '服务端',
    resolv: '解析配置',
    conntrack: '连接计数',
    tcpdump: 'DNS 抓包',
    kernel: '内核版本',
  },
  'cpu-latency': {
    p99: '请求延迟',
    top: 'CPU 用量',
    'cpu-stat': '限流计数',
    kernel: '节点内核',
    threads: '线程数',
    gc: 'GC 停顿',
  },
  'priority-chain': {
    write: '写入请求',
    ingesters: '副本状态',
    events: '调度事件',
    prio: '实例优先级',
    pc: '优先级类',
    capacity: '内存请求',
  },
  'pending-fit': {
    pods: 'Pod 状态',
    describe: '调度事件',
    top: '实际用量',
    alloc: '内存分配',
    spec: '资源配置',
    usage: '历史峰值',
    queue: '报表队列',
  },
  'probe-loop': {
    pods: 'Pod 状态',
    describe: '状态与事件',
    'logs-prev': '启动日志',
    'probe-spec': '探针配置',
    mem: '内存用量',
    migrate: '迁移任务',
    business: '业务请求',
  },
  'oom-restart': {
    pods: 'Pod 状态',
    describe: '容器状态',
    top: '内存用量',
    memevents: '内存事件',
    dmesg: '内核日志',
    config: '并发配置',
    stats: '任务统计',
  },
  'pull-fail': {
    pods: 'Pod 状态',
    events: '副本事件',
    'nodes-arch': '节点架构',
    manifest: '镜像平台',
    crictl: '拉取对比',
    business: '导出请求',
  },
  'cni-fail': {
    pods: 'Pod 状态',
    events: '创建事件',
    'ipam-files': '地址记录',
    sandboxes: '沙箱列表',
    'leak-diff': '地址归属',
    business: '任务队列',
  },
  'pvc-pending': {
    pod: 'Pod 状态',
    events: '调度事件',
    pvc: 'PVC 绑定',
    pv: '卷亲和',
    sc: '存储类',
    nodes: '节点分区',
    business: '业务请求',
  },
  'disk-pressure': {
    node: '节点压力',
    evictions: '驱逐事件',
    df: '文件系统',
    du: '目录占用',
    stats: '可写层',
    tmp: '临时文件',
    business: '渲染请求',
  },
  'rollout-stuck': {
    status: '发布进度',
    rs: '副本集合',
    cond: '状态条件',
    newpod: '目标副本',
    logs: '应用日志',
    cm: '配置键',
    business: '业务请求',
  },
  'policy-deny': {
    'app-logs': '应用日志',
    netpol: '策略列表',
    policy: '放行规则',
    dns: '解析对比',
    direct: '直连 redis',
    business: '业务请求',
  },
  'mount-fail': {
    pods: 'Pod 状态',
    events: '挂载事件',
    pvc: '访问模式',
    va: '卷附加',
    strategy: '发布策略',
    business: '上传请求',
  },
  'cri-timeout': {
    pod: '副本状态',
    events: '创建事件',
    'containerd-log': '运行时日志',
    crictl: '容器实例',
    latency: '创建耗时',
    'node-pods': '其他 Pod',
    iostat: '磁盘状态',
    business: '业务延迟',
  },
};
export const probeShortLabel = (item, probe) => probeNames[item.id]?.[probe.id] ?? probe.label;
