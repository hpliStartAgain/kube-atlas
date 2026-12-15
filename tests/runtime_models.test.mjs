// SPDX-License-Identifier: MIT
// Run: node --test tests/runtime_models.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import shim, { shimTaskModel } from '../web/models/shim-task.js';
import image, { imageSnapshotModel } from '../web/models/image-snapshot.js';
import cri, { criSandboxModel } from '../web/models/cri-sandbox.js';
import { validateWith, deltaOf, resolveModel } from '../web/models/core.js';

const item = (def) => ({ id: def.kind, group: 'runtime' });
const run = (def, ops) => {
  let p = def.defaults();
  for (const op of ops) {
    const before = structuredClone(p);
    const res = def.op(op, p, def.compute(p), item(def));
    assert.ok(res && !res.error, `${def.kind}:${op}: ${res?.error}`);
    assert.deepEqual(p, before, '操作不能修改调用者参数');
    p = res.params;
    assert.equal(validateWith(def, item(def), deltaOf(p, def.defaults())), true);
  }
  return { p, m: def.compute(p) };
};
const reject = (def, p, op) => {
  const before = structuredClone(p);
  const r = def.op(op, p, def.compute(p), item(def));
  assert.ok(r.error, `${op} 应有前置条件反馈`);
  assert.deepEqual(p, before);
};

for (const def of [shim, image, cri]) {
  test(`${def.kind}: 默认、参数拒绝与稳定 ID`, () => {
    assert.deepEqual(def.ids, [def.kind]);
    assert.equal(validateWith(def, item(def), {}), true);
    for (const v of [
      null,
      [],
      1,
      'x',
      { injected: true },
      { ops: 'create' },
      { ops: [1] },
      { ops: ['unknown'] },
      { ops: new Array(1) },
      { ops: new Array(49).fill('start') },
    ]) {
      assert.equal(validateWith(def, item(def), v), false, JSON.stringify(v));
    }
    assert.equal(def.op('unknown', def.defaults(), def.compute(def.defaults())), null);
    reject(def, def.defaults(), 'pop');
  });
}

test('shim: 配置、created init、运行、失败退出、Task 与元数据分别回收', () => {
  const a = run(shim, ['register']);
  assert.equal(a.m.metadata, true);
  assert.equal(a.m.shim, false);
  const b = run(shim, ['register', 'create']);
  assert.equal(b.m.task, 'created');
  assert.equal(b.m.initAlive, true);
  assert.equal(b.m.executing, false);
  assert.equal(b.m.runcAlive, false);
  assert.equal(b.m.exitCode, null);
  const c = run(shim, ['register', 'create', 'start', 'exit:1']);
  assert.equal(c.m.task, 'stopped');
  assert.equal(c.m.exitCode, 1);
  assert.equal(c.m.initAlive, false);
  assert.equal(c.m.shim, true);
  const d = run(shim, ['register', 'create', 'start', 'exit:1', 'delete-task']);
  assert.equal(d.m.metadata, true);
  assert.equal(d.m.task, 'absent');
  assert.equal(d.m.shim, false);
  assert.equal(d.m.exitCode, null);
  assert.deepEqual(d.m.receipt, { generation: 1, exitCode: 1 });
  const e = run(shim, [...d.p.ops, 'delete-meta']);
  assert.equal(e.m.metadata, false);
  assert.equal(e.m.receipt.exitCode, 1);
});

test('shim: 正常退出、未启动删除与重新创建有不同退出语义', () => {
  const a = run(shim, ['register', 'create', 'delete-task']);
  assert.equal(a.m.receipt, null);
  const b = run(shim, ['register', 'create', 'start', 'exit:0', 'delete-task', 'create']);
  assert.equal(b.m.task, 'created');
  assert.equal(b.m.generation, 2);
  assert.equal(b.m.exitCode, null);
  assert.deepEqual(b.m.receipt, { generation: 1, exitCode: 0 });
  let p = { ...b.p, exitCode: 1 };
  p = shim.op('start', p).params;
  p = shim.op('exit', p).params;
  assert.equal(shimTaskModel(p).exitCode, 1);
  p = shim.op('pop', p).params;
  assert.equal(shimTaskModel(p).task, 'running');
  assert.equal(shimTaskModel(shim.defaults()).task, 'absent');
});

test('shim: 运行时删除、重复 start、缺配置和存档乱序均拒绝', () => {
  for (const op of ['start', 'create', 'exit', 'delete-task', 'delete-meta']) reject(shim, shim.defaults(), op);
  const { p } = run(shim, ['register', 'create', 'start']);
  for (const op of ['register', 'create', 'start', 'delete-task', 'delete-meta']) reject(shim, p, op);
  for (const ops of [
    ['create'],
    ['register', 'start'],
    ['register', 'create', 'delete-meta'],
    ['register', 'create', 'start', 'delete-task'],
    ['register', 'create', 'start', 'exit:0', 'start'],
  ]) {
    assert.equal(validateWith(shim, item(shim), { ops }), false);
  }
  for (const exitCode of ['0', -1, 2, NaN, null])
    assert.equal(validateWith(shim, item(shim), { exitCode }), false);
});

test('image: 内容缓存完整不等于 committed / active；逐层展开和独立写入', () => {
  const a = run(image, ['cache:content', 'select', 'fetch']);
  assert.equal(a.m.contentObjects, 4);
  assert.equal(a.m.committed, 0);
  assert.equal(a.m.activeCount, 0);
  assert.match(a.m.last, /缓存命中/);
  reject(image, a.p, 'prepare');
  const b = run(image, [...a.p.ops, 'unpack']);
  assert.equal(b.m.committed, 1);
  reject(image, b.p, 'prepare');
  const c = run(image, [...b.p.ops, 'unpack', 'prepare', 'write-a']);
  assert.equal(c.m.committed, 2);
  assert.equal(c.m.activeCount, 2);
  assert.equal(c.m.a, 'changed');
  assert.equal(c.m.b, 'original');
  assert.equal(c.m.contentObjects, 4);
  const beforeWrite = image.op('pop', c.p).params;
  assert.equal(imageSnapshotModel(beforeWrite).a, 'original');
});

test('image: 双平台选择与缓存快照复用', () => {
  const { m } = run(image, ['platform:arm64', 'cache:snapshots', 'select', 'fetch', 'unpack', 'prepare']);
  assert.equal(m.platform, 'arm64');
  assert.equal(m.committed, 2);
  assert.equal(m.activeCount, 2);
  assert.ok(m.history.some((x) => /无需重新展开/.test(x.text)));
});

test('image: 平台缺项即使内容已缓存仍失败；修复后重试', () => {
  const a = run(image, ['cache:content', 'fault:platform', 'select']);
  assert.equal(a.m.failed, true);
  assert.equal(a.m.selected, false);
  assert.equal(a.m.contentObjects, 4);
  reject(image, a.p, 'unpack');
  const b = run(image, [...a.p.ops, 'fault:none', 'select', 'fetch', 'unpack', 'unpack', 'prepare']);
  assert.equal(b.m.activeCount, 2);
  assert.ok(b.m.history.some((x) => x.failed));
});

test('image: 空间失败保留已提交层，恢复后接续；Prepare 也可独立失败', () => {
  const a = run(image, ['select', 'fetch', 'unpack', 'fault:space', 'unpack']);
  assert.equal(a.m.failed, true);
  assert.equal(a.m.committed, 1);
  assert.equal(a.m.contentObjects, 4);
  const b = run(image, [...a.p.ops, 'fault:none', 'unpack', 'fault:space', 'prepare']);
  assert.equal(b.m.activeCount, 0);
  assert.equal(b.m.committed, 2);
  assert.equal(b.m.failed, true);
  const c = run(image, [...b.p.ops, 'fault:none', 'prepare']);
  assert.equal(c.m.activeCount, 2);
  assert.equal(c.m.failed, false);
});

test('image: 乱序、重复写入与修改已确定的平台均拒绝', () => {
  for (const op of ['fetch', 'unpack', 'prepare', 'write-a']) reject(image, image.defaults(), op);
  for (const ops of [
    ['fetch'],
    ['unpack'],
    ['select', 'prepare'],
    ['cache:content', 'platform:arm64'],
    ['select', 'fault:platform'],
  ])
    assert.equal(validateWith(image, item(image), { ops }), false);
  const { p } = run(image, ['select', 'fetch', 'unpack', 'unpack', 'prepare', 'write-a']);
  for (const op of ['select', 'prepare', 'write-a', 'cache:content', 'platform:arm64']) reject(image, p, op);
  assert.equal(imageSnapshotModel(image.defaults()).activeCount, 0);
});

test('cri: RunPodSandbox 内部阶段、Create 与 Start 分开', () => {
  const a = run(cri, ['sandbox']);
  assert.equal(a.m.sandbox, 'sb-1');
  assert.equal(a.m.netns, 'net-1');
  assert.equal(a.m.sandboxReady, false);
  assert.equal(a.m.attachment, null);
  reject(cri, a.p, 'create');
  const b = run(cri, ['sandbox', 'network', 'create']);
  assert.equal(b.m.sandboxReady, true);
  assert.equal(b.m.containerState, 'created');
  assert.equal(b.m.running, false);
  const c = run(cri, [...b.p.ops, 'start']);
  assert.equal(c.m.containerState, 'running');
  assert.equal(c.m.podUID, 'pod-demo');
  assert.notEqual(c.m.container, c.m.sandbox);
});

test('cri: 单容器重建保持网络；沙箱重建重新建立附件且保留 Pod UID', () => {
  const a = run(cri, ['sandbox', 'network', 'create', 'start']);
  const b = run(cri, [...a.p.ops, 'rebuild-container']);
  assert.notEqual(a.m.container, b.m.container);
  for (const key of ['podUID', 'sandbox', 'netns', 'attachment', 'cniAttempts'])
    assert.equal(a.m[key], b.m[key], key);
  assert.equal(b.m.containerState, 'created');
  const c = run(cri, [...b.p.ops, 'start', 'rebuild-sandbox']);
  assert.notEqual(c.m.sandbox, b.m.sandbox);
  assert.notEqual(c.m.netns, b.m.netns);
  assert.equal(c.m.podUID, b.m.podUID);
  assert.equal(c.m.container, null);
  assert.equal(c.m.sandboxReady, false);
  assert.equal(c.m.attachment, null);
  const d = run(cri, [...c.p.ops, 'network', 'create', 'start']);
  assert.equal(d.m.cniAttempts, 2);
  assert.notEqual(d.m.attachment, b.m.attachment);
  assert.equal(d.m.cleanupCount, 1);
});

test('cri: CNI 失败清理、修复重试与已有网络不受新 ADD 条件影响', () => {
  const a = run(cri, ['cni:fail', 'sandbox', 'network']);
  assert.equal(a.m.failed, true);
  for (const key of ['sandbox', 'netns', 'attachment', 'container']) assert.equal(a.m[key], null);
  assert.equal(a.m.cniAttempts, 1);
  assert.equal(a.m.cleanupCount, 1);
  reject(cri, a.p, 'create');
  reject(cri, a.p, 'mode:host');
  const b = run(cri, [
    ...a.p.ops,
    'cni:ok',
    'sandbox',
    'network',
    'create',
    'start',
    'cni:fail',
    'rebuild-container',
    'start',
  ]);
  assert.equal(b.m.sandbox, 'sb-2');
  assert.equal(b.m.running, true);
  assert.equal(b.m.cniAttempts, 2);
  const c = run(cri, [...b.p.ops, 'rebuild-sandbox', 'network']);
  assert.equal(c.m.failed, true);
  assert.equal(c.m.sandbox, null);
});

test('cri: hostNetwork 分支不调用 CNI，重建后仍使用宿主网络空间', () => {
  const { m } = run(cri, [
    'mode:host',
    'cni:fail',
    'sandbox',
    'network',
    'create',
    'start',
    'rebuild-sandbox',
    'network',
  ]);
  assert.equal(m.netns, 'host-netns');
  assert.equal(m.attachment, null);
  assert.equal(m.cniAttempts, 0);
  assert.equal(m.sandboxReady, true);
  assert.equal(m.failed, false);
});

test('cri: 前置条件、错误存档顺序、回退与还原', () => {
  for (const op of ['network', 'create', 'start', 'rebuild-container', 'rebuild-sandbox'])
    reject(cri, cri.defaults(), op);
  for (const ops of [
    ['network'],
    ['sandbox', 'create'],
    ['sandbox', 'network', 'start'],
    ['sandbox', 'mode:host'],
  ])
    assert.equal(validateWith(cri, item(cri), { ops }), false);
  const { p } = run(cri, ['sandbox', 'network', 'create', 'start']);
  const prev = cri.op('pop', p).params;
  assert.equal(criSandboxModel(prev).containerState, 'created');
  assert.equal(criSandboxModel(cri.defaults()).sandbox, null);
});

test('三个模型：可序列化存档重放、独立实例和有限记录不改变历史', () => {
  const paths = [
    [shim, ['register', 'create', 'start', 'exit:0']],
    [image, ['select', 'fetch', 'unpack']],
    [cri, ['sandbox', 'network', 'create']],
  ];
  for (const [def, ops] of paths) {
    const { p, m } = run(def, ops);
    assert.deepEqual(def.compute(JSON.parse(JSON.stringify(p))), m);
    assert.equal(def.compute(def.defaults()).history.length, 0);
    const limit = def.schema().ops.max;
    // 采用真实可重放的重复操作构造上限输入，再核对下一次操作无写入。
    let full;
    if (def === shim) {
      full = {
        ...def.defaults(),
        ops: [
          'register',
          ...Array.from({ length: 9 }, () => ['create', 'start', 'exit:0', 'delete-task']).flat(),
          'create',
          'start',
          'exit:0',
        ],
      };
    } else if (def === image) full = { ops: ['select', ...Array(limit - 1).fill('fetch')] };
    else full = { ops: Array.from({ length: 24 }, () => ['cni:fail', 'cni:ok']).flat() };
    assert.equal(validateWith(def, item(def), full), true);
    assert.match(def.op(def === shim ? 'delete-task' : def === image ? 'fetch' : 'sandbox', full).error, /步/);
  }
});

const courses = [shim, image, cri].map((def) => ({
  def,
  lesson: JSON.parse(readFileSync(new URL(`../content/runtime/${def.kind}.json`, import.meta.url), 'utf8')),
}));
// 断言锚定实际课文输出，防止步骤重排或课文修订后图仍停在旧位置。
const classroom = {
  'shim-task': [
    {
      source: /containerd=1\.7\.29.*Client Version=v1\.7\.29.*Server Version=v1\.7\.29.*rc=0/,
      values: ['1.7.29', 'v1.7.29 / v1.7.29', 'rc=0'],
      task: 'absent',
    },
    {
      source: /taskStatus=RUNNING.*podContainerIDEqualsMatchedTaskID=true.*taskPIDEqualsContainerPID=true/,
      values: ['RUNNING', '相等', '相等'],
      task: 'running',
    },
    {
      source:
        /shimBinary=containerd-shim-runc-v2.*shimArgumentMatchesSandboxID=true.*shimArgumentMatchesContainerID=false/,
      values: ['containerd-shim-runc-v2', '匹配', '不匹配'],
      task: 'running',
    },
    {
      source: /Spec、Runtime、SnapshotKey.*tasks ls 无该 ID/,
      values: ['Spec / Runtime / SnapshotKey', '无对象'],
      task: 'absent',
    },
    {
      source: /cpu.max=10000 100000.*memory.max=33554432.*ownTaskRemaining=0.*ownCgroupRemaining=false/,
      values: ['10000 100000', '33554432', '0 个 / 不存在'],
      task: 'absent',
    },
  ],
  'image-snapshot': [
    {
      source: /linux\/amd64 与 linux\/arm64.*x86_64.*linux\/amd64 descriptor/,
      values: ['x86_64', 'linux/amd64、linux/arm64', 'linux/amd64'],
      committed: 0,
    },
    {
      source: /manifest.config.*配置 blob.*layers.*应用顺序.*rootfs.diff_ids.*解压流摘要/,
      values: ['指向配置 blob', '按应用顺序列出层', '未压缩层流摘要'],
      committed: 0,
    },
    {
      source: /manifest\/config\/layers 均 complete.*未 unpack/,
      values: ['complete', '未 unpack'],
      committed: 0,
    },
    {
      source: /blob 已齐.*no space left on device.*committed snapshot 不完整.*无法准备 active snapshot/,
      values: ['已齐备', 'no space left on device', 'committed 不完整；active 不可准备'],
      committed: 0,
    },
    {
      source: /相同镜像与父 committed snapshots.*不同 active snapshot key.*A 修改.*B 仍读到原内容/,
      values: ['父链相同；A、B 的 key 不同', '已修改', '仍为原内容'],
      committed: 2,
    },
  ],
  'cri-sandbox': [
    {
      source:
        /crictl → CRI RuntimeService\/ImageService.*ctr → containerd 原生 API.*docker → Docker Engine API/,
      values: ['CRI RuntimeService / ImageService', 'containerd 原生 API', 'Docker Engine API'],
      ready: false,
    },
    {
      source:
        /CONTAINER_RUNNING.*SANDBOX_READY.*podUIDMatchesContainerLabel=true.*podUIDMatchesSandboxMetadata=true.*containerIDEqualsSandboxID=false/,
      values: ['SANDBOX_READY / CONTAINER_RUNNING', '匹配容器 label 与 sandbox metadata', '不相等'],
      ready: true,
    },
    {
      source:
        /podContainerIDEqualsMatchedTaskID=true.*taskPIDEqualsContainerPID=true.*shimArgumentMatchesSandboxID=true/,
      values: ['相等', '相等', '匹配'],
      ready: true,
    },
    {
      source: /RunPodSandbox.*网络环境.*CNI.*CreateContainer\(sandbox_id\).*StartContainer/,
      values: ['建立网络环境并调用 CNI', '引用 sandbox_id', '启动已创建的业务容器'],
      ready: true,
    },
    {
      source:
        /A：FailedCreatePodSandBox.*CNI ADD 失败.*无业务 Task[\s\S]*B：sandbox Ready.*CreateContainer 成功.*StartContainer 入口报错/,
      values: ['FailedCreatePodSandBox', 'CNI ADD 失败', '无'],
      ready: false,
    },
  ],
};

for (const { def, lesson } of courses) {
  for (const [index, expected] of classroom[def.kind].entries()) {
    test(`${def.kind}: 实际课文第 ${index + 1} 步的默认课堂投影`, () => {
      assert.equal(lesson.steps.length, 5);
      assert.ok(lesson.steps[index].command);
      assert.match(lesson.steps[index].output, expected.source);
      const r = resolveModel(def, lesson, { lessonStep: index, mode: 'record', values: {} });
      assert.equal(r.projected, true);
      assert.equal(r.invalid, false);
      assert.equal(r.frame.schematic, true);
      assert.equal(r.frame.readouts.length >= 1 && r.frame.readouts.length <= 4, true);
      assert.deepEqual(
        r.frame.readouts.map((x) => x.value),
        expected.values
      );
      assert.equal(new Set(r.frame.readouts.map((x) => x.k)).size, r.frame.readouts.length);
      assert.ok(r.frame.caption);
      assert.equal(validateWith(def, lesson, r.params), true);
      assert.deepEqual(r.values, {});
      if ('task' in expected) assert.equal(r.state.task, expected.task);
      if ('committed' in expected) assert.equal(r.state.committed, expected.committed);
      if ('ready' in expected) assert.equal(r.state.sandboxReady, expected.ready);
      const restored = resolveModel(
        def,
        lesson,
        JSON.parse(JSON.stringify({ lessonStep: index, mode: 'record', values: r.values }))
      );
      assert.deepEqual(restored.state, r.state);
      assert.deepEqual(restored.frame, r.frame);
    });
  }
  test(`${def.kind}: 课堂回看、改条件、恢复与尚未操作的独立示意`, () => {
    const a = resolveModel(def, lesson, { lessonStep: 1, mode: 'record' });
    const later = resolveModel(def, lesson, { lessonStep: 4, mode: 'record' });
    const back = resolveModel(def, lesson, { lessonStep: 1, mode: 'record' });
    assert.notDeepEqual(later.frame.readouts, a.frame.readouts);
    assert.deepEqual(back.state, a.state);
    assert.deepEqual(back.frame, a.frame);
    const action = def === shim ? 'exit' : def === image ? 'fetch' : 'rebuild-container';
    const changed = def.op(action, back.params, back.state, lesson);
    assert.ok(changed.params);
    const values = deltaOf(changed.params, back.defaults);
    const model = resolveModel(def, lesson, { lessonStep: 1, mode: 'model', values });
    assert.equal(model.projected, false);
    assert.equal(model.modified, true);
    assert.equal(model.invalid, false);
    assert.deepEqual(model.state, def.compute(changed.params));
    assert.deepEqual(resolveModel(def, lesson, { lessonStep: 1, mode: 'record', values: {} }).state, a.state);
    assert.equal(resolveModel(def, lesson, { lessonStep: 1, mode: 'model', values: {} }).projected, false);
    const waiting = resolveModel(def, lesson, { lessonStep: -1, mode: 'record' });
    assert.equal(waiting.waiting, true);
    assert.equal(waiting.frame, null);
    const first = def === shim ? 'register' : def === image ? 'select' : 'sandbox';
    const begun = def.op(first, waiting.params, waiting.state, lesson);
    assert.ok(begun.params);
    const preview = resolveModel(def, lesson, {
      lessonStep: -1,
      mode: 'model',
      values: deltaOf(begun.params, waiting.defaults),
    });
    assert.equal(preview.waiting, false);
    assert.equal(preview.modified, true);
    for (const index of [-1, 5, 1.5, NaN]) assert.equal(def.lessonFrame(index, lesson), null);
    assert.equal(def.lessonFrame(0, { ...lesson, id: 'other' }), null);
    assert.equal(def.lessonFrame(0, { ...lesson, group: 'incidents' }), null);
  });
}

test('课堂投影：早期步骤不披露后续采样或合成计数；多状态保持时刻和分支边界', () => {
  const texts = (def, it, i) =>
    def
      .lessonFrame(i, it)
      .readouts.map((x) => `${x.label}: ${x.value}`)
      .join(';');
  const [s, im, c] = courses.map((x) => x.lesson);
  assert.doesNotMatch(texts(shim, s, 0), /RUNNING|sandbox ID|10000|33554432/);
  assert.doesNotMatch(texts(shim, s, 1), /containerd-shim|sandbox ID|10000|33554432/);
  assert.doesNotMatch(texts(shim, s, 3), /exit=|清理后|10000/);
  assert.match(shim.lessonFrame(4, s).caption, /两个时刻/);
  for (let i = 0; i < 5; i++) assert.doesNotMatch(texts(image, im, i), /4 \/ 4|2 \/ 2|changed|original/);
  assert.doesNotMatch(texts(image, im, 0), /complete|no space|已修改/);
  assert.doesNotMatch(texts(image, im, 1), /complete|no space|已修改/);
  assert.doesNotMatch(texts(image, im, 2), /no space|已修改/);
  assert.match(image.lessonFrame(4, im).caption, /独立.*成功对照/);
  assert.doesNotMatch(texts(cri, c, 0), /SANDBOX_READY|CONTAINER_RUNNING|shim 参数/);
  assert.doesNotMatch(texts(cri, c, 1), /shim 参数|CNI ADD|net-1|attachment-1/);
  const failure = resolveModel(cri, c, { lessonStep: 4, mode: 'record' });
  assert.equal(failure.state.failed, true);
  assert.equal(failure.state.container, null);
  assert.equal(failure.state.sandboxReady, false);
  assert.doesNotMatch(texts(cri, c, 4), /Ready|StartContainer|入口失败|清理|[0-9] \/ [0-9]/);
  assert.match(failure.frame.caption, /分支 A.*分支 B.*另一个对照/);
});
