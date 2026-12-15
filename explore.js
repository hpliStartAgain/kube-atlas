// SPDX-License-Identifier: MIT
// Recommended learning order. Content and completion remain owned by the catalog.
const ROUTES = [
  {
    id: 'container',
    title: '自己搭一个容器',
    goal: '只有一个可执行文件，怎样给它单独的进程列表和根目录？',
    ids: [
      'ns-handles',
      'pid-proc',
      'mount-propagation',
      'overlay-copy',
      'root-switch',
      'oci-bundle',
      'runc-life',
    ],
  },
  {
    id: 'execution',
    title: '容器启动过程',
    goal: 'kubelet 发出了请求。在哪一步，节点上才有了业务进程？',
    ids: ['shim-task', 'image-snapshot', 'cri-sandbox', 'kubelet-sync', 'cri-timeout'],
  },
  {
    id: 'request',
    title: 'Pod 网络与 Service',
    goal: '两个 Pod 能互通，走 Service 却失败。你会到哪一层查？',
    ids: ['veth-pair', 'bridge-fdb', 'route-nat', 'cni-ipam', 'service-path', 'service-selector'],
  },
  {
    id: 'release',
    title: '调度与发布',
    goal: '新版本还没就绪，旧版本会继续接请求吗？',
    ids: ['pod-journey', 'controllers', 'scheduler', 'probes', 'rollout', 'pending-fit', 'rollout-stuck'],
  },
  {
    id: 'resources',
    title: 'CPU 和内存',
    goal: '节点还有空闲资源，容器为什么会变慢，甚至被终止？',
    ids: ['cpu-quota', 'memory-oom', 'page-cache', 'pids-limit', 'cpu-latency', 'oom-restart'],
  },
  {
    id: 'control',
    title: '控制面',
    goal: '连 kubectl 都开始超时了，还能从哪里看出集群的变化？',
    ids: ['api-admission', 'etcd-watch', 'dns-path', 'observe-slo', 'api-storm', 'priority-chain'],
  },
  {
    id: 'storage',
    title: '数据卷与磁盘',
    goal: 'PVC 已经绑定，Pod 为什么还在等？',
    ids: ['volume-mount', 'pvc-csi', 'node-pressure', 'pvc-pending', 'mount-fail', 'disk-pressure'],
  },
];
const SYMPTOMS = [
  { id: 'all', title: '全部症状' },
  {
    id: 'connection',
    title: '请求不通或偶发超时',
    ids: ['service-selector', 'dns-delay', 'policy-deny', 'missing-rule'],
  },
  { id: 'startup', title: '新 Pod 起不来', ids: ['pending-fit', 'pull-fail', 'cri-timeout', 'cni-fail'] },
  { id: 'performance', title: '反复重启或响应变慢', ids: ['cpu-latency', 'oom-restart', 'probe-loop'] },
  {
    id: 'release',
    title: '发布或存储卡住',
    ids: ['rollout-stuck', 'pvc-pending', 'mount-fail', 'disk-pressure'],
  },
  { id: 'widespread', title: '多个服务同时失败', ids: ['api-storm', 'priority-chain'] },
];
const LAYERS = [
  ['kernel', '内核'],
  ['runtime', '运行时'],
  ['cluster', '集群'],
  ['incidents', '演练'],
];
// Selection only: a new document starts fresh; no archive or persistent storage.
const memory = { route: 'container', symptom: 'all', caseId: null };
let instance = 0;
function node(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
function add(parent, ...children) {
  parent.append(...children.filter(Boolean));
  return parent;
}
function action(label, fn, cls = '') {
  const b = node('button', `ka-ex-action ${cls}`, label);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}
function stage(item) {
  return item.group === 'incidents' || Array.isArray(item.probes) ? 'incidents' : item.group;
}
function destination(item, routeFor) {
  const hash = routeFor(item);
  return typeof hash === 'string' && hash.startsWith('#/') ? hash : '#/courses';
}
function jump(item, routeFor, cls, label) {
  const a = node('a', cls, label);
  a.href = destination(item, routeFor);
  return a;
}
function selector({ id, label, options, value, onChange }) {
  const select = node('select', 'ka-ex-select');
  select.id = id;
  options.forEach((o) => {
    const option = node('option', '', o.title);
    option.value = o.id;
    select.append(option);
  });
  select.value = value;
  select.addEventListener('change', () => onChange(select.value));
  select.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = select.selectedIndex,
      last = select.options.length - 1;
    const target = {
      ArrowDown: Math.min(last, index + 1),
      ArrowUp: Math.max(0, index - 1),
      Home: 0,
      End: last,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    if (target !== index) {
      select.selectedIndex = target;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  return add(node('div', 'ka-ex-mobile-picker'), node('label', '', label), select);
}
function arrow() {
  const n = node('span', 'ka-ex-arrow', '↗');
  n.setAttribute('aria-hidden', 'true');
  return n;
}
function liveText(text) {
  return node('p', 'ka-ex-live', text);
}
// Artwork is optional; readable links are mounted before the shared geometry loads.
let deviceModule;
function illustration(kind, key) {
  const holder = node('span', 'ka-ex-device');
  holder.setAttribute('aria-hidden', 'true');
  if (!kind) return holder;
  deviceModule ??= import('./ui/devices.js').catch(() => null);
  deviceModule.then((module) => {
    if (!module) return;
    try {
      const svg = module.device(kind, key);
      holder.append(svg);
      if (!holder.classList.contains('ka-ex-ticket-art')) {
        const box = svg.getBBox();
        if (box.width && box.height)
          svg.setAttribute('viewBox', `${box.x - 12} ${box.y - 12} ${box.width + 24} ${box.height + 24}`);
      }
      holder.classList.add('ka-ex-device-ready');
    } catch {
      /* The text link remains the complete directory entry. */
    }
  });
  return holder;
}
const ROUTE_DEVICES = {
  'ns-handles': 'bundle',
  'pid-proc': 'terminal',
  'mount-propagation': 'folder',
  'overlay-copy': 'layers',
  'root-switch': 'terminal',
  'oci-bundle': 'pod',
  'runc-life': 'engine',
  'shim-task': 'threads',
  'image-snapshot': 'registry',
  'cri-sandbox': 'pod',
  'kubelet-sync': 'control',
  'cri-timeout': 'clock',
  'veth-pair': 'network',
  'bridge-fdb': 'layers',
  'route-nat': 'terminal',
  'cni-ipam': 'registry',
  'service-path': 'service',
  'service-selector': 'pod',
  'pod-journey': 'pod',
  'controllers': 'control',
  'scheduler': 'chip',
  'probes': 'clock',
  'rollout': 'layers',
  'pending-fit': 'pod',
  'rollout-stuck': 'registry',
  'cpu-quota': 'chip',
  'memory-oom': 'memory',
  'page-cache': 'disk',
  'pids-limit': 'threads',
  'cpu-latency': 'clock',
  'oom-restart': 'pod',
  'api-admission': 'control',
  'etcd-watch': 'disk',
  'dns-path': 'network',
  'observe-slo': 'terminal',
  'api-storm': 'control',
  'priority-chain': 'layers',
  'volume-mount': 'folder',
  'pvc-csi': 'disk',
  'node-pressure': 'memory',
  'pvc-pending': 'layers',
  'mount-fail': 'pod',
  'disk-pressure': 'disk',
};
function ticketDevice(item) {
  // Only the opening question and symptom are available at this point.
  const known = `${item.title ?? ''} ${item.symptom ?? ''}`;
  if (/CPU|cpu|限流/.test(known)) return 'chip';
  if (/内存|OOM|oom/.test(known)) return 'memory';
  if (/镜像|ImagePull/.test(known)) return 'registry';
  if (/磁盘|存储|挂载|卷|PVC/.test(known)) return 'disk';
  if (/DNS|解析|网络|网卡|CNI|路由|连接|请求/.test(known)) return 'network';
  if (/API|控制面/.test(known)) return 'control';
  if (/Pod|容器|副本|重启/.test(known)) return 'pod';
  return null;
}
const NS = 'http://www.w3.org/2000/svg';
function svgNode(tag, attrs) {
  const el = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([key, value]) => el.setAttribute(key, value));
  return el;
}
function drawWire(figure) {
  const svg = figure.querySelector('.ka-ex-route-wire');
  const bounds = figure.getBoundingClientRect();
  if (!svg || !bounds.width || !bounds.height) return;
  svg.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);
  const points = [...figure.querySelectorAll('.ka-ex-device')].map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x - bounds.x + r.width / 2, y: r.y - bounds.y + r.height * 0.65 };
  });
  const paths = [];
  // Keep the turn in the outer gutter, clear of wrapped lesson titles.
  const edge = bounds.width - 1;
  points.forEach((point, index) => {
    const next = points[index + 1];
    if (!next) return;
    const turn = Math.abs(next.y - point.y) > 30;
    const d = turn
      ? `M${point.x} ${point.y} H${edge - 24} Q${edge} ${point.y} ${edge} ${point.y + 24} V${next.y - 24} Q${edge} ${next.y} ${edge - 24} ${next.y} H${next.x}`
      : `M${point.x} ${point.y} H${next.x}`;
    paths.push(svgNode('path', { d, class: 'ka-ex-wire-line' }));
    const x = turn ? edge : (point.x + next.x) / 2;
    const y = turn ? (point.y + next.y) / 2 : point.y;
    const arrow = turn ? 'M-5 -3 L0 3 L5 -3' : next.x > point.x ? 'M-3 -5 L3 0 L-3 5' : 'M3 -5 L-3 0 L3 5';
    paths.push(svgNode('path', { d: arrow, transform: `translate(${x} ${y})`, class: 'ka-ex-wire-arrow' }));
  });
  svg.replaceChildren(...paths);
}
const wireObserver =
  typeof ResizeObserver === 'function'
    ? new ResizeObserver((entries) => {
        entries.forEach(({ target }) => {
          if (!target.isConnected) wireObserver.unobserve(target);
          else drawWire(target);
        });
      })
    : null;
function routeFigure(list) {
  const figure = add(
    node('div', 'ka-ex-route-figure'),
    svgNode('svg', { class: 'ka-ex-route-wire', 'aria-hidden': 'true', focusable: 'false' }),
    list
  );
  requestAnimationFrame(() => {
    if (!figure.isConnected) return;
    drawWire(figure);
    wireObserver?.observe(figure);
  });
  return figure;
}

/** Build a self-contained directory introduction; the host retains its full catalog. */
export function buildExplorer({
  incident = false,
  catalog,
  itemComplete = () => false,
  routeFor,
  activeIds = new Set(),
}) {
  const uid = `ka-ex-${++instance}`;
  const root = node('section', `ka-explorer ${incident ? 'ka-explorer-cases' : 'ka-explorer-courses'}`);
  root.setAttribute('aria-labelledby', `${uid}-title`);
  const heading = node('header', 'ka-ex-heading');
  const total = [...catalog.values()].filter((item) => (stage(item) === 'incidents') === incident).length;
  const title = node('h1', '', incident ? '值班演练' : '课程地图');
  title.id = `${uid}-title`;
  add(
    heading,
    title,
    add(
      node('div', 'ka-ex-heading-actions'),
      action(
        `全部 ${total} ${incident ? '案' : '课'} ↓`,
        () => {
          const input = root.parentElement?.querySelector('.catalog-toolbar input');
          if (!input) return;
          input.scrollIntoView({ block: 'center', behavior: 'auto' });
          input.focus({ preventScroll: true });
        },
        'ka-ex-directory-jump'
      )
    )
  );
  const body = node('div', 'ka-ex-body');
  const aside = node('div', 'ka-ex-sidebar');
  const board = node('div', 'ka-ex-board');
  board.id = `${uid}-board`;
  const announcement = node('p', 'ka-ex-sr');
  announcement.setAttribute('role', 'status');
  announcement.setAttribute('aria-live', 'polite');
  add(root, heading, body, announcement);
  add(body, aside, board);
  if (incident) buildCases();
  else buildRoutes();
  return root;

  function buildRoutes() {
    const nav = node('div', 'ka-ex-options');
    nav.setAttribute('role', 'group');
    nav.setAttribute('aria-label', '课程主题');
    const controls = new Map();
    const mobile = selector({
      id: `${uid}-route`,
      label: '选主题',
      options: ROUTES,
      value: memory.route,
      onChange: choose,
    });
    mobile.querySelector('label').htmlFor = `${uid}-route`;
    ROUTES.forEach((route, index) => {
      const b = action('', () => choose(route.id), 'ka-ex-route-option');
      b.setAttribute('aria-controls', board.id);
      add(
        b,
        node('span', 'ka-ex-option-no', String(index + 1).padStart(2, '0')),
        node('span', 'ka-ex-option-title', route.title),
        node('span', 'ka-ex-option-count', String(route.ids.filter((id) => catalog.has(id)).length))
      );
      controls.set(route.id, b);
      nav.append(b);
    });
    add(
      aside,
      node('p', 'ka-ex-sidebar-label', '选主题'),
      nav,
      mobile,
      node('p', 'ka-ex-sidebar-note', '可以按顺序学，也可以直接选课。')
    );
    choose(memory.route, false);
    function choose(id, announce = true) {
      const route = ROUTES.find((r) => r.id === id) ?? ROUTES[0];
      memory.route = route.id;
      mobile.querySelector('select').value = route.id;
      controls.forEach((b, key) => b.setAttribute('aria-pressed', String(key === route.id)));
      const items = route.ids.filter((id) => catalog.has(id)).map((id) => catalog.get(id));
      const next = items.find((item) => !itemComplete(item.id));
      const completed = items.filter((item) => itemComplete(item.id)).length;
      const head = add(
        node('div', 'ka-ex-board-head'),
        node('span', 'ka-ex-board-label', route.title),
        node('span', 'ka-ex-board-progress', `已完成 ${completed} / ${items.length}`)
      );
      const list = node('ol', 'ka-ex-route-map');
      list.dataset.count = String(items.length);
      list.setAttribute('aria-label', `${route.title}：推荐学习顺序`);
      items.forEach((item) => {
        const complete = itemComplete(item.id),
          isNext = item === next,
          position = route.ids.indexOf(item.id) + 1;
        const li = node(
          'li',
          `ka-ex-stop ${complete ? 'ka-ex-stop-done' : ''} ${isNext ? 'ka-ex-stop-next' : ''}`
        );
        li.dataset.itemId = item.id;
        const a = jump(item, routeFor, 'ka-ex-node');
        const state = complete ? '已完成' : activeIds.has(item.id) ? '进行中' : '未开始';
        a.setAttribute('aria-label', `第 ${position} 站，${item.title}，${state}，约 ${item.minutes} 分钟`);
        if (isNext) a.setAttribute('aria-current', 'step');
        const meta = add(
          node('span', 'ka-ex-node-meta'),
          node(
            'span',
            '',
            `${LAYERS.find(([key]) => key === stage(item))?.[1] ?? '课程'} · ${item.minutes} 分钟`
          ),
          node('span', `ka-ex-node-state ${complete ? 'ka-ex-verified' : ''}`, state)
        );
        add(
          a,
          node('span', 'ka-ex-node-no', String(position).padStart(2, '0')),
          illustration(ROUTE_DEVICES[item.id] ?? 'bundle', `${uid}-${item.id}`),
          add(node('span', 'ka-ex-node-copy'), meta, node('span', 'ka-ex-node-title', item.title)),
          arrow()
        );
        li.append(a);
        list.append(li);
      });
      const target = next ?? items[0];
      const start = node('div', 'ka-ex-route-start');
      if (target) {
        const position = route.ids.indexOf(target.id) + 1;
        const isCase = stage(target) === 'incidents';
        const active = activeIds.has(target.id) && !itemComplete(target.id);
        const label = !next
          ? `回看第 ${position} 站`
          : isCase
            ? active
              ? '继续演练'
              : '进入演练'
            : `${active ? '继续' : '开始'}第 ${position} 站`;
        const entry = jump(target, routeFor, 'ka-ex-primary', `${label} →`);
        entry.dataset.itemId = target.id;
        entry.setAttribute('aria-label', `${label}：${target.title}`);
        add(
          start,
          add(
            node('div', 'ka-ex-next-copy'),
            node(
              'p',
              'ka-ex-next-meta',
              `第 ${position} 站 · ${isCase ? '演练' : '原理课'} · 约 ${target.minutes} 分钟`
            ),
            node('p', 'ka-ex-next-question', target.title)
          ),
          entry
        );
      }
      const availability =
        items.length < route.ids.length
          ? node(
              'p',
              'ka-ex-availability',
              `当前可用 ${items.length} / ${route.ids.length} 站，其余内容暂时无法打开。`
            )
          : null;
      board.replaceChildren(
        head,
        ...(target ? [start] : []),
        add(node('div', 'ka-ex-route-intro'), node('h2', 'ka-ex-route-title', route.goal)),
        ...(availability ? [availability] : []),
        items.length
          ? routeFigure(list)
          : liveText('这条路线暂时没有可用课程。可以换一个主题，或查看全部课程。')
      );
      if (announce)
        announcement.textContent = `已选择 ${route.title}，${items.length} 个可用站点，已完成 ${completed} 个。`;
    }
  }

  function buildCases() {
    const cases = [...catalog.values()]
      .filter((i) => stage(i) === 'incidents')
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
    const known = new Set(SYMPTOMS.flatMap((s) => s.ids ?? []));
    const groups = [...SYMPTOMS];
    if (cases.some((i) => !known.has(i.id)))
      groups.push({
        id: 'other',
        title: '其他症状',
        ids: cases.filter((i) => !known.has(i.id)).map((i) => i.id),
      });
    const rowsFor = (id) =>
      id === 'all' ? cases : cases.filter((i) => groups.find((g) => g.id === id)?.ids.includes(i.id));
    if (!groups.some((g) => g.id === memory.symptom)) memory.symptom = 'all';
    const controls = new Map(),
      nav = node('div', 'ka-ex-options');
    nav.setAttribute('role', 'group');
    nav.setAttribute('aria-label', '故障症状');
    const mobile = selector({
      id: `${uid}-symptom`,
      label: '选症状',
      options: groups,
      value: memory.symptom,
      onChange: choose,
    });
    mobile.querySelector('label').htmlFor = `${uid}-symptom`;
    groups.forEach((group) => {
      const b = action('', () => choose(group.id), 'ka-ex-symptom-option');
      b.setAttribute('aria-controls', board.id);
      add(
        b,
        node('span', 'ka-ex-option-title', group.title),
        node('span', 'ka-ex-option-count', String(rowsFor(group.id).length))
      );
      controls.set(group.id, b);
      nav.append(b);
    });
    add(
      aside,
      node('p', 'ka-ex-sidebar-label', '选症状'),
      nav,
      mobile,
      node('p', 'ka-ex-sidebar-note', '先选症状，再进入演练检查。')
    );
    choose(memory.symptom, false, true);
    function choose(id, announce = true, retain = false) {
      memory.symptom = id;
      mobile.querySelector('select').value = id;
      controls.forEach((b, key) => b.setAttribute('aria-pressed', String(key === id)));
      const rows = rowsFor(id);
      const ranked = [...rows].sort((a, b) => rank(a) - rank(b));
      const retained = retain && ranked.find((i) => i.id === memory.caseId);
      const selected = retained && rank(retained) === rank(ranked[0]) ? retained : ranked[0];
      memory.caseId = selected?.id ?? null;
      draw(rows, selected);
      if (announce)
        announcement.textContent = `${groups.find((g) => g.id === id)?.title}，${rows.length} 起演练。${selected ? `当前演练为 ${selected.title}` : '这一组还没有可用演练。'}`;
    }
    function rank(item) {
      return itemComplete(item.id) ? 2 : activeIds.has(item.id) ? 0 : 1;
    }
    function draw(rows, item) {
      const head = add(
        node('div', 'ka-ex-board-head'),
        node('span', 'ka-ex-board-label', groups.find((g) => g.id === memory.symptom)?.title ?? '全部症状'),
        node(
          'span',
          'ka-ex-board-progress',
          `已完成 ${rows.filter((i) => itemComplete(i.id)).length} / ${rows.length}`
        )
      );
      if (!item) {
        board.replaceChildren(head, liveText('这一组还没有可用演练。可以换一组症状，或查看全部演练。'));
        return;
      }
      const complete = itemComplete(item.id),
        active = activeIds.has(item.id) && !complete;
      const ticket = node('article', 'ka-ex-ticket');
      ticket.dataset.itemId = item.id;
      const ticketRail = add(
        node('div', 'ka-ex-ticket-rail'),
        node('span', 'ka-ex-ticket-number', `演练 ${String(cases.indexOf(item) + 1).padStart(2, '0')}`),
        node('span', 'ka-ex-ticket-state', complete ? '已完成' : active ? '进行中' : '未开始')
      );
      const title = node('h2', 'ka-ex-ticket-title', item.title);
      const summary = node(
        'p',
        'ka-ex-ticket-summary ka-ex-ticket-symptom',
        item.summary ?? '打开演练，查看故障详情。'
      );
      const meta = node(
        'p',
        'ka-ex-ticket-meta',
        `约 ${item.minutes} 分钟 · ${item.level} · ${item.source?.kind ?? '来源未提供'}`
      );
      const art = illustration(ticketDevice(item), `${uid}-ticket-${item.id}`);
      art.classList.add('ka-ex-ticket-art');
      add(
        ticket,
        add(node('div', 'ka-ex-ticket-top'), ticketRail, meta),
        add(node('div', 'ka-ex-ticket-body'), art, title, summary)
      );
      const controls = node('div', 'ka-ex-case-actions');
      const change = action(
        '换一案 ↻',
        () => {
          const pool = rows;
          const index = pool.findIndex((i) => i.id === memory.caseId);
          const next = pool[(index + 1) % pool.length];
          memory.caseId = next.id;
          draw(rows, next);
          announcement.textContent = `当前演练：${next.title}。`;
          board.querySelector('.ka-ex-shuffle')?.focus({ preventScroll: true });
        },
        'ka-ex-shuffle'
      );
      change.disabled = rows.length < 2;
      const label = active ? '继续演练' : complete ? '回看演练' : '进入演练';
      const entry = jump(item, routeFor, 'ka-ex-primary', `${label} →`);
      entry.dataset.itemId = item.id;
      entry.setAttribute('aria-label', `${label}：${item.title}`);
      add(controls, change, entry);
      const process = add(
        node('p', 'ka-ex-case-process'),
        node('span', '', '取证'),
        node('span', '', '→ 诊断'),
        node('span', '', '→ 修复'),
        node('span', '', '→ 验证')
      );
      board.replaceChildren(head, controls, ticket, process);
    }
  }
}
