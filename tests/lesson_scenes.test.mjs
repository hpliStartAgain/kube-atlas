// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { lessonSceneIds, lessonSceneState } from '../web/models/lesson-scenes.js';
import { modelKind, validateModelValues } from '../web/models.js';

const lessons = ['kernel', 'runtime', 'cluster'].flatMap((group) =>
  readdirSync(new URL(`../content/${group}/`, import.meta.url))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(new URL(`../content/${group}/${f}`, import.meta.url), 'utf8')))
);
const targets = lessons.filter((item) => modelKind(item) === 'generic');

test('all 19 actual generic lessons have mechanisms; specialized models and topology keep their resolution', () => {
  assert.deepEqual([...lessonSceneIds].sort(), targets.map((l) => l.id).sort());
  assert.deepEqual(
    ['kernel', 'runtime', 'cluster'].map((g) => targets.filter((l) => l.group === g).length),
    [8, 2, 9]
  );
  for (const item of lessons.filter((l) => modelKind(l) !== 'generic'))
    assert.equal(lessonSceneState(item), null);
  assert.equal(typeof globalThis.document, 'undefined', 'Node import must not access the DOM');
});

for (const item of targets) {
  test(`${item.id}: initial selection, every observed step, rewind and JSON restoration preserve evidence identity`, () => {
    const original = JSON.stringify(item);
    const waiting = lessonSceneState(item, { activeIndex: 0, lessonStep: -1, executed: [] });
    assert.equal(waiting.output, '');
    assert.equal(waiting.evidence, '');
    assert.equal(
      waiting.nodes.reduce((sum, n) => sum + n.done, 0),
      0
    );
    for (let step = 0; step < item.steps.length; step++) {
      const ctx = {
        activeIndex: step,
        lessonStep: step,
        executed: Array.from({ length: step + 1 }, (_, i) => i),
      };
      const state = lessonSceneState(item, ctx);
      assert.equal(state.output, item.steps[step].output);
      assert.equal(state.step, step);
      assert.equal(
        state.nodes.findIndex((n) => n.current),
        item.steps[step].focus
      );
      assert.equal(
        state.nodes.reduce((sum, n) => sum + n.done, 0),
        step + 1
      );
      assert.equal(state.has(step + 1), false);
      const restored = lessonSceneState(JSON.parse(original), JSON.parse(JSON.stringify(ctx)));
      assert.equal(restored.output, state.output);
      for (let pick = 0; pick < item.nodes.length; pick++) {
        assert.equal(validateModelValues(item, { pick }), true);
        const selected = lessonSceneState(item, ctx, pick);
        assert.equal(selected.nodes[pick].selected, true);
        assert.equal(selected.output, state.output, 'selection cannot execute a step');
      }
      const rewind = lessonSceneState(item, { ...ctx, activeIndex: 0, lessonStep: 0 });
      assert.equal(rewind.output, item.steps[0].output);
      assert.equal(rewind.has(1), false, 'rewinding hides later diagram observations');
    }
    assert.equal(JSON.stringify(item), original, 'presentation cannot mutate course data');
  });
}

test('unknown, malformed, unexecuted and sparse states retain unknown observations', () => {
  assert.equal(lessonSceneState(null), null);
  assert.equal(lessonSceneState({ id: 'unrecognized', nodes: [] }), null);
  assert.equal(lessonSceneState({ id: 'memory-oom', nodes: ['a', 'b', 'c'] }), null);
  const item = targets.find((l) => l.id === 'ns-handles');
  for (const executed of [undefined, {}, ['0'], [-1, 999], [NaN]]) {
    const state = lessonSceneState(item, { executed, lessonStep: 0, activeIndex: 99 }, 999);
    assert.equal(state.output, '');
    assert.equal(state.step, -1);
    assert.equal(state.active, -1);
    assert.equal(state.selected, -1);
  }
  const sparse = lessonSceneState(item, { executed: [3, 3], lessonStep: 3 });
  assert.equal(sparse.has(1), false);
  assert.equal(sparse.has(0), false);
  assert.equal(
    sparse.nodes.reduce((sum, n) => sum + n.done, 0),
    1
  );
  const unexecuted = lessonSceneState(item, { executed: [0], lessonStep: 2, activeIndex: 2 });
  assert.equal(unexecuted.output, '');
  const preview = lessonSceneState(item, { executed: [0], lessonStep: 0, activeIndex: 4 });
  assert.equal(preview.step, 0);
  assert.equal(preview.active, 4);
});

test('presentation logic does not depend on mutable titles, questions or choices', () => {
  for (const item of targets) {
    const changed = structuredClone(item);
    changed.title = '另一个标题';
    changed.steps.forEach((step) => {
      step.title = '改写后的标题';
      step.explain = '';
      step.predict = null;
    });
    const ctx = { executed: [0], activeIndex: 0, lessonStep: 0 };
    const a = lessonSceneState(item, ctx);
    const b = lessonSceneState(changed, ctx);
    assert.equal(a.step, b.step);
    assert.equal(a.output, b.output);
    assert.deepEqual(a.nodes, b.nodes);
  }
});

test('every lesson object has a concise role independent of progress and selection', () => {
  let count = 0;
  for (const item of targets) {
    const waiting = lessonSceneState(item);
    const all = lessonSceneState(
      item,
      {
        executed: item.steps.map((_, i) => i),
        lessonStep: item.steps.length - 1,
        activeIndex: item.steps.length - 1,
      },
      0
    );
    assert.equal(new Set(waiting.nodes.map((n) => n.role)).size, item.nodes.length, item.id);
    for (const [i, node] of waiting.nodes.entries()) {
      count++;
      assert.match(node.role, /[\u3400-\u9fff]/u, `${item.id}: ${node.name}`);
      assert.ok(node.role.length <= 6, `${item.id}: role must fit narrow cards`);
      assert.doesNotMatch(node.role, /机制位置|已操作|待观察|\d|已完成|已成功|已失败|已异常|已健康|待查/u);
      assert.equal(all.nodes[i].role, node.role);
      assert.equal(lessonSceneState(item, {}, i).nodes[i].role, node.role);
    }
  }
  assert.equal(count, 104);
});

test('adjacent request, storage and process objects explain distinct responsibilities', () => {
  const roles = (id) => lessonSceneState(targets.find((l) => l.id === id)).nodes.map((n) => n.role);
  assert.deepEqual(roles('api-admission').slice(2), [
    '识别请求身份',
    '核对动作权限',
    '检查对象约束',
    '持久保存对象',
  ]);
  assert.deepEqual(roles('pvc-csi'), [
    '申请存储空间',
    '定义并供应卷',
    '提供存储卷',
    '关联卷与节点',
    '协调卷的挂载',
    '执行节点挂载',
  ]);
  assert.deepEqual(roles('ns-handles').slice(3), ['映射内外身份', '定位资源控制']);
  assert.deepEqual(roles('capabilities').slice(1, 4), ['划分特权能力', '限制执行增权', '过滤系统调用']);
});

test('progress distinguishes unrun, partial, complete and objects without related steps', () => {
  for (const item of targets) {
    const initial = lessonSceneState(item);
    for (const [i, node] of initial.nodes.entries()) {
      if (!node.related.length) {
        const all = lessonSceneState(item, { executed: item.steps.map((_, j) => j) });
        assert.equal(node.progress, null);
        assert.equal(node.progressLabel, '');
        assert.equal(all.nodes[i].progress, null);
        assert.equal(all.nodes[i].progressLabel, '');
        continue;
      }
      assert.equal(node.progress, 'unrun');
      assert.equal(node.progressLabel, `已运行 0 / ${node.related.length} 个关联步骤`);
      const first = lessonSceneState(item, { executed: [node.related[0], node.related[0]] }, i).nodes[i];
      assert.equal(first.done, 1, 'repeated execution is counted once');
      assert.equal(first.progress, node.related.length > 1 ? 'partial' : 'complete');
      const complete = lessonSceneState(item, { executed: node.related }).nodes[i];
      assert.equal(complete.progress, 'complete');
      assert.equal(complete.progressLabel, `已运行 ${node.related.length} / ${node.related.length} 个关联步骤`);
    }
  }
});

test('selection, future preview, rewind and restoration preserve actual step progress', () => {
  for (const item of targets) {
    const executed = item.steps.map((_, i) => i);
    const ctx = { executed, lessonStep: item.steps.length - 1, activeIndex: item.steps.length - 1 };
    const complete = lessonSceneState(item, ctx);
    const rewound = lessonSceneState(item, { ...ctx, lessonStep: 0, activeIndex: 0 });
    assert.deepEqual(
      rewound.nodes.map((n) => n.progressLabel),
      complete.nodes.map((n) => n.progressLabel)
    );
    const preview = { executed: [0], lessonStep: 0, activeIndex: item.steps.length - 1 };
    const a = lessonSceneState(item, preview, item.nodes.length - 1);
    const restored = lessonSceneState(JSON.parse(JSON.stringify(item)), JSON.parse(JSON.stringify(preview)));
    assert.deepEqual(
      a.nodes.map((n) => [n.role, n.done, n.progress]),
      restored.nodes.map((n) => [n.role, n.done, n.progress])
    );
    assert.equal(a.output, item.steps[0].output);
    assert.equal(a.reading, restored.reading);
  }
});

test('reading prompts belong to the observed step and appear only after execution', () => {
  for (const item of targets) {
    assert.equal(lessonSceneState(item).reading, '');
    for (const [i, step] of item.steps.entries()) {
      const state = lessonSceneState(item, { executed: [i], lessonStep: i, activeIndex: 0 });
      assert.ok(state.reading.length > 0);
      assert.doesNotMatch(state.reading, /本步材料|看本步|已完成|恢复正常/u);
      assert.equal(state.output, step.output);
      if (step.evidence) assert.equal(state.evidence, step.evidence);
    }
  }
});

test('SLO report remains an unsolved correction exercise with its raw output intact', () => {
  const item = targets.find((l) => l.id === 'observe-slo');
  const waiting = lessonSceneState(item, { executed: [0, 1], lessonStep: 2, activeIndex: 2 });
  assert.equal(waiting.output, '');
  assert.equal(waiting.reading, '');
  assert.equal(waiting.evidence, '');
  const state = lessonSceneState(item, { executed: [0, 1, 2], lessonStep: 2, activeIndex: 2 });
  assert.equal(state.output, item.steps[2].output);
  assert.match(state.output, /latency SLI \(<300ms\) = 0\.9/u);
  assert.match(state.evidence, /纠错练习/u);
  assert.doesNotMatch(state.reading + state.evidence, /8\s*\/\s*10|0\.8|哪一行.*SLI/u);
});
