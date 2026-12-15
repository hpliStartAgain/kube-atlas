// SPDX-License-Identifier: MIT
// Recommended learning order. Content and completion remain owned by the catalog.
const ROUTES = [
  {
    id: 'container',
    title: '从进程到容器',
    goal: '分清内核视角、文件系统与容器生命周期。',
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
    title: '找到真实执行的对象',
    goal: '沿容器配置、Task 与进程，核对超时之后的状态。',
    ids: ['shim-task', 'image-snapshot', 'cri-sandbox', 'kubelet-sync', 'cri-timeout'],
  },
  {
    id: 'request',
    title: '从网卡到请求',
    goal: '连接网桥、路由与 Service，再用请求验证。',
    ids: ['veth-pair', 'bridge-fdb', 'route-nat', 'cni-ipam', 'service-path', 'service-selector'],
  },
  {
    id: 'release',
    title: '发布与调度',
    goal: '从期望到就绪，找到新版本停下的位置。',
    ids: ['pod-journey', 'controllers', 'scheduler', 'probes', 'rollout', 'pending-fit', 'rollout-stuck'],
  },
  {
    id: 'resources',
    title: '资源与故障定位',
    goal: '从预算、回收和任务限额解释延迟与退出。',
    ids: ['cpu-quota', 'memory-oom', 'page-cache', 'pids-limit', 'cpu-latency', 'oom-restart'],
  },
  {
    id: 'control',
    title: '控制面与失效范围',
    goal: '区分管理 API、服务发现与业务请求的失效范围。',
    ids: ['api-admission', 'etcd-watch', 'dns-path', 'observe-slo', 'api-storm', 'priority-chain'],
  },
  {
    id: 'storage',
    title: '存储与恢复',
    goal: '辨认选择、绑定、挂载与写入各阶段的证据。',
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
  ['incidents', '值班'],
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
function routeWire(count) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'ka-ex-route-wire');
  svg.setAttribute('viewBox', '0 0 1000 200');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(ns, 'path');
  const end = count > 4 ? 875 - (count - 5) * 250 : 125 + (count - 1) * 250;
  path.setAttribute('d', count > 4 ? `M125 44 H875 V156 H${end}` : `M125 100 H${end}`);
  svg.append(path);
  return svg;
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
  const title = node('h1', '', incident ? '今天接到哪条告警？' : '想从哪一层开始？');
  title.id = `${uid}-title`;
  add(
    heading,
    add(
      node('div', ''),
      node('p', 'ka-ex-kicker', incident ? 'ON CALL / 值班演练' : 'LEARNING ATLAS / 课程地图'),
      title
    ),
    node('p', 'ka-ex-total', `${total} ${incident ? '案 · 自由取证' : '课 · 按需学习'}`)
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
    nav.setAttribute('aria-label', '学习目标');
    const controls = new Map();
    const mobile = selector({
      id: `${uid}-route`,
      label: '想掌握什么？',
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
      node('p', 'ka-ex-sidebar-label', '想掌握什么？'),
      nav,
      mobile,
      node('p', 'ka-ex-sidebar-note', '路线可随时切换，所有单元均可直接进入。')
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
        node('span', 'ka-ex-board-label', '学习顺序 →'),
        node(
          'span',
          'ka-ex-board-progress',
          items.length ? `✓ 已验证 ${completed} / ${items.length}` : '暂无可用单元'
        )
      );
      const strip = node('div', 'ka-ex-layers');
      strip.setAttribute('aria-label', '所涉层次');
      LAYERS.forEach(([key, name]) => {
        const count = items.filter((i) => stage(i) === key).length;
        const layer = node('span', `ka-ex-layer ${count ? 'ka-ex-layer-on' : ''}`, name);
        if (count) add(layer, node('span', '', String(count)));
        strip.append(layer);
      });
      const list = node('ol', 'ka-ex-route-map');
      list.setAttribute('aria-label', `${route.title}：推荐学习顺序`);
      items.forEach((item, index) => {
        const complete = itemComplete(item.id),
          isNext = item === next,
          position = route.ids.indexOf(item.id) + 1;
        const li = node(
          'li',
          `ka-ex-stop ${complete ? 'ka-ex-stop-done' : ''} ${isNext ? 'ka-ex-stop-next' : ''}`
        );
        li.dataset.itemId = item.id;
        const a = jump(item, routeFor, 'ka-ex-node');
        const state = complete ? '已验证' : isNext ? '下一课' : activeIds.has(item.id) ? '动手过' : '未开始';
        a.setAttribute('aria-label', `${position}. ${item.title}；${state}；约 ${item.minutes} 分钟`);
        const meta = add(
          node('span', 'ka-ex-node-meta'),
          node('span', '', LAYERS.find(([key]) => key === stage(item))?.[1] ?? '课程'),
          node(
            'span',
            `ka-ex-node-state ${complete ? 'ka-ex-verified' : ''}`,
            complete
              ? '✓ 已验证'
              : isNext
                ? '下一课'
                : activeIds.has(item.id)
                  ? '动手过'
                  : `${item.minutes} 分钟`
          )
        );
        add(
          a,
          node('span', 'ka-ex-node-no', String(position).padStart(2, '0')),
          add(node('span', 'ka-ex-node-copy'), meta, node('span', 'ka-ex-node-title', item.title)),
          arrow()
        );
        li.append(a);
        list.append(li);
      });
      const foot = node('div', 'ka-ex-board-foot');
      const copy = add(node('div', 'ka-ex-foot-copy'), node('p', 'ka-ex-route-goal', route.goal));
      if (items.length < route.ids.length)
        add(
          copy,
          node(
            'p',
            'ka-ex-availability',
            `当前可用 ${items.length} / ${route.ids.length} 个单元，其余内容暂不可用。`
          )
        );
      add(
        foot,
        copy,
        next
          ? jump(
              next,
              routeFor,
              'ka-ex-primary',
              `${activeIds.has(next.id) ? '继续' : '进入'}第 ${route.ids.indexOf(next.id) + 1} 课 →`
            )
          : items.length
            ? jump(
                items[0],
                routeFor,
                'ka-ex-primary',
                items.length === route.ids.length ? '整条路线已验证 · 再练 →' : '复习已验证单元 →'
              )
            : node('p', 'ka-ex-availability', '可在下方目录查找其他课程。')
      );
      board.replaceChildren(
        head,
        strip,
        items.length
          ? add(node('div', 'ka-ex-route-figure'), routeWire(items.length), list)
          : liveText('这条路线的内容暂不可用。'),
        foot
      );
      if (announce)
        announcement.textContent = `已切换到${route.title}，${items.length} 个可用单元，已验证 ${completed} 个。`;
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
      label: '遇到了什么现象？',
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
      node('p', 'ka-ex-sidebar-label', '遇到了什么现象？'),
      nav,
      mobile,
      node('p', 'ka-ex-sidebar-note', '先看症状和影响，再进入现场。下方保留全部案例。')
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
        announcement.textContent = `${groups.find((g) => g.id === id)?.title}，${rows.length} 起演练。${selected ? `当前案例为${selected.title}` : '暂无可用案例。'}`;
    }
    function rank(item) {
      return itemComplete(item.id) ? 2 : activeIds.has(item.id) ? 0 : 1;
    }
    function draw(rows, item) {
      const head = add(
        node('div', 'ka-ex-board-head'),
        node('span', 'ka-ex-board-label', '值班工单'),
        node('span', 'ka-ex-board-progress', `${rows.filter((i) => !itemComplete(i.id)).length} 案待验证`)
      );
      if (!item) {
        board.replaceChildren(head, liveText('这个症状组暂无可用案例，可换一个症状或查看下方目录。'));
        return;
      }
      const complete = itemComplete(item.id),
        active = activeIds.has(item.id) && !complete;
      const ticket = node('article', 'ka-ex-ticket');
      const ticketRail = add(
        node('div', 'ka-ex-ticket-rail'),
        node('span', 'ka-ex-ticket-number', `CASE ${String(cases.indexOf(item) + 1).padStart(2, '0')}`),
        node('span', 'ka-ex-ticket-state', complete ? '✓ 已验证 · 可重练' : active ? '调查中' : '待调查')
      );
      const title = node('h2', 'ka-ex-ticket-title', item.title);
      const symptom = node('p', 'ka-ex-ticket-symptom', item.symptom);
      const impact = add(node('div', 'ka-ex-impact'), node('span', '', '影响'), node('p', '', item.impact));
      const meta = node(
        'p',
        'ka-ex-ticket-meta',
        `约 ${item.minutes} 分钟 · ${item.level} · ${item.source?.kind ?? '来源未提供'}`
      );
      add(ticket, ticketRail, title, symptom, impact, meta);
      const foot = node('div', 'ka-ex-board-foot');
      const change = action(
        '换个案例 ↻',
        () => {
          const pending = rows.filter((i) => !itemComplete(i.id));
          const pool = pending.length > 1 ? pending : rows;
          const index = pool.findIndex((i) => i.id === memory.caseId);
          const next = pool[(index + 1) % pool.length];
          memory.caseId = next.id;
          draw(rows, next);
          announcement.textContent = `新案例为${next.title}。`;
          board.querySelector('.ka-ex-shuffle')?.focus({ preventScroll: true });
        },
        'ka-ex-shuffle'
      );
      change.disabled = rows.length < 2;
      add(
        foot,
        add(
          node('p', 'ka-ex-case-process'),
          node('span', '', '取证'),
          node('span', '', '→ 判断'),
          node('span', '', '→ 处置'),
          node('span', '', '→ 验证')
        ),
        add(
          node('div', 'ka-ex-case-actions'),
          change,
          jump(
            item,
            routeFor,
            'ka-ex-primary',
            active ? '继续调查 →' : complete ? '再次调查 →' : '接班，进入现场 →'
          )
        )
      );
      board.replaceChildren(head, ticket, foot);
    }
  }
}
