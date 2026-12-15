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
    if (e.type === 'predict' && d.choice !== item.steps[d.index].predict.answer)
      reasons.add(`第 ${d.index + 1} 步答错过预测题`);
    if (e.type === 'quiz' && d.choice !== item.quiz.answer) reasons.add('课后题答错过');
    if (e.type === 'probe') seen.add(d.id);
    if (e.type === 'hypothesis') {
      hypothesis = d.index;
      if (!item.hypotheses[d.index].correct) reasons.add(`当时判断：${item.hypotheses[d.index].label}`);
    }
    if (e.type === 'fix') {
      if (!item.fixes[d.index].correct) reasons.add(`当时选了：${item.fixes[d.index].label}`);
      else if (!item.required.every((id) => seen.has(id)) || !item.hypotheses[hypothesis]?.correct)
        reasons.add(`关键检查没齐时就尝试：${item.fixes[d.index].label}`);
    }
    if (e.type === 'hint') reasons.add('看过提示');
  }
  return [...reasons];
}
export function activeItemIds(attempts) {
  return new Set(attempts.filter((a) => a.events.some((e) => ACTIONS.has(e.type))).map((a) => a.itemId));
}
