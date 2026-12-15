// Run: node --experimental-default-type=module --test tests/control_models.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import probes, { probesModel } from '../web/models/probes.js';
import rollout, { rolloutModel } from '../web/models/rollout.js';
import watch, { watchModel } from '../web/models/etcd-watch.js';
import { validateWith, deltaOf } from '../web/models/core.js';
const item = (def) => ({ id: def.kind });
const valid = (def, v) => validateWith(def, item(def), v);
const ticks = (n) => Array(n).fill('tick');

test('each model uses its stable ID, pure replay and a resettable delta', () => {
  for (const def of [probes, rollout, watch]) {
    assert.deepEqual(def.ids, [def.kind]);
    assert.equal(valid(def, {}), true);
    const p = def.defaults(),
      before = JSON.stringify(p);
    assert.deepEqual(def.compute(p), def.compute(JSON.parse(before)));
    assert.equal(JSON.stringify(p), before);
    assert.deepEqual(deltaOf(def.defaults(), def.defaults()), {});
    for (const v of [
      null,
      [],
      1,
      { extra: true },
      { ops: 'tick' },
      { ops: ['unknown'] },
      { ops: Array(100).fill('tick') },
    ])
      assert.equal(valid(def, v), false);
  }
});

test('readiness failure changes eligibility while process and direct response stay up', () => {
  const m = probesModel({ ops: ['pass', 'fail', 'fail', 'fail'] });
  assert.equal(m.ready, false);
  assert.equal(m.running, true);
  assert.equal(m.direct, true);
  assert.equal(m.restarts, 0);
  assert.equal(probesModel({ ops: ['pass', 'fail', 'fail'] }).ready, true);
});

test('readiness success budget and consecutive counters reset on opposite result', () => {
  assert.equal(probesModel({ success: 2, ops: ['pass'] }).ready, false);
  assert.equal(probesModel({ success: 2, ops: ['pass', 'pass'] }).ready, true);
  const m = probesModel({ success: 2, failure: 1, ops: ['pass', 'pass', 'fail', 'pass'] });
  assert.equal(m.ready, false);
  assert.equal(m.successes, 1);
  assert.equal(m.failures, 0);
  assert.equal(probesModel({ ops: ['fail', 'pass', 'fail', 'fail'] }).failures, 2);
});

test('startup blocks readiness and liveness until successful; startup stops after success', () => {
  for (const probe of ['readiness', 'liveness']) {
    assert.equal(valid(probes, { probe, startup: true, ops: ['fail'] }), false);
    const m = probesModel({ probe, startup: true, ops: ['gate:fail', 'gate:pass', 'pass'] });
    assert.equal(m.started, true);
    assert.equal(m.running, true);
    assert.equal(m.ready, true);
    assert.equal(m.gateFailures, 0);
  }
  assert.equal(valid(probes, { probe: 'startup', ops: ['pass', 'fail'] }), false);
  assert.equal(probesModel({ probe: 'startup', ops: ['pass'] }).ready, true);
});

test('liveness and startup termination follow restart policy; restart is a separate step', () => {
  for (const probe of ['liveness', 'startup']) {
    const m = probesModel({ probe, failure: 1, ops: ['fail'] });
    assert.equal(m.running, false);
    assert.equal(m.restartPending, true);
    assert.equal(m.restarts, 0);
    const n = probesModel({ probe, failure: 1, ops: ['fail', 'restart'] });
    assert.equal(n.running, true);
    assert.equal(n.restarts, 1);
    assert.equal(n.failures, 0);
    assert.equal(valid(probes, { probe, failure: 1, policy: 'Never', ops: ['fail', 'restart'] }), false);
  }
  const m = probesModel({ startup: true, failure: 1, ops: ['gate:fail', 'restart'] });
  assert.equal(m.gated, true);
  assert.equal(m.restarts, 1);
});

test('probe configuration and operation order are strictly validated', () => {
  for (const v of [
    { failure: 0 },
    { success: 4 },
    { failure: '3' },
    { policy: 'Sometimes' },
    { probe: 'liveness', success: 2 },
    { probe: 'startup', startup: true },
    { ops: ['restart'] },
    { ops: ['gate:pass'] },
  ])
    assert.equal(valid(probes, v), false);
  const p = probes.defaults(),
    r = probes.op('restart', p, probesModel(p));
  assert.ok(r.error);
  assert.deepEqual(p.ops, []);
  assert.deepEqual(probes.adjust({ ...p, probe: 'liveness', success: 3, ops: ['pass'] }), {
    ...p,
    probe: 'liveness',
    success: 1,
    ops: [],
  });
});

test('single replica failure reproduces observed counts with old backend serving', () => {
  const m = rolloutModel({ ops: ['start', 'tick'] });
  assert.deepEqual([m.total, m.updated, m.ready, m.available, m.old, m.fresh.length], [2, 1, 1, 1, 1, 1]);
  assert.equal(m.reachable, true);
  assert.equal(m.complete, false);
});

test('deadline reports failure and preserves replicas; later ticks keep state', () => {
  const atDeadline = rolloutModel({ ops: ['start', ...ticks(4)] });
  assert.equal(atDeadline.time - atDeadline.progressAt, 30);
  assert.equal(atDeadline.condition, 'ReplicaSetUpdated');
  const m = rolloutModel({ ops: ['start', ...ticks(5)] });
  assert.equal(m.condition, 'ProgressDeadlineExceeded');
  assert.equal(m.old, 1);
  assert.equal(m.fresh.length, 1);
  assert.equal(m.generation, 2);
  assert.equal(m.reachable, true);
  const n = rolloutModel({ ops: ['start', ...ticks(9)] });
  assert.equal(n.condition, 'ProgressDeadlineExceeded');
  assert.equal(n.old, 1);
});

test('explicit template repair reuses original RS and recovers after deadline', () => {
  const m = rolloutModel({ ops: ['start', ...ticks(5), 'repair', 'tick'] });
  assert.equal(m.complete, true);
  assert.equal(m.old, 1);
  assert.equal(m.fresh.length, 0);
  assert.equal(m.updated, 1);
  assert.equal(m.generation, 3);
});

test('readiness and minReadySeconds separate updated, ready, available', () => {
  const m = rolloutModel({ fault: 'none', minReady: 20, ops: ['start', 'tick', 'tick'] });
  assert.deepEqual([m.updated, m.ready, m.available, m.old], [1, 2, 1, 1]);
  assert.equal(m.complete, false);
  const n = rolloutModel({ fault: 'none', minReady: 20, ops: ['start', ...ticks(4)] });
  assert.equal(n.complete, true);
  assert.equal(n.available, 1);
  assert.equal(n.old, 0);
});

test('permissive unavailable budget allows zero endpoints with single replica', () => {
  const m = rolloutModel({ strategy: 'replace', ops: ['start', ...ticks(2)] });
  assert.equal(m.old, 0);
  assert.equal(m.updated, 1);
  assert.equal(m.available, 0);
  assert.equal(m.reachable, false);
});

test('request success and rollout completion are independent', () => {
  const m = rolloutModel({ fault: 'none', route: 'broken', ops: ['start', ...ticks(2)] });
  assert.equal(m.complete, true);
  assert.equal(m.available, 1);
  assert.equal(m.endpoints, 1);
  assert.equal(m.reachable, false);
});

test('all rollout configurations converge when healthy and honor capacity budgets', () => {
  for (const replicas of [1, 3])
    for (const strategy of ['safe', 'replace'])
      for (const minReady of [0, 20]) {
        const m = rolloutModel({ replicas, strategy, minReady, fault: 'none', ops: ['start', ...ticks(24)] });
        assert.equal(m.complete, true, JSON.stringify({ replicas, strategy, minReady }));
        for (const r of m.history) {
          assert.ok(r.total <= replicas + m.surge);
          assert.ok(r.available >= replicas - m.unavailable);
        }
      }
});

test('rollout rejects out-of-range archives and impossible order', () => {
  for (const v of [
    { strategy: 'Recreate' },
    { replicas: 0 },
    { minReady: -1 },
    { deadline: 20 },
    { ops: ['tick'] },
    { ops: ['repair'] },
    { ops: ['start', 'start'] },
    { ops: ['start', 'repair', 'repair'] },
  ])
    assert.equal(valid(rollout, v), false);
  assert.ok(rollout.op('tick', rollout.defaults()).error);
});

test('LIST establishes snapshot and WATCH receives live writes and deletes', () => {
  const m = watchModel({ ops: ['list', 'watch', 'write', 'delete', 'write'] });
  assert.equal(m.same, true);
  assert.equal(m.status, 'watching');
  assert.equal(m.lag, 0);
  assert.deepEqual(
    m.received.map((e) => e.type),
    ['MODIFIED', 'DELETED', 'ADDED']
  );
  assert.equal(m.cacheRV, m.sourceRV);
  assert.match(m.sourceRV, /^rv:[a-z]~q$/);
});

test('disconnect leaves local stale; valid resume replays missed intermediate events', () => {
  const ops = ['list', 'watch', 'disconnect', 'write', 'delete'];
  const stale = watchModel({ ops });
  assert.equal(stale.cache, 'blue');
  assert.equal(stale.source, null);
  assert.equal(stale.lag, 2);
  const m = watchModel({ ops: [...ops, 'watch'] });
  assert.equal(m.cache, null);
  assert.equal(m.lag, 0);
  assert.deepEqual(
    m.received.map((e) => e.type),
    ['MODIFIED', 'DELETED']
  );
});

test('window expiration yields 410; fresh LIST replaces cache and skips intermediate events', () => {
  const ops = ['list', 'watch', 'disconnect', 'write', 'delete', 'write', 'watch'];
  const gone = watchModel({ ops });
  assert.equal(gone.status, 'gone');
  assert.equal(gone.cache, 'blue');
  assert.equal(gone.received.length, 0);
  assert.equal(valid(watch, { ops: [...ops, 'watch'] }), false);
  const m = watchModel({ ops: [...ops, 'list', 'watch', 'write'] });
  assert.equal(m.same, true);
  assert.equal(m.skipped, 3);
  assert.equal(m.received.length, 1);
});

test('larger window retains reconnect history and explicit expiry is distinguishable', () => {
  const ops = ['list', 'watch', 'disconnect', 'write', 'write', 'write'];
  assert.equal(watchModel({ window: 5, ops: [...ops, 'watch'] }).received.length, 3);
  assert.equal(watchModel({ window: 5, ops: [...ops, 'expire', 'watch'] }).status, 'gone');
});

test('LIST may reach same final value without replaying intermediate delete/add', () => {
  const m = watchModel({ ops: ['list', 'delete', 'write', 'list'] });
  assert.equal(m.same, true);
  assert.equal(m.skipped, 2);
  assert.equal(m.received.length, 0);
});

test('watch archives reject bad sequence, double delete and invalid windows', () => {
  for (const v of [
    { window: 0 },
    { window: '2' },
    { ops: ['watch'] },
    { ops: ['disconnect'] },
    { ops: ['expire'] },
    { ops: ['delete', 'delete'] },
    { ops: ['list', 'watch', 'list'] },
    { ops: ['list', 'watch', 'watch'] },
  ])
    assert.equal(valid(watch, v), false);
  assert.ok(watch.op('watch', watch.defaults()).error);
});

test('action histories can be popped and serialized with identical computed result', () => {
  for (const [def, op] of [
    [probes, 'pass'],
    [rollout, 'start'],
    [watch, 'list'],
  ]) {
    const p = def.defaults(),
      next = def.op(op, p, def.compute(p)).params;
    assert.equal(valid(def, JSON.parse(JSON.stringify(next))), true);
    assert.deepEqual(def.compute(next), def.compute(JSON.parse(JSON.stringify(next))));
    const popped = def.op('pop', next, def.compute(next)).params;
    assert.deepEqual(def.compute(popped), def.compute(p));
    assert.ok(def.op('pop', p, def.compute(p)).error);
  }
});

// 课堂帧使用实际课程源文件，验证每一步的观察、回看与自由推演分界。
import { readFileSync } from 'node:fs';
import journey from '../web/models/journey.js';
import controllers from '../web/models/controllers.js';
import scheduler from '../web/models/scheduler.js';
import service, { serviceSnapshot } from '../web/models/service.js';
import { resolveModel, kit } from '../web/models/core.js';

const FRAME_DEFS = new Map([
  ['probes', probes],
  ['rollout', rollout],
  ['etcd-watch', watch],
  ['pod-journey', journey],
  ['controllers', controllers],
  ['scheduler', scheduler],
  ['service-path', service],
]);
const courses = Object.fromEntries(
  [...FRAME_DEFS.keys()].map((id) => [
    id,
    JSON.parse(readFileSync(new URL(`../content/cluster/${id}.json`, import.meta.url), 'utf8')),
  ])
);
const at = (id, index, ctx = {}) =>
  resolveModel(FRAME_DEFS.get(id), courses[id], { lessonStep: index, mode: 'record', ...ctx });
const observation = (result) => result.frame.readouts.map((r) => `${r.label}：${r.value}`).join('；');

test('七门实际课程的全部 36 步均有合法课堂帧，逐步回看与 JSON 往返一致', () => {
  let count = 0;
  for (const [id, def] of FRAME_DEFS) {
    const course = courses[id],
      sourceBefore = JSON.stringify(course);
    for (let index = 0; index < course.steps.length; index += 1) {
      const frame = def.lessonFrame(index, course);
      assert.ok(frame && frame.caption && frame.readouts.length, `${id}:${index}`);
      assert.equal(
        validateWith(def, course, { ...def.defaults(course, {}), ...frame.values }),
        true,
        `${id}:${index}`
      );
      assert.equal(typeof frame.schematic, 'boolean');
      const current = at(id, index),
        saved = JSON.parse(JSON.stringify(current.values));
      assert.equal(current.projected, true);
      assert.equal(current.invalid, false);
      assert.equal(current.modified, false);
      assert.deepEqual(at(id, index, { values: saved }).state, current.state, `${id}:${index} 刷新`);
      assert.deepEqual(at(id, index, { values: saved }).frame, current.frame);
      if (index) {
        at(id, index - 1);
        assert.deepEqual(at(id, index).frame, frame, `${id}:${index} 回看`);
      }
      count += 1;
    }
    assert.equal(JSON.stringify(course), sourceBefore);
  }
  assert.equal(count, 36);
});

test('未执行、未知位置与其它条目没有课堂观察；旧调用继续使用原默认值', () => {
  for (const [id, def] of FRAME_DEFS) {
    for (const index of [-1, 0.5, NaN, courses[id].steps.length, 999])
      assert.equal(def.lessonFrame(index, courses[id]), null, `${id}:${index}`);
    assert.equal(def.lessonFrame(0, { id: 'other' }), null);
    assert.equal(at(id, -1).frame, null);
    const legacy = resolveModel(def, courses[id], {});
    assert.equal(legacy.frame, null);
    assert.deepEqual(legacy.params, def.defaults(courses[id], {}));
  }
});

test('课堂变化相对当前帧保存，模型模式不覆盖课堂读数，还原回到同一步', () => {
  const changes = {
    probes: { probe: 'liveness', ops: [] },
    rollout: { replicas: 3, ops: [] },
    'etcd-watch': { window: 5 },
    'pod-journey': { t: 0 },
    controllers: { ops: [] },
    scheduler: { cpu: 250 },
    'service-path': { ready: 0 },
  };
  for (const [id] of FRAME_DEFS) {
    const baseline = at(id, 1),
      changed = at(id, 1, { values: changes[id] });
    assert.equal(changed.invalid, false, id);
    assert.equal(changed.modified, true, id);
    assert.equal(changed.projected, false, id);
    assert.deepEqual(at(id, 1, { values: JSON.parse(JSON.stringify(changed.values)) }).state, changed.state);
    assert.equal(at(id, 1, { mode: 'model', values: changes[id] }).projected, false, id);
    assert.equal(at(id, 1, { mode: 'model', values: {} }).projected, false, `${id} 空差量仍为模型`);
    assert.equal(at(id, 1, { mode: 'record', values: {} }).projected, true, `${id} 返回课堂`);
    assert.deepEqual(at(id, 1, { values: {} }).state, baseline.state);
    assert.equal(at(id, 1, { values: { unknown: true } }).invalid, true);
    assert.deepEqual(at(id, 1, { values: { unknown: true } }).frame, baseline.frame);
  }
});

test('探针课堂 2→1→0→2 端点与实测正文对应，进程退出对照不冒充 liveness 命令', () => {
  const course = courses.probes;
  [2, 1, 0, 2].forEach((n, index) => {
    const read = observation(at('probes', index));
    assert.match(read, new RegExp(`就绪数：${n} / 2`));
    assert.match(read, /restarts 0/);
    assert.match(course.steps[index].output, n ? /atlas-web-b/ : /rc=1/);
    assert.match(read, n ? /atlas-web-b/ : /rc=1/);
  });
  assert.doesNotMatch(observation(at('probes', 0)), /直连|CrashLoopBackOff/);
  assert.match(observation(at('probes', 1)), /直连 web-a:8080：atlas-web-a/);
  assert.match(observation(at('probes', 2)), /atlas-web-a \/ atlas-web-b/);
  assert.match(course.steps[4].command, /sleep 5; exit 1/);
  assert.match(at('probes', 4).frame.caption, /未配置 liveness/);
  assert.match(observation(at('probes', 4)), /running 与 waiting\(CrashLoopBackOff\) 交替/);
});

test('rollout 帧支持课文双副本与 600 秒，20 秒客户端超时与失败条件分开', () => {
  for (let index = 0; index < 5; index += 1) {
    const result = at('rollout', index);
    assert.equal(result.params.replicas, 2);
    assert.equal(result.params.deadline, 600);
  }
  assert.match(courses.rollout.steps[1].output, /revision: 2/);
  assert.equal(at('rollout', 1).state.old, 0);
  assert.equal(at('rollout', 1).state.fresh.length, 2);
  assert.match(observation(at('rollout', 2)), /2 \/ 2 \/ 2/);
  assert.doesNotMatch(observation(at('rollout', 0)), /旧版本正文|ProgressDeadlineExceeded/);
  assert.match(courses.rollout.steps[3].command, /--timeout=20s/);
  assert.match(at('rollout', 3).frame.caption, /20 秒.*不能单独证明/);
  assert.match(observation(at('rollout', 3)), /False \/ ProgressDeadlineExceeded/);
  assert.match(observation(at('rollout', 4)), /业务验证正文：atlas-web/);
});

test('LIST/WATCH 帧区分对象版本、pods 过期请求、ConfigMap 事件及成员检查', () => {
  assert.match(courses['etcd-watch'].steps[0].output, /12345\n12389/);
  assert.match(observation(at('etcd-watch', 0)), /12345 → 12389/);
  assert.doesNotMatch(observation(at('etcd-watch', 0)), /410|12420/);
  assert.match(courses['etcd-watch'].steps[1].command, /pods\?resourceVersion=1/);
  assert.match(observation(at('etcd-watch', 1)), /pods，resourceVersion=1/);
  assert.equal(at('etcd-watch', 1).state.status, 'gone');
  assert.match(observation(at('etcd-watch', 2)), /MODIFIED.*k=v3.*12420/);
  assert.match(courses['etcd-watch'].steps[2].output, /"resourceVersion":"12420"/);
  assert.match(observation(at('etcd-watch', 3)), /readyz check passed.*无 alarm/);
  assert.match(observation(at('etcd-watch', 4)), /members: 3, healthy: 3/);
});

test('Pod 旅程帧分别表示混合阶段、节点绑定、Ready 与替代 UID，不产生 Service 端点', () => {
  assert.match(courses['pod-journey'].steps[0].output, /ContainerCreating[\s\S]*Pending/);
  assert.match(observation(at('pod-journey', 0)), /ContainerCreating.*Pending/);
  assert.match(observation(at('pod-journey', 1)), /NODE：node-1.*1 \/ 1/);
  assert.match(observation(at('pod-journey', 2)), /True \/ node-1/);
  assert.match(at('pod-journey', 2).frame.caption, /没有读取 Ready/);
  assert.match(observation(at('pod-journey', 3)), /Ready=True.*Running/);
  assert.match(courses['pod-journey'].steps[4].output, /8a2d4f7b/);
  assert.match(observation(at('pod-journey', 4)), /原 UID 3f6b8c1e-….*新 UID 8a2d4f7b-…/);
  for (let i = 0; i < 5; i += 1) assert.doesNotMatch(observation(at('pod-journey', i)), /Ready 端点/);
});

test('控制器帧基线为 2，批量创建不补 Ready 数，健康与配额反例和末步采样分开', () => {
  assert.equal(at('controllers', 0).state.desired, 2);
  assert.equal(at('controllers', 0).state.actual, 2);
  assert.match(at('controllers', 1).frame.caption, /多个 Running Pod.*没有.*完整副本数/);
  assert.match(observation(at('controllers', 2)), /2 → 3 → 5.*未给固定数值/);
  assert.match(courses.controllers.steps[2].output, /2→3→5/);
  assert.equal(at('controllers', 3).state.retries, 0);
  assert.match(observation(at('controllers', 3)), /无 Warning.*若配额不足/);
  assert.match(courses.controllers.steps[4].output, /2 2 2 2 2 2/);
  assert.match(at('controllers', 4).frame.caption, /先读字段再 scale.*不能拼成同一连续采样/);
});

test('调度帧按实测单节点对象与影响范围显示，不把四节点得分写成现场', () => {
  assert.match(observation(at('scheduler', 0)), /Running.*true/);
  assert.doesNotMatch(observation(at('scheduler', 0)), /node-[abcd]|得分/);
  assert.match(courses.scheduler.steps[1].output, /0\/1 nodes are available/);
  assert.match(observation(at('scheduler', 1)), /nonexistent.*Pending \/ false.*False \/ Unschedulable.*0\/1/);
  assert.match(observation(at('scheduler', 2)), /Pending.*web-a.*web-b.*atlas-web-b/);
  assert.match(observation(at('scheduler', 3)), /Running \/ true.*rc=0；body=atlas-web-a/);
  assert.match(courses.scheduler.steps[4].output, /cpu 1900m, memory 3Gi/);
  assert.match(at('scheduler', 4).frame.caption, /不是恢复后重测/);
});

test('Service 课堂各步地址、端口和单次正文准确，值班案例仍按原证据快照', () => {
  const selectors = ['web', 'api', 'web', 'web', 'web', 'web'];
  for (let i = 0; i < 6; i += 1) {
    assert.equal(at('service-path', i).params.selector, selectors[i]);
    assert.equal(at('service-path', i).params.targetPort, i === 3 ? 80 : 8080);
    assert.doesNotMatch(observation(at('service-path', i)), /203\.0\.113\.40|198\.51\.100\.37|node-a|node-b/);
  }
  for (const i of [0, 2]) {
    assert.match(courses['service-path'].steps[i].output, /atlas-web-a/);
    assert.match(observation(at('service-path', i)), /经 Service 请求：atlas-web-a/);
  }
  assert.match(observation(at('service-path', 1)), /endpoints \[\]（空）.*curl: \(7\).*atlas-web-a/);
  assert.match(observation(at('service-path', 3)), /ready=true.*ports 80\/TCP.*curl: \(7\)/);
  assert.match(observation(at('service-path', 4)), /经 Service 请求：atlas-web-b/);
  assert.match(at('service-path', 5).frame.caption, /教学样例.*未在现场采集/);
  const incident = JSON.parse(
    readFileSync(new URL('../content/incidents/service-selector.json', import.meta.url), 'utf8')
  );
  assert.equal(service.lessonFrame(0, incident), null);
  for (const fixed of [false, true]) {
    const res = resolveModel(service, incident, { lessonStep: 1, fixed });
    assert.equal(res.frame, null);
    assert.equal(res.projected, false);
    for (const p of incident.probes)
      assert.equal(serviceSnapshot({}, fixed).outputs[p.id], p[fixed ? 'after' : 'before']);
  }
});

class FrameNode {
  constructor(tag, text = '') {
    this.tagName = tag;
    this.attrs = {};
    this.children = [];
    this.text = text;
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  set textContent(v) {
    this.text = String(v);
    this.children = [];
  }
  get textContent() {
    return this.text + this.children.map((n) => n.textContent).join('');
  }
}

test('全部课堂图的 SVG 文字来自本步 readouts；自由调整后恢复计算图', () => {
  const before = globalThis.document;
  globalThis.document = {
    createElement: (t) => new FrameNode(t),
    createElementNS: (ns, t) => new FrameNode(t),
    createTextNode: (t) => new FrameNode('#text', String(t)),
  };
  try {
    for (const [id, def] of FRAME_DEFS)
      for (let i = 0; i < courses[id].steps.length; i += 1) {
        const resolved = at(id, i);
        const R = {
          ...resolved,
          item: courses[id],
          kit: (v) => kit(`unit-${id}-${i}`, v),
          act: () => new FrameNode('button'),
          seg: () => new FrameNode('group'),
          known: () => true,
          incident: false,
        };
        const view = def.render(R);
        for (const variant of ['wide', 'narrow']) {
          if (resolved.frame.schematic) {
            assert.ok(
              view[variant].attrs['aria-label'].startsWith(resolved.frame.caption),
              `${id}:${i}:${variant}`
            );
            for (const readout of resolved.frame.readouts)
              assert.ok(
                view[variant].textContent.includes(String(readout.value).replaceAll('\n', '')),
                `${id}:${i}:${variant}:${readout.k}`
              );
          } else {
            assert.match(view[variant].textContent, /192\.0\.2\.11/);
            assert.match(view[variant].textContent, /192\.0\.2\.12/);
            if ([0, 2, 4].includes(i))
              assert.match(
                view[variant].textContent,
                new RegExp(i === 4 ? '返回 (atlas-)?web-b' : '返回 (atlas-)?web-a')
              );
            if (i === 3) assert.match(view[variant].textContent, /PORTS 80/);
          }
        }
        if (id === 'service-path')
          assert.doesNotMatch(view.wide.textContent, /203\.0\.113\.40|198\.51\.100\.37/);
        if (['probes', 'rollout', 'etcd-watch', 'pod-journey'].includes(id))
          assert.equal(view.extra == null, true);
        const differences = {
          probes: { failure: 5, ops: [] },
          rollout: { route: 'broken' },
          'etcd-watch': { window: 5 },
          'pod-journey': { replicas: 3 },
          controllers: { quota: '4' },
          scheduler: { cpu: 250 },
          'service-path': { ready: 0 },
        };
        const model = at(id, i, { mode: 'model', values: differences[id] });
        assert.equal(model.projected, false, `${id}:${i} 调整`);
        const modelView = def.render({ ...R, ...model });
        assert.notEqual(modelView.wide.textContent, view.wide.textContent);
      }
  } finally {
    globalThis.document = before;
  }
});
