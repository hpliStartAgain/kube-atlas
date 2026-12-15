// SPDX-License-Identifier: MIT
const ACTIONS = new Set([
  'execute',
  'probe',
  'modelProbe',
  'predict',
  'quiz',
  'hypothesis',
  'fix',
  'model',
  'restore',
  'hint',
]);
export function lastActivity(attempt) {
  return attempt.events.filter((e) => ACTIONS.has(e.type)).at(-1)?.at ?? null;
}
export function recentAttempts(attempts) {
  return [...attempts].sort(
    (a, b) =>
      Number(!!lastActivity(b)) - Number(!!lastActivity(a)) ||
      Date.parse(lastActivity(b) ?? b.createdAt) - Date.parse(lastActivity(a) ?? a.createdAt)
  );
}
export function reviewReasons(attempt, item) {
  const reasons = new Set(),
    seen = new Set();
  let hypothesis = null;
  for (const e of attempt.events) {
    const d = e.data;
    if (e.type === 'predict' && d.choice !== item.steps[d.index].predict.answer) reasons.add('预测曾判断错误');
    if (e.type === 'quiz' && d.choice !== item.quiz.answer) reasons.add('迁移题曾答错');
    if (e.type === 'probe') seen.add(d.id);
    if (e.type === 'hypothesis') {
      hypothesis = d.index;
      if (!item.hypotheses[d.index].correct) reasons.add(`曾误判：${item.hypotheses[d.index].label}`);
    }
    if (e.type === 'fix') {
      if (!item.fixes[d.index].correct) reasons.add('曾选择不合适的处置');
      else if (!item.required.every((id) => seen.has(id)) || !item.hypotheses[hypothesis]?.correct)
        reasons.add('曾在证据不足时处置');
    }
    if (e.type === 'hint') reasons.add('使用过提示');
  }
  return [...reasons];
}
export function activeItemIds(attempts) {
  return new Set(attempts.filter((a) => a.events.some((e) => ACTIONS.has(e.type))).map((a) => a.itemId));
}
