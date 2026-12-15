// SPDX-License-Identifier: MIT
export const FORMAT = 'kube-atlas';
export const VERSION = 1;
export const LIMITS = Object.freeze({
  bytes: 2 * 1024 * 1024,
  attempts: 300,
  events: 2000,
  totalEvents: 20000,
  notes: 12000,
});
const plain = (x) =>
  x !== null && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
const integer = (x, min, max) => Number.isInteger(x) && x >= min && x <= max;
const text = (x, max = 200) => typeof x === 'string' && x.length <= max;
const date = (x) => text(x, 40) && Number.isFinite(Date.parse(x));
const id = (x) => typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(x);
function assert(ok, message) {
  if (!ok) throw new Error(message);
}
function keys(value, expected) {
  return plain(value) && Object.keys(value).sort().join('|') === [...expected].sort().join('|');
}
export function emptyArchive() {
  return {
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    attempts: [],
    active: {},
    lastRoute: '#/case/service-selector',
  };
}
export function newAttempt(item) {
  const random =
    globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return {
    id: `a-${random}`,
    itemId: item.id,
    revision: item.revision,
    createdAt: new Date().toISOString(),
    notes: '',
    events: [],
  };
}
export function isCase(item) {
  return item.group === 'incidents';
}
// Queries are chosen from the observation's phase; the saved probe id stays stable.
export function probeCommand(probe, state = {}) {
  return state.fixed && typeof probe.afterCommand === 'string' && probe.afterCommand.trim()
    ? probe.afterCommand
    : probe.command;
}
// Rendering and persistence share one grammar. Only store a destination that exists.
export function canonicalRoute(raw, catalog, observations) {
  if (!text(raw, 180)) return null;
  const route = raw.replace(/\/+$/, '');
  if (/^#\/(courses|cases|records|labs)$/.test(route)) return route;
  const exercise = /^#\/(case|learn)\/([a-z0-9-]+)$/.exec(route);
  if (exercise) {
    const [, kind, itemId] = exercise;
    const item = catalog?.get(itemId);
    return !catalog || (item && isCase(item) === (kind === 'case')) ? route : null;
  }
  const lab = /^#\/labs\/([a-z0-9-]+)(?:\/(\d{1,3}))?$/.exec(route);
  if (!lab) return null;
  const [, labId, step] = lab;
  if (observations && !observations.find((o) => o.id === labId)?.steps[Number(step ?? 0)]) return null;
  return step === undefined ? route : `#/labs/${labId}/${Number(step)}`;
}
export function canCompare(item, s) {
  return Boolean(
    item.contrast && (!isCase(item) || s.revealed || item.required.every((id) => s.seen.includes(id)))
  );
}
export function initialState(item) {
  return {
    step: 0,
    executed: [],
    predictions: {},
    quiz: null,
    seen: [],
    afterSeen: [],
    verified: [],
    hypothesis: null,
    fix: null,
    fixEffective: false,
    fixSeq: null,
    fixed: false,
    phase: 'evidence',
    probe: item.probes?.[0]?.id ?? null,
    mode: 'record',
    diagram: {},
    values: {},
    modelOrigin: null,
    comparison: null,
    focus: item.probes?.[0]?.focus ?? item.steps?.[0]?.focus ?? 0,
    hints: 0,
    revealed: false,
    observations: [],
    modelObservations: [],
    complete: false,
    section: 'experiment',
  };
}
export function replay(
  attempt,
  item,
  validateModelValues = (_, values) => plain(values) && Object.keys(values).length === 0
) {
  assert(
    keys(attempt, ['id', 'itemId', 'revision', 'createdAt', 'notes', 'events']),
    '尝试字段不完整或包含未知字段。'
  );
  assert(
    id(attempt.id) && attempt.itemId === item.id && attempt.revision === item.revision,
    '条目或课文修订不兼容；原档保留。'
  );
  assert(date(attempt.createdAt) && text(attempt.notes, LIMITS.notes), '尝试时间或笔记不合法。');
  assert(
    Array.isArray(attempt.events) && attempt.events.length <= LIMITS.events,
    `每次练习最多 ${LIMITS.events} 个事件。`
  );
  const s = initialState(item),
    incident = isCase(item);
  let lastTime = Date.parse(attempt.createdAt);
  const dkeys = (d, list) => assert(keys(d, list), '事件参数字段不合法。');
  const choice = (n, options) => assert(integer(n, 0, options.length - 1), '选项超出范围。');
  const observe = (e, command, output, label, kind) =>
    s.observations.push({ seq: e.seq, at: e.at, command, output, label, kind });
  for (const [i, e] of attempt.events.entries()) {
    assert(
      keys(e, ['seq', 'at', 'type', 'data']) &&
        e.seq === i + 1 &&
        date(e.at) &&
        Date.parse(e.at) >= lastTime &&
        text(e.type, 40),
      '事件序号或时间不连续。'
    );
    lastTime = Date.parse(e.at);
    const d = e.data;
    assert(plain(d), '事件参数必须为对象。');
    if (s.comparison) {
      assert(['compare', 'restore', 'section'].includes(e.type), '先返回练习，再记录课堂操作或调查结果。');
    }
    switch (e.type) {
      case 'section':
        dkeys(d, ['value']);
        assert(['experiment', 'principle', 'lab', 'timeline'].includes(d.value), '未知阅读位置。');
        s.section = d.value;
        break;
      case 'step':
        dkeys(d, ['index']);
        assert(!incident && integer(d.index, 0, item.steps.length - 1), '步骤越界。');
        s.step = d.index;
        s.focus = item.steps[d.index].focus;
        break;
      case 'predict': {
        dkeys(d, ['index', 'choice']);
        assert(
          !incident && integer(d.index, 0, item.steps.length - 1) && item.steps[d.index].predict,
          '预测不存在。'
        );
        assert(s.mode === 'record', '先还原课堂再作答。');
        choice(d.choice, item.steps[d.index].predict.choices);
        s.predictions[d.index] = d.choice;
        s.step = d.index;
        break;
      }
      case 'execute': {
        dkeys(d, ['index']);
        assert(
          !incident && integer(d.index, 0, item.steps.length - 1) && s.mode === 'record',
          '课堂操作无效。'
        );
        const step = item.steps[d.index];
        assert(
          item.steps.slice(0, d.index).every((_, j) => s.executed.includes(j)),
          '先完成前面的操作。'
        );
        assert(!step.predict || Object.hasOwn(s.predictions, d.index), '先给出预测，再观察结果。');
        if (!s.executed.includes(d.index)) s.executed.push(d.index);
        s.step = d.index;
        s.focus = step.focus;
        observe(e, step.command, step.output, step.title, '课堂回放');
        break;
      }
      case 'quiz':
        dkeys(d, ['choice']);
        assert(
          !incident &&
            s.mode === 'record' &&
            s.executed.length === item.steps.length &&
            item.steps.every((v, j) => !v.predict || Object.hasOwn(s.predictions, j)),
          '先完成步骤和预测。'
        );
        choice(d.choice, item.quiz.choices);
        s.quiz = d.choice;
        break;
      case 'selectProbe':
        dkeys(d, ['id']);
        assert(incident && item.probes.some((p) => p.id === d.id), '检查项不存在。');
        s.probe = d.id;
        s.focus = item.probes.find((p) => p.id === d.id).focus;
        break;
      case 'probe': {
        dkeys(d, ['id']);
        assert(incident && s.mode === 'record', '先还原调查现场再取证。');
        const p = item.probes.find((p) => p.id === d.id);
        assert(p, '检查项不存在。');
        s.probe = p.id;
        s.focus = p.focus;
        if (!s.seen.includes(p.id)) s.seen.push(p.id);
        if (s.fixed && !s.afterSeen.includes(p.id)) s.afterSeen.push(p.id);
        if (s.fixed && item.verify.includes(p.id) && !s.verified.includes(p.id)) s.verified.push(p.id);
        observe(
          e,
          probeCommand(p, s),
          s.fixed ? p.after : p.before,
          p.label,
          s.fixed ? '处置后复验' : '处置前证据'
        );
        break;
      }
      case 'phase':
        dkeys(d, ['value']);
        assert(incident && ['evidence', 'diagnosis', 'repair', 'verify'].includes(d.value), '未知演练阶段。');
        s.phase = d.value;
        break;
      case 'hypothesis':
        dkeys(d, ['index']);
        assert(incident && s.mode === 'record', '先还原调查现场。');
        choice(d.index, item.hypotheses);
        s.hypothesis = d.index;
        s.phase = 'diagnosis';
        break;
      case 'fix': {
        dkeys(d, ['index']);
        assert(incident && s.mode === 'record', '先还原调查现场。');
        choice(d.index, item.fixes);
        s.fix = d.index;
        s.fixEffective = !!(
          item.fixes[d.index].correct &&
          item.required.every((v) => s.seen.includes(v)) &&
          item.hypotheses[s.hypothesis]?.correct
        );
        if (s.fixEffective) {
          s.fixed = true;
          s.fixSeq = e.seq;
          s.verified = [];
          s.afterSeen = [];
        }
        s.phase = s.fixEffective ? 'verify' : 'repair';
        const f = item.fixes[d.index];
        observe(
          e,
          f.command,
          s.fixEffective
            ? '修复已在演练中生效。请重新检查状态和用户请求。'
            : f.correct
              ? '修复还没生效。先补齐关键检查，再给出正确判断。'
              : `这项修复未采用。影响预览为 ${f.reason}`,
          f.label,
          '处置反馈'
        );
        break;
      }
      case 'hint':
        dkeys(d, ['target']);
        assert(
          incident &&
            text(d.target, 100) &&
            ['debrief', 'evidence', 'diagnosis', 'repair', 'verify', ...item.probes.map((p) => p.id)].includes(
              d.target
            ),
          '提示目标不存在。'
        );
        s.hints++;
        if (d.target === 'debrief') s.revealed = true;
        break;
      case 'inspect':
        dkeys(d, ['values']);
        assert(
          plain(d.values) &&
            Object.keys(d.values).every((k) => k === 'pick' || k === 'hop') &&
            validateModelValues(item, d.values) === true,
          '读图位置无效。'
        );
        s.diagram = structuredClone(d.values);
        break;
      case 'compare':
        dkeys(d, ['cell', 'base']);
        assert(canCompare(item, s), '条件对照尚未开放。');
        assert(integer(d.cell, 0, 3) && integer(d.base, 0, 3), '对照条件越界。');
        s.comparison = { cell: d.cell, base: d.base };
        s.mode = 'model';
        break;
      case 'model':
        dkeys(d, ['values', 'text']);
        assert(!item.contrast, '本条目使用条件对照。');
        assert(
          plain(d.values) &&
            JSON.stringify(d.values).length <= 4096 &&
            text(d.text, 400) &&
            validateModelValues(item, d.values) === true,
          '模型输入不合法。'
        );
        if (s.mode === 'record')
          s.modelOrigin = { probe: s.probe, focus: s.focus, phase: s.phase, step: s.step };
        s.values = structuredClone(d.values);
        s.mode = 'model';
        break;
      case 'restore':
        dkeys(d, []);
        if (s.modelOrigin) Object.assign(s, s.modelOrigin);
        s.mode = 'record';
        s.values = {};
        s.modelOrigin = null;
        s.comparison = null;
        break;
      case 'modelProbe':
        dkeys(d, ['id']);
        assert(incident && s.mode === 'model' && item.probes.some((p) => p.id === d.id), '对照观察无效。');
        s.probe = d.id;
        s.modelObservations.push({
          seq: e.seq,
          at: e.at,
          id: d.id,
          values: structuredClone(s.values),
          fixed: s.fixed,
        });
        break;
      default:
        throw new Error(`未知事件类型：${e.type}`);
    }
    s.complete = incident
      ? item.required.every((v) => s.seen.includes(v)) &&
        !!item.hypotheses[s.hypothesis]?.correct &&
        s.fixed &&
        item.verify.every((v) => s.verified.includes(v))
      : s.executed.length === item.steps.length &&
        item.steps.every((v, j) => !v.predict || Object.hasOwn(s.predictions, j)) &&
        s.quiz === item.quiz.answer;
  }
  return s;
}
export function appendEvent(attempt, item, type, data, validator) {
  assert(attempt.events.length < LIMITS.events, '本次记录已达事件上限，请导出后重练。');
  const previous = attempt.events.at(-1)?.at ?? attempt.createdAt;
  const at = new Date(Math.max(Date.now(), Date.parse(previous))).toISOString();
  const next = {
    ...attempt,
    events: [...attempt.events, { seq: attempt.events.length + 1, at, type, data: structuredClone(data) }],
  };
  replay(next, item, validator);
  return next;
}
export function validateArchive(raw, catalog, validator, observations) {
  assert(
    typeof raw === 'string' && new TextEncoder().encode(raw).length <= LIMITS.bytes,
    '档案超出 2 MiB 上限。'
  );
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw new Error('文件不是有效 JSON；现有记录保持原状。');
  }
  assert(
    keys(doc, ['format', 'version', 'exportedAt', 'attempts', 'active', 'lastRoute']) &&
      doc.format === FORMAT &&
      doc.version === VERSION,
    '档案格式或版本不兼容；现有记录保持原状。'
  );
  assert(
    date(doc.exportedAt) &&
      Array.isArray(doc.attempts) &&
      doc.attempts.length <= LIMITS.attempts &&
      plain(doc.active) &&
      Object.keys(doc.active).length <= catalog.size,
    '档案结构或尝试数量超限。'
  );
  assert(typeof doc.lastRoute === 'string' && doc.lastRoute.startsWith('#/'), '档案导航位置无效。');
  // An obsolete local bookmark can be discarded independently of the event log.
  doc.lastRoute = canonicalRoute(doc.lastRoute, catalog, observations) ?? '#/records';
  const ids = new Set();
  let count = 0;
  for (const a of doc.attempts) {
    assert(plain(a) && catalog.has(a.itemId), '档案含未知课程或案例。');
    assert(!ids.has(a.id), '档案含重复尝试 ID。');
    ids.add(a.id);
    replay(a, catalog.get(a.itemId), validator);
    count += a.events.length;
  }
  assert(count <= LIMITS.totalEvents, '档案总事件数超过 20000。');
  for (const [itemId, aid] of Object.entries(doc.active))
    assert(
      catalog.has(itemId) && doc.attempts.some((a) => a.id === aid && a.itemId === itemId),
      '当前尝试指向无效记录。'
    );
  return doc;
}
export function mergeArchives(current, incoming, catalog, validator, observations) {
  const byId = new Map(current.attempts.map((a) => [a.id, a]));
  for (const a of incoming.attempts) {
    const old = byId.get(a.id);
    assert(
      !old || JSON.stringify(old) === JSON.stringify(a),
      '相同尝试 ID 内容冲突；请选择整体替换，或先分别导出备份。'
    );
    byId.set(a.id, a);
  }
  const merged = {
    ...incoming,
    attempts: [...byId.values()],
    active: { ...current.active, ...incoming.active },
  };
  return validateArchive(JSON.stringify(merged), catalog, validator, observations);
}
