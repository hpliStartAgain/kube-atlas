// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const root = path.resolve(process.argv[2] ?? 'web');
const { reviewReasons, recentAttempts, lastActivity, activeItemIds } = await import(
  pathToFileURL(path.join(root, 'ui/records.js'))
);
const { newAttempt, appendEvent, emptyArchive, validateArchive } = await import(
  pathToFileURL(path.join(root, 'state.js'))
);
const { validateModelValues } = await import(pathToFileURL(path.join(root, 'models.js')));
const catalog = new Map();
for (const entry of JSON.parse(await readFile(path.join(root, 'data', 'index.json'), 'utf8')))
  catalog.set(entry.id, JSON.parse(await readFile(path.join(root, 'data', 'items', `${entry.id}.json`), 'utf8')));
const lesson = catalog.get('pid-proc'),
  incident = catalog.get('service-selector');
const add = (a, item, type, data) => appendEvent(a, item, type, data, validateModelValues);
let a = newAttempt(lesson),
  b = newAttempt(incident),
  view = newAttempt(lesson);
a.createdAt = '2026-12-01T00:00:00Z';
b.createdAt = '2026-12-02T00:00:00Z';
view.createdAt = '2026-12-15T23:59:00Z';
const index = lesson.steps.findIndex((s) => s.predict),
  prediction = lesson.steps[index].predict;
a = add(a, lesson, 'predict', { index, choice: (prediction.answer + 1) % prediction.choices.length });
a = add(a, lesson, 'predict', { index, choice: prediction.answer });
assert.deepEqual(reviewReasons(a, lesson), [`第 ${index + 1} 步答错过预测题`]);
b = add(b, incident, 'hypothesis', { index: incident.hypotheses.findIndex((x) => !x.correct) });
b = add(b, incident, 'fix', { index: incident.fixes.findIndex((x) => !x.correct) });
b = add(b, incident, 'hint', { target: incident.probes[0].id });
assert.equal(reviewReasons(b, incident).length, 3);
assert(reviewReasons(b, incident).some((x) => x.startsWith('当时判断：')));
b.events.forEach((e) => (e.at = '2026-12-15T12:00:00Z'));
a.events.forEach((e) => (e.at = '2026-12-14T12:00:00Z'));
const navigated = add(a, lesson, 'section', { value: 'principle' });
assert.equal(lastActivity(navigated), '2026-12-14T12:00:00Z');
assert.deepEqual(
  recentAttempts([view, navigated, b]).map((x) => x.id),
  [b.id, a.id, view.id]
);
assert.deepEqual([...activeItemIds([view, a, b])].sort(), [lesson.id, incident.id].sort());
const doc = { ...emptyArchive(), attempts: [a, b, view], active: { [lesson.id]: a.id, [incident.id]: b.id } };
assert.deepEqual(validateArchive(JSON.stringify(doc), catalog, validateModelValues), doc);
console.log(
  'PASS review reasons retain wrong choices, last actual action controls ordering, navigation does not reorder practice, active IDs derive from events, archive schema unchanged'
);
