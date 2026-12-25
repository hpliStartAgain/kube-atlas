// SPDX-License-Identifier: MIT
// Run: node tests/ui_state.mjs /absolute/path/to/built/web
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? 'web');
const {
  newAttempt,
  replay,
  appendEvent,
  emptyArchive,
  canonicalRoute,
  validateArchive,
  mergeArchives,
  LIMITS,
} = await import(pathToFileURL(path.join(root, 'state.js')));
const { validateModelValues } = await import(pathToFileURL(path.join(root, 'models.js')));
const catalog = new Map();
for (const entry of JSON.parse(await readFile(path.join(root, 'data', 'index.json'), 'utf8')))
  catalog.set(entry.id, JSON.parse(await readFile(path.join(root, 'data', 'items', `${entry.id}.json`), 'utf8')));
const incident = catalog.get('service-selector'),
  lesson = catalog.get('pid-proc');
assert(incident && lesson, 'Built content must include service-selector and pid-proc.');
const add = (a, item, type, data = {}) => appendEvent(a, item, type, data, validateModelValues);
const state = (a, item) => replay(a, item, validateModelValues);
let count = 0;
function check(name, fn) {
  fn();
  count++;
  console.log(`PASS ${name}`);
}
check('comparison keeps both axes and the reference separate from evidence and completion', () => {
  const compared = Array.from(catalog.values()).filter((item) => item.contrast);
  assert.equal(compared.length, 39);
  assert.equal(compared.filter((item) => item.group === 'incidents').length, 16);
  for (const item of compared) {
    let attempt = newAttempt(item);
    const change = (cell, base) => add(attempt, item, 'compare', { cell, base });
    if (item.required) {
      for (const id of item.required) {
        assert.throws(() => change(0, 0));
        attempt = add(attempt, item, 'probe', { id });
      }
    }
    const start = state(attempt, item);
    for (const [cell, base] of [
      [-1, 1],
      [2.5, 0],
      [0, 4],
      [0, '1'],
    ])
      assert.throws(() => change(cell, base));
    for (let cell = 0; cell < 4; ++cell) {
      const base = (cell + 1) % 4;
      attempt = change(cell, base);
      const s = state(structuredClone(attempt), item);
      assert.deepEqual(s.comparison, { cell, base });
      assert.deepEqual(s.seen, start.seen);
      assert.equal(s.mode, 'model');
      assert.equal(s.complete, false);
      assert.throws(() =>
        add(
          attempt,
          item,
          item.required ? 'probe' : 'execute',
          item.required ? { id: item.verify[0] } : { index: 0 }
        )
      );
    }
    attempt = add(attempt, item, 'restore');
    assert.deepEqual(state(attempt, item), start);
  }
  assert.throws(() => add(newAttempt(incident), incident, 'compare', { cell: 0, base: 0 }));
});
check('quantitative comparisons respect the fixed assumptions and both input axes', () => {
  const number = (value) => Number.parseFloat(value);
  const available = (value) => {
    const [current, max] = value.split('/').map(Number);
    return max - current;
  };
  const formulas = {
    'hpa-pdb': (cpu, goal) => [4, Math.ceil((4 * 10000) / number(cpu) / number(goal))],
    'observe-slo': (failures, goal) => [Math.round(1000 * (1 - number(goal) / 100)), number(failures)],
    'pids-limit': (leaf, parent) => [available(leaf), available(parent)],
    'vxlan-mtu': (family, pathMtu) => [number(pathMtu), number(pathMtu) - (family === 'IPv4' ? 50 : 70)],
    'oom-restart': (count, task) => [512, 80 + number(count) * number(task)],
    'probe-loop': (startup, probe) => [number(startup), probe === '无启动探针' ? 20 : 120],
  };
  assert.equal(Array.from(catalog.values()).filter((item) => item.contrast?.plot).length, 6);
  for (const [id, calc] of Object.entries(formulas)) {
    const { axes, plot } = catalog.get(id).contrast;
    for (let j = 0; j < 4; j++) {
      const inputs = [axes[0].choices[Math.floor(j / 2)], axes[1].choices[j % 2]];
      assert.deepEqual(
        plot.series.map((s) => s.values[j]),
        calc(...inputs),
        id + ' at ' + inputs
      );
    }
  }
});
let a = newAttempt(incident);
check('ordinary evidence and wrong attempts do not reveal other observations', () => {
  let masked = newAttempt(incident);
  masked = add(masked, incident, 'probe', { id: incident.probes[0].id });
  masked = add(masked, incident, 'hypothesis', { index: incident.hypotheses.findIndex((x) => !x.correct) });
  masked = add(masked, incident, 'fix', { index: incident.fixes.findIndex((x) => !x.correct) });
  masked = add(masked, incident, 'hint', { target: incident.probes[0].id });
  assert.equal(state(masked, incident).revealed, false);
  assert.throws(() => add(masked, incident, 'hint', { target: 'unknown' }));
  masked = add(masked, incident, 'hint', { target: 'debrief' });
  assert.equal(state(masked, incident).revealed, true);
  assert.equal(state(masked, incident).complete, false);
});
check('viewing a path records only a position, validates bounds and never grants evidence', () => {
  const dns = catalog.get('dns-delay');
  const blank = newAttempt(dns);
  const viewing = add(blank, dns, 'inspect', { values: { pick: 1, hop: 1 } });
  const current = state(viewing, dns);
  assert.equal(current.mode, 'record');
  assert.deepEqual(current.seen, []);
  assert.deepEqual(current.diagram, { pick: 1, hop: 1 });
  assert.equal(current.complete, false);
  assert.throws(() => add(blank, dns, 'inspect', { values: { pick: dns.nodes.length } }));
  assert.throws(() => add(blank, dns, 'inspect', { values: { hop: 999 } }));
  assert.throws(() => add(a, incident, 'inspect', { values: { selector: 'web' } }));
});
check('guessed diagnosis and correct fix cannot skip evidence', () => {
  a = add(a, incident, 'hypothesis', { index: incident.hypotheses.findIndex((x) => x.correct) });
  a = add(a, incident, 'fix', { index: incident.fixes.findIndex((x) => x.correct) });
  assert.equal(state(a, incident).fixed, false);
  assert.equal(state(a, incident).complete, false);
});
check('out of order evidence and failed choices remain in one attempt', () => {
  for (const id of [...incident.required].reverse()) a = add(a, incident, 'probe', { id });
  a = add(a, incident, 'hypothesis', { index: incident.hypotheses.findIndex((x) => !x.correct) });
  a = add(a, incident, 'fix', { index: incident.fixes.findIndex((x) => !x.correct) });
  assert.equal(state(a, incident).complete, false);
  a = add(a, incident, 'hypothesis', { index: incident.hypotheses.findIndex((x) => x.correct) });
  a = add(a, incident, 'fix', { index: incident.fixes.findIndex((x) => x.correct) });
  assert.equal(state(a, incident).fixed, true);
  assert.equal(state(a, incident).complete, false);
  assert.deepEqual(state(a, incident).afterSeen, []);
});
check('model cannot grant verification, restoring preserves original evidence', () => {
  const before = state(a, incident);
  a = add(a, incident, 'model', { values: { selector: 'web', targetPort: 80 }, text: '端口对照' });
  for (const id of incident.verify) a = add(a, incident, 'modelProbe', { id });
  assert.equal(state(a, incident).mode, 'model');
  assert.deepEqual(state(a, incident).verified, []);
  assert.equal(state(a, incident).complete, false);
  a = add(a, incident, 'restore');
  assert.deepEqual(state(a, incident).seen, before.seen);
  assert.equal(state(a, incident).fixed, true);
  assert.equal(state(a, incident).probe, before.probe);
  assert.equal(state(a, incident).focus, before.focus);
  assert.equal(state(a, incident).phase, before.phase);
});
check('both new verification probes are required after fix', () => {
  for (const [index, id] of incident.verify.entries()) {
    a = add(a, incident, 'probe', { id });
    assert.equal(state(a, incident).complete, index === incident.verify.length - 1);
  }
});
let l = newAttempt(lesson);
check('lesson reading can skip predictions and read steps in any order', () => {
  l = add(l, lesson, 'quiz', { choice: lesson.quiz.answer });
  assert.equal(state(l, lesson).complete, false);
  for (let index = lesson.steps.length - 1; index >= 0; index--) {
    l = add(l, lesson, 'execute', { index });
    assert.equal(state(l, lesson).complete, index === 0);
  }
  assert.deepEqual(state(l, lesson).predictions, {});
  const prediction = lesson.steps.findIndex(step => step.predict);
  l = add(l, lesson, 'predict', { index: prediction, choice: lesson.steps[prediction].predict.answer });
  assert.equal(state(l, lesson).complete, true);
  l = add(l, lesson, 'quiz', { choice: (lesson.quiz.answer + 1) % lesson.quiz.choices.length });
  assert.equal(state(l, lesson).complete, false);
  l = add(l, lesson, 'quiz', { choice: lesson.quiz.answer });
  assert.equal(state(l, lesson).complete, true);
});
check('old ordered lesson events still replay; invalid reading events stay rejected', () => {
  let old = newAttempt(lesson);
  for (const [index, step] of lesson.steps.entries()) {
    if (step.predict) old = add(old, lesson, 'predict', { index, choice: step.predict.answer });
    old = add(old, lesson, 'execute', { index });
  }
  old = add(old, lesson, 'quiz', { choice: lesson.quiz.answer });
  assert.equal(state(old, lesson).complete, true);
  for (const [type, data] of [
    ['execute', { index: -1 }], ['execute', { index: lesson.steps.length }],
    ['execute', { index: '0' }], ['execute', { index: 0, complete: true }],
    ['predict', { index: lesson.steps.findIndex(step => !step.predict), choice: 0 }],
    ['predict', { index: lesson.steps.findIndex(step => step.predict), choice: 999 }],
    ['quiz', { choice: -1 }], ['quiz', { choice: lesson.quiz.choices.length }],
    ['quiz', { choice: lesson.quiz.answer, complete: true }],
  ]) assert.throws(() => add(old, lesson, type, data));
  const model = add(old, lesson, 'model', { values: {}, text: '旧模型' });
  assert.throws(() => add(model, lesson, 'execute', { index: 0 }));
  assert.throws(() => add(model, lesson, 'quiz', { choice: lesson.quiz.answer }));
});

let doc = {
  ...emptyArchive(),
  attempts: [a, l],
  active: { [incident.id]: a.id, [lesson.id]: l.id },
  lastRoute: '#/learn/pid-proc',
};
check('archive round trip reconstructs full state and notes as text', () => {
  l.notes = '<script>alert(1)</script>\n记录';
  doc.attempts[1] = l;
  const round = validateArchive(JSON.stringify(doc), catalog, validateModelValues);
  assert.deepEqual(round, doc);
  assert.deepEqual(state(round.attempts[0], incident), state(a, incident));
});
check('bookmarks share route validation; stale navigation cannot discard saved attempts', () => {
  const labs = [{ id: 'demo', steps: [{}, {}] }];
  const route = (raw) => canonicalRoute(raw, catalog, labs);
  assert.equal(route('#/courses/'), '#/courses');
  assert.equal(route('#/learn/pid-proc/'), '#/learn/pid-proc');
  assert.equal(route('#/case/service-selector/'), '#/case/service-selector');
  assert.equal(route('#/labs/demo/01/'), '#/labs/demo/1');
  for (const hash of [
    '#/case/pid-proc',
    '#/courses/extra',
    '#/learn/unknown',
    '#/labs/demo/2',
    '#/labs/missing',
    '#/typo',
  ]) {
    assert.equal(route(hash), null);
    const recovered = validateArchive(
      JSON.stringify({ ...doc, lastRoute: hash }),
      catalog,
      validateModelValues,
      labs
    );
    assert.equal(recovered.lastRoute, '#/records');
    assert.deepEqual(recovered.attempts, doc.attempts);
    assert.deepEqual(recovered.active, doc.active);
  }
});
check('reject unknown fields, versions, ids, sequence and impossible actions', () => {
  const corrupt = (change) => {
    const next = structuredClone(doc);
    change(next);
    assert.throws(() => validateArchive(JSON.stringify(next), catalog, validateModelValues));
  };
  corrupt((d) => (d.complete = true));
  corrupt((d) => (d.version = 2));
  corrupt((d) => (d.lastRoute = 'https://example.org'));
  corrupt((d) => (d.lastRoute = []));
  corrupt((d) => d.attempts[0].revision++);
  corrupt((d) => (d.attempts[0].itemId = 'unknown'));
  corrupt((d) => (d.attempts[0].events[0].seq = 2));
  corrupt((d) => (d.attempts[0].events[1].seq = 1));
  corrupt((d) => (d.attempts[0].events[0].type = 'win'));
  corrupt((d) => (d.attempts[0].events[0].data.index = 999));
  corrupt((d) => (d.attempts[0].events[0].at = 'bad'));
  corrupt((d) => (d.attempts[0].events[0].extra = 0));
  corrupt((d) => (d.active[incident.id] = 'unknown'));
  corrupt((d) => d.attempts.push(d.attempts[0]));
  corrupt((d) => (d.attempts[1].notes = 'x'.repeat(LIMITS.notes + 1)));
  const blank = newAttempt(incident);
  const invalid = add(blank, incident, 'model', { values: { selector: 'web' }, text: '对照' });
  invalid.events[0].data.values = { selector: 'injection' };
  assert.throws(() => replay(invalid, incident, validateModelValues));
  const impossible = newAttempt(lesson);
  impossible.events = [
    { seq: 1, at: impossible.createdAt, type: 'quiz', data: { choice: lesson.quiz.choices.length } },
  ];
  assert.throws(() => replay(impossible, lesson, validateModelValues));
  assert.throws(() => validateArchive('x'.repeat(LIMITS.bytes + 1), catalog, validateModelValues));
  assert.throws(() => validateArchive('{', catalog, validateModelValues));
});
check('merge accepts exact duplicates and rejects divergent attempts', () => {
  assert.equal(mergeArchives(doc, doc, catalog, validateModelValues).attempts.length, 2);
  const divergent = structuredClone(doc);
  divergent.attempts[0].notes = 'other';
  assert.throws(() => mergeArchives(doc, divergent, catalog, validateModelValues));
});
console.log(`${count} state checks passed; data=${catalog.size} objects; no host commands executed.`);
