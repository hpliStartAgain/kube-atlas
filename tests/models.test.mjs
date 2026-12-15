// SPDX-License-Identifier: MIT
// 场景模型的纯计算与参数校验测试：node --test tests/models.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceSnapshot, validateModelValues, modelKind } from '../web/models.js';
import { deltaOf, resolveModel, validateWith } from '../web/models/core.js';
import service, { sceneView } from '../web/models/service.js';
import { readFileSync } from 'node:fs';
import pid, { pidModel } from '../web/models/pid.js';
import cpu, { cpuModel } from '../web/models/cpu.js';
import overlay, { overlayModel } from '../web/models/overlay.js';
import veth, { vethModel } from '../web/models/veth.js';
import bridge, { bridgeModel } from '../web/models/bridge.js';
import oci, { ociModel } from '../web/models/oci.js';
import runc, { runcModel, step } from '../web/models/runc.js';
import journey, { journeyModel } from '../web/models/journey.js';
import controllers, { controllerModel } from '../web/models/controllers.js';
import scheduler, { schedModel } from '../web/models/scheduler.js';
import topology, { generic } from '../web/models/topology.js';

const lesson = (id, extra = {}) => ({ id, group: 'kernel', scene: 'flow', nodes: ['a', 'b', 'c'], ...extra });
const ROUTE = lesson('route-nat', {
  scene: 'network',
  nodes: ['Pod', 'cni0', '路由', '外部'],
  topology: {
    zones: [
      { label: 'Pod', nodes: [0] },
      { label: '宿主', nodes: [1, 2] },
    ],
    edges: [
      { from: 0, to: 1, kind: 'forward' },
      { from: 1, to: 2, kind: 'forward' },
      { from: 2, to: 0, kind: 'return' },
    ],
  },
});
const SVC_CASE = {
  id: 'service-selector',
  group: 'incidents',
  scene: 'service',
  nodes: ['客户端', 'Service'],
  probes: [],
};

const DEFS = [service, pid, cpu, overlay, veth, bridge, oci, runc, journey, controllers, scheduler];

test('按稳定 ID 选择模型，不按 scene 套用专用模型', () => {
  const expect = {
    'service-selector': 'service',
    'service-path': 'service',
    'pid-proc': 'pid',
    'cpu-quota': 'cpu',
    'overlay-copy': 'overlay',
    'veth-pair': 'veth',
    'bridge-fdb': 'bridge',
    'oci-bundle': 'oci',
    'runc-life': 'runc',
    'pod-journey': 'journey',
    controllers: 'controllers',
    scheduler: 'scheduler',
    probes: 'probes',
    rollout: 'rollout',
    'etcd-watch': 'etcd-watch',
    'shim-task': 'shim-task',
    'image-snapshot': 'image-snapshot',
    'cri-sandbox': 'cri-sandbox',
  };
  for (const [id, kind] of Object.entries(expect)) assert.equal(modelKind(lesson(id)), kind, id);
  assert.equal(modelKind(ROUTE), 'topology');
  assert.equal(
    modelKind({ id: 'cpu-latency', group: 'incidents', scene: 'cpu', nodes: ['a', 'b'] }),
    'generic'
  );
  assert.equal(modelKind({ id: 'memory-oom', scene: 'memory', nodes: ['a'] }), 'generic');
  assert.equal(modelKind(null), 'generic');
});

test('validateModelValues：空对象合法，非对象、未知键、越界与跨模型参数非法', () => {
  for (const def of DEFS) for (const id of def.ids) assert.equal(validateModelValues(lesson(id), {}), true, id);
  assert.equal(validateModelValues(ROUTE, {}), true);
  assert.equal(validateModelValues(lesson('x'), {}), true);
  for (const bad of [null, undefined, [], 'x', 1, true, new Date()])
    assert.equal(validateModelValues(lesson('pid-proc'), bad), false);
  assert.equal(validateModelValues(lesson('pid-proc'), { quota: 20 }), false);
  assert.equal(validateModelValues(lesson('pid-proc'), { pidns: 'other' }), false);
  assert.equal(validateModelValues(lesson('cpu-quota'), { quota: 30 }), false);
  assert.equal(validateModelValues(lesson('cpu-quota'), { quota: '20' }), false);
  assert.equal(validateModelValues(lesson('cpu-quota'), { quota: 50, threads: 4 }), true);
  assert.equal(validateModelValues(SVC_CASE, { selector: 'web', targetPort: 80, ready: 0 }), true);
  assert.equal(validateModelValues(SVC_CASE, { targetPort: 8081 }), false);
  assert.equal(validateModelValues(SVC_CASE, { ready: 3 }), false);
  assert.equal(validateModelValues(SVC_CASE, { __proto__: { selector: 'web' } }), false, '非普通对象');
  assert.equal(validateModelValues(SVC_CASE, JSON.parse('{"__proto__":{"x":1}}')), false);
  // 操作序列按前置条件重放
  assert.equal(validateModelValues(lesson('overlay-copy'), { ops: ['delete:gone', 'delete:gone'] }), false);
  assert.equal(validateModelValues(lesson('overlay-copy'), { ops: ['delete:gone', 'create:gone'] }), true);
  assert.equal(validateModelValues(lesson('overlay-copy'), { ops: Array(13).fill('append:base') }), false);
  assert.equal(validateModelValues(lesson('runc-life'), { ops: ['start'] }), false);
  assert.equal(validateModelValues(lesson('runc-life'), { ops: ['create', 'start', 'exit', 'delete'] }), true);
  assert.equal(validateModelValues(lesson('bridge-fdb'), { src: 'b' }), false);
  assert.equal(validateModelValues(lesson('bridge-fdb'), { sends: ['a>a'] }), false);
  assert.equal(validateModelValues(lesson('pod-journey'), { fault: 'admission', t: 2 }), false);
  assert.equal(validateModelValues(lesson('pod-journey'), { t: 7 }), false);
  assert.equal(validateModelValues(lesson('controllers'), { ops: ['scale:3'] }), false);
  assert.equal(validateModelValues(ROUTE, { hop: 3 }), true);
  assert.equal(validateModelValues(ROUTE, { hop: 4 }), false);
  assert.equal(validateModelValues(ROUTE, { pick: 4 }), false);
  assert.equal(validateModelValues(lesson('memory-oom'), { pick: 2 }), true);
  assert.equal(validateModelValues(lesson('memory-oom'), { hop: 1 }), false);
});

const CASE_JSON = JSON.parse(
  readFileSync(new URL('../content/incidents/service-selector.json', import.meta.url), 'utf8')
);

test('serviceSnapshot 与公开课程首案的命令输出逐字一致（修复前 / 修复后）', () => {
  for (const [fixed, key] of [
    [false, 'before'],
    [true, 'after'],
  ]) {
    const out = serviceSnapshot({}, fixed).outputs;
    for (const p of CASE_JSON.probes) assert.equal(out[p.id], p[key], `${p.id}.${key}`);
  }
  // 课程命令格式：svc 为 describe，slice 为默认表格
  assert.match(CASE_JSON.probes.find((p) => p.id === 'svc').command, /describe service/);
  assert.doesNotMatch(CASE_JSON.probes.find((p) => p.id === 'slice').command, / -o /);
});

test('serviceSnapshot 全域：12 组输入 × fixed，各层输出与条件一致', () => {
  const d0 = serviceSnapshot();
  assert.equal(d0.selector, 'api');
  assert.equal(serviceSnapshot({}, true).selector, 'web');
  assert.deepEqual(serviceSnapshot({ selector: 'x', targetPort: 1, ready: 9 }), d0);
  const line = (text, key) =>
    text
      .split('\n')
      .find((l) => l.startsWith(`${key}:`))
      .slice(26);
  for (const fixed of [false, true]) {
    for (const selector of ['api', 'web']) {
      for (const targetPort of [8080, 80]) {
        for (const ready of [0, 1, 2]) {
          const r = serviceSnapshot({ selector, targetPort, ready }, fixed);
          assert.deepEqual(Object.keys(r).sort(), [
            'available',
            'outputs',
            'reachable',
            'ready',
            'selected',
            'selector',
            'targetPort',
          ]);
          assert.deepEqual(Object.keys(r.outputs).sort(), ['direct', 'pods', 'request', 'slice', 'svc']);
          const selected = selector === 'web' ? 2 : 0;
          const available = selected ? ready : 0;
          assert.equal(r.selected, selected);
          assert.equal(r.available, available);
          assert.equal(r.reachable, available > 0 && targetPort === 8080);
          const o = r.outputs;
          // pods：标签不变，就绪数与 ready 一致，地址与课程一致
          assert.equal((o.pods.match(/^web-[ab] +1\/1 /gm) || []).length, ready);
          assert.equal((o.pods.match(/app=web$/gm) || []).length, 2);
          assert.match(o.pods, /198\.51\.100\.21 +node-a/);
          assert.match(o.pods, /198\.51\.100\.37 +node-b/);
          assert.match(o.pods, new RegExp(` ${fixed ? '19m' : '16m'} `));
          // svc：describe 的 Selector、TargetPort 与只列就绪端点的 Endpoints
          assert.equal(line(o.svc, 'Selector'), `app=${selector}`);
          assert.equal(line(o.svc, 'TargetPort'), `${targetPort}/TCP`);
          assert.equal(line(o.svc, 'IP'), '203.0.113.40');
          const eps = line(o.svc, 'Endpoints');
          assert.equal(eps === '<none>' ? 0 : eps.split(',').length, available);
          if (available) for (const e of eps.split(',')) assert.match(e, new RegExp(`:${targetPort}$`));
          if (available === 1) assert.equal(eps, `198.51.100.37:${targetPort}`, '只剩 web-b 就绪');
          // slice：默认表格，未匹配为 <unset>；匹配时列出全部地址，不区分就绪
          const row = o.slice.split('\n')[1].split(/ {3,}/);
          assert.equal(row[0], 'atlas-web-7xk2p');
          assert.equal(row[2], selected ? String(targetPort) : '<unset>');
          assert.equal(row[3], selected ? '198.51.100.21,198.51.100.37' : '<unset>');
          // 直连不受就绪影响；请求成功返回 web-b，失败为 curl (7)
          assert.equal(o.direct, 'atlas-web-a\natlas-web-b');
          assert.equal(o.request === 'atlas-web-b', r.reachable);
          assert.equal(
            o.request.startsWith(
              'curl: (7) Failed to connect to atlas-web.atlas-lab.svc.cluster.local port 80'
            ),
            !r.reachable
          );
        }
      }
    }
  }
  // 与 2026-12-15 实测投影一致
  assert.equal(serviceSnapshot({ selector: 'web', ready: 1 }).outputs.request, 'atlas-web-b');
  assert.equal(serviceSnapshot({ selector: 'web', targetPort: 80 }).available, 2);
  assert.equal(serviceSnapshot({ selector: 'web', targetPort: 80 }).reachable, false);
});

test('Service 模型默认：演练按 fixed，课程为健康状态', () => {
  assert.equal(service.defaults(SVC_CASE, { fixed: false }).selector, 'api');
  assert.equal(service.defaults(SVC_CASE, { fixed: true }).selector, 'web');
  assert.equal(service.defaults(lesson('service-path'), {}).selector, 'web');
  assert.equal(
    service
      .compute({ selector: 'web', targetPort: 8080, ready: 2 }, SVC_CASE, { fixed: false })
      .outputs.pods.includes(' 16m '),
    true,
    'AGE 随现场而非 selector'
  );
});

test('Service 证据分层：单项、组合与修复后取证只得出证据支持的结论', () => {
  const before = serviceSnapshot({}, false);
  const after = serviceSnapshot({}, true);
  const ev = (snap, seen) =>
    sceneView(
      snap,
      Object.fromEntries(['svc', 'pods', 'slice', 'request', 'direct'].map((k) => [k, seen.includes(k)]))
    );
  const none = (e) => !e.I.match && !e.I.ready && !e.I.rules && e.I.legs.every((x) => x === null);

  let e = ev(before, []);
  assert.deepEqual([e.F.request, e.F.svc, e.F.slice, e.F.pods, e.F.direct], [null, null, null, null, false]);
  assert.ok(none(e));
  // 单项：只有 pods，不推出匹配、端点或监听
  e = ev(before, ['pods']);
  assert.deepEqual(e.F.pods, [true, true]);
  assert.ok(none(e), 'pods 单项不能推出匹配与转发');
  // 单项：只有 request，只是症状
  e = ev(before, ['request']);
  assert.equal(e.F.request.ok, false);
  assert.ok(none(e), 'request 单项不能推出无端点或阻断位置');
  // 单项：只有 direct
  e = ev(before, ['direct']);
  assert.equal(e.F.direct, true);
  assert.ok(none(e));
  // 单项：只有 svc，不判断 selector 是否匹配；describe Endpoints 为空只说明没有就绪端点
  e = ev(before, ['svc']);
  assert.equal(e.F.svc.selector, 'api');
  assert.equal(e.I.match, undefined, 'svc 单项不能判断 selector 对错');
  assert.deepEqual([e.I.ready.n, e.I.rules.none], [0, true]);
  // 单项：只有 slice
  e = ev(before, ['slice']);
  assert.deepEqual([e.I.match.n, e.I.ready.n, e.I.rules.none], [0, 0, true]);
  // 组合：svc + pods 比对得出匹配 0
  e = ev(before, ['svc', 'pods']);
  assert.equal(e.I.match.n, 0);
  assert.equal(e.I.match.how, 'app=api 对比标签');
  assert.deepEqual(e.I.legs, [false, false]);
  // 修复后：未重新检查时什么都不知道
  e = ev(after, []);
  assert.ok(none(e), '修复后未复查不能沿用旧证据');
  // 修复后只查 slice：有两个地址，但就绪未知，不推出转发
  e = ev(after, ['slice']);
  assert.deepEqual([e.I.match.n, e.I.ready, e.I.rules], [2, undefined, undefined]);
  // 修复后 slice + pods：两个就绪端点，推出 DNAT 到 8080
  e = ev(after, ['slice', 'pods']);
  assert.deepEqual([e.I.ready.n, e.I.rules.port], [2, 8080]);
  assert.deepEqual(e.I.legs, [true, true]);
  // 修复后 request：只是症状恢复
  e = ev(after, ['request']);
  assert.deepEqual([e.F.request.ok, e.F.request.body], [true, 'atlas-web-b']);
  assert.ok(none(e));
});

test('pid：挂载只改视角，不改身份', () => {
  const d = pid.defaults();
  const base = pidModel(d);
  assert.equal(base.nsPid, 1);
  assert.equal(base.selfMatches, false);
  assert.equal(base.nspid, '4321 1');
  const re = pidModel({ ...d, proc: 'remount' });
  assert.equal(re.nsPid, 1, '重挂不改变 getpid');
  assert.equal(re.selfMatches, true);
  assert.equal(re.hostAffected, false);
  const nofork = pidModel({ ...d, fork: 'no', proc: 'remount' });
  assert.equal(nofork.procOwner, 'host', '不 fork 时目标进程仍在宿主空间，重挂仍得宿主视图');
  assert.equal(pidModel({ ...d, fork: 'no', init: 'exited' }).forkResult.startsWith('ENOMEM'), true);
  assert.equal(pidModel({ ...d, mnt: 'host', proc: 'remount' }).hostAffected, true);
  assert.deepEqual(pidModel({ ...d }), base);
});

test('cpu：配额耗尽时刻、节流与请求墙钟', () => {
  const d = cpu.defaults();
  const m = cpuModel(d);
  assert.equal(m.exhaust, 20);
  assert.equal(m.latency, 210);
  assert.equal(m.nrThrottled, 20);
  assert.equal(m.throttledUsec, 1600000);
  assert.equal(m.measured, true);
  const free = cpuModel({ ...d, quota: 100 });
  assert.equal(free.throttled, false);
  assert.equal(free.latency, 50);
  assert.equal(free.throttledUsec, 0);
  const four = cpuModel({ ...d, quota: 200, threads: 4 });
  assert.equal(four.exhaust, 50);
  assert.equal(four.throttledPerPeriod, 200);
  assert.equal(cpuModel({ ...d, quota: 400, threads: 4 }).throttled, false);
});

test('overlay：复制写、whiteout、重建、次序与非法删除', () => {
  const d = overlay.defaults();
  const m0 = overlayModel(d);
  assert.equal(m0.view['same.txt'].layer, 'lower-a');
  const m1 = overlayModel({ ...d, ops: ['append:base'] });
  assert.equal(m1.view['base.txt'].layer, 'upper');
  assert.equal(m1.upper['base.txt'].copied, 'lower-a');
  assert.equal(m1.lowers[0].files['base.txt'], 'base', 'lower 不变');
  const m2 = overlayModel({ ...d, ops: ['delete:gone'] });
  assert.equal(m2.view['gone.txt'].content, null);
  assert.equal(m2.upper['gone.txt'].kind, 'whiteout');
  assert.equal(
    overlayModel({ ...d, ops: ['delete:gone', 'create:gone'] }).view['gone.txt'].content,
    'keep lower'
  );
  assert.equal(overlayModel({ ...d, ops: ['delete:gone', 'delete:gone'] }).bad, 1);
  assert.equal(overlayModel({ ...d, order: 'ba' }).view['same.txt'].content, 'B');
  assert.equal(overlay.op('pop', d).error !== undefined, true);
});

test('veth：链路与地址决定中断位置和双向计数', () => {
  const d = veth.defaults();
  assert.deepEqual(vethModel(d).counters, { atx: 2, arx: 2, btx: 2, brx: 2 });
  assert.equal(vethModel({ ...d, linkB: 'down' }).stop, 'cable');
  assert.equal(vethModel({ ...d, linkB: 'down' }).stA, 'NO-CARRIER');
  assert.equal(vethModel({ ...d, linkA: 'down' }).stop, 'route');
  const other = vethModel({ ...d, addrB: 'other' });
  assert.equal(other.stop, 'peer');
  assert.deepEqual(other.counters, { atx: 1, arx: 0, btx: 0, brx: 1 });
});

test('bridge：学习、泛洪、单播与端口停用', () => {
  const d = bridge.defaults();
  const a = bridgeModel({ ...d, sends: ['a>b'] });
  assert.equal(a.last.mode, 'flood');
  assert.deepEqual(a.last.out, ['b', 'c']);
  const ab = bridgeModel({ ...d, sends: ['a>b', 'b>a'] });
  assert.equal(ab.last.mode, 'unicast');
  assert.deepEqual(ab.last.out, ['a']);
  const ab2 = bridgeModel({ ...d, sends: ['a>b', 'b>a', 'a>b'] });
  assert.deepEqual(ab2.last.out, ['b']);
  const down = bridgeModel({ ...d, sends: ['a>b', 'b>a', 'down:b', 'a>b'] });
  assert.equal(Object.values(down.fdb).includes('b'), false, '停用端口的表项被清除');
  assert.equal(down.last.delivered, false);
  assert.equal(bridgeModel({ ...d, sends: ['down:a', 'a>b'] }).last.mode, 'ingress-down');
  assert.equal(bridge.op('send', { ...d, src: 'b', dst: 'b' }).error !== undefined, true);
});

test('oci：检查点顺序与报错', () => {
  const d = oci.defaults();
  assert.equal(ociModel(d).created, true);
  assert.equal(ociModel({ ...d, args: 'sh' }).fail, 'exec');
  assert.equal(ociModel({ ...d, terminal: 'yes' }).fail, 'tty');
  assert.equal(ociModel({ ...d, rootfs: 'missing' }).fail, 'rootfs');
  assert.equal(ociModel({ ...d, cwd: 'rel', args: 'empty' }).error, 'Cwd must be an absolute path');
  assert.equal(ociModel({ ...d, user: 'root' }).uid, 0);
});

test('runc：状态机正反例', () => {
  assert.equal(runcModel({ ops: ['create', 'start'] }).state, 'running');
  assert.equal(runcModel({ ops: ['run'] }).state, 'running');
  assert.equal(runcModel({ ops: ['create', 'start', 'exit', 'delete'] }).state, 'none');
  assert.equal(runcModel({ ops: ['create', 'kill'] }).state, 'stopped');
  assert.match(step('running', 'delete').error, /not stopped/);
  assert.match(step('none', 'start').error, /does not exist/);
  assert.equal(runc.op('start', { ops: [] }, runcModel({ ops: [] })).error !== undefined, true);
  assert.deepEqual(runcModel({ ops: [] }).state, 'none');
});

test('pod-journey：时间步与故障停点', () => {
  const d = journey.defaults();
  assert.equal(journeyModel({ ...d, t: 6 }).objs.endpoints, '2 个 Ready 端点');
  assert.equal(journeyModel({ ...d, t: 2 }).objs.nodeName, '空');
  const un = journeyModel({ ...d, t: 6, fault: 'unschedulable' });
  assert.equal(un.t, 3);
  assert.equal(un.blocked, true);
  assert.equal(un.objs.nodeName, '空');
  assert.equal(journeyModel({ ...d, fault: 'admission', t: 0 }).objs.replicaset, '—');
  assert.match(journeyModel({ ...d, fault: 'image', t: 5 }).objs.phase, /ImagePullBackOff/);
  assert.equal(journey.op('prev', d, journeyModel(d)).error !== undefined, true);
  assert.equal(journey.op('next', d, journeyModel(d)).params.t, 1);
});

test('controllers：期望与实际分开，失败重试，空队列不调谐', () => {
  const d = controllers.defaults();
  const k = controllerModel({ ...d, ops: ['kill'] });
  assert.equal(k.actual, 2);
  assert.equal(k.queued, true);
  const kt = controllerModel({ ...d, ops: ['kill', 'tick'] });
  assert.equal(kt.actual, 3);
  assert.equal(kt.queued, false);
  const idle = controllerModel({ ...d, ops: ['tick'] });
  assert.equal(idle.actual, 3);
  assert.match(idle.last.text, /队列为空/);
  const q = controllerModel({ quota: '4', ops: ['scale:6', 'tick', 'tick'] });
  assert.equal(q.actual, 4);
  assert.equal(q.queued, true);
  assert.equal(q.retries, 2);
  assert.equal(q.observed, q.generation);
  assert.equal(controllerModel({ ...d, ops: ['scale:1', 'tick'] }).pods.join(), 'web-1');
});

test('scheduler：过滤原因、打分与 FailedScheduling 文本', () => {
  const d = scheduler.defaults();
  const m = schedModel(d);
  assert.equal(m.chosen, 'node-b');
  assert.deepEqual(
    m.rows.map((r) => r.plugin),
    ['NodeAffinity', '', 'TaintToleration', 'TaintToleration']
  );
  assert.equal(schedModel({ ...d, tolerate: 'infra' }).chosen, 'node-c');
  const none = schedModel({ ...d, mem: 2048 });
  assert.equal(none.chosen, '');
  assert.equal(
    none.message,
    "0/4 nodes are available: 1 Insufficient memory, 1 node(s) didn't match Pod's node affinity/selector, 1 node(s) had untolerated taint {dedicated: infra}, 1 node(s) had untolerated taint {node-role.kubernetes.io/control-plane: }."
  );
  assert.equal(schedModel({ ...d, selector: 'none', cpu: 2000 }).rows[0].reason, 'Insufficient cpu');
});

test('还原：每个模型的默认参数差量为空，且 {} 合法', () => {
  for (const def of [...DEFS, topology, generic]) {
    const item = def.ids.length ? lesson(def.ids[0]) : ROUTE;
    const dflt = def.defaults(item, {});
    assert.deepEqual(deltaOf({ ...dflt }, dflt), {}, def.kind);
    assert.equal(validateModelValues(item, deltaOf(dflt, dflt)), true, def.kind);
  }
  // 差量只保留与默认不同的键
  assert.deepEqual(deltaOf({ a: 1, b: [1] }, { a: 1, b: [] }), { b: [1] });
});

const FRAME_DEFS = [pid, cpu, overlay, veth, bridge, oci, runc];
const realLesson = (def) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../content/${['pid', 'cpu', 'overlay'].includes(def.kind) ? 'kernel' : 'runtime'}/${def.ids[0]}.json`,
        import.meta.url
      ),
      'utf8'
    )
  );

test('七课的全部 38 步：帧条件合法，观察只来自当前步，存档往返与回看可复原', () => {
  let count = 0;
  for (const def of FRAME_DEFS) {
    const item = realLesson(def);
    const snapshots = item.steps.map((step, lessonStep) => {
      const ctx = { lessonStep, mode: 'record', values: {} };
      const m = resolveModel(def, item, ctx);
      assert.ok(m.frame, `${item.id}:${lessonStep}`);
      assert.equal(typeof m.frame.schematic, 'boolean');
      assert.equal(validateWith(def, item, m.params), true);
      assert.ok(m.frame.readouts.length > 0 && m.frame.readouts.length <= 4);
      assert.ok(m.frame.readouts.every((r) => r.k && r.label && typeof r.value === 'string'));
      assert.notEqual(m.frame.readouts.map((r) => r.value).join('\n'), step.output);
      assert.equal(m.modified, false);
      assert.equal(m.invalid, false);
      assert.equal(m.projected, true);
      const restored = resolveModel(def, item, JSON.parse(JSON.stringify(ctx)));
      assert.deepEqual(restored.state, m.state);
      assert.deepEqual(restored.defaults, m.defaults);
      count += 1;
      return m;
    });
    for (let i = snapshots.length - 1; i >= 0; i -= 1) {
      const replay = resolveModel(def, item, { lessonStep: i, values: {} });
      assert.deepEqual(replay.state, snapshots[i].state, `${item.id}:back:${i}`);
      assert.deepEqual(replay.frame.readouts, snapshots[i].frame.readouts);
    }
    assert.equal(def.lessonFrame(item.steps.length, item), null);
  }
  assert.equal(count, 38);
});

test('课堂前与旧接口：未执行不读取未来帧，案例基线和示例接口保持原形', () => {
  for (const def of FRAME_DEFS) {
    const item = realLesson(def);
    const pending = resolveModel(def, item, { lessonStep: -1, values: {} });
    assert.equal(pending.frame, null);
    assert.equal(pending.waiting, true);
    const legacy = resolveModel(def, item, {});
    assert.equal(legacy.frame, null);
    assert.equal(legacy.waiting, false);
    assert.deepEqual(legacy.state, def.compute(def.defaults(item, {}), item, {}));
  }
  const genericItem = lesson('memory-oom');
  assert.equal(resolveModel(generic, genericItem, { lessonStep: 2 }).waiting, false);
  assert.equal(resolveModel(topology, ROUTE, { lessonStep: 2 }).waiting, false);
  const original = resolveModel(service, SVC_CASE, { lessonStep: 2, fixed: false, seen: ['pods'] });
  assert.equal(original.frame, null);
  assert.equal(original.lesson, false);
  assert.equal(original.state.selector, 'api');
});

test('PID 课堂投影：继承、重挂、无 fork 反例、历史 trace 与退出清理', () => {
  const item = realLesson(pid);
  const at = (i) => resolveModel(pid, item, { lessonStep: i });
  assert.equal(at(0).frame.procUnknown, true);
  assert.equal(at(1).state.selfMatches, false);
  assert.equal(at(2).state.selfMatches, true);
  assert.equal(at(2).state.nsPid, at(1).state.nsPid);
  assert.equal(at(3).state.inNew, false);
  assert.match(at(3).state.forkResult, /ENOMEM/);
  assert.equal(at(3).params.mnt, 'host');
  assert.equal(at(4).state.procOwner, 'new');
  assert.equal(at(5).state.targetGone, true);
  assert.equal(at(5).frame.unmounted, true);
});

test('CPU 课堂投影：1 → 0.2 → 1 核，实测 21 周期与理想 20 周期分开', () => {
  const item = realLesson(cpu);
  const frames = [2, 3, 4].map((i) => resolveModel(cpu, item, { lessonStep: i }));
  assert.deepEqual(
    frames.map((m) => m.state.cores),
    [1, 0.2, 1]
  );
  assert.deepEqual(
    frames.map((m) => m.state.nrThrottled),
    [0, 20, 0]
  );
  assert.equal(frames[1].frame.readouts.find((r) => r.label === '节流周期').value, '21 / 21');
  assert.match(frames[1].frame.caption, /简化/);
});

test('OverlayFS 课堂投影：复制、whiteout、恢复换序与卸载', () => {
  const item = realLesson(overlay);
  const at = (i) => resolveModel(overlay, item, { lessonStep: i });
  assert.equal(at(1).state.view['same.txt'].content, 'A');
  assert.equal(at(1).state.upperFiles, 0);
  assert.equal(at(2).state.upper['base.txt'].content, 'base\nchanged');
  assert.equal(at(3).state.view['gone.txt'].content, null);
  assert.equal(at(3).state.whiteouts, 1);
  assert.equal(at(4).state.view['gone.txt'].content, 'keep lower');
  assert.equal(at(4).state.view['same.txt'].content, 'B');
  assert.equal(at(5).frame.unmounted, true);
});

test('网络课堂投影：两对 veth 的请求断开恢复与 FDB 教学阶段', () => {
  const item = realLesson(veth);
  const at = (i) => resolveModel(veth, item, { lessonStep: i });
  assert.equal(at(0).frame.bridged, true);
  assert.equal(at(1).frame.resultKnown, false);
  assert.equal(at(2).frame.countersKnown, true);
  assert.equal(at(3).state.ok, false);
  assert.equal(at(3).params.linkB, 'down');
  assert.equal(at(3).frame.countersKnown, false);
  assert.equal(at(4).state.ok, true);
  const b = realLesson(bridge);
  const frames = b.steps.map((_, i) => resolveModel(bridge, b, { lessonStep: i }));
  assert.deepEqual(
    frames.map((m) => Object.keys(m.state.fdb).length),
    [0, 0, 2, 2, 2]
  );
  assert.equal(frames[2].state.last.src, 'b');
  assert.equal(frames[3].state.last.mode, 'unicast');
  assert.equal(frames[4].state.up.b, true);
  assert.match(frames[4].frame.caption, /未实采/);
});

test('OCI 与 runc：准备、created、启动收尾和 none/created/running/stopped/none', () => {
  const oi = realLesson(oci);
  assert.equal(resolveModel(oci, oi, { lessonStep: 0 }).frame.configReady, false);
  assert.deepEqual(
    oi.steps.map((_, i) => resolveModel(oci, oi, { lessonStep: i }).frame.lifecycle),
    ['none', 'none', 'none', 'none', 'created', 'deleted']
  );
  const ri = realLesson(runc);
  assert.deepEqual(
    ri.steps.map((_, i) => resolveModel(runc, ri, { lessonStep: i }).state.state),
    ['none', 'created', 'running', 'stopped', 'none']
  );
});

test('课堂差量与还原：以当前位置为基线，重复值归零，非法导入不覆盖事实', () => {
  for (const def of FRAME_DEFS) {
    const item = realLesson(def);
    const ctx = { lessonStep: 2, mode: 'model' };
    const base = resolveModel(def, item, ctx);
    const key =
      def.kind === 'pid'
        ? 'proc'
        : def.kind === 'cpu'
          ? 'quota'
          : def.kind === 'overlay'
            ? 'order'
            : def.kind === 'veth'
              ? 'linkB'
              : def.kind === 'bridge'
                ? 'sends'
                : def.kind === 'oci'
                  ? 'user'
                  : 'ops';
    const changed = {
      pid: 'inherit',
      cpu: 20,
      overlay: 'ba',
      veth: 'down',
      bridge: [],
      oci: 'root',
      runc: ['create'],
    }[def.kind];
    const values = deltaOf({ ...base.params, [key]: changed }, base.defaults);
    assert.equal(validateModelValues(item, values), true);
    const model = resolveModel(def, item, { ...ctx, values });
    assert.equal(model.modified, true);
    assert.equal(model.projected, false);
    const restored = resolveModel(def, item, { ...ctx, values: {} });
    assert.deepEqual(restored.state, base.state);
    assert.equal(restored.projected, false);
    assert.equal(resolveModel(def, item, { ...ctx, mode: 'record', values: {} }).projected, true);
    assert.deepEqual(deltaOf(restored.params, restored.defaults), {});
    const redundant = resolveModel(def, item, { ...ctx, values: { ...base.defaults } });
    assert.equal(redundant.modified, false);
    const bad = resolveModel(def, item, { ...ctx, values: { alien: true } });
    assert.equal(bad.invalid, true);
    assert.deepEqual(bad.params, base.defaults);
  }
});
