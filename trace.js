// SPDX-License-Identifier: MIT
// Evidence views only: all measurements come from the selected public record.
const known = new Set([
  'linux-pid-proc',
  'linux-cpu-quota',
  'linux-overlay-copy',
  'linux-veth-bridge',
  'linux-runc-life',
  'linux-runtime-versions',
  'k8s-service-selector',
  'k8s-service-targetport',
  'k8s-readiness',
  'k8s-pending-selector',
  'k8s-cri-task-cgroup',
  'linux-pids-count',
  'linux-memory-kinds',
  'k8s-rollout-stall',
  'linux-container-stack',
]);
const serviceIds = new Set(['k8s-service-selector', 'k8s-service-targetport', 'k8s-readiness']);
const compactIds = new Set([...serviceIds, 'k8s-rollout-stall', 'linux-container-stack']);
const stackPhases = new Map([
  ['isolation', '隔离边界'],
  ['rootfs', '文件层'],
  ['created', 'OCI create'],
  ['network', '私有桥'],
  ['normal', '正常请求'],
  ['fault', '端口中断'],
  ['recovered', '恢复请求'],
  ['cleanup', '释放资源'],
]);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const count = (value) => Number.isInteger(value) && value >= 0;
const text = (value) => (value === undefined || value === null ? '未记录' : String(value));
const numberText = (value) => (finite(value) ? String(Number(value.toFixed(6))) : '未记录');
const measured = (value, approximate) => (finite(value) && approximate ? '≈' : '') + numberText(value);
const withUnit = (value, unit, approximate = false) =>
  finite(value) ? `${measured(value, approximate)} ${unit}` : '未采集';
const boolText = (value) => (value === true ? '是' : value === false ? '否' : '未记录');

function fields(raw) {
  const result = Object.create(null);
  for (const line of raw.split('\n')) {
    const equal = line.indexOf('='),
      approximate = line.indexOf('≈');
    const at = equal > 0 ? equal : approximate;
    if (at > 0) result[line.slice(0, at).trim()] = (equal > 0 ? '' : '≈') + line.slice(at + 1).trim();
  }
  return result;
}
function numeric(value) {
  if (typeof value !== 'string' || !/^[≈~]?-?\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const n = Number(value.replace(/^[≈~]/, ''));
  return Number.isFinite(n) ? n : null;
}
function truth(value) {
  if (typeof value === 'boolean') return value;
  return /^true(?:[（(]|$)/.test(value || '') ? true : /^false(?:[（(]|$)/.test(value || '') ? false : null;
}
function quota(value) {
  const match = typeof value === 'string' && value.match(/^(\d+)\s+(\d+)$/);
  if (!match) return null;
  const budget = Number(match[1]),
    period = Number(match[2]);
  return period > 0 && Number.isSafeInteger(budget) && Number.isSafeInteger(period)
    ? { budget, period, cores: budget / period }
    : null;
}
function jsonOutput(raw) {
  try {
    const d = JSON.parse(raw);
    return object(d) ? d : null;
  } catch {
    return null;
  }
}
function rcFrom(raw) {
  const match = raw.match(/(?:^|[\s：:])rc=(-?\d+)/m);
  return match ? Number(match[1]) : null;
}
function cleanupFields(d, f) {
  const source = d || f;
  return Object.entries(source).filter(
    ([k, v]) =>
      /Remaining$|EmptyAfter$|emptyAfter$|hostOwnedMounts|hostLinksEqual|mountRemovedInsideNamespace|groupEmptyAfter/.test(
        k
      ) && ['number', 'boolean', 'string'].includes(typeof v)
  );
}
function serviceValues(d) {
  if (
    !d ||
    !count(d.selected) ||
    !count(d.available) ||
    d.available > d.selected ||
    !count(d.targetPort) ||
    !Array.isArray(d.webPods) ||
    d.webPods.length > 20 ||
    !object(d.selector)
  )
    return null;
  const pods = d.webPods
    .filter((p) => object(p) && typeof p.name === 'string')
    .map((p) => ({
      name: p.name,
      phase: typeof p.phase === 'string' ? p.phase : null,
      ready: typeof p.ready === 'boolean' ? p.ready : null,
      restarts: count(p.restarts) ? p.restarts : null,
    }));
  return {
    data: d,
    pods,
    readyPods: pods.filter((p) => p.ready === true).length,
    allPodReadinessKnown: pods.every((p) => p.ready !== null),
    request: object(d.request) ? d.request : null,
    direct: object(d.direct) ? Object.entries(d.direct).slice(0, 20) : [],
    slicePorts: Array.isArray(d.slices)
      ? [
          ...new Set(
            d.slices.flatMap((s) => (Array.isArray(s?.ports) ? s.ports.map((p) => p?.port).filter(count) : []))
          ),
        ]
      : [],
  };
}
function memorySamples(raw, index) {
  return raw.split(/(?=^阶段=)/m).flatMap((part) => {
    const values = {};
    for (const m of part.matchAll(/(?:^|[，,])\s*(anon|file|shmem|memory\.current)=(\d+)/gm))
      values[m[1]] = Number(m[2]);
    if (!Object.keys(values).length) return [];
    return [{ index, phase: part.match(/^阶段=(.+)$/m)?.[1] || `步骤 ${index + 1}`, ...values }];
  });
}
function rolloutValues(d) {
  if (
    !object(d?.deployment) ||
    !['generation', 'observedGeneration', 'desired', 'replicas', 'updated', 'ready', 'available'].every((k) =>
      count(d.deployment[k])
    )
  )
    return null;
  const sets = Array.isArray(d.replicaSets) ? d.replicaSets.filter(object).slice(0, 20) : [];
  const slices = object(d.endpointSlices) ? d.endpointSlices : null;
  const endpoints = Array.isArray(slices?.endpoints) ? slices.endpoints.filter(object).slice(0, 30) : [];
  const conditions = Array.isArray(d.deployment.conditions) ? d.deployment.conditions.filter(object) : [];
  const readyTargets = endpoints.filter((e) => e.ready === true);
  const ownershipVerified =
    slices?.ownerMatchesService === true &&
    readyTargets.length > 0 &&
    readyTargets.every(
      (e) =>
        e.targetKnownPod === true &&
        e.targetMatchesLivePod === true &&
        ['original', 'candidate'].includes(e.podRole) &&
        sets.some((s) => s.original === (e.podRole === 'original') && s.ownerMatchesDeployment === true)
    );
  return {
    data: d,
    deployment: d.deployment,
    sets,
    slices,
    endpoints,
    readyTargets,
    ownershipVerified,
    progressing: conditions.find((c) => c.type === 'Progressing') || null,
    availableCondition: conditions.find((c) => c.type === 'Available') || null,
    request: object(d.request) ? d.request : null,
  };
}

/** Pure projection. Prior steps are used only for explicitly marked comparisons. */
export function evidenceFrame(observation, index) {
  const steps = Array.isArray(observation?.steps) ? observation.steps : [];
  const step = Number.isInteger(index) && index >= 0 && index < steps.length ? steps[index] : null;
  const base = { kind: 'fallback', index, total: steps.length, data: null, fields: {}, raw: '', cleanup: [] };
  if (!step || typeof step.output !== 'string' || step.output.length > 65536) return base;
  const raw = step.output,
    d = jsonOutput(raw),
    f = fields(raw);
  Object.assign(base, { raw, fields: f, data: d, cleanup: cleanupFields(d, f) });
  if (!known.has(observation.id)) return base;
  if (observation.id === 'linux-container-stack') {
    if (!stackPhases.has(d?.phase)) return base;
    const history = steps.slice(0, index + 1).flatMap((s, i) => {
      const value = typeof s?.output === 'string' && s.output.length <= 65536 ? jsonOutput(s.output) : null;
      return stackPhases.has(value?.phase) ? [{ index: i, data: value }] : [];
    });
    return { ...base, kind: 'stack', stackHistory: history };
  }
  if (observation.id === 'k8s-rollout-stall') {
    const history = steps.slice(0, index + 1).flatMap((s, i) => {
      const sample =
        typeof s?.output === 'string' && s.output.length <= 65536 ? rolloutValues(jsonOutput(s.output)) : null;
      return sample ? [{ index: i, ...sample }] : [];
    });
    const current = rolloutValues(d);
    if (current || object(d?.independentReadback))
      return { ...base, kind: 'rollout', rolloutHistory: history, current };
    return base;
  }
  if (serviceIds.has(observation.id)) {
    base.serviceHistory = steps.slice(0, index + 1).flatMap((s, i) => {
      const value =
        typeof s?.output === 'string' && s.output.length <= 65536 ? serviceValues(jsonOutput(s.output)) : null;
      return value ? [{ index: i, ...value }] : [];
    });
  }
  const svc = serviceValues(d);
  if (svc) return { ...base, ...svc, kind: 'service' };
  if (observation.id === 'linux-pids-count') {
    const samples = steps.slice(0, index + 1).map((s, i) => {
      const v = fields(typeof s?.output === 'string' ? s.output.slice(0, 65536) : '');
      return {
        index: i,
        phase: v['阶段'] || `步骤 ${i + 1}`,
        pids: numeric(v['pids.current']),
        procs: numeric(v['cgroup.procs 行数']),
        threads: numeric(v['cgroup.threads 行数']),
        same: truth(v['进程集合与基线相同']),
        exit: numeric(v.workerExitCode),
      };
    });
    return { ...base, kind: 'pids', samples, current: samples.at(-1) };
  }
  if (observation.id === 'linux-memory-kinds') {
    const samples = steps
      .slice(0, index + 1)
      .flatMap((s, i) => memorySamples(typeof s?.output === 'string' ? s.output.slice(0, 65536) : '', i));
    return { ...base, kind: 'memory', samples, current: samples.filter((s) => s.index === index) };
  }
  if (observation.id === 'linux-cpu-quota') {
    const samples = steps.slice(0, index + 1).map((s, i) => {
      const v = fields(typeof s?.output === 'string' ? s.output.slice(0, 65536) : '');
      return {
        index: i,
        quota: quota(v['cpu.max']),
        wall: numeric(v.wallSeconds),
        user: numeric(v.userSeconds),
        wallApproximate: v.wallSeconds?.startsWith('≈') === true,
        userApproximate: v.userSeconds?.startsWith('≈') === true,
        throttled: numeric(v['Δnr_throttled']),
        throttledUsec: numeric(v['Δthrottled_usec']),
        periods: numeric(v['Δnr_periods']),
      };
    });
    return { ...base, kind: 'cpu', samples, current: samples.at(-1) };
  }
  if (observation.id === 'linux-pid-proc')
    return { ...base, kind: f.getpid ? 'pid' : base.cleanup.length ? 'cleanup' : 'fallback' };
  if (observation.id === 'linux-overlay-copy') return { ...base, kind: 'overlay' };
  if (observation.id === 'linux-veth-bridge') {
    const topology = steps
      .slice(0, index + 1)
      .map((s) => fields(typeof s?.output === 'string' ? s.output : '').path)
      .find(Boolean);
    const nodes =
      typeof topology === 'string'
        ? topology
            .split('→')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 9)
        : [];
    return { ...base, kind: 'bridge', nodes, rc: rcFrom(raw), faultPortUp: truth(f.faultPortUp) };
  }
  if (observation.id === 'linux-runc-life') {
    const states = [];
    for (const s of steps.slice(0, index + 1)) {
      const output = typeof s?.output === 'string' ? s.output : '';
      for (const match of output.matchAll(/status=(created|running|stopped)/g)) {
        if (states.at(-1) !== match[1]) states.push(match[1]);
      }
      if (/runtime list=\[\]/.test(output)) states.push('list=[]');
    }
    return { ...base, kind: 'runc', states };
  }
  if (observation.id === 'linux-runtime-versions') {
    const seen = steps
      .slice(0, index + 1)
      .map((s) => (typeof s?.output === 'string' ? s.output : ''))
      .join('\n');
    const capture = (re) => seen.match(re)?.[1] || null;
    return {
      ...base,
      kind: 'versions',
      versions: {
        runc: capture(/runc=([^；\s]+)/),
        oci: capture(/OCI spec=([^\s]+)/),
        containerd: capture(/containerd=([^\s]+)/),
        client: capture(/Client Version:\s*([^\s]+)/),
        server: capture(/Server Version:\s*([^\s]+)/),
      },
      rc: rcFrom(raw),
    };
  }
  if (base.cleanup.length) return { ...base, kind: 'cleanup' };
  if (
    observation.id === 'k8s-pending-selector' &&
    d &&
    typeof d.phase === 'string' &&
    typeof d.bound === 'boolean'
  )
    return { ...base, kind: 'pending' };
  if (observation.id === 'k8s-cri-task-cgroup' && d) return { ...base, kind: 'cri' };
  return base;
}

function node(doc, tag, cls, value) {
  const n = doc.createElement(tag);
  if (cls) n.className = 'ka-trace-' + cls;
  if (value !== undefined) n.textContent = text(value);
  return n;
}
function add(parent, tag, cls, value) {
  const n = node(parent.ownerDocument, tag, cls, value);
  parent.append(n);
  return n;
}
function section(parent, label, kind = '') {
  const el = add(parent, 'section', 'section' + (kind ? ' ka-trace-' + kind : ''));
  add(el, 'h4', 'label', label);
  return el;
}
function note(parent, value, tone = '') {
  return add(parent, 'p', 'note' + (tone ? ' ka-trace-' + tone : ''), value);
}
function metric(parent, label, value, unit = '', tone = '') {
  const box = add(parent, 'div', 'metric' + (tone ? ' ka-trace-' + tone : ''));
  add(box, 'span', 'metric-label', label);
  const line = add(box, 'div', 'metric-line');
  add(line, 'strong', 'metric-value', value);
  if (unit && value !== '未记录' && value !== '未采集' && value !== '—') add(line, 'span', 'unit', unit);
  return box;
}
function pair(parent, label, value, tone = '') {
  const row = add(parent, 'div', 'pair' + (tone ? ' ka-trace-' + tone : ''));
  add(row, 'span', 'key', label);
  add(row, 'span', 'value', value);
  return row;
}
function chip(parent, label, value, tone = '') {
  const box = add(parent, 'div', 'chip' + (tone ? ' ka-trace-' + tone : ''));
  add(box, 'strong', 'chip-label', label);
  add(box, 'span', 'chip-value', value);
  return box;
}
function flow(parent, nodes, label, tones = []) {
  const group = section(parent, label);
  const path = add(group, 'div', 'flow');
  nodes.forEach(([name, detail], i) => {
    if (i) {
      const a = add(path, 'span', 'arrow', '→');
      a.setAttribute('aria-hidden', 'true');
    }
    const box = chip(path, name, detail, tones[i] || '');
    const kinds = /procfs/.test(name)
      ? 'folder'
      : /runc|created|running|stopped|list=/.test(name)
        ? 'engine'
        : /containerd|Task|shim/.test(name)
          ? 'control'
          : /br-|host-|peer-/.test(name)
            ? 'network'
            : /Pod|container/.test(name)
              ? 'pod'
              : 'threads';
    const art = instrument(box, kinds, '', '');
    art.setAttribute('aria-hidden', 'true');
  });
  return group;
}
function request(parent, label, value, showUnknownHTTP = true) {
  if (!object(value)) return pair(parent, label, '这一步未记录');
  const rc = Number.isInteger(value.rc) ? value.rc : null;
  const block = add(
    parent,
    'div',
    'request ' + (rc === 0 ? 'ka-trace-ok' : rc !== null ? 'ka-trace-warn' : '')
  );
  add(block, 'strong', 'request-name', label);
  add(block, 'span', 'rc', rc === null ? 'rc 未记录' : `退出码 rc=${rc}`);
  if (typeof value.body === 'string') add(block, 'code', 'body', value.body || '正文为空');
  const http = Number.isInteger(value.httpStatus) ? value.httpStatus : null;
  if (http !== null || showUnknownHTTP)
    add(block, 'small', 'muted', http === null ? 'HTTP 状态码未采集' : `HTTP 状态码 ${http}`);
}

function ticks(parent, values) {
  const scale = add(parent, 'span', 'ticks');
  scale.setAttribute('aria-hidden', 'true');
  for (const value of values.slice(0, 4))
    add(
      scale,
      'span',
      'tick ' + (value === true ? 'ka-trace-filled' : value === false ? 'ka-trace-empty' : 'ka-trace-unknown'),
      value === true ? '●' : value === false ? '○' : '·'
    );
}
// Devices are optional decoration. The synchronous evidence projection also runs
// in small DOM fixtures; a failed artwork import never removes labels or values.
let artwork;
let drawingSerial = 0;
function instrument(parent, kind, label, value, tone = '') {
  const item = add(parent, 'div', 'instrument' + (tone ? ` ka-trace-${tone}` : ''));
  const art = add(item, 'div', 'instrument-art');
  art.setAttribute('aria-hidden', 'true');
  add(item, 'strong', 'instrument-name', label);
  add(item, 'span', 'instrument-reading', value);
  if (typeof parent.ownerDocument.createElementNS === 'function' && /^(https?:|file:)/.test(import.meta.url)) {
    artwork ||= import('./ui/devices.js').catch(() => null);
    artwork.then((module) => {
      if (module && art.parentNode === item && item.isConnected) {
        try {
          art.append(module.device(kind, `trace-${kind}`));
        } catch {
          /* Evidence stays readable. */
        }
      }
    });
  }
  return item;
}
function instruments(parent, entries, state = '') {
  const group = add(parent, 'div', 'instruments');
  group.dataset.state = state;
  for (const [kind, label, value, tone] of entries) instrument(group, kind, label, value, tone);
  return group;
}
function headline(parent, title, detail) {
  const header = add(parent, 'div', 'story');
  add(header, 'h3', 'story-title', title);
  if (detail) add(header, 'p', 'story-detail', detail);
  return header;
}
function disclosure(parent, title) {
  const detail = add(parent, 'details', 'details');
  add(detail, 'summary', 'details-toggle', title);
  return add(detail, 'div', 'details-body');
}
function layerDrawing(parent) {
  const doc = parent.ownerDocument;
  if (typeof doc.createElementNS !== 'function') return;
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 360 348');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('ka-trace-strata-art');
  const id = `trace-strata-${++drawingSerial}`;
  // Fixed, original geometry; observation strings are only inserted with textContent.
  const plane = (y, color, name) =>
    `<g class="ka-trace-plane-${name}" transform="translate(150 ${y})"><path d="M-121 0V12L0 74 121 12V0" fill="${color}"/><path d="M-121 0V12L0 74V61Z" fill="#12254a" opacity=".48"/><path d="M0 61V74L121 12V0Z" fill="#12254a" opacity=".26"/><path d="M-121 0L0 -61 121 0 0 61Z" fill="${color}" stroke="#d9edff" stroke-width="1.2"/><path d="M-121 0L0 -61 121 0 0 61Z" fill="url(#${id})"/><path d="M-108 0L0 -54 108 0 0 54Z" fill="none" stroke="#fff" stroke-opacity=".4" stroke-dasharray="2 5"/><path d="M122 0H158l20 ${name === 'merged' ? '-12' : name === 'lower' ? '12' : '0'}h31" stroke="${color}" fill="none" stroke-width="1.5"/><g class="ka-trace-file-mark" transform="matrix(.85 .43 -.85 .43 0 0)"><path d="M-25 -29H9L26 -12V29H-25Z" fill="#f3f8ff" stroke="#4968a6" stroke-width="1.8"/><path d="M9 -29V-12H26M-15 -2H15M-15 8H15M-15 18H6" stroke="#506da8" fill="none" stroke-width="3"/></g>${name === 'upper' ? '<g class="ka-trace-whiteout-mark" transform="scale(1 .52)"><circle r="32" fill="#69273a" stroke="#ffd4b1" stroke-width="3"/><path d="M-11 -11L11 11M-11 11L11 -11" stroke="#ffd4b1" stroke-width="6" stroke-linecap="round"/></g>' : ''}</g>`;
  svg.innerHTML = `<defs><linearGradient id="${id}" x2=".8" y2="1"><stop stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity=".05"/></linearGradient></defs><path d="M29 75V269M271 75V269" stroke="#83a3cf" stroke-dasharray="4 6" fill="none"/>${plane(265, '#4ba9a8', 'lower')}${plane(174, '#9277d8', 'upper')}${plane(83, '#608fe1', 'merged')}`;
  parent.append(svg);
}
function strata(parent, values, mode = 'copy') {
  const diagram = add(parent, 'div', 'strata');
  diagram.dataset.view = mode;
  const art = add(diagram, 'div', 'strata-geometry');
  layerDrawing(art);
  const labels = add(diagram, 'div', 'strata-labels');
  for (const [name, role, value] of values) {
    const row = add(labels, 'div', `strata-row ka-trace-strata-${name}`);
    add(row, 'span', 'strata-name', name);
    add(row, 'small', 'strata-role', role);
    add(row, 'code', 'strata-value', value);
  }
  return diagram;
}
function servicePicture(root, frame) {
  const d = frame.data;
  const rc = frame.request?.rc;
  headline(
    root,
    d.selected === 0
      ? 'Pod 与空端点，分别看它们的状态'
      : frame.allPodReadinessKnown && frame.readyPods === 0
        ? 'Pod 就绪数为零，再看请求结果'
        : Number.isInteger(rc) && rc !== 0
          ? '端点已就绪，请求仍未成功'
          : '把端点数量和请求结果放在一起看',
    `selector ${
      Object.entries(d.selector)
        .map(([k, v]) => `${k}=${text(v)}`)
        .join(', ') || '空'
    } · targetPort ${d.targetPort}`
  );
  instruments(root, [
    ['service', 'Service', `rc ${text(rc)}`, rc === 0 ? 'ok' : Number.isInteger(rc) ? 'warn' : ''],
    ['layers', 'EndpointSlice', `Ready ${d.available} / ${d.selected}`, d.available === 0 ? 'warn' : ''],
    [
      'pod',
      '工作负载',
      frame.allPodReadinessKnown ? `Ready ${frame.readyPods} / ${frame.pods.length}` : 'Ready 未采集',
      '',
    ],
  ]);
}
function stackPicture(root, frame) {
  const d = frame.data;
  if (['normal', 'fault', 'recovered'].includes(d.phase)) {
    const client = object(d.client) ? d.client : {};
    const failed = client.connected === false;
    headline(
      root,
      failed
        ? '桥端口关闭了，进程仍在运行'
        : d.phase === 'recovered'
          ? '端口恢复后，再读一次响应'
          : '请求进入容器，读到进程与文件标记',
      d.sameProcess === true ? '宿主视角的 runtime PID 与初始采样相同。' : '进程身份以本步记录为准。'
    );
    instruments(
      root,
      [
        [
          'terminal',
          '客户端',
          client.httpStatus === 0
            ? '未收到状态码'
            : count(client.httpStatus)
              ? `HTTP ${client.httpStatus}`
              : 'HTTP 未采集',
          failed ? 'warn' : client.connected === true ? 'ok' : '',
        ],
        [
          'network',
          '桥端口',
          d.bridgePortUp === true ? 'UP · 开启' : d.bridgePortUp === false ? 'DOWN · 关闭' : '未采集',
          d.bridgePortUp === false ? 'warn' : '',
        ],
        ['bundle', 'runc 容器', text(d.runtimeStatus), d.runtimeStatus === 'running' ? 'ok' : ''],
      ],
      failed ? 'interrupted' : client.connected === true ? 'connected' : ''
    );
    if (typeof client.response?.marker === 'string') {
      const marker = add(root, 'div', 'reading-strip');
      add(marker, 'span', 'key', '响应正文');
      add(marker, 'strong', 'reading-number', `PID ${text(client.response.pid)}`);
      add(marker, 'code', 'reading-marker', client.response.marker);
    } else if (failed)
      note(root, `客户端 rc=${text(client.exitCode)}。这次请求没有返回进程或文件标记。`, 'warn');
  } else if (d.phase === 'rootfs') {
    headline(root, '写入 merged，比较三层里的同一标记', 'copy_up 后，upper 保存改动，lower 保留原文。');
    strata(root, [
      ['merged', '合并视图', d.mergedMarker],
      ['upper', '可写层', d.upperMarker],
      ['lower', d.lowerReadOnly === true ? '只读下层' : '下层', d.lowerMarker],
    ]);
  } else if (d.phase === 'isolation') {
    headline(root, '先把实验放进独立的边界', '网络、挂载与父树预算在这里分别核对。');
    const zone = add(root, 'div', 'isolation');
    add(zone, 'span', 'zone-name', '外层私有 Namespace');
    instruments(zone, [
      ['network', '初始网络', Array.isArray(d.initialLinkNames) ? d.initialLinkNames.join(', ') : '未记录'],
      ['folder', '挂载传播', d.mountPropagationPrivate === true ? 'private' : '未确认'],
      ['chip', '父树任务限额', text(d.aggregateLimits?.['pids.max'])],
    ]);
  } else if (d.phase === 'created') {
    headline(root, '容器已 created，程序还没有 start', '先核对容器的隔离视角与叶组限额。');
    instruments(root, [
      ['bundle', 'OCI 容器', d.runtimeStatus],
      ['network', 'net Namespace', d.containerNetDifferentFromOuter === true ? '与外层不同' : '未确认'],
      ['memory', '容器内存限额', mib(numeric(d.containerLimits?.['memory.max']))],
    ]);
  } else if (d.phase === 'network') {
    headline(root, '私有桥把两个网络视角连起来', '桥成员与 veth 对端按实际拓扑排列。');
    instruments(root, [
      ['terminal', '客户端', '外层私有 netns'],
      ['network', 'br-lab', Array.isArray(d.bridgePorts) ? d.bridgePorts.join(', ') : '端口未记录'],
      ['bundle', '服务端', '容器 netns'],
    ]);
  } else if (d.phase === 'cleanup') {
    headline(root, '停止进程后，逐项核对资源释放', '回看前三次请求，再看控制进程退出后的独立检查。');
  }
}

function serviceMatrix(root, frame, goTo) {
  const history = frame.serviceHistory || [{ index: frame.index, ...frame }];
  const visible = history.slice(-5);
  if (!visible.length) return;
  const sectionEl = section(root, '逐次采样 · 状态与请求对照', 'comparison');
  const caption =
    history.length > 5 ? '最近 5 轮，前序采样可从步骤导航回看。' : '点列头回看这次采样，按行比较状态与请求。';
  note(sectionEl, caption, 'matrix-caption');
  const scroll = add(sectionEl, 'div', 'matrix-scroll');
  const table = add(scroll, 'table', 'matrix');
  table.style.minWidth = `${100 + visible.length * 64}px`;
  table.setAttribute('aria-label', caption);
  const head = add(table, 'thead');
  const header = add(head, 'tr');
  const key = add(header, 'th', 'matrix-key', '观察项');
  key.setAttribute('scope', 'col');
  for (const sample of visible) {
    const th = add(header, 'th', sample.index === frame.index ? 'matrix-current' : '');
    th.setAttribute('scope', 'col');
    const b = add(th, 'button', 'matrix-step', `${sample.index + 1}`);
    b.type = 'button';
    b.dataset.column = String(sample.index);
    b.setAttribute('aria-label', `查看步骤 ${sample.index + 1}`);
    b.disabled = typeof goTo !== 'function';
    if (sample.index === frame.index) b.setAttribute('aria-pressed', 'true');
    b.addEventListener('click', () => {
      if (typeof goTo === 'function') goTo(sample.index);
    });
  }
  const body = add(table, 'tbody');
  const rows = [
    ['selector', (s) => ({ value: Object.values(s.data.selector).map(text).join(',') || '空' })],
    ['targetPort', (s) => ({ value: s.data.targetPort })],
    [
      'Pod Ready',
      (s) => ({
        value: s.allPodReadinessKnown ? `${s.readyPods}/${s.pods.length}` : '—',
        ticks: s.pods.map((p) => p.ready),
      }),
    ],
    ['端点总数', (s) => ({ value: s.data.selected })],
    [
      '端点 Ready',
      (s) => ({
        value: `${s.data.available}/${s.data.selected}`,
        ticks: Array.from({ length: Math.min(4, s.data.selected) }, (_, i) => i < s.data.available),
      }),
    ],
    [
      '直连',
      (s) => {
        const values = s.direct.map(([, v]) => (object(v) && Number.isInteger(v.rc) ? v.rc === 0 : null));
        return {
          value:
            values.length && values.every((v) => v !== null)
              ? `${values.filter(Boolean).length}/${values.length}`
              : '—',
          ticks: values,
        };
      },
    ],
    [
      'Service rc',
      (s) => ({
        value: Number.isInteger(s.request?.rc) ? `${s.request.rc === 0 ? '✓' : '×'} ${s.request.rc}` : '—',
        tone: s.request?.rc === 0 ? 'ok' : Number.isInteger(s.request?.rc) ? 'warn' : '',
      }),
    ],
  ];
  for (const [label, project] of rows) {
    const tr = add(body, 'tr');
    const th = add(tr, 'th', 'matrix-key', label);
    th.setAttribute('scope', 'row');
    for (const sample of visible) {
      const value = project(sample),
        cls =
          'matrix-value' +
          (sample.index === frame.index ? ' ka-trace-matrix-current' : '') +
          (value.tone ? ` ka-trace-${value.tone}` : '');
      const cell = add(tr, 'td', cls);
      const inner = add(cell, 'span', 'matrix-cell');
      if (value.ticks?.length) ticks(inner, value.ticks);
      add(inner, 'span', 'matrix-number', value.value);
    }
  }
  note(
    sectionEl,
    '● 表示已就绪或请求成功，○ 表示未就绪或请求失败。分数显示对应数量，rc 是退出码。',
    'matrix-legend'
  );
}

function service(root, frame, goTo) {
  if (frame.kind === 'service') servicePicture(root, frame);
  serviceMatrix(root, frame, goTo);
  if (frame.kind !== 'service') return;
  const d = frame.data;
  if (frame.allPodReadinessKnown && frame.pods.length && frame.readyPods !== d.available) {
    note(
      root,
      `Pod Ready ${frame.readyPods}/${frame.pods.length}；端点 Ready ${d.available}/${d.selected}。分次读取，不能据此计算传播耗时。`,
      'warn'
    );
  } else note(root, 'Pod 与端点分次采样，各自保留实际数量。');
  const result = add(root, 'div', 'service-result');
  request(result, '这一步 · Service 正文', frame.request, false);
  const details = add(root, 'details', 'details');
  add(details, 'summary', 'details-toggle', '展开 Pod、端口与直连详情');
  const detailBody = add(details, 'div', 'details-body');
  const config = add(detailBody, 'div', 'config');
  pair(
    config,
    'Service selector',
    Object.entries(d.selector)
      .map(([k, v]) => `${k}=${text(v)}`)
      .join(', ') || '空'
  );
  pair(config, 'Service targetPort', d.targetPort);
  pair(
    config,
    'EndpointSlice 端口',
    frame.slicePorts.length ? frame.slicePorts.join(', ') : '这一步无端口记录'
  );
  const pods = add(detailBody, 'div', 'pods');
  for (const p of frame.pods) {
    const card = add(pods, 'div', 'pod');
    add(card, 'strong', 'pod-name', p.name);
    pair(card, 'phase', p.phase);
    pair(card, 'Ready', boolText(p.ready), p.ready === true ? 'ok' : p.ready === false ? 'warn' : '');
    pair(card, 'restartCount', p.restarts);
  }
  if (!frame.pods.length) note(detailBody, '这一步没有可识别的 Pod 状态。');
  for (const [name, result] of frame.direct) request(detailBody, `${name} · Pod IP 直连`, result, false);
  if (frame.request && !Number.isInteger(frame.request.httpStatus))
    note(detailBody, '这些请求没有采集 HTTP 状态码。');
}

function cpu(root, frame) {
  const c = frame.current;
  headline(
    root,
    c.quota ? `每个周期可用 ${c.quota.budget / 1000} ms CPU 时间` : '这轮只读已采集的 CPU 时间',
    '先看配额，再把用户态 CPU 时间与此前轮次比较。'
  );
  const s = section(root, '当前轮 · 配额与 CPU 时间');
  const m = add(s, 'div', 'metrics');
  metric(m, '用户态 CPU 时间', measured(c.user, c.userApproximate), 's');
  metric(m, 'CPU 限流次数', numberText(c.throttled), '次', c.throttled > 0 ? 'warn' : '');
  metric(m, 'CPU 限流时长', c.throttledUsec === null ? '未记录' : numberText(c.throttledUsec / 1000), 'ms');
  if (c.quota) {
    const q = c.quota;
    const period = section(root, '一个 CFS 周期 · 配额比例');
    const bar = add(period, 'div', 'budget');
    bar.setAttribute('role', 'img');
    bar.setAttribute(
      'aria-label',
      `每 ${q.period / 1000} ms 周期，CPU 配额 ${q.budget / 1000} ms，${numberText(q.cores)} 核`
    );
    const fill = add(bar, 'span', 'budget-fill');
    fill.style.width = `${Math.min(100, q.cores * 100)}%`;
    pair(period, 'cpu.max', `${q.budget} ${q.period}`);
    pair(period, 'CPU 时间预算 / 周期', `${q.budget / 1000} ms / ${q.period / 1000} ms`);
    pair(period, '配额折合', `${numberText(q.cores)} 核`);
    note(period, '色带表示一个周期里的 CPU 配额比例。每毫秒的实际调度过程未采集。');
  } else note(s, '这一步没有采集配额；可与此前已读轮次对照。');
  const comparison = section(root, '逐轮比较 · 用户态 CPU 时间');
  const max = Math.max(...frame.samples.map((x) => x.user ?? 0), 0.001);
  for (const sample of frame.samples) {
    const row = add(comparison, 'div', 'cpu-row' + (sample.index === frame.index ? ' ka-trace-current' : ''));
    add(row, 'strong', 'round', `第 ${sample.index + 1} 轮`);
    const track = add(row, 'div', 'time-track');
    const fill = add(track, 'span', 'time-fill');
    fill.style.width = `${Math.max(0, ((sample.user ?? 0) / max) * 100)}%`;
    add(
      row,
      'span',
      'cpu-value',
      finite(sample.user) ? `${withUnit(sample.user, 's', sample.userApproximate)} CPU` : 'CPU 时间未采集'
    );
    const budget = sample.quota
      ? `每 ${sample.quota.period / 1000} ms 可用 ${sample.quota.budget / 1000} ms`
      : '配额未采集';
    const throttle = finite(sample.throttled) ? `限流 ${sample.throttled} 次` : '限流次数未采集';
    const wall = finite(sample.wall)
      ? `墙钟 ${withUnit(sample.wall, 's', sample.wallApproximate)}`
      : '墙钟未采集';
    add(row, 'small', 'cpu-detail', `${budget} · ${throttle} · ${wall}`);
  }
  note(comparison, '用户态 CPU 时间与墙钟的采样起点不同。限流计数只记录本轮实验的增量。');
}

function pids(root, frame) {
  headline(
    root,
    `进程 ${numberText(frame.current.procs)} 个，任务 ${numberText(frame.current.pids)} 个`,
    '同一组的进程数与线程任务数分别计数。'
  );
  const comparison = section(root, '已读阶段 · 进程与任务分别计数');
  const max = Math.max(1, ...frame.samples.flatMap((s) => [s.procs || 0, s.pids || 0]));
  for (const s of frame.samples) {
    const row = add(comparison, 'div', 'resource-row' + (s.index === frame.index ? ' ka-trace-current' : ''));
    add(row, 'strong', 'resource-phase', s.phase);
    for (const [label, key, cls] of [
      ['进程', 'procs', 'process'],
      ['任务', 'pids', 'task'],
    ]) {
      const line = add(row, 'div', 'count-line');
      add(line, 'span', 'count-name', label);
      const bar = add(line, 'span', 'count-track');
      const fill = add(bar, 'span', 'count-fill ka-trace-' + cls);
      fill.style.width = `${(Math.max(0, s[key] || 0) / max) * 100}%`;
      add(line, 'span', 'count-number', s[key] === null ? '未采集' : s[key]);
    }
    const line = add(row, 'div', 'resource-foot');
    add(
      line,
      'span',
      'resource-meta',
      finite(s.threads) ? `cgroup.threads：${s.threads} 行` : '线程列表未采集'
    );
    if (s.same !== null) add(line, 'span', 'resource-meta', `进程集合与基线${s.same ? '相同' : '不同'}`);
    if (s.exit !== null) add(line, 'span', 'resource-meta', `进程退出码 ${s.exit}`);
  }
  note(
    comparison,
    'pids.current 包含线程任务，cgroup.procs 只列进程。这次读取的是没有子组的 domain 叶组，观察者在组外。'
  );
}
function mib(value) {
  if (!finite(value)) return '未采集';
  const exact = value / 1048576,
    rounded = Number(exact.toFixed(3));
  return `${rounded !== exact ? '≈' : ''}${rounded} MiB`;
}
function memory(root, frame) {
  headline(root, '内存变动记在哪一类', 'anon 与 file 共用一把刻度，组内总记账单独核对。');
  const s = section(root, '已读阶段 · memory.stat 分类比较');
  const legend = add(s, 'div', 'memory-legend');
  add(legend, 'span', 'anon-key', 'anon · 匿名页');
  add(legend, 'span', 'file-key', 'file · 文件统计');
  const max = Math.max(1, ...frame.samples.map((v) => (v.anon || 0) + (v.file || 0)));
  for (const value of frame.samples) {
    const row = add(s, 'div', 'resource-row' + (value.index === frame.index ? ' ka-trace-current' : ''));
    add(row, 'strong', 'resource-phase', value.phase);
    const bar = add(row, 'div', 'memory-track');
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `anon ${text(value.anon)} 字节；file ${text(value.file)} 字节`);
    for (const key of ['anon', 'file']) {
      const segment = add(bar, 'span', 'memory-segment ka-trace-' + key);
      segment.style.width = `${(Math.max(0, value[key] || 0) / max) * 100}%`;
    }
    const categories = add(row, 'div', 'memory-categories');
    for (const key of ['anon', 'file', 'shmem']) pair(categories, key, mib(value[key]));
    const total = add(row, 'div', 'memory-total');
    add(total, 'span', 'key', 'memory.current · 组内总记账');
    add(total, 'strong', 'value', mib(value['memory.current']));
  }
  note(
    s,
    '色段比较 anon 与 file，shmem 已包含在 file 中。memory.current 还包含其他记账，且各项分次采样，不能用两段之和推算总量。'
  );
  if (frame.current.length > 1) note(s, `这一步包含 ${frame.current.length} 次采样，按输出顺序分别保留。`);
}

function rollout(root, frame, goTo) {
  if (frame.current) {
    const c = frame.current;
    headline(
      root,
      c.progressing?.status === 'False' && c.request?.rc === 0
        ? '发布进度失败，Service 请求仍成功'
        : '分别看发布推进和服务访问',
      `generation ${c.deployment.generation} · observedGeneration ${c.deployment.observedGeneration}`
    );
    instruments(root, [
      ['control', 'Deployment', `updated ${c.deployment.updated} / 总数 ${c.deployment.replicas}`],
      ['pod', '原 ReplicaSet', `Ready ${text(c.sets.find((s) => s.original === true)?.ready)}`],
      ['pod', '候选 ReplicaSet', `Ready ${text(c.sets.find((s) => s.original === false)?.ready)}`],
    ]);
  }
  const history = frame.rolloutHistory.slice(-5);
  if (history.length) {
    const comparison = section(root, '逐次采样 · 发布进度与服务结果', 'comparison');
    const caption = '点列头回看这次采样，各行对应一个状态字段。';
    note(comparison, caption, 'matrix-caption');
    const scroll = add(comparison, 'div', 'matrix-scroll');
    const table = add(scroll, 'table', 'matrix');
    table.style.minWidth = `${108 + history.length * 68}px`;
    table.setAttribute('aria-label', caption);
    const head = add(add(table, 'thead'), 'tr');
    const key = add(head, 'th', 'matrix-key', '观察项');
    key.setAttribute('scope', 'col');
    for (const sample of history) {
      const th = add(head, 'th', sample.index === frame.index ? 'matrix-current' : '');
      th.setAttribute('scope', 'col');
      const b = add(th, 'button', 'matrix-step', sample.index + 1);
      b.type = 'button';
      b.dataset.column = String(sample.index);
      b.setAttribute('aria-label', `查看步骤 ${sample.index + 1}`);
      b.disabled = typeof goTo !== 'function';
      if (sample.index === frame.index) b.setAttribute('aria-pressed', 'true');
      b.addEventListener('click', () => {
        if (typeof goTo === 'function') goTo(sample.index);
      });
    }
    const rsReady = (s, original) => {
      const rs = s.sets.filter((r) => r.original === original);
      return rs.length
        ? rs.map((r) => (count(r.ready) && count(r.replicas) ? `${r.ready}/${r.replicas}` : '—')).join(',')
        : '—';
    };
    const ownerText = (s) => {
      if (!s.readyTargets.length) return '—';
      const roles = s.readyTargets.map((e) =>
        e.podRole === 'original' ? '原' : e.podRole === 'candidate' ? '候' : '?'
      );
      return (s.ownershipVerified ? '' : '?') + roles.join('+');
    };
    const rows = [
      ['代次/观测', (s) => `${s.deployment.generation}/${s.deployment.observedGeneration}`],
      ['期望/总数', (s) => `${s.deployment.desired}/${s.deployment.replicas}`],
      ['updated', (s) => s.deployment.updated],
      ['Ready', (s) => s.deployment.ready],
      ['available', (s) => s.deployment.available],
      ['原 RS 就绪', (s) => rsReady(s, true)],
      ['候选 RS 就绪', (s) => rsReady(s, false)],
      ['Ready 端点', (s) => (count(s.slices?.ready) ? s.slices.ready : '—')],
      ['端点归属', ownerText],
      [
        'Progressing',
        (s) => (s.progressing?.status === 'True' ? '✓ T' : s.progressing?.status === 'False' ? '× F' : '—'),
      ],
      [
        'Service rc',
        (s) => (Number.isInteger(s.request?.rc) ? `${s.request.rc === 0 ? '✓' : '×'} ${s.request.rc}` : '—'),
      ],
    ];
    const body = add(table, 'tbody');
    for (const [label, project] of rows) {
      const tr = add(body, 'tr');
      const th = add(tr, 'th', 'matrix-key', label);
      th.setAttribute('scope', 'row');
      for (const sample of history) {
        const cell = add(
          tr,
          'td',
          'matrix-value' + (sample.index === frame.index ? ' ka-trace-matrix-current' : '')
        );
        const value = project(sample);
        const span = add(cell, 'span', 'matrix-number', value);
        if (label === 'Progressing' && sample.progressing?.status === 'False')
          span.className += ' ka-trace-warn';
        if (label === 'Service rc' && sample.request?.rc === 0) span.className += ' ka-trace-ok';
      }
    }
    note(
      comparison,
      '原/候对应原始/候选 ReplicaSet，RS 就绪显示 Ready/实际副本。代次/观测对应 generation/observedGeneration。? 表示归属未核对，rc 是退出码。',
      'matrix-legend'
    );
  }
  const current = frame.current;
  if (!current) {
    const s = section(root, '这一步 · 清理与独立检查');
    const d = frame.data;
    for (const [key, label] of [
      ['namespaceRemaining', 'Namespace 残留'],
      ['ownedWorkloadsRemaining', '自有工作负载残留'],
      ['inventoryUnknownObjects', '未知对象数'],
    ])
      if (count(d[key])) pair(s, label, d[key]);
    const independent = object(d.independentReadback) ? d.independentReadback : {};
    const group = add(s, 'div', 'rollout-cleanup');
    add(group, 'h5', 'label', '独立连接的检查结果');
    for (const [key, label] of [
      ['namespaceRemaining', 'Namespace'],
      ['ownedPodsRemaining', '自有 Pod'],
      ['sandboxMetadataRemaining', 'sandbox 元数据'],
      ['sandboxReadyRemaining', 'Ready sandbox'],
      ['containerMetadataRemaining', '容器元数据'],
      ['runningContainersRemaining', '运行容器'],
      ['tasksRemaining', 'Task'],
      ['podCgroupsRemaining', 'Pod cgroup'],
    ])
      if (count(independent[key])) pair(group, label, independent[key]);
    if (Array.isArray(independent.nodeConditions))
      for (const [i, conditions] of independent.nodeConditions.entries())
        if (object(conditions)) {
          pair(group, `节点 ${i + 1} Ready`, conditions.Ready);
          for (const key of ['MemoryPressure', 'DiskPressure', 'PIDPressure'])
            if (Object.hasOwn(conditions, key)) pair(group, key, conditions[key]);
        }
    note(s, '这一步记录清理结果，不包含新的 Service 请求采样；上表保留此前已读的发布观察。');
    return;
  }
  const conditions = add(root, 'div', 'rollout-conditions');
  for (const [label, condition] of [
    ['Progressing', current.progressing],
    ['Available', current.availableCondition],
  ]) {
    const box = add(
      conditions,
      'div',
      'rollout-condition' + (condition?.status === 'False' ? ' ka-trace-warn' : '')
    );
    add(box, 'strong', 'condition-state', `${label}=${text(condition?.status)}`);
    add(box, 'code', 'condition-reason', condition?.reason);
  }
  if (current.progressing?.status === 'False' && current.request?.rc === 0)
    note(root, '进度条件已失败，请求仍成功。这两项分别描述发布推进和服务访问。', 'warn');
  const details = add(root, 'details', 'details');
  add(details, 'summary', 'details-toggle', '查看 ReplicaSet 与端点核对详情');
  const sets = add(details, 'div', 'details-body');
  const cards = add(sets, 'div', 'rollout-sets');
  for (const rs of current.sets) {
    const card = add(cards, 'div', 'rollout-set');
    add(
      card,
      'strong',
      'pod-name',
      rs.original === true ? '原 ReplicaSet' : rs.original === false ? '候选 ReplicaSet' : 'ReplicaSet'
    );
    pair(card, '期望 / 实际', `${text(rs.desired)} / ${text(rs.replicas)}`);
    pair(card, 'Ready', rs.ready);
    pair(card, '父 Deployment 已核对', boolText(rs.ownerMatchesDeployment));
    const role = rs.original === true ? 'original' : rs.original === false ? 'candidate' : null;
    const endpoints = current.endpoints.filter((e) => role !== null && e.podRole === role);
    if (endpoints.length) {
      pair(card, 'Ready 端点', `${endpoints.filter((e) => e.ready === true).length}/${endpoints.length}`);
      pair(
        card,
        '端点目标已核对',
        boolText(
          current.slices?.ownerMatchesService === true &&
            endpoints.every((e) => e.targetKnownPod === true && e.targetMatchesLivePod === true)
        )
      );
    } else pair(card, '端点角色记录', '本次未出现');
  }
  const response = add(root, 'div', 'service-result');
  request(response, '这一步 · Service 请求', current.request, false);
  const original = current.sets.find((s) => s.original === true),
    candidate = current.sets.find((s) => s.original === false);
  if (
    current.data.phase === 'recovered' &&
    original?.ownerMatchesDeployment === true &&
    candidate?.desired === 0 &&
    candidate?.replicas === 0
  )
    note(root, '恢复原模板后复用原 ReplicaSet；候选 ReplicaSet 的期望与实际副本均为 0。');
  note(root, '端点归属是控制信息；请求结果单独采样。代次已被观测与请求成功，均不能单独证明最新发布完成。');
}

function pid(root, frame) {
  const f = frame.fields;
  headline(
    root,
    truth(f.procSelfEqualsGetpid) === true
      ? `getpid=${text(f.getpid)}，procfs 视图已对应当前空间`
      : truth(f.procSelfEqualsGetpid) === false
        ? `getpid=${text(f.getpid)}，procfs 仍指向另一层视图`
        : '先核对进程编号与 procfs 视图',
    '两步来自独立进程；对比进程自身编号与挂载的 procfs。'
  );
  flow(
    root,
    [
      ['进程自身', `getpid = ${text(f.getpid)}`],
      [
        'procfs 视图',
        `self 与 getpid ${truth(f.procSelfEqualsGetpid) === true ? '一致' : truth(f.procSelfEqualsGetpid) === false ? '不一致' : '未核对'}`,
      ],
    ],
    '进程身份与挂载视图'
  );
  const checks = section(root, '当前关系');
  pair(checks, '/proc/1 与当前 PID Namespace 相同', boolText(truth(f.proc1SamePidNamespace)));
  pair(checks, '/proc/self 与 getpid 相等', boolText(truth(f.procSelfEqualsGetpid)));
  if (f.nspidBeforeRemountDepth) pair(checks, '重挂前 NSpid 层数', f.nspidBeforeRemountDepth);
  note(checks, '进程编号与 procfs 挂载视图是两项观察；切换视图不等于创建新的进程身份。');
}

function overlay(root, frame) {
  const f = frame.fields;
  if (f['upper/base.txt']?.startsWith('merged/base.txt=')) {
    headline(root, '同一次写入，沿三层核对文件', '切换文件，分别观察追加与删除留下的结果。');
    const views = add(root, 'div', 'file-views');
    views.setAttribute('role', 'group');
    views.setAttribute('aria-label', '查看本步的文件观察');
    const readout = add(root, 'div', 'file-readout');
    const buttons = [];
    const update = (mode) => {
      buttons.forEach((b, i) => {
        b.setAttribute('aria-pressed', String(i === mode));
      });
      readout.replaceChildren();
      const value = f['upper/base.txt'].slice('merged/base.txt='.length);
      if (mode === 0) {
        strata(
          readout,
          [
            ['merged', '合并视图', value],
            ['upper', '可写层', value],
            ['lower', '只读下层', f['lower/base.txt']],
          ],
          'copy'
        );
        note(readout, 'base.txt 追加后触发 copy_up。新增的 changed 出现在 upper 和 merged，lower 保留 base。');
      } else {
        strata(
          readout,
          [
            ['merged', '合并视图', f['merged/gone.txt absent'] === 'true' ? '文件不可见' : '未确认'],
            ['upper', '删除标记', f.whiteout || '未记录'],
            ['lower', '只读下层', f['lower/gone.txt present'] === 'true' ? '文件仍在' : '未确认'],
          ],
          'delete'
        );
        note(readout, 'gone.txt 从合并视图消失，lower 的同名文件仍在。这次实测以字符设备 0:0 记录 whiteout。');
      }
    };
    ['追加 · base.txt', '删除 · gone.txt'].forEach((label, i) => {
      const b = add(views, 'button', 'file-view', label);
      b.type = 'button';
      b.addEventListener('click', () => update(i));
      b.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? 1 : 1 - i;
        update(next);
        buttons[next].focus?.();
      });
      buttons.push(b);
    });
    readout.setAttribute('aria-live', 'polite');
    update(0);
    const fields = disclosure(root, '核对本步的文件字段');
    for (const [key, value] of Object.entries(f)) pair(fields, key, value);
  } else if (frame.index === 0) {
    headline(
      root,
      '先确认层序与写入位置',
      `同名文件先读到 ${text(f['same.txt'])}，upper/base.txt 的存在状态单独核对。`
    );
    strata(
      root,
      [
        ['merged', '同名文件 same.txt', f['same.txt']],
        ['upper', 'base.txt', f['upper/base.txt exists'] === 'false' ? '尚无副本' : '未确认'],
        ['lower', '层序优先命中', f['same.txt'] === 'A' ? 'lower-a' : '未确认'],
      ],
      'initial'
    );
    pair(root, 'upper 与 work 同文件系统', boolText(truth(f.upperWorkSameFilesystem)));
  } else {
    headline(root, '重挂后，合并视图读到了什么', '原输出分别记录内容恢复、层序与卸载结果。');
    strata(
      root,
      [
        ['merged', '恢复后的内容', f.restoredMergedContent],
        ['upper', '本步写入', '这一步未记录'],
        ['lower', 'same.txt 层序观察', f['same.txt']],
      ],
      'restored'
    );
  }
}

function bridge(root, frame) {
  headline(
    root,
    frame.faultPortUp === false
      ? '关闭 host-b 后，ping 未收到回包'
      : frame.rc === 0
        ? '沿原拓扑核对这一次收发'
        : '先看 veth 对端与网桥成员',
    '端口关系与这一步的请求结果分别保留。'
  );
  if (frame.nodes.length) {
    const entries = frame.nodes.map((name) => [
      name,
      name === 'br-lab'
        ? '网桥'
        : frame.faultPortUp === false && name === 'host-b'
          ? '这一步：端口关闭'
          : '拓扑端点',
    ]);
    flow(
      root,
      entries,
      frame.index === 0 ? '实验拓扑 · 端口关系' : '前序拓扑参照 · 当前请求另列',
      frame.nodes.map((n) => (frame.faultPortUp === false && n === 'host-b' ? 'warn' : ''))
    );
  }
  const s = section(root, '这一步请求与计数');
  if (frame.rc !== null) pair(s, 'ping 退出码', `rc=${frame.rc}`, frame.rc === 0 ? 'ok' : 'warn');
  const packets = frame.raw.match(/(\d+)\s*发\s*(\d+)\s*收/);
  if (packets) {
    const m = add(s, 'div', 'metrics');
    metric(m, '发送', packets[1], '次');
    metric(m, '接收', packets[2], '次');
  }
  for (const line of frame.raw.split('\n'))
    if (/Δrx=|bridgePorts=|left route/.test(line)) add(s, 'code', 'counter', line);
  if (frame.faultPortUp !== null) pair(s, '故障桥端口 UP', boolText(frame.faultPortUp));
  note(s, '连线表示端口关系。收发计数包含 ARP 等协议，不能当作逐包抓包结果。ping rc 是退出码。');
}

function runc(root, frame) {
  headline(root, `当前已观察到 ${text(frame.states.at(-1))}`, '沿 create、start、退出与 delete 的顺序读状态。');
  flow(
    root,
    frame.states.map((s) => [s, s === 'list=[]' ? '独立 state root 无对象' : '已读取的 runc 状态']),
    '已观察的生命周期顺序'
  );
  const s = section(root, '当前步骤字段');
  for (const line of frame.raw.split('\n')) if (line.trim()) add(s, 'code', 'counter', line);
  note(s, 'created、running、stopped 与删除按实际读取顺序排列。程序打印的 exitCode 与 wait 返回码需分别采集。');
}

function versions(root, frame) {
  headline(root, '二进制版本与接口版本分别核对', 'runc、containerd 与 ctr 的版本来自各自命令输出。');
  const v = frame.versions;
  flow(
    root,
    [
      ['runc', v.runc ? `二进制 ${v.runc}` : '版本未记录'],
      ['containerd', v.containerd ? `二进制 ${v.containerd}` : '版本未记录'],
    ],
    '已读二进制版本'
  );
  const s = section(root, 'ctr 客户端与服务端接口');
  pair(s, 'Client', v.client);
  pair(s, 'Server', v.server);
  if (frame.rc !== null) pair(s, '版本请求退出码', `rc=${frame.rc}`);
  if (v.oci) pair(s, 'runc 报告的 OCI spec', v.oci);
  note(s, '版本相同只说明这次接口响应，容器、Task 与 kubelet 的运行情况还需单独检查。');
}

function pending(root, frame) {
  const d = frame.data;
  headline(
    root,
    d.bound ? 'Pod 已绑定到节点' : 'Pod 在 API 中，节点尚未绑定',
    '查看 phase、绑定结果和调度条件。'
  );
  flow(
    root,
    [
      ['API Pod', d.phase],
      ['节点绑定', d.bound ? '已绑定' : '未绑定'],
    ],
    '调度状态观察',
    ['', d.bound ? 'ok' : 'warn']
  );
  const s = section(root, '当前调度条件');
  if (object(d.condition)) {
    pair(s, d.condition.type || 'condition', d.condition.status);
    pair(s, 'reason', d.condition.reason);
    if (typeof d.condition.message === 'string') note(s, d.condition.message, 'warn');
  } else note(s, '这一步没有重复输出调度条件。');
  if (Number.isInteger(d.rc)) request(s, '调度样本 → Service', d);
  note(s, '对象由 API 直接创建；重建对照使用不同 Pod UID。');
}

const criLabels = {
  containerState: '业务容器状态',
  sandboxState: 'sandbox 状态',
  podUIDMatchesContainerLabel: 'Pod UID = CRI container label',
  podUIDMatchesSandboxMetadata: 'Pod UID = sandbox metadata',
  containerIDEqualsSandboxID: '业务容器 ID = sandbox ID',
  taskStatus: 'containerd Task 状态',
  taskPIDEqualsContainerPID: 'Task PID = 容器宿主 PID',
  podContainerIDEqualsMatchedTaskID: 'Pod containerID = 匹配的 Task ID',
  shimBinary: '父 shim',
  shimArgumentMatchesSandboxID: 'shim 参数 = sandbox ID',
  shimArgumentMatchesContainerID: 'shim 参数 = 业务容器 ID',
  hierarchy: 'cgroup 层级',
};
function cri(root, frame) {
  const d = frame.data;
  headline(
    root,
    typeof d['cpu.max'] === 'string' ? '沿 cgroup 层级读到容器限额' : '用 ID 与 PID 核对运行时对象',
    '每条对应关系只取自当前步骤实际读到的字段。'
  );
  if (typeof d.containerState === 'string' || typeof d.sandboxState === 'string') {
    flow(
      root,
      [
        ['API Pod', 'Pod UID 作为核对依据'],
        ['CRI sandbox', text(d.sandboxState)],
        ['CRI container', text(d.containerState)],
      ],
      '身份关联 · 连线表示字段对应'
    );
  } else if (typeof d.taskStatus === 'string') {
    flow(
      root,
      [
        [
          'Pod containerID',
          d.podContainerIDEqualsMatchedTaskID === true ? '与 Task ID 相等' : '相等关系未记录',
        ],
        ['containerd Task', d.taskStatus],
        ['节点进程', d.taskPIDEqualsContainerPID === true ? 'PID 与容器宿主 PID 相等' : 'PID 关系未记录'],
        ['父进程 shim', text(d.shimBinary)],
      ],
      'Task 与节点进程 · 这一步关联'
    );
  }
  const s = section(root, '这一步关联与状态');
  for (const [key, label] of Object.entries(criLabels))
    if (Object.hasOwn(d, key)) {
      const value = d[key];
      pair(s, label, typeof value === 'boolean' ? (value ? '相等' : '不同') : value);
    }
  if (typeof d['cpu.max'] === 'string') {
    const q = quota(d['cpu.max']);
    const limits = section(root, '容器 cgroup v2 · 实际限额');
    const m = add(limits, 'div', 'metrics');
    if (q) metric(m, 'CPU 配额', numberText(q.cores), '核');
    const memory = numeric(d['memory.max']);
    if (memory !== null) metric(m, '内存上限', numberText(memory / 1048576), 'MiB');
    for (const key of ['cpu.max', 'memory.max', 'pids.max', 'pids.current'])
      if (Object.hasOwn(d, key)) pair(limits, key, d[key]);
    note(limits, '这里读的是容器这一层。判断整个 Pod 的任务上限，还要查上级 cgroup 和 kubelet 配置。');
  }
}
function stackLimit(parent, limits, label) {
  if (!object(limits)) return;
  const s = section(parent, label);
  const m = add(s, 'div', 'stack-limits');
  const cpu = quota(limits['cpu.max']);
  if (cpu) metric(m, 'CPU 配额', numberText(cpu.cores), '核');
  const memory = numeric(limits['memory.max']);
  if (memory !== null) metric(m, '内存上限', numberText(memory / 1048576), 'MiB');
  const pids = numeric(limits['pids.max']);
  if (pids !== null) metric(m, '任务数上限', pids, 'tasks');
  if (cpu) pair(s, 'CPU 时间 / 周期', `${cpu.budget / 1000} ms / ${cpu.period / 1000} ms`);
  if (Object.hasOwn(limits, 'memory.swap.max')) pair(s, 'memory.swap.max', limits['memory.swap.max']);
}

function stackNetwork(root, frame, data) {
  if (!Array.isArray(data?.path)) return;
  const path = data.path.filter((name) => typeof name === 'string').slice(0, 10);
  const split = path.indexOf('container-port');
  if (split < 0) return;
  const s = section(root, '私有网络 · 已采集的拓扑关系');
  const network = add(s, 'div', 'stack-network');
  const groups = [path.slice(0, split), path.slice(split)];
  groups.forEach((names, i) => {
    if (i) {
      const connector = add(network, 'div', 'stack-veth');
      const arrow = add(connector, 'span', 'stack-veth-arrow', '↔');
      arrow.setAttribute('aria-hidden', 'true');
      add(connector, 'span', 'stack-veth-label', 'veth pair');
    }
    const zone = add(network, 'div', 'stack-zone');
    add(zone, 'h5', 'label', i === 0 ? '外层私有 netns' : '容器 netns');
    const nodes = add(zone, 'div', 'stack-nodes');
    names.forEach((name, n) => {
      if (n) {
        const arrow = add(nodes, 'span', 'stack-node-arrow', '→');
        arrow.setAttribute('aria-hidden', 'true');
      }
      const down = name === 'bridge-port' && frame.data.bridgePortUp === false;
      const port = add(nodes, 'span', 'stack-node' + (down ? ' ka-trace-port-down' : ''), name);
      if (name === 'bridge-port' && typeof frame.data.bridgePortUp === 'boolean') {
        add(port, 'strong', 'stack-port-state', frame.data.bridgePortUp ? 'UP' : 'DOWN');
      }
    });
  });
  note(s, '连线只表示桥成员与 veth 对端关系。是否收到响应，查看本步请求。');
}

function stackRequestMatrix(root, frame, goTo) {
  const samples = frame.stackHistory.filter((s) => object(s.data.client));
  if (!samples.length) return;
  const comparison = section(root, '逐次请求 · 进程与链路对照', 'comparison');
  const caption = '点列头回看这次请求，按行比较端口、进程与响应。';
  note(comparison, caption, 'matrix-caption');
  const scroll = add(comparison, 'div', 'matrix-scroll');
  const table = add(scroll, 'table', 'matrix');
  table.style.minWidth = `${80 + samples.length * 62}px`;
  table.setAttribute('aria-label', caption);
  const head = add(add(table, 'thead'), 'tr');
  const key = add(head, 'th', 'matrix-key', '观察项');
  key.setAttribute('scope', 'col');
  for (const sample of samples) {
    const th = add(head, 'th', sample.index === frame.index ? 'matrix-current' : '');
    th.setAttribute('scope', 'col');
    const b = add(th, 'button', 'matrix-step', sample.index + 1);
    b.type = 'button';
    b.dataset.column = String(sample.index);
    b.setAttribute('aria-label', `查看步骤 ${sample.index + 1}`);
    b.disabled = typeof goTo !== 'function';
    if (sample.index === frame.index) b.setAttribute('aria-pressed', 'true');
    b.addEventListener('click', () => {
      if (typeof goTo === 'function') goTo(sample.index);
    });
  }
  const rows = [
    ['桥端口', (d) => (d.bridgePortUp === true ? 'UP' : d.bridgePortUp === false ? 'DOWN' : '—')],
    ['runc 状态', (d) => text(d.runtimeStatus)],
    ['宿主 PID 相同', (d) => boolText(d.sameProcess)],
    ['客户端 rc', (d) => (Number.isInteger(d.client.exitCode) ? d.client.exitCode : '—')],
    [
      'HTTP 状态',
      (d) => (d.client.httpStatus === 0 ? '未收到' : count(d.client.httpStatus) ? d.client.httpStatus : '—'),
    ],
    ['响应 PID', (d) => (count(d.client.response?.pid) ? d.client.response.pid : '—')],
  ];
  const body = add(table, 'tbody');
  for (const [label, project] of rows) {
    const tr = add(body, 'tr');
    const th = add(tr, 'th', 'matrix-key', label);
    th.setAttribute('scope', 'row');
    for (const sample of samples) {
      const cell = add(tr, 'td', sample.index === frame.index ? 'matrix-current' : '');
      const span = add(cell, 'span', 'matrix-number', project(sample.data));
      if (sample.data.client.exitCode !== 0 && ['客户端 rc', 'HTTP 状态'].includes(label))
        span.className += ' ka-trace-warn';
    }
  }
  note(
    comparison,
    'sameProcess 比较宿主视角的 runtime PID，响应 PID 是容器内编号。核对是否为同一进程，要看前一项。',
    'matrix-legend'
  );
}

function stack(root, frame, goTo) {
  const d = frame.data;
  stackPicture(root, frame);
  if (frame.navigation) {
    const trail = add(root, 'nav', 'stack-trail');
    trail.setAttribute('aria-label', '已观察的装配阶段');
    for (const sample of frame.stackHistory) {
      const b = add(
        trail,
        'button',
        'stack-stage',
        `${sample.index + 1} · ${stackPhases.get(sample.data.phase)}`
      );
      b.type = 'button';
      b.dataset.assembly = String(sample.index);
      b.disabled = typeof goTo !== 'function';
      if (sample.index === frame.index) b.setAttribute('aria-current', 'step');
      b.addEventListener('click', () => {
        if (typeof goTo === 'function') goTo(sample.index);
      });
    }
  }
  if (d.phase === 'isolation') {
    const s = section(root, '先验证外层隔离域');
    for (const [key, label] of [
      ['outerNetDifferentFromHost', '外层 net 与宿主不同'],
      ['outerMountDifferentFromHost', '外层 mount 与宿主不同'],
      ['initialOnlyLoopback', '初始网络仅有 loopback'],
      ['mountPropagationPrivate', '挂载传播为 private'],
    ])
      pair(s, label, boolText(d[key]));
    if (Array.isArray(d.initialLinkNames)) pair(s, '初始链路', d.initialLinkNames.join(', '));
    stackLimit(root, d.aggregateLimits, '父树预算 · 工作负载共同受限');
    return;
  }
  if (d.phase === 'rootfs') {
    const s = section(root, '下层写保护与合并视图');
    pair(s, 'lower 实际只读', boolText(d.lowerReadOnly));
    note(s, '修改合并视图形成 upper 副本，lower 仍保留原标记。容器稍后从 merged 读取文件。');
    return;
  }
  if (d.phase === 'created') {
    const s = section(root, 'OCI create · 程序尚未 start');
    pair(s, 'runc 状态', d.runtimeStatus);
    for (const [key, label] of [
      ['containerNetDifferentFromOuter', '容器 net 与外层不同'],
      ['containerNetDifferentFromHost', '容器 net 与宿主不同'],
      ['containerMountDifferentFromOuter', '容器 mount 与外层不同'],
      ['containerPidNamespaceDifferent', 'PID Namespace 对照不同'],
      ['containerCgroupNamespaceDifferent', 'cgroup Namespace 对照不同'],
    ])
      pair(s, label, boolText(d[key]));
    stackLimit(root, d.containerLimits, '容器叶组限额 · 仍受父树预算约束');
    return;
  }
  const network = frame.stackHistory.find((s) => s.data.phase === 'network')?.data;
  if (d.phase === 'network') {
    stackNetwork(root, frame, d);
    const s = section(root, '私有桥与路由观察');
    if (Array.isArray(d.bridgePorts)) pair(s, '桥成员端口', d.bridgePorts.join(', '));
    pair(s, '外层存在默认路由', boolText(d.outerHasDefaultRoute));
    pair(s, '容器存在默认路由', boolText(d.containerHasDefaultRoute));
    pair(s, '客户端所处网络与宿主不同', boolText(d.clientNetworkDifferentFromHost));
    return;
  }
  if (d.phase === 'cleanup') {
    stackRequestMatrix(root, frame, goTo);
    const s = section(root, '运行时、挂载与私有链路释放');
    pair(s, '停止前 runc 状态', d.runtimeStatusBeforeStop);
    pair(s, 'delete 前已 stopped', boolText(d.stoppedBeforeDelete));
    pair(s, 'runc delete 退出码', d.deleteExitCode);
    for (const [key, label] of [
      ['stateAbsent', '独立 state 已不存在'],
      ['runtimeListEmpty', '独立 runtime list 为空'],
      ['containerCgroupAbsent', '容器 cgroup 已消失'],
      ['privateLinksOnlyLoopback', '私有网络仅剩 lo'],
      ['overlayUnmounted', 'OverlayFS 已卸载'],
      ['lowerUnmounted', 'lower 已卸载'],
    ])
      pair(s, label, boolText(d[key]));
    const independent = section(root, '独立只读复核 · 控制进程退出后');
    for (const [key, label] of [
      ['aggregateCgroupAbsent', '自有父树 cgroup 已消失'],
      ['directoryAbsent', '唯一目录已消失'],
      ['hostNetworkLinksSame', '宿主网卡与基线一致'],
      ['hostNetworkRoutesSame', '宿主路由与基线一致'],
      ['hostRootMountSame', '宿主根挂载与基线一致'],
      ['protectedServicesSame', '保护服务状态一致'],
      ['nodeConditionsSame', '节点条件一致'],
      ['protectedHttpSame', '保护 HTTP 结果一致'],
    ])
      pair(independent, label, boolText(d[key]));
    if (count(d.hostOwnedMounts)) pair(independent, '宿主相关挂载残留', d.hostOwnedMounts);
    note(
      independent,
      '本次清理没有新的容器请求采样；上表是此前三次请求。delete 退出码不代表服务进程的 wait 退出码。'
    );
    return;
  }
  stackRequestMatrix(root, frame, goTo);
  root = disclosure(root, '核对网络、进程与响应字段');
  stackNetwork(root, frame, network);
  const client = object(d.client) ? d.client : {};
  const s = section(root, '当前请求 · 进程存活与访问结果分开');
  pair(s, 'runc 状态', d.runtimeStatus);
  pair(s, '宿主 PID 与初始 runtime PID 相同', boolText(d.sameProcess));
  pair(s, '桥端口 UP', boolText(d.bridgePortUp));
  pair(s, '客户端退出码', client.exitCode);
  pair(s, '取得 HTTP 响应', boolText(client.connected));
  pair(s, 'HTTP 状态', client.httpStatus === 0 ? '未收到状态码' : client.httpStatus);
  if (typeof client.error === 'string') note(s, client.error, 'warn');
  if (object(client.response)) {
    const response = client.response;
    pair(s, '响应 marker', response.marker);
    const merged = frame.stackHistory.find((sample) => sample.data.phase === 'rootfs')?.data.mergedMarker;
    if (typeof response.marker === 'string' && typeof merged === 'string')
      pair(s, '与已读 merged marker 一致', boolText(response.marker === merged));
    const details = add(root, 'details', 'details');
    add(details, 'summary', 'details-toggle', '查看响应中的进程身份、只读挂载与限额');
    const body = add(details, 'div', 'details-body');
    for (const [key, label] of [
      ['pid', '容器内 PID'],
      ['ppid', '容器内 PPid'],
      ['uid', 'UID'],
      ['gid', 'GID'],
      ['capEff', '有效能力 CapEff'],
      ['noNewPrivs', 'NoNewPrivs'],
      ['seccomp', 'Seccomp'],
      ['rootReadOnly', '根挂载实际只读'],
      ['cgroupReadOnly', '本容器 cgroup 挂载只读'],
    ])
      pair(body, label, typeof response[key] === 'boolean' ? boolText(response[key]) : response[key]);
    stackLimit(body, response.cgroupLimits, '响应中的本容器限额');
    note(
      body,
      '容器内 PID 1 与宿主视角 sameProcess 分别记录。这个固定程序的 Seccomp=0，未启用 User Namespace。'
    );
  }
}

function cleanup(root, frame) {
  if (frame.kind === 'cleanup') headline(root, '回收之后，再数一次残留', '各项结果只覆盖本次实验记录的对象。');
  const s = section(root, '这一步回收结果');
  const labels = {
    namespaceRemaining: 'Namespace 残留',
    podsRemaining: 'Pod 残留',
    servicesRemaining: 'Service 残留',
    ownTaskRemaining: '自有 Task 残留',
    ownCgroupRemaining: '自有 cgroup 存在',
    allAttemptSandboxesRemaining: '本次 sandbox 残留',
    allAttemptContainerMetadataRemaining: '本次容器 metadata 残留',
  };
  for (const [key, value] of frame.cleanup)
    pair(s, labels[key] || key, typeof value === 'boolean' ? boolText(value) : value);
  note(s, '只显示这次观察中已经记录的回收结果。');
}

const render = {
  service,
  cpu,
  pid,
  overlay,
  bridge,
  runc,
  versions,
  pending,
  cri,
  cleanup,
  pids,
  memory,
  rollout,
  stack,
};

/** Mount synchronously into an empty host. The page owns selection and persistence. */
export function mountTrace(el, observation, index, goTo, options = {}) {
  if (!el?.ownerDocument || typeof el.replaceChildren !== 'function') return () => {};
  const frame = evidenceFrame(observation, index);
  const externalNavigation = el.closest?.('article')?.querySelector?.('.observation-steps');
  frame.navigation = options.navigation !== false && !externalNavigation;
  if (typeof goTo === 'function') {
    const navigate = goTo;
    goTo = (destination) => {
      const active = el.ownerDocument.activeElement;
      const restore = el.contains?.(active) && active?.matches?.('button');
      const key =
        active?.dataset?.column !== undefined
          ? 'column'
          : active?.dataset?.assembly !== undefined
            ? 'assembly'
            : 'step';
      navigate(destination);
      if (restore && el.isConnected) {
        const next =
          el.querySelector?.(`[data-${key}="${destination}"]`) ||
          el.querySelector?.('.ka-trace-stages button:not(:disabled)');
        next?.focus({ preventScroll: true });
      }
    };
  }
  const root = node(el.ownerDocument, 'div', 'root');
  root.classList.add('ka-trace');
  root.dataset.kind = frame.kind;
  root.setAttribute('aria-label', '当前步骤的实测读图');
  const head = add(root, 'div', 'head');
  add(head, 'span', 'badge', '实测读图');
  if (observation?.date) add(head, 'span', 'sample-date', observation.date);
  add(
    head,
    'span',
    'position',
    Number.isInteger(index) && index >= 0 && index < frame.total
      ? `${index + 1} / ${frame.total}`
      : '步骤不可用'
  );
  if (frame.total > 1 && frame.navigation) {
    const nav = add(root, 'nav', 'stages');
    nav.setAttribute('aria-label', '切换实测步骤');
    const compact = compactIds.has(observation?.id);
    const destinations = compact
      ? [index - 1, index + 1].filter((i) => i >= 0 && i < frame.total)
      : Array.from({ length: frame.total }, (_, i) => i);
    for (const i of destinations) {
      const b = add(nav, 'button', 'stage', compact ? (i < index ? '← 上一步' : '下一步 →') : `步骤 ${i + 1}`);
      b.type = 'button';
      b.dataset.step = String(i);
      if (!compact && i === index) b.setAttribute('aria-current', 'step');
      b.disabled = typeof goTo !== 'function';
      b.addEventListener('click', () => {
        if (typeof goTo === 'function') goTo(i);
      });
      b.addEventListener('keydown', (e) => {
        if (typeof goTo !== 'function' || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? frame.total - 1
              : (i + (e.key === 'ArrowRight' ? 1 : -1) + frame.total) % frame.total;
        goTo(next);
      });
    }
  }
  const body = add(root, 'div', 'canvas');
  try {
    if (render[frame.kind]) {
      if (frame.kind === 'service') service(body, frame, goTo);
      else if (frame.kind === 'rollout') rollout(body, frame, goTo);
      else if (frame.kind === 'stack') stack(body, frame, goTo);
      else {
        if (frame.serviceHistory?.length) serviceMatrix(body, frame, goTo);
        render[frame.kind](body, frame);
      }
      if (frame.cleanup.length && !['cleanup', 'rollout', 'stack'].includes(frame.kind)) cleanup(body, frame);
    } else note(body, '本步骤保留原始证据，请在下方查看命令与输出。');
  } catch {
    body.replaceChildren();
    note(body, '当前字段无法完整读图，请以下方原始输出为准。');
  }
  el.replaceChildren(root);
  for (const scroll of root.querySelectorAll?.('.ka-trace-matrix-scroll') || []) {
    const current = scroll.querySelector('thead .ka-trace-matrix-current');
    if (current)
      scroll.scrollLeft = Math.max(
        0,
        current.getBoundingClientRect().right - scroll.getBoundingClientRect().right
      );
  }
  return () => {
    if (root.parentNode === el) root.remove();
  };
}
