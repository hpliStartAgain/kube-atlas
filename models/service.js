// Service 路径模型：selector、EndpointSlice、节点转发规则与请求结果。
// 演练中按证据分层：只显示已执行检查得到的事实，推断单独标注，节点转发规则没有对应检查。
// 揭示、模型对照或课程条目中按全部条件推演。
import { h, oneOf, legend, matchFocus } from './core.js';
import { lessonDiagram, lessonFrameOf, lessonLegend } from './journey.js';

// 与公开课程 content/incidents/service-selector.json 一致的对象、地址和节点。
const NS = 'atlas-lab';
const HOST = `atlas-web.${NS}.svc.cluster.local`;
const CLUSTER_IP = '203.0.113.40';
const SLICE = 'atlas-web-7xk2p';
const CLIENT = { name: 'client', ip: '198.51.100.12', node: 'node-a', labels: 'run=client' };
const PODS = [
  { name: 'web-a', ip: '198.51.100.21', node: 'node-a' },
  { name: 'web-b', ip: '198.51.100.37', node: 'node-b' },
];
const COURSE_IDENTITY = {
  vip: '198.51.100.21',
  pods: [
    { name: 'web-a', ip: '192.0.2.11', node: 'node-1' },
    { name: 'web-b', ip: '192.0.2.12', node: 'node-1' },
  ],
};
const FAIL = `curl: (7) Failed to connect to ${HOST} port 80 after 2 ms: Couldn't connect to server\ncommand terminated with exit code 7`;

function pick(v, allowed, dflt) {
  return allowed.includes(v) ? v : dflt;
}

// ready 表示两个 Pod 中已就绪的数量；与实测一致，减少时 web-a 先失去就绪。
function readyOf(index, ready) {
  return ready === 2 || (ready === 1 && index === 1);
}

// kubectl 默认表格：列宽取最长单元格，列间 3 个空格，末列不补齐。
function table(rows) {
  const width = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  return rows
    .map((r) => r.map((cell, c) => (c === r.length - 1 ? cell : cell.padEnd(width[c] + 3))).join(''))
    .join('\n');
}

export function serviceSnapshot(values = {}, fixed = false) {
  const v = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
  const selector = pick(v.selector, ['api', 'web'], fixed ? 'web' : 'api');
  const targetPort = pick(v.targetPort, [8080, 80], 8080);
  const ready = pick(v.ready, [0, 1, 2], 2);
  const selected = selector === 'web' ? 2 : 0;
  const available = selected ? ready : 0;
  const reachable = available > 0 && targetPort === 8080;
  const age = fixed ? '19m' : '16m';

  const pods = table([
    ['NAME', 'READY', 'STATUS', 'RESTARTS', 'AGE', 'IP', 'NODE', 'NOMINATED NODE', 'READINESS GATES', 'LABELS'],
    [CLIENT.name, '1/1', 'Running', '0', age, CLIENT.ip, CLIENT.node, '<none>', '<none>', CLIENT.labels],
    ...PODS.map((p, i) => [
      p.name,
      readyOf(i, ready) ? '1/1' : '0/1',
      'Running',
      '0',
      age,
      p.ip,
      p.node,
      '<none>',
      '<none>',
      'app=web',
    ]),
  ]);

  // describe 的 Endpoints 只列出就绪端点。
  const readyEps = selected ? PODS.filter((p, i) => readyOf(i, ready)).map((p) => `${p.ip}:${targetPort}`) : [];
  const field = (k, val) => `${`${k}:`.padEnd(26)}${val}`;
  const svc = [
    field('Name', 'atlas-web'),
    field('Namespace', NS),
    field('Labels', '<none>'),
    field('Annotations', '<none>'),
    field('Selector', `app=${selector}`),
    field('Type', 'ClusterIP'),
    field('IP Family Policy', 'SingleStack'),
    field('IP Families', 'IPv4'),
    field('IP', CLUSTER_IP),
    field('IPs', CLUSTER_IP),
    field('Port', 'http  80/TCP'),
    field('TargetPort', `${targetPort}/TCP`),
    field('Endpoints', readyEps.length ? readyEps.join(',') : '<none>'),
    field('Session Affinity', 'None'),
    field('Internal Traffic Policy', 'Cluster'),
    field('Events', '<none>'),
  ].join('\n');

  // 默认表格的 ENDPOINTS 列出所有端点地址，不区分就绪。
  const slice = table([
    ['NAME', 'ADDRESSTYPE', 'PORTS', 'ENDPOINTS', 'AGE'],
    [
      SLICE,
      'IPv4',
      selected ? String(targetPort) : '<unset>',
      selected ? PODS.map((p) => p.ip).join(',') : '<unset>',
      age,
    ],
  ]);

  // 实测中就绪变化不影响直连，进程始终在 8080 提供服务。
  const direct = PODS.map((p) => `atlas-${p.name}`).join('\n');
  const request = reachable ? 'atlas-web-b' : FAIL;

  return {
    selector,
    targetPort,
    ready,
    selected,
    available,
    reachable,
    outputs: { pods, svc, slice, direct, request },
  };
}

export function serviceLessonFrame(index, item) {
  const r = (k, label, value, tone = 'blue') => ({ k, label, value, tone });
  const selector = index === 1 ? 'api' : 'web';
  const port = index === 3 ? 80 : 8080;
  const healthy = selector === 'web' && port === 8080;
  const captions = [
    '这一步查到了两个就绪 Pod，经 Service 收到 atlas-web-a，地址按课文映射。可调模型另用一组文档保留地址。只看一次返回正文，不能判断后端数量。',
    'selector 改成 app=api 后，端点为空，经 Service 失败，直连却成功，两个 Pod 仍 Ready。图中只显示这一步的采样，不估算控制面收敛延迟。',
    '修回 selector 后，重新查到了两个就绪端点，这次请求返回 atlas-web-a。只看这个正文，不能说可用后端只有一个。',
    'targetPort=80 时，两个端点仍 Ready，进程却监听 8080。这一步经 Service 失败，直连成功。',
    'targetPort 恢复 8080 后，重新核对端点和端口，请求返回 atlas-web-b。',
    '这一步的节点侧规则是教学样例，未在现场采集，图中选择 iptables 分支。实际 kube-proxy mode 要查配置，此前请求成功还不能确定它。',
  ];
  const common = [
    r('pods', '课堂 Pod 地址 / 节点', 'web-a 192.0.2.11；web-b 192.0.2.12；node-1', 'green'),
    r('service', '课堂 Service', `198.51.100.21:80；selector app=${selector}`),
    r(
      'slice',
      'EndpointSlice',
      selector === 'api' ? 'endpoints []（空）' : `web-a(ready=true), web-b(ready=true)；ports ${port}/TCP`,
      selector === 'api' ? 'red' : 'green'
    ),
  ];
  const frames = captions.map((caption, i) => ({
    values: { selector: i === 1 ? 'api' : 'web', targetPort: i === 3 ? 80 : 8080, ready: 2 },
    caption,
    schematic: i === 5,
    readouts:
      i === 5
        ? [
            r('mode', 'kube-proxy mode', '以实际配置为准：iptables / ipvs / nftables'),
            r('rules', 'iptables 教学规则', 'KUBE-SVC-* 概率 DNAT → 192.0.2.11:8080 / 192.0.2.12:8080'),
            r('scope', '节点侧采集范围', '教学推演，未在现场采集', 'amber'),
          ]
        : [
            ...common,
            r(
              'request',
              '经 Service 请求',
              healthy ? (i === 4 ? 'atlas-web-b' : 'atlas-web-a') : 'curl: (7) Failed to connect',
              healthy ? 'green' : 'red'
            ),
            ...([1, 3].includes(i) ? [r('direct', '直连 192.0.2.11:8080', 'atlas-web-a', 'green')] : []),
          ],
  }));
  return lessonFrameOf(index, item, 'service-path', frames);
}

const FOCUS_KEYS = {
  svc: ['service', 'svc', 'selector', '服务定义'],
  slice: ['endpoint', '端点', 'slice'],
  rules: ['proxy', 'iptables', 'ipvs', 'nft', '规则', 'clusterip', '转发'],
  client: ['客户端', 'client', 'curl', '请求'],
  pods: ['pod', 'web-a', 'web-b', '后端', '实例'],
};

// ---------- 证据分层 ----------

// 演练：从当前现场快照与已执行检查得到事实和推断；任何字段缺证据时为 null。
export function sceneView(snap, k) {
  const F = {
    request: k.request ? { ok: snap.reachable, body: snap.reachable ? snap.outputs.request : '' } : null,
    svc: k.svc ? { selector: snap.selector, targetPort: snap.targetPort, readyEps: snap.available } : null,
    slice: k.slice ? { port: snap.selected ? snap.targetPort : null, addrs: snap.selected } : null,
    pods: k.pods ? PODS.map((p, i) => readyOf(i, snap.ready)) : null,
    direct: Boolean(k.direct),
  };
  const I = {};
  // 匹配：selector 与标签比对，或 EndpointSlice 是否列出地址。
  if (F.svc && F.pods) I.match = { n: snap.selected, how: `app=${snap.selector} 对比标签` };
  else if (F.slice) I.match = { n: F.slice.addrs, how: '据 EndpointSlice' };
  // 就绪端点：describe 直接给出；或匹配结果加 Pod 就绪。
  if (F.svc) I.ready = { n: F.svc.readyEps, how: '据 describe' };
  else if (I.match && F.pods)
    I.ready = { n: I.match.n ? F.pods.filter(Boolean).length : 0, how: '据匹配与就绪' };
  else if (I.match && I.match.n === 0) I.ready = { n: 0, how: '无匹配 Pod' };
  // 每个 Pod 是否为就绪端点。
  I.legs = PODS.map((p, i) => {
    if (F.svc) return snap.selected > 0 && readyOf(i, snap.ready);
    if (I.match && I.match.n === 0) return false;
    if (I.match && F.pods) return F.pods[i];
    return null;
  });
  const port = F.svc ? F.svc.targetPort : F.slice && F.slice.port;
  if (I.ready) I.rules = I.ready.n === 0 ? { none: true } : port ? { port } : null;
  return { F, I };
}

// ---------- 绘图 ----------

const PURPLE = 'purple';

function nodeText(mode, snap, ev, narrow, identity) {
  const full = mode !== 'scene';
  const { F, I } = ev || { F: {}, I: {} };
  const out = {};

  // Service 定义
  if (full || F.svc) {
    const n = full ? snap.available : F.svc.readyEps;
    out.svc = {
      tone: full ? (snap.selected ? 'blue' : 'red') : 'blue',
      sub: [
        `selector app=${snap.selector}`,
        `80 → ${snap.targetPort}/TCP`,
        `Endpoints ${n ? `${n} 个` : '<none>'}`,
      ],
    };
  } else out.svc = { tone: 'unknown', sub: ['定义未查'] };

  // EndpointSlice
  if (full || F.slice) {
    const has = snap.selected > 0;
    let tone = has ? 'blue' : 'red';
    if (full && has) tone = snap.available === 0 ? 'amber' : 'green';
    out.slice = {
      tone,
      sub: has
        ? [
            `PORTS ${snap.targetPort}`,
            full ? `就绪 ${snap.available} / ${snap.selected}` : `ENDPOINTS ${snap.selected} 个地址`,
          ]
        : ['PORTS <unset>', 'ENDPOINTS <unset>'],
    };
  } else out.slice = { tone: 'unknown', sub: ['未查'] };

  // 匹配
  if (full) out.match = { tone: snap.selected ? 'green' : 'red', t: `匹配 ${snap.selected}` };
  else if (I.match) out.match = { tone: PURPLE, t: `匹配 ${I.match.n}` };

  // 节点转发规则：没有对应检查，演练中只能推断。
  if (full) {
    out.rules =
      snap.available === 0
        ? { tone: 'red', sub: narrow ? ['无就绪端点', '拒绝连接'] : ['无就绪端点', 'iptables 模式下拒绝连接'] }
        : { tone: 'gray', sub: [`DNAT → Pod:${snap.targetPort}`, `${snap.available} 个就绪端点`] };
  } else if (I.rules && I.rules.none)
    out.rules = {
      tone: PURPLE,
      sub: narrow ? ['推断：', '无后端可转发'] : ['推断：无后端可转发', '没有直接检查'],
    };
  else if (I.rules)
    out.rules = {
      tone: PURPLE,
      sub: narrow
        ? ['推断：', `DNAT → :${I.rules.port}`]
        : [`推断：DNAT → Pod:${I.rules.port}`, '没有直接检查'],
    };
  else out.rules = { tone: 'unknown', sub: ['没有直接检查'] };

  // 客户端：请求症状
  const response = mode === 'lesson' ? snap.outputs.request : 'atlas-web-b';
  const short = narrow ? response.replace(/^atlas-/, '') : response;
  if (full)
    out.client = {
      tone: snap.reachable ? 'green' : 'red',
      sub: [narrow ? 'curl :80' : 'curl atlas-web:80', snap.reachable ? `返回 ${short}` : '(7) 连接失败'],
    };
  else if (F.request)
    out.client = {
      tone: F.request.ok ? 'green' : 'red',
      sub: [narrow ? 'curl :80' : 'curl atlas-web:80', F.request.ok ? `返回 ${short}` : '(7) 连接失败'],
    };
  else out.client = { tone: 'gray', sub: [narrow ? 'curl :80' : 'curl atlas-web:80', '结果未查'] };

  // Pod：标签、就绪、地址；监听只来自直连检查（全量推演时为模型假设）。
  out.pods = identity.pods.map((p, i) => {
    const r = readyOf(i, snap.ready);
    const known = full || F.pods;
    const listen = full ? '监听 :8080' : F.direct ? '直连 :8080 有正文' : null;
    if (!known) {
      return {
        tone: F.direct ? 'gray' : 'unknown',
        sub: narrow ? ['标签未查', '就绪未查', listen] : ['标签与就绪未查', listen],
      };
    }
    const st = r ? '1/1 Ready' : '0/1 未就绪';
    return {
      tone: r ? 'green' : 'amber',
      sub: narrow ? ['app=web', st, p.ip, listen] : [`app=web · ${st}`, `${p.ip} · ${p.node}`, listen],
    };
  });

  // 转发分支
  out.legs = identity.pods.map((p, i) => {
    if (full) {
      if (snap.available === 0 || !readyOf(i, snap.ready)) return 'none';
      return snap.targetPort === 8080 ? 'ok' : 'refused';
    }
    if (I.legs[i] === true && I.rules && I.rules.port) return 'inferred';
    if (I.legs[i] === false) return 'none';
    return 'unknown';
  });
  out.reject = full && snap.available === 0;
  return out;
}

function ariaLabel(mode, snap, ev) {
  if (mode !== 'scene') {
    const pre = mode === 'model' ? '模型推演' : '完整条件';
    return `Service 请求路径，${pre}：selector app=${snap.selector}，targetPort ${snap.targetPort}，匹配 ${snap.selected} 个 Pod，就绪端点 ${snap.available} 个，请求${snap.reachable ? '成功' : '失败'}。`;
  }
  const { F, I } = ev;
  const parts = [];
  parts.push(F.request ? `请求症状：${F.request.ok ? '返回正文' : 'curl 返回码 7'}` : '请求还没查');
  parts.push(
    F.svc
      ? `Service selector app=${F.svc.selector}，targetPort ${F.svc.targetPort}，describe 端点 ${F.svc.readyEps} 个`
      : 'Service 配置未查'
  );
  parts.push(F.slice ? `EndpointSlice 地址 ${F.slice.addrs} 个` : 'EndpointSlice 未查');
  parts.push(F.pods ? `Pod 标签 app=web，就绪 ${F.pods.filter(Boolean).length} / 2` : 'Pod 标签与就绪未查');
  parts.push(F.direct ? '直连 8080 有正文' : '直连未查');
  if (I.match) parts.push(`推断匹配 ${I.match.n} 个 Pod`);
  return `Service 请求路径。已查到的情况为 ${parts.join('；')}。`;
}

function draw(R, variant, mode, snap, ev) {
  if (R.projected && R.frame?.schematic) return lessonDiagram(R, variant);
  const g = R.kit(variant);
  const hot = matchFocus(R.item, R.ctx.focus, FOCUS_KEYS);
  const narrow = variant === 'n';
  const identity = R.projected ? COURSE_IDENTITY : { vip: CLUSTER_IP, pods: PODS };
  const T = nodeText(mode, snap, ev, narrow, identity);
  const ipKnown = mode !== 'scene' || (ev && ev.F.svc);
  const label = ariaLabel(mode, snap, ev);
  const leg = (d, st, cx, cy) => {
    if (st === 'ok') return [g.arrow(d, 'forward')];
    if (st === 'inferred') return [g.arrow(d, 'view')];
    if (st === 'refused') return [g.arrow(d, 'fail'), g.cross(cx, cy, 5)];
    return [g.arrow(d, 'muted', { noHead: st === 'none' })];
  };

  if (!narrow) {
    const kids = [
      g.zone(8, 8, 844, 128, '控制面', { tone: 'blue' }),
      g.zone(8, 146, 844, 184, '数据路径', { tone: 'gray' }),
      g.box(24, 40, 236, 86, {
        tone: T.svc.tone,
        title: 'Service atlas-web',
        sub: T.svc.sub,
        mono: true,
        lh: 18,
        hot: hot === 'svc',
        key: 'svc',
      }),
      g.arrow('M260 83H338', 'control', { label: '选择', lx: 299, ly: 75 }),
      g.box(342, 40, 236, 86, {
        tone: T.slice.tone,
        title: 'EndpointSlice',
        sub: T.slice.sub,
        mono: true,
        lh: 18,
        hot: hot === 'slice',
        key: 'slice',
      }),
      g.arrow('M742 158V83H582', 'control', { label: '标签 + 就绪', lx: 662, ly: 75 }),
      g.box(24, 192, 200, 86, {
        tone: T.client.tone,
        title: '客户端 client',
        sub: T.client.sub,
        lh: 19,
        hot: hot === 'client',
        key: 'client',
      }),
      g.arrow('M224 235H338', 'forward', {
        label: ipKnown ? `${identity.vip}:80` : 'atlas-web:80',
        lx: 281,
        ly: 226,
      }),
      g.box(342, 192, 236, 86, {
        tone: T.rules.tone,
        title: '节点转发规则',
        sub: T.rules.sub,
        lh: 19,
        hot: hot === 'rules',
        key: 'rules',
      }),
      g.arrow('M460 126V188', 'control', { label: 'kube-proxy 同步', lx: 468, ly: 162, anchor: 'start' }),
    ];
    if (T.match) kids.push(g.pill(299, 108, T.match.t, T.match.tone, { anchor: 'middle' }));
    const py = [158, 246];
    identity.pods.forEach((p, i) => {
      kids.push(
        g.box(640, py[i], 204, 76, {
          tone: T.pods[i].tone,
          title: `Pod ${p.name}`,
          sub: T.pods[i].sub,
          lh: 18,
          hot: hot === 'pods',
          key: `pod-${i}`,
        })
      );
      const y = py[i] + 38;
      const d = `M578 235H600Q608 235 608 ${235 + Math.sign(y - 235) * 8}V${y - Math.sign(y - 235) * 8}Q608 ${y} 616 ${y}H636`;
      kids.push(...leg(d, T.legs[i], 624, y));
    });
    if (T.reject) kids.push(g.cross(592, 235, 6));
    return g.root(860, 338, label, kids);
  }

  // 窄屏：纵向排列
  const kids = [
    g.zone(6, 6, 318, 222, '控制面', { tone: 'blue' }),
    g.zone(6, 250, 318, 256, '数据路径', { tone: 'gray' }),
    g.box(18, 36, 276, 84, {
      tone: T.svc.tone,
      title: 'Service atlas-web',
      sub: T.svc.sub,
      mono: true,
      lh: 18,
      hot: hot === 'svc',
      key: 'svc',
    }),
    g.arrow('M156 120V148', 'control', { label: '选择', lx: 148, ly: 139, anchor: 'end' }),
    g.box(18, 152, 276, 66, {
      tone: T.slice.tone,
      title: 'EndpointSlice',
      sub: T.slice.sub,
      mono: true,
      lh: 18,
      hot: hot === 'slice',
      key: 'slice',
    }),
    g.box(18, 282, 110, 76, {
      tone: T.client.tone,
      title: '客户端',
      sub: T.client.sub,
      lh: 19,
      hot: hot === 'client',
      key: 'client',
    }),
    g.arrow('M128 320H140', 'forward'),
    g.box(144, 282, 150, 76, {
      tone: T.rules.tone,
      title: '转发规则',
      sub: T.rules.sub,
      lh: 19,
      hot: hot === 'rules',
      key: 'rules',
    }),
    g.arrow('M219 218V278', 'control', { label: '同步', lx: 211, ly: 243, anchor: 'end' }),
    g.arrow('M294 446H310V185H298', 'control', { label: '标签 + 就绪', lx: 304, ly: 243, anchor: 'end' }),
  ];
  if (T.match) kids.push(g.pill(166, 140, T.match.t, T.match.tone));
  const px = [18, 160];
  identity.pods.forEach((p, i) => {
    kids.push(
      g.box(px[i], 392, 134, 104, {
        tone: T.pods[i].tone,
        title: p.name,
        sub: T.pods[i].sub,
        lh: 18,
        hot: hot === 'pods',
        key: `pod-${i}`,
      })
    );
    const x = px[i] + 67;
    kids.push(...leg(`M219 358V375H${x}V388`, T.legs[i], x, 381));
  });
  if (T.reject) kids.push(g.cross(219, 367, 5));
  return g.root(330, 512, label, kids);
}

function rulesText(snap) {
  if (snap.available === 0) {
    return [
      '# filter 表：没有就绪端点时直接拒绝',
      `-A KUBE-SERVICES -d ${CLUSTER_IP}/32 -p tcp --dport 80 \\`,
      `   -m comment --comment "${NS}/atlas-web:http has no endpoints" -j REJECT`,
    ].join('\n');
  }
  const eps = PODS.filter((p, i) => readyOf(i, snap.ready));
  const lines = [
    '# nat 表：Service 链按概率选择端点链，端点链做 DNAT',
    `-A KUBE-SERVICES -d ${CLUSTER_IP}/32 -p tcp --dport 80 -j KUBE-SVC-ATLAS`,
  ];
  eps.forEach((p, i) => {
    const rest = eps.length - i;
    const prob = rest > 1 ? ` -m statistic --mode random --probability ${(1 / rest).toFixed(5)}` : '';
    lines.push(`-A KUBE-SVC-ATLAS${prob} -j KUBE-SEP-${p.name.toUpperCase().replace('WEB-', '')}`);
  });
  eps.forEach((p) =>
    lines.push(
      `-A KUBE-SEP-${p.name.toUpperCase().replace('WEB-', '')} -p tcp -j DNAT --to-destination ${p.ip}:${snap.targetPort}`
    )
  );
  return lines.join('\n');
}

// 读数只放结论层：请求症状、直连、匹配与就绪端点；定义、端点和 Pod 的原始事实在图上。
function readouts(mode, snap, ev) {
  if (mode !== 'scene') {
    const pre = mode === 'model' ? '推演 · ' : '';
    return [
      {
        k: 'request',
        label: '经 Service 请求',
        value: `${pre}${snap.reachable ? '返回 atlas-web-b' : 'curl (7) 连接失败'}`,
        tone: snap.reachable ? 'green' : 'red',
      },
      {
        k: 'selected',
        label: '匹配 Pod',
        value: `${pre}${snap.selected} 个`,
        tone: snap.selected ? 'green' : 'red',
      },
      {
        k: 'available',
        label: '就绪端点',
        value: `${pre}${snap.available} 个 · 端口 ${snap.targetPort}`,
        tone: snap.available ? 'green' : 'red',
      },
      { k: 'direct', label: '绕过 Service 直连', value: `${pre}2/2 有正文`, tone: 'green' },
    ];
  }
  const { F, I } = ev;
  const un = { value: '未查', tone: 'unknown' };
  return [
    {
      k: 'request',
      label: '请求症状',
      ...(F.request
        ? {
            value: F.request.ok ? `返回 ${F.request.body}` : 'curl (7) 连接失败',
            tone: F.request.ok ? 'green' : 'red',
          }
        : un),
    },
    {
      k: 'selected',
      label: '推断 · 匹配 Pod',
      ...(I.match ? { value: `${I.match.n} 个 · ${I.match.how}`, tone: I.match.n ? 'green' : 'red' } : un),
    },
    {
      k: 'available',
      label: '推断 · 就绪端点',
      ...(I.ready ? { value: `${I.ready.n} 个 · ${I.ready.how}`, tone: I.ready.n ? 'green' : 'red' } : un),
    },
    { k: 'direct', label: '绕过 Service 直连', ...(F.direct ? { value: '2/2 有正文', tone: 'green' } : un) },
  ];
}

export default {
  lessonFrame: serviceLessonFrame,
  kind: 'service',
  title: 'Service 请求路径',
  ids: ['service-selector', 'service-path'],
  schema() {
    return { selector: oneOf('api', 'web'), targetPort: oneOf(8080, 80), ready: oneOf(0, 1, 2) };
  },
  defaults(item, ctx) {
    const incident = Array.isArray(item.probes) || item.group === 'incidents';
    return { selector: incident ? (ctx && ctx.fixed ? 'web' : 'api') : 'web', targetPort: 8080, ready: 2 };
  },
  compute(p, item, ctx) {
    return serviceSnapshot(p, Boolean(ctx && ctx.fixed));
  },
  say(p, snap) {
    return `推演：匹配 ${snap.selected} 个 Pod，就绪端点 ${snap.available} 个，请求${snap.reachable ? '成功' : '失败'}`;
  },
  render(R) {
    const k = {
      svc: R.known('svc'),
      pods: R.known('pods'),
      slice: R.known('slice'),
      request: R.known('request'),
      direct: R.known('direct'),
    };
    // scene：演练取证；model：演练中的模型对照；full：揭示或复盘；lesson：课程。
    let mode = 'lesson';
    if (R.incident) {
      if (R.modified && (R.ctx.revealed || (k.svc && k.pods))) mode = 'model';
      else if (R.ctx.revealed) mode = 'full';
      else mode = 'scene';
    }
    // 现场事实永远来自未修改的现场快照，修改条件后的结果不冒充证据。
    const base = mode === 'scene' ? serviceSnapshot({}, Boolean(R.ctx.fixed)) : R.state;
    const observedRequest =
      R.projected && mode === 'lesson' && R.frame?.readouts.find((r) => r.k === 'request');
    const snap = observedRequest
      ? { ...base, outputs: { ...base.outputs, request: observedRequest.value } }
      : base;
    const ev = mode === 'scene' ? sceneView(snap, k) : null;

    const controls = [];
    if (k.svc && k.pods) {
      controls.push(
        R.seg('selector', 'Service selector', [
          { v: 'api', t: 'app=api' },
          { v: 'web', t: 'app=web' },
        ])
      );
      controls.push(
        R.seg('targetPort', 'targetPort', [
          { v: 8080, t: '8080' },
          { v: 80, t: '80' },
        ])
      );
      controls.push(
        R.seg('ready', '已就绪 Pod', [
          { v: 0, t: '0' },
          { v: 1, t: '1' },
          { v: 2, t: '2' },
        ])
      );
    } else if (R.incident) {
      controls.push(
        h('p', {
          class: 'ka-model-note',
          text: '先查 Service 配置和 Pod 标签，再试改条件。这里得到的是模型对照结果，不计入取证。',
        })
      );
    }

    const showRules = mode !== 'scene';
    const extra =
      showRules && !R.projected
        ? h(
            'details',
            { class: 'ka-model-more' },
            h('summary', { text: '看节点规则示意（iptables 模式，链名已简化）' }),
            h('pre', { class: 'ka-model-code', text: rulesText(snap) })
          )
        : null;

    const lg =
      mode === 'scene'
        ? [
            { line: 'control', text: '控制关系' },
            { line: 'forward', text: '请求方向' },
            { line: 'view', text: '推断的转发' },
            { tone: 'blue', text: '已查定义' },
            { tone: 'green', text: '已查正常' },
            { tone: 'red', text: '已查异常' },
            { tone: 'purple', text: '推断' },
            { tone: 'unknown', dash: true, text: '未查' },
          ]
        : [
            { line: 'control', text: '控制关系' },
            { line: 'forward', text: '请求转发' },
            { line: 'fail', text: '被拒绝' },
            { tone: 'green', text: '可用' },
            { tone: 'amber', text: '未就绪' },
            { tone: 'red', text: '缺失或失败' },
          ];

    const boundary = {
      scene:
        '实线卡片显示已执行检查得到的结果，紫色显示据此作出的推断。还没有直接检查节点转发规则，图中只作推断。',
      model:
        '这里可以试改 selector、targetPort 和就绪数。假设容器在 8080 提供服务，kube-proxy 使用 iptables 模式。结果来自推演，修复后仍要重新检查。',
      full: '这里只模拟 selector、targetPort 和就绪数，假设容器在 8080 提供服务，kube-proxy 使用 iptables 模式。地址来自文档保留网段，链名只作示意。',
      lesson:
        '可调模型另设示例身份，VIP 203.0.113.40，Pod 198.51.100.21 / 198.51.100.37。课堂图沿用课文中的 VIP 198.51.100.21 和 Pod 192.0.2.11 / 192.0.2.12。这里只模拟 selector、targetPort 和就绪数，假设容器在 8080 提供服务，kube-proxy 使用 iptables 模式。地址来自文档保留网段，链名只作示意。',
    }[mode];

    const badge = {
      scene: { t: '取证视图', tone: 'blue' },
      full: { t: '复盘对照', tone: 'blue' },
      model: null,
      lesson: { t: '推演示例', tone: 'blue' },
    }[mode];

    return {
      badge: badge || undefined,
      wide: draw(R, 'w', mode, snap, ev),
      narrow: draw(R, 'n', mode, snap, ev),
      legend: R.projected && R.frame?.schematic ? lessonLegend() : legend(lg),
      controls,
      readouts: readouts(mode, snap, ev),
      extra,
      boundary,
    };
  },
};
