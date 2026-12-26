// SPDX-License-Identifier: MIT
const simulations = new Map();
export function registerSimulation(itemId, engine, scenario) {
  simulations.set(itemId, {engine, scenario});
}
export function simulationFor(itemId) { return simulations.get(itemId); }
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
let idSequence=0;
export function randomId(){
 return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${(++idSequence).toString(36)}`;
}
export function newAttempt(item) {
  return {
    id: `a-${randomId()}`,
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
export function isArticle(item) {
  return Array.isArray(item.sections);
}
// A rewritten lesson keeps the replay data of its revision 1 text, so older attempts still open.
export function itemFor(catalog, attempt) {
  const item = catalog.get(attempt.itemId);
  if (!item || attempt.revision === item.revision) return item;
  return catalog.earlier?.get(attempt.itemId) ?? item;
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
  if (raw === '#/' || raw === '#') return '#/';
  const route = raw.replace(/\/+$/, '');
  if (/^#\/(courses|cases|records|labs)$/.test(route)) return route;
  const exercise = /^#\/(case|learn)\/([a-z0-9-]+)(?:\/(\d{1,2}))?$/.exec(route);
  if (exercise) {
    const [, kind, itemId, section] = exercise;
    const item = catalog?.get(itemId);
    if (section !== undefined && kind === 'case') return null;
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
    world: null, evidence: [], conclusion: '', resolved: false, lastChange: 0, rechecked: false, history: [],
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
const defaultModelValidator=(_,values)=>plain(values)&&Object.keys(values).length===0;
const replayCache = new WeakMap(),recentStates=new Map();
function remember(attempt,value){replayCache.set(attempt,value);recentStates.delete(attempt);recentStates.set(attempt,true);if(recentStates.size>4){const oldest=recentStates.keys().next().value;recentStates.delete(oldest);replayCache.delete(oldest)}}
export function cachedReplay(attempt,item,validator){validator??=defaultModelValidator;const c=replayCache.get(attempt);return c&&c.item===item&&c.validator===validator?c.state:replay(attempt,item,validator)}
function copyState(state){return Object.fromEntries(Object.entries(state).map(([key,value])=>[key,key==='world'?structuredClone(value):Array.isArray(value)?[...value]:plain(value)?{...value}:value]))}
export function replay(
  attempt,
  item,
  validateModelValues = defaultModelValidator,
  resume = null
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
  const s = resume ? copyState(resume.state) : initialState(item),
    incident = isCase(item),
    article = isArticle(item);
  const sim = incident ? simulations.get(item.id) : null;
  if (sim && !resume) s.world = sim.engine.createWorld(item.id, sim.scenario);
  if (sim && !resume) s.history.push({t: s.world.t, ...sim.engine.health(s.world, sim.scenario), changed: false});
  let legacyComplete = resume?.legacyComplete ?? false;
  let lastTime = resume?.lastTime ?? Date.parse(attempt.createdAt);
  const dkeys = (d, list) => assert(keys(d, list), '事件参数字段不合法。');
  const choice = (n, options) => assert(integer(n, 0, options.length - 1), '选项超出范围。');
  const observe = (e, command, output, label, kind) =>
    s.observations.push({ seq: e.seq, at: e.at, command, output, label, kind });
  for (let i=resume?.count??0;i<attempt.events.length;i++) {
    const e=attempt.events[i];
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
    assert(!article || ['execute', 'predict', 'quiz'].includes(e.type), '这课没有这类操作。');
    switch (e.type) {
      case 'exec': {
        dkeys(d, ['line']);
        assert(incident && text(d.line, 2000) && d.line.trim(), '命令为空或超过 2000 字符。');
        assert(sim, '演练引擎尚未载入，请稍后重试。');
        const result = sim.engine.exec(s.world, sim.scenario, d.line);
        if (result.changed) {
          legacyComplete = false;
          s.lastChange = e.seq;
          s.verified = [];
          s.rechecked = false;
          s.resolved = false;
        }
        for (const fact of result.facts ?? []) {
          assert(item.probes.some(p => p.id === fact), '引擎返回了未知依据。');
          if (!s.seen.includes(fact)) s.seen.push(fact);
          if (!result.changed && result.code === 0 && e.seq > s.lastChange && item.verify.includes(fact) && !s.verified.includes(fact)) s.verified.push(fact);
        }
        if (!result.changed && result.code === 0 && e.seq > s.lastChange && ((result.facts ?? []).some(id => item.verify.includes(id)) || result.seen?.length > 0)) s.rechecked = true;
        s.fixed = !!sim.engine.health(s.world, sim.scenario).ok;
        s.history.push({t: s.world.t, ...sim.engine.health(s.world, sim.scenario), changed: !!result.changed, seq: e.seq});
        s.observations.push({seq: e.seq, at: e.at, command: d.line, output: result.out, label: d.line, kind: '终端', ...result, t: s.world.t});
        break;
      }
      case 'evidence':
        dkeys(d, ['seq', 'on']);
        assert(incident && typeof d.on === 'boolean' && s.observations.some(o => o.seq === d.seq && o.kind !== '处置反馈' && !o.changed && !o.unsupported), '这条输出无法用作依据。');
        s.evidence = s.evidence.filter(seq => seq !== d.seq);
        if (d.on) s.evidence.push(d.seq);
        break;
      case 'conclude':
        dkeys(d, ['text']);
        assert(incident && text(d.text, 2000), '判断最多 2000 字符。');
        s.conclusion = d.text;
        break;
      case 'resolve':
        dkeys(d, []);
        assert(incident && sim, '演练引擎尚未载入。');
        assert(sim.engine.health(s.world, sim.scenario).ok, '还没恢复，继续看看请求停在哪里。');
        assert(s.rechecked, '改完还没回头看过，查一眼状态或再请求一次。');
        assert(s.conclusion.trim(), '写一句你的判断，明天复盘时用得上。');
        assert(s.evidence.length > 0, '从查过的输出里挑一条依据。');
        s.resolved = true;
        break;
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
        // Older lessons number predictions by step, articles by their order in the text.
        const asked = article ? item.predictions : (item.steps ?? []).map((x) => x.predict);
        assert(!incident && integer(d.index, 0, asked.length - 1) && asked[d.index], '预测不存在。');
        assert(s.mode === 'record', '先还原课堂再作答。');
        choice(d.choice, asked[d.index].choices);
        s.predictions[d.index] = d.choice;
        if (!article) s.step = d.index;
        break;
      }
      case 'execute': {
        dkeys(d, ['index']);
        assert(
          !incident && integer(d.index, 0, (article ? item.sections : item.steps).length - 1) && s.mode === 'record',
          '课堂操作无效。'
        );
        if (!s.executed.includes(d.index)) s.executed.push(d.index);
        s.step = d.index;
        if (article) break; // Reaching a section is the whole event; nothing was run.
        const step = item.steps[d.index];
        s.focus = step.focus;
        observe(e, step.command, step.output, step.title, '课堂回放');
        break;
      }
      case 'quiz':
        dkeys(d, ['choice']);
        assert(
          !incident && s.mode === 'record',
          '先还原课堂再作答。'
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
    if (sim && ['probe', 'fix'].includes(e.type)) {
      if (e.type === 'probe' || s.fixEffective) sim.engine.applyLegacy(s.world, sim.scenario, e);
      if (e.type === 'fix' && s.fixEffective) s.lastChange = e.seq;
      s.history.push({t:s.world.t,...sim.engine.health(s.world,sim.scenario),changed:e.type==='fix'&&s.fixEffective,seq:e.seq});
    }
    legacyComplete = legacyComplete || (incident && item.required.every(v => s.seen.includes(v)) && !!item.hypotheses[s.hypothesis]?.correct && s.fixed && item.verify.every(v => s.verified.includes(v)));
    s.complete = incident
      ? s.resolved || legacyComplete || item.required.every((v) => s.seen.includes(v)) &&
        !!item.hypotheses[s.hypothesis]?.correct &&
        s.fixed &&
        item.verify.every((v) => s.verified.includes(v))
      : s.executed.length === (article ? item.sections : item.steps).length &&
        s.quiz === item.quiz.answer;
  }
  remember(attempt,{state:s,item,validator:validateModelValues,legacyComplete,lastTime,count:attempt.events.length});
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
  const check=validator??defaultModelValidator;
  const previousState=replayCache.get(attempt);
  const resume=previousState&&previousState.item===item&&previousState.validator===check?previousState:(replay(attempt,item,check),replayCache.get(attempt));
  replay(next, item, check, resume);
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
    replay(a, itemFor(catalog, a), validator);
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
