// SPDX-License-Identifier: MIT
import { el, link, showDialog } from './dom.js';

// Common names are attached to stable topics, independently of edited titles.
const topicNames = {
  'cpu-quota': [
    'CFS',
    'Completely Fair Scheduler',
    'CFS bandwidth',
    'CPU 限流',
    'CPU throttling',
    'CPU 配额',
    'cpu.max',
    'cgroups',
    'cgroups v2',
    'cgroup v2',
    '资源限制',
    'CPU 配额限制',
    'cgroup',
    'cgroup v1',
    'cgroups v1',
  ],
  'cpu-latency': ['CPU 限流', 'CPU throttling', '请求延迟'],
  'etcd-watch': ['WAL', 'write ahead log', 'write ahead logging', '预写日志', 'etcd', 'watch'],
  'veth-pair': ['veth pair', 'virtual ethernet', '虚拟以太网设备对', '容器网络', 'network namespace'],
  'bridge-fdb': ['Linux bridge', 'FDB', 'forwarding database', '容器网络', '网桥'],
  'route-nat': ['NAT', 'SNAT', 'DNAT', 'network address translation', '容器网络'],
  'cni-ipam': [
    'CNI',
    'container network interface',
    'IPAM',
    'IP address management',
    '容器网络',
    'IP 地址分配',
    '网络插件',
  ],
  'vxlan-mtu': ['VXLAN', 'MTU', '容器网络', 'overlay network'],
  'overlay-copy': [
    'copy_up',
    'copy up',
    'OverlayFS',
    'copy on write',
    '写时复制',
    'COW',
    'Overlay FS',
    '联合文件系统',
    '容器文件层',
  ],
  'cri-sandbox': [
    'CRI',
    'container runtime interface',
    '容器运行时接口',
    'PodSandbox',
    'Pod 沙箱',
    '容器运行时',
  ],
  'cri-timeout': [
    'CRI',
    'container runtime interface',
    '容器运行时接口',
    'CreateContainer',
    '容器创建超时',
    '容器名被占用',
  ],
  'observe-slo': ['SLO', 'service level objective', '服务等级目标', 'error budget', '错误预算'],
  'service-path': [
    'Service',
    '服务请求路径',
    'ClusterIP',
    'EndpointSlice',
    '服务不通',
    'Service 不通',
    '服务访问失败',
  ],
  'service-selector': ['Service', '服务选择器', 'selector', '服务不通', 'Service 不通', '首页打不开'],
  'pid-proc': [
    'getpid',
    'PID Namespace',
    'procfs',
    'NSpid',
    '进程隔离',
    'PID 命名空间',
    '进程命名空间',
    'Namespaces',
  ],
  'oci-bundle': ['OCI', 'open container initiative', 'OCI bundle'],
  'lab-k8s-service-selector': ['Service', '服务选择器', 'selector'],
  'lab-k8s-service-targetport': ['Service', 'targetPort', '服务端口'],
  'lab-linux-container-stack': ['容器网络', 'runc 容器', 'veth pair', 'Linux bridge', 'OverlayFS'],
  'ns-handles': ['命名空间', 'Namespaces', 'Linux Namespace', '容器隔离'],
  'mount-propagation': ['挂载命名空间', 'Mount Namespace', '挂载传播', 'Namespaces'],
  'memory-oom': ['cgroups', 'cgroups v2', 'cgroup v2', '内存限制', '内存报警', '内存告警'],
  'pids-limit': ['进程数限制', '线程数限制', 'pids cgroup'],
  'page-cache': ['页缓存', '文件缓存', '内存记账'],
  'pod-journey': ['控制平面', '控制面', 'K8s 架构', 'Kubernetes 架构'],
  'controllers': ['控制器', '副本控制器', '控制循环', '调谐'],
  'scheduler': ['调度器', 'kube-scheduler', '调度失败', 'Pod 调度'],
  'probes': ['就绪探针', '存活探针', '启动探针', '探活', '健康检查'],
  'network-policy': ['网络策略', 'Network Policy', '出站策略', '入站策略'],
  'dns-path': ['域名解析', 'DNS 解析', 'DNS 解析慢', '域名解析慢'],
  'node-pressure': [
    '节点失联',
    'NodeNotReady',
    '节点未就绪',
    '节点心跳',
    '磁盘满',
    '磁盘空间不足',
    'No space left on device',
    'inode 耗尽',
    '内存报警',
    '内存告警',
  ],
  'pvc-csi': ['持久卷', '存储卷', '卷挂载', 'CSI 存储'],
  'rollout': ['滚动发布', '滚动部署', 'RollingUpdate'],
  'signals': ['优雅退出', '停止信号', '僵尸进程'],
  'capabilities': ['能力集', '最小权限', '系统调用过滤'],
  'root-switch': ['切根', '根文件系统', '动态链接器'],
  'volume-mount': ['数据持久化', '数据卷'],
  'dns-delay': ['DNS 5s', 'DNS 5 秒', 'DNS 五秒', '5s', '5秒', '5 秒', '五秒', 'DNS 偶发慢'],
  'missing-rule': ['节点失联', 'NodeNotReady', '节点未就绪'],
  'disk-pressure': ['磁盘满', '磁盘空间不足', '临时存储耗尽'],
  'oom-restart': ['内存报警', '内存告警', '内存不足重启', '容器 OOM'],
  'probe-loop': ['反复重启', '频繁重启', '启动失败'],
  'pending-fit': ['Pod Pending', '副本排不上', '内存调度不足'],
  'pull-fail': ['镜像拉取失败', '拉镜像失败'],
  'cni-fail': ['Pod 网络创建失败', '沙箱创建失败'],
  'mount-fail': ['挂载失败', '卷挂载失败', '挂载超时'],
  'policy-deny': ['网络策略', 'Network Policy', 'DNS 超时', '出口默认拒绝'],
  'rollout-stuck': ['发布卡住', '发布卡住了', '发布停滞', '发布超时', '滚动发布停滞'],
  'api-storm': ['API 过载', 'kubectl 超时', 'API 限流'],
  'lab-linux-pid-proc': ['进程隔离', 'PID 命名空间'],
  'lab-linux-cpu-quota': ['CPU 限流', 'CPU 配额'],
  'lab-linux-overlay-copy': ['Overlay FS', 'copy_up'],
  'lab-k8s-readiness': ['就绪探针', 'readinessProbe'],
  'lab-k8s-rollout-stall': ['滚动发布', '发布停滞'],
};
const abbreviations = new Set(
  'cri slo wal cfs cpu pid dns api cni ipam fdb nat snat dnat mtu oci oom pv pvc tls rcu cow'.split(' ')
);
export function normalizeSearch(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/([a-z])([\u3400-\u9fff])/g, '$1 $2')
    .replace(/([\u3400-\u9fff])([a-z])/g, '$1 $2')
    .replace(/[-_\u2010-\u2015]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function queryParts(value) {
  const text = normalizeSearch(value);
  return { text, terms: text.split(' ').filter(Boolean) };
}
function wholeWord(value, term) {
  let at = value.indexOf(term);
  while (at >= 0) {
    if (!/[a-z0-9]/i.test(value[at - 1] ?? '') && !/[a-z0-9]/i.test(value[at + term.length] ?? '')) return true;
    at = value.indexOf(term, at + 1);
  }
  return false;
}
function fieldMatch(value, query) {
  const text = normalizeSearch(value);
  return (
    query.terms.length > 0 &&
    query.terms.every((term) => {
      const strict = abbreviations.has(term) || (query.terms.length > 1 && /^[a-z0-9]{1,3}$/.test(term));
      return strict ? wholeWord(text, term) : text.includes(term);
    })
  );
}
export function itemSearchText(item) {
  const fields = [
    item.id,
    item.title,
    item.summary,
    item.question,
    item.symptom,
    ...item.tags,
    ...(topicNames[item.id] ?? []),
    ...(item.probes ?? item.steps).map((v) => v.command),
  ];
  return [...fields, ...fields.map(normalizeSearch)].filter(Boolean).join(' ').toLocaleLowerCase();
}
export function searchIndex(catalog, observations) {
  const groups = {
    kernel: 'Linux 内核 · 实验',
    runtime: '容器运行时 · 实验',
    cluster: 'Kubernetes · 实验',
    incidents: '值班演练',
  };
  const groupOrder = { kernel: 0, runtime: 1, cluster: 2, incidents: 3 };
  const items = [...catalog.values()].sort(
    (a, b) => groupOrder[a.group] - groupOrder[b.group] || a.order - b.order || a.id.localeCompare(b.id)
  );
  return [
    ...items.map((item) => ({
      id: item.id,
      title: item.title,
      summary: item.summary,
      category: groups[item.group],
      route: `#/${item.group === 'incidents' ? 'case' : 'learn'}/${item.id}`,
      tags: item.tags,
      objects: item.nodes,
      symptom: item.symptom ?? item.question,
      commands: (item.probes ?? item.steps).map((v) => v.command),
      chapters: (item.deep ?? []).map((part) => ({ title: part.title, body: part.body })),
      body: (item.deep ?? []).map((part) => part.body).join(' '),
      aliases: topicNames[item.id] ?? [],
      order: item.order,
    })),
    ...observations.map((o, index) => ({
      id: `lab-${o.id}`,
      title: o.title,
      summary: o.question,
      category: '复现实验 · 实测回放',
      route: `#/labs/${o.id}/0`,
      tags: [o.id, ...o.related],
      objects: [],
      symptom: o.question,
      commands: o.steps.map((step) => step.command),
      chapters: [],
      body: o.steps.map((step) => step.explain).join(' '),
      aliases: topicNames[`lab-${o.id}`] ?? [],
      order: index,
    })),
  ].map((row, ordinal) => ({ ...row, ordinal }));
}
export function rankResults(rows, value) {
  const query = queryParts(value);
  if (!query.text)
    return rows.filter((row) =>
      ['pid-proc', 'service-selector', 'service-path', 'pod-journey', 'lab-linux-container-stack'].includes(
        row.id
      )
    );
  return rows
    .map((row) => {
      const scores = [
        {
          kind: 'topic',
          score: normalizeSearch(row.id) === query.text ? 300 : fieldMatch(row.id, query) ? 215 : 0,
        },
        { kind: 'topic', score: fieldMatch(row.title, query) ? 220 : 0 },
        ...row.aliases.map((alias) => ({
          kind: 'topic',
          score: normalizeSearch(alias) === query.text ? 250 : fieldMatch(alias, query) ? 180 : 0,
        })),
        ...row.tags.map((tag) => ({ kind: 'topic', score: fieldMatch(tag, query) ? 200 : 0 })),
        ...row.objects.map((object) => ({ kind: 'topic', score: fieldMatch(object, query) ? 170 : 0 })),
        ...row.chapters.map((chapter) => ({
          kind: 'chapter',
          score: fieldMatch(chapter.title, query) ? 140 : 0,
        })),
        { kind: 'summary', score: fieldMatch(row.summary, query) ? 100 : 0 },
        { kind: 'summary', score: fieldMatch(row.symptom, query) ? 90 : 0 },
        ...row.commands.map((command) => ({ kind: 'command', score: fieldMatch(command, query) ? 70 : 0 })),
        { kind: 'chapter', score: fieldMatch(row.body, query) ? 30 : 0 },
        {
          kind: 'topic',
          score: fieldMatch(
            [row.id, row.title, row.summary, ...row.tags, ...row.objects, ...row.aliases].join(' '),
            query
          )
            ? 20
            : 0,
        },
      ];
      const best = scores.reduce((a, b) => (b.score > a.score ? b : a), { score: 0, kind: 'topic' });
      return { row: { ...row, matchKind: best.kind }, score: best.score };
    })
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score || a.row.ordinal - b.row.ordinal)
    .map((match) => match.row);
}
function highlighted(text, value) {
  const source = String(text ?? ''),
    lower = source.toLocaleLowerCase();
  const query = queryParts(value);
  if (!query.text) return [source];
  const spans = [];
  for (const term of [...new Set([String(value).trim().toLocaleLowerCase(), ...query.terms])].filter(Boolean)) {
    let at = lower.indexOf(term);
    while (at >= 0) {
      const strict = abbreviations.has(term) || (query.terms.length > 1 && /^[a-z0-9]{1,3}$/.test(term));
      if (
        !strict ||
        (!/[a-z0-9]/i.test(lower[at - 1] ?? '') && !/[a-z0-9]/i.test(lower[at + term.length] ?? ''))
      )
        spans.push([at, at + term.length]);
      at = lower.indexOf(term, at + term.length);
    }
  }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([...span]);
  }
  const parts = [];
  let start = 0;
  for (const [from, to] of merged) {
    parts.push(source.slice(start, from), el('mark', {}, source.slice(from, to)));
    start = to;
  }
  parts.push(source.slice(start));
  return parts;
}
function snippet(row, value) {
  const query = queryParts(value);
  const command = row.matchKind === 'command' && row.commands.find((text) => fieldMatch(text, query));
  let text = command || row.summary;
  if (row.matchKind === 'chapter') {
    const chapters = row.chapters.filter(
      (part) => fieldMatch(part.title, query) || fieldMatch(part.body, query)
    );
    text = chapters.length
      ? `相关章节：${chapters.map((part) => part.title).join(' · ')}`
      : `相关主题：${row.title}`;
  }
  const positions = query.terms.map((term) => text.toLocaleLowerCase().indexOf(term)).filter((at) => at >= 0);
  const at = positions.length ? Math.min(...positions) : 0,
    start = Math.max(0, at - 45),
    end = Math.min(text.length, start + 170);
  return {
    command: Boolean(command),
    text: `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`,
  };
}
export function openFind(catalog, observations, options = {}) {
  let rows = options.loading ? [] : searchIndex(catalog, observations),
    loading = Boolean(options.loading);
  const input = el('input', {
    type: 'search',
    class: 'full-input',
    id: 'atlas-search',
    placeholder: '如 Service、getpid、cgroup 或 kubectl',
    'aria-label': '搜索课程、故障和实测',
    role: 'combobox',
    'aria-expanded': 'true',
    'aria-controls': 'atlas-search-results',
    'aria-autocomplete': 'list',
    autocomplete: 'off',
  });
  const results = el('div', {
    class: 'search-results',
    id: 'atlas-search-results',
    role: 'listbox',
    'aria-label': '搜索结果',
  });
  const count = el('p', { class: 'muted', role: 'status' });
  const { dialog, close } = showDialog('搜索课程、故障和实测', [
    input,
    el('p', { class: 'search-help muted' }, '↑ ↓ 选结果，Enter 打开，Esc 关闭。'),
    count,
    results,
  ]);
  let active = 0,
    matches = [],
    composing = false;
  function activate(index, scroll = false) {
    active = Math.max(0, Math.min(index, matches.length - 1));
    [...results.querySelectorAll('.search-result')].forEach((node, i) => {
      node.setAttribute('aria-current', String(i === active));
      node.setAttribute('aria-selected', String(i === active));
      node.classList.toggle('is-active', i === active);
    });
    const node = results.children[active];
    if (matches.length && node) {
      input.setAttribute('aria-activedescendant', node.id);
      if (scroll) node.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }
  function update() {
    const q = input.value.trim().toLocaleLowerCase(),
      previousId = matches[active]?.id;
    matches = rankResults(rows, q);
    count.textContent = loading ? '正在读取目录，可以先输入关键词。' : `${matches.length} 项结果`;
    results.replaceChildren(
      ...matches.map((row, i) => {
        const excerpt = snippet(row, q);
        return link(
          el(
            'div',
            {},
            el('span', { class: 'eyebrow' }, row.category),
            el('strong', {}, highlighted(row.title, q)),
            el(
              'small',
              { class: excerpt.command ? 'search-command' : 'search-excerpt' },
              excerpt.command ? el('span', { class: 'search-snippet-label' }, '命令片段 · ') : null,
              highlighted(excerpt.text, q)
            )
          ),
          row.route,
          'search-result',
          {
            id: `atlas-search-result-${i}`,
            role: 'option',
            onclick: close,
            onpointermove: () => activate(i),
            tabindex: -1,
          }
        );
      })
    );
    if (!matches.length && !loading)
      results.append(el('p', { class: 'empty' }, '没找到。试试 Service、PID 或 EndpointSlice。'));
    activate(
      Math.max(
        0,
        matches.findIndex((row) => row.id === previousId)
      )
    );
  }
  input.addEventListener('compositionstart', () => {
    composing = true;
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    update();
  });
  input.addEventListener('input', () => {
    if (!composing) update();
  });
  input.addEventListener('keydown', (event) => {
    if (composing || event.isComposing || event.keyCode === 229) {
      if (event.key === 'Enter') event.preventDefault();
      if (event.key === 'Escape') event.stopPropagation();
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      activate(
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? matches.length - 1
            : (active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % (matches.length || 1),
        true
      );
    } else if (event.key === 'Enter' && matches.length) {
      event.preventDefault();
      results.children[active].click();
    }
  });
  dialog.addEventListener('cancel', (event) => {
    if (composing) event.preventDefault();
  });
  update();
  input.focus();
  return {
    dialog,
    input,
    results,
    refresh(nextCatalog, nextObservations) {
      if (!dialog.isConnected) return;
      rows = searchIndex(nextCatalog, nextObservations);
      loading = false;
      update();
    },
  };
}
