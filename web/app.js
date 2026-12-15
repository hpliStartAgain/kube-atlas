// SPDX-License-Identifier: MIT
import { el, button, link, download, copy, showDialog } from './ui/dom.js';
import {
  LIMITS,
  emptyArchive,
  newAttempt,
  replay,
  appendEvent,
  isCase,
  canonicalRoute,
  canCompare,
  probeCommand,
  validateArchive,
  mergeArchives,
} from './state.js';
import { icon } from './ui/icons.js';
import { comparisonPanel, comparisonLabel } from './ui/contrast.js';
import { lastActivity, recentAttempts, reviewReasons, activeItemIds } from './ui/records.js';
import {
  captureFocus,
  restoreFocus,
  questionTitle,
  recordChannels,
  sceneController,
  evidenceLines,
  probeShortLabel,
  selectedProbe,
  sceneReading,
} from './ui/workspace.js';
import { openFind, itemSearchText } from './ui/find.js';
import { observationLabel, displayError, readingProse, technicalText, probeHint } from './ui/copy.js';

const main = document.querySelector('#main');
const GROUPS = {
  kernel: '从进程到文件系统',
  runtime: '从容器到网络',
  cluster: '从 API 到请求成功',
  incidents: '值班演练',
};
const GROUPNO = { kernel: '01', runtime: '02', cluster: '03', incidents: '04' };
const PHASES = { evidence: '检查', diagnosis: '判断', repair: '修复', verify: '复查' };
const root = new URL('.', location.href).pathname;
const storageKey = `kube-atlas:v1:${root}`;
let catalog = new Map(),
  observations = [],
  archive = emptyArchive(),
  models = null,
  trace = null,
  explorer = null,
  modelCleanup = null,
  traceCleanup = null;
let currentItem = null,
  currentAttempt = null,
  currentState = null,
  storageLocked = false,
  originalRaw = null,
  lastSaved = null;
let failures = [],
  labFailure = null,
  modelFailure = null,
  traceFailure = null,
  noticeTimer = null,
  importPreview = null;
const scenes = sceneController();
const canvasViews = new Map();
const disclosureStates = new Map();
let renderedDisclosureKey = null;
const exerciseDisclosures = [
  '.lesson-command',
  '.step-purpose',
  '.step-explanation',
  '.lesson-panel .feedback',
  '.prediction-review',
  '.full-probe-command',
  '.raw-output',
];
let renderReason = 'render',
  feedbackText = '',
  feedbackSerial = 0,
  commandDraft = '';
const exerciseKey = () => `${currentItem?.id}:${currentAttempt?.id}`;
const canvasView = (item, s) =>
  isCase(item) && s.mode !== 'model' ? (canvasViews.get(exerciseKey()) ?? 'scene') : 'principle';
const desktopLayout = matchMedia('(min-width: 821px)');
let mobileGraphOpen = true;
let lessonGraphOrigin = null;
desktopLayout.addEventListener('change', () => {
  const graph = main.querySelector('details.graph-details');
  if (graph) graph.open = desktopLayout.matches || mobileGraphOpen;
  syncLessonGraphLinks();
});
let pendingScroll = true;
let lastRenderedRoute = null,
  routeFocusKey = null;
let persistenceAvailable = false;
let bootReady = false,
  searchSession = null,
  explorerPromise = null,
  tracePromise = null;
let explorerFailure = null;
const catalogQueries = { courses: '', cases: '' };
const prose = (value, attrs = {}) =>
  el(
    'div',
    { class: 'prose', ...attrs },
    String(value)
      .split(/\n\s*\n/)
      .map((p) => el('p', {}, p))
  );
const routeFor = (item) => `#/${isCase(item) ? 'case' : 'learn'}/${item.id}`;
const validator = (item, values) =>
  models?.validateModelValues
    ? models.validateModelValues(item, values)
    : values && Object.keys(values).length === 0;
const complete = (a) => {
  try {
    return replay(a, catalog.get(a.itemId), validator).complete;
  } catch {
    return false;
  }
};
const itemComplete = (id) => archive.attempts.some((a) => a.itemId === id && complete(a));
const currentRoute = () =>
  !location.hash || location.hash === '#/' ? '#/case/service-selector' : (canonicalRoute(location.hash) ?? '');
const shortDate = (date) =>
  new Date(date).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
function notify(message) {
  const n = document.querySelector('#notice');
  n.textContent = message;
  n.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (n.hidden = true), 5000);
}
function storageNotice(message) {
  const box = document.querySelector('#storage-warning');
  box.replaceChildren(el('span', {}, message), link('导出或恢复记录', '#/records'));
  box.hidden = false;
}
function validateRecords(raw) {
  if (!models?.validateModelValues)
    throw new Error('原理模型没有载入，暂时无法校验记录。请刷新重试，原文件没有改动。');
  return validateArchive(raw, catalog, validator, observations);
}
function encodedArchive() {
  return JSON.stringify({ ...archive, exportedAt: new Date().toISOString() });
}
function withinCapacity(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length <= LIMITS.bytes;
}
function save() {
  if (!bootReady) return false;
  archive.exportedAt = new Date().toISOString();
  if (storageLocked) {
    persistenceAvailable = false;
    return false;
  }
  try {
    const raw = JSON.stringify(archive);
    if (new TextEncoder().encode(raw).length > LIMITS.bytes) throw new Error('容量已超过 2 MiB');
    const live = localStorage.getItem(storageKey);
    if (live !== lastSaved) {
      storageLocked = true;
      persistenceAvailable = false;
      storageNotice('另一个标签页有新进度。先导出这页的记录，再刷新。');
      return false;
    }
    localStorage.setItem(storageKey, raw);
    lastSaved = raw;
    persistenceAvailable = true;
    return true;
  } catch {
    persistenceAvailable = false;
    storageNotice('这次记录只在当前页面。关闭前，请先导出 JSON。');
    return false;
  }
}
function activeAttempt(item) {
  let a = archive.attempts.find((a) => a.id === archive.active[item.id] && a.itemId === item.id);
  if (!a) {
    if (archive.attempts.length >= LIMITS.attempts)
      throw new Error('已有 300 次练习。先导出 JSON，再到学习记录中清理此路径的记录。');
    a = newAttempt(item);
    archive.attempts.push(a);
    archive.active[item.id] = a.id;
    save();
  }
  return a;
}
// Keep the entire action in view without moving a scene that already fits.
function revealAction(elements, fallback = elements) {
  const boxes = (nodes) =>
    nodes
      .filter(Boolean)
      .map((node) => node.getBoundingClientRect())
      .filter((b) => b.height);
  const top = Math.max(0, document.querySelector('.site-header')?.getBoundingClientRect().bottom ?? 0) + 12;
  const bottom = innerHeight - 12;
  const bounds = (nodes) => {
    const rects = boxes(nodes);
    return rects.length
      ? { top: Math.min(...rects.map((b) => b.top)), bottom: Math.max(...rects.map((b) => b.bottom)) }
      : null;
  };
  let range = bounds(elements);
  if (!range) return;
  if (range.bottom - range.top > bottom - top) range = bounds(fallback);
  if (!range) return;
  const delta = range.bottom > bottom ? range.bottom - bottom : range.top < top ? range.top - top : 0;
  if (delta) window.scrollBy({ top: delta, behavior: 'instant' });
}
function revealExerciseAction(type) {
  if (isCase(currentItem)) {
    if (['probe', 'modelProbe'].includes(type)) {
      const result = main.querySelector('.probe-feedback');
      revealAction([main.querySelector('#run-probe'), result], [result]);
    }
    return;
  }
  const run = main.querySelector('[data-testid="run-step"], .lesson-panel .action-body > .primary');
  const next = main.querySelector('.step-nav button:last-child');
  if (type === 'predict') {
    const chosen = main.querySelector('.prediction .chosen');
    const review = main.querySelector('.prediction-review[open]');
    revealAction([chosen, run], review ? [chosen] : [run]);
  } else if (type === 'execute') {
    const result = main.querySelector('.lesson-observation');
    revealAction([run, result, next], [run, next]);
  } else if (type === 'step') {
    const target = run?.disabled ? main.querySelector('.prediction .choice') : run;
    target?.focus({ preventScroll: true });
    revealAction([main.querySelector('.lesson-progress'), run], [main.querySelector('.prediction'), run]);
  }
}
function syncLessonGraphLinks() {
  main.querySelectorAll('[data-lesson-jump]').forEach((node) => node.remove());
  if (
    desktopLayout.matches ||
    main.dataset.screen !== 'lesson' ||
    currentState?.section !== 'experiment' ||
    currentState.comparison
  )
    return;
  const heading = main.querySelector('.workspace .heading-actions');
  const graph = main.querySelector('.workspace .diagram');
  const rail = graph?.querySelector('.panel-rail');
  if (!heading || !rail) return;
  const key = () => `${exerciseKey()}:${currentState.step}`;
  const back = button(
    [el('span', {}, '回到步骤'), icon('down')],
    () => {
      if (lessonGraphOrigin?.key === key())
        window.scrollTo({ top: lessonGraphOrigin.scroll, behavior: 'instant' });
      const run = main.querySelector('[data-testid="run-step"], .lesson-panel .action-body > .primary');
      const result = main.querySelector('.lesson-observation');
      const target = run?.disabled ? main.querySelector('.prediction .chosen, .prediction .choice') : run;
      target?.focus({ preventScroll: true });
      revealAction([main.querySelector('.lesson-step-head'), result, run], [result, run]);
    },
    'text-button lesson-graph-return',
    { 'aria-label': '回到步骤 ↑', 'data-focus-key': 'lesson-return-step', 'data-lesson-jump': '' }
  );
  heading.insertBefore(
    button(
      '看原理图 ↓',
      () => {
        lessonGraphOrigin = { key: key(), scroll: window.scrollY };
        const details = graph.querySelector('.graph-details');
        if (details) {
          details.open = true;
          mobileGraphOpen = true;
        }
        back.focus({ preventScroll: true });
        const header = document.querySelector('.site-header');
        const pinned = header && ['fixed', 'sticky'].includes(getComputedStyle(header).position);
        const top = pinned ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
        window.scrollBy({ top: graph.getBoundingClientRect().top - top - 12, behavior: 'instant' });
      },
      'text-button lesson-graph-jump',
      { 'aria-controls': 'model-slot', 'data-focus-key': 'lesson-show-graph', 'data-lesson-jump': '' }
    ),
    heading.lastElementChild
  );
  rail.insertBefore(back, rail.lastElementChild);
}
function event(type, data = {}, rerender = true) {
  try {
    const next = appendEvent(currentAttempt, currentItem, type, data, validator);
    const total = archive.attempts.reduce((n, a) => n + a.events.length, 0);
    if (total >= LIMITS.totalEvents) throw new Error('操作总数已到 20000。先导出 JSON，再清理此路径的记录。');
    const index = archive.attempts.findIndex((a) => a.id === next.id);
    const attempts = archive.attempts.map((a, i) => (i === index ? next : a));
    if (!withinCapacity({ ...archive, attempts }))
      throw new Error('记录已到 2 MiB。刚才的操作没有写入，请先导出，再清理。');
    archive.attempts = attempts;
    currentAttempt = next;
    currentState = replay(next, currentItem, validator);
    save();
    if (rerender) {
      renderReason = ['probe', 'modelProbe', 'execute'].includes(type)
        ? 'probe'
        : type === 'selectProbe'
          ? 'select'
          : 'render';
      const targetLabel = isCase(currentItem)
        ? currentItem.probes.find((p) => p.id === currentState.probe)?.label
        : currentItem.steps[currentState.step]?.title;
      feedbackText = ['probe', 'modelProbe', 'execute'].includes(type)
        ? `已执行：${targetLabel}${
            isCase(currentItem) && currentState.fixed
              ? ' · ' +
                probeCommand(
                  currentItem.probes.find((p) => p.id === currentState.probe),
                  currentState
                )
              : ''
          }`
        : type === 'selectProbe'
          ? `已选择：${targetLabel}`
          : type === 'predict'
            ? !isCase(currentItem) && currentState.executed.includes(currentState.step)
              ? '预测已更新，可与这一步的结果核对。'
              : '预测已记录，执行后核对。'
            : type === 'step'
              ? `第 ${currentState.step + 1} 步：${targetLabel}`
              : '';
      feedbackSerial++;
      renderExercise();
      revealExerciseAction(type);
      if (['fix', 'hypothesis', 'quiz'].includes(type)) {
        const target = main.querySelector('.feedback:last-of-type');
        const box = target?.getBoundingClientRect();
        if (box && (box.top < 12 || box.bottom > innerHeight - 16))
          target.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      }
    }
    return true;
  } catch (error) {
    notify(displayError(error));
    return false;
  }
}
function noteChanged(e) {
  const old = currentAttempt.notes;
  currentAttempt.notes = e.target.value;
  if (!withinCapacity(archive)) {
    currentAttempt.notes = old;
    e.target.value = old;
    notify('记录已到 2 MiB，笔记保留了上次保存的内容。请先导出 JSON。');
    return;
  }
  save();
}
function restart(item) {
  showDialog(
    '再练一次',
    [el('p', {}, '这次练习和笔记会保留。新练习从第一步开始。')],
    [
      {
        label: '开始新练习',
        primary: true,
        run: (close) => {
          if (archive.attempts.length >= LIMITS.attempts) {
            notify('练习次数已满。先导出 JSON，再清理此路径的记录。');
            return;
          }
          const a = newAttempt(item);
          archive.attempts.push(a);
          archive.active[item.id] = a.id;
          save();
          close();
          navigate(routeFor(item));
          renderRoute();
        },
      },
    ]
  );
}
function navigate(route) {
  if (location.hash === route) {
    renderRoute();
    return;
  }
  location.hash = route;
}
function share() {
  copy(new URL(currentRoute(), location.href).href).then((ok) => {
    if (ok) notify('链接已复制。');
    else
      showDialog('复制链接', [
        el('input', {
          value: new URL(currentRoute(), location.href).href,
          readonly: true,
          'aria-label': '页面链接',
          class: 'full-input',
          onclick: (e) => e.target.select(),
        }),
      ]);
  });
}
const routeLink = (id, label) => {
  const item = catalog.get(id);
  return item ? link(label ?? item.title, routeFor(item), 'related-link') : null;
};
function sourceBlock(item) {
  const s = item.source;
  return el(
    'section',
    { class: 'source-block' },
    el('div', { class: 'eyebrow' }, '来源与范围'),
    el('div', { class: 'source-note' }, el('strong', {}, s.kind), prose(s.note)),
    s.factDate ? el('p', { class: 'muted' }, `事实日期：${s.factDate} · 环境：${s.testedEnvironment}`) : null,
    el(
      'div',
      { class: 'source-links' },
      s.links.map((x) =>
        /^https:\/\//.test(x.url)
          ? link(`${x.title} ↗`, x.url, '', { target: '_blank', rel: 'noopener noreferrer' })
          : el('span', {}, x.title)
      )
    )
  );
}
function related(item) {
  return el(
    'section',
    { class: 'related' },
    el('h3', {}, '相关课程和演练'),
    el(
      'div',
      { class: 'related-links' },
      item.related.map((id) => routeLink(id))
    )
  );
}
function setSection(value) {
  event('section', { value });
}
function topHeading(item, s) {
  const incident = isCase(item);
  return el(
    'header',
    { class: 'page-heading' },
    el(
      'div',
      { class: 'heading-copy' },
      el(
        'div',
        { class: 'meta' },
        link(incident ? '值班演练' : GROUPS[item.group], incident ? '#/cases' : '#/courses', 'eyebrow'),
        el('span', {}, `${String(item.order).padStart(2, '0')} · 约 ${item.minutes} 分钟`),
        el(
          'span',
          { class: `status ${s.complete ? 'success' : ''}` },
          s.complete ? '已完成' : lastActivity(currentAttempt) ? '练习中' : '未开始'
        ),
        el('span', { class: 'source-kind' }, item.source.kind)
      ),
      el('h1', {}, questionTitle(incident ? item.title : item.question)),
      el('p', { class: incident ? 'case-summary' : 'lead' }, item.summary),
      incident
        ? el(
            'details',
            { class: 'symptom-details' },
            el('summary', {}, '故障详情'),
            prose(item.symptom),
            prose(item.impact)
          )
        : null
    ),
    el(
      'div',
      { class: 'heading-actions' },
      link(
        incident ? '做一次 PID 实验 →' : '返回课程地图 →',
        incident ? '#/learn/pid-proc' : '#/courses',
        'alt-link'
      ),
      button('复制链接', share, 'text-button')
    )
  );
}
function sectionTabs(s, item) {
  return el(
    'div',
    { class: 'section-tabs', role: 'tablist', 'aria-label': '学习视图' },
    [
      ['experiment', isCase(item) ? '排查' : '实验'],
      ['principle', '原理'],
      ['lab', '复现'],
      ['timeline', '记录'],
    ].map(([value, label]) =>
      button(label, () => setSection(value), `section-tab ${s.section === value ? 'active' : ''}`, {
        role: 'tab',
        'aria-selected': String(s.section === value),
        'data-focus-key': `section-${value}`,
        'aria-label': {
          experiment: isCase(item) ? '返回排查现场' : '返回当前实验',
          principle: '阅读原理',
          lab: '查看复现与实测',
          timeline: '查看本次记录',
        }[value],
        onkeydown: (e) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
          e.preventDefault();
          const values = ['experiment', 'principle', 'lab', 'timeline'];
          const index = values.indexOf(value);
          const next =
            e.key === 'Home' ? 0 : e.key === 'End' ? 3 : (index + (e.key === 'ArrowRight' ? 1 : -1) + 4) % 4;
          if (event('section', { value: values[next] }))
            main.querySelector(`[data-focus-key="section-${values[next]}"]`)?.focus({ preventScroll: true });
        },
      })
    )
  );
}
function renderExercise() {
  const focusDescriptor = captureFocus(main);
  if (renderedDisclosureKey && main.querySelector(exerciseDisclosures.join(','))) {
    disclosureStates.set(
      renderedDisclosureKey,
      Object.fromEntries(
        exerciseDisclosures.map((selector) => [selector, main.querySelector(selector)?.open ?? false])
      )
    );
  }
  const item = currentItem,
    state = (currentState = replay(currentAttempt, item, validator)),
    s = isCase(item)
      ? { ...state, probe: selectedProbe(item, state).id, focus: selectedProbe(item, state).focus }
      : state,
    scroll = window.scrollY;
  modelCleanup?.();
  modelCleanup = null;
  traceCleanup?.();
  traceCleanup = null;
  const content =
    s.section === 'experiment'
      ? workspace(item, s)
      : s.section === 'principle'
        ? principle(item, s)
        : s.section === 'lab'
          ? labPage(item)
          : attemptTimeline(item, currentAttempt, s);
  main.dataset.screen = isCase(item) ? 'case' : 'lesson';
  main.dataset.section = s.section;
  if (s.section === 'experiment' && !s.comparison) main.replaceChildren(content);
  else main.replaceChildren(topHeading(item, s), sectionTabs(s, item), content);
  renderedDisclosureKey = `${exerciseKey()}:${s.section}:${s.mode}:${isCase(item) ? `${s.phase}:${s.probe}:${s.fixed}` : s.step}`;
  const disclosures = disclosureStates.get(renderedDisclosureKey);
  if (disclosures)
    exerciseDisclosures.forEach((selector) => {
      const node = main.querySelector(selector);
      if (node) node.open = disclosures[selector] ?? false;
    });
  if (s.section === 'experiment') mountScene(item, s);
  if (s.section === 'lab') mountObservationTrace();
  syncLessonGraphLinks();
  restoreFocus(main, focusDescriptor);
  if (!pendingScroll) window.scrollTo(0, scroll);
}
function workspace(item, s) {
  const incident = isCase(item);
  if (s.comparison) {
    return comparisonPanel(item, s.comparison, {
      change: (cell, base) => event('compare', { cell, base }),
      close: () => {
        if (!event('restore')) return;
        document.getElementById('open-comparison')?.focus();
      },
    });
  }
  const allowed = canCompare(item, s);
  const graph = el(
    'section',
    {
      class: `diagram panel ${canvasView(item, s) === 'scene' ? 'is-scene' : ''}`,
      'aria-label': canvasView(item, s) === 'scene' ? '交互调查现场' : '交互原理图',
    },
    incident && canvasView(item, s) === 'scene'
      ? null
      : el(
          'div',
          { class: 'panel-rail' },
          incident && canvasView(item, s) === 'scene'
            ? null
            : el('div', {}, icon('diagram'), el('strong', {}, '原理图')),
          el(
            'span',
            { class: `mode-label ${s.mode === 'model' ? 'model-mode' : ''}` },
            s.mode === 'model' ? '条件推演 · 进度不变' : null
          ),
          button(
            s.mode === 'model' ? (incident ? '回到排查' : '回到实验') : '再练一次',
            () => (s.mode === 'model' ? event('restore') : restart(item)),
            'text-button'
          )
        ),
    item.contrast
      ? el(
          'div',
          { class: 'compare-entry' },
          allowed
            ? [
                el('span', {}, item.contrast.question),
                button(
                  '试改条件 →',
                  () => {
                    if (event('compare', { cell: 0, base: 0 })) {
                      const title = document.getElementById('compare-title');
                      title?.focus({ preventScroll: true });
                      title?.closest('.comparison')?.scrollIntoView({ block: 'start' });
                    }
                  },
                  'button',
                  { id: 'open-comparison', 'data-testid': 'open-comparison' }
                ),
              ]
            : null
        )
      : null,
    incident
      ? el(
          'div',
          { class: 'scene-tools', role: 'group', 'aria-label': '画布视图' },
          ...[
            ['scene', '现场'],
            ['principle', '原理图'],
          ].map(([view, label]) =>
            button(
              label,
              () => {
                if (s.mode === 'model' && view === 'scene') {
                  canvasViews.set(exerciseKey(), view);
                  event('restore');
                } else {
                  canvasViews.set(exerciseKey(), view);
                  renderExercise();
                }
              },
              'text-button',
              { 'aria-pressed': String(canvasView(item, s) === view), 'data-focus-key': `canvas-${view}` }
            )
          ),
          canvasView(item, s) === 'scene'
            ? button('再练一次', () => restart(item), 'text-button', { 'data-focus-key': 'scene-restart' })
            : null
        )
      : null,
    incident && canvasView(item, s) === 'scene'
      ? el(
          'div',
          { class: 'scene-host', 'data-embedded': 'true' },
          el('p', { class: 'scene-loading' }, '正在打开现场图……')
        )
      : el(
          'details',
          {
            class: 'graph-details',
            open: desktopLayout.matches || mobileGraphOpen,
            ontoggle: (e) => {
              if (!desktopLayout.matches && e.target === e.currentTarget && e.currentTarget.isConnected)
                mobileGraphOpen = e.currentTarget.open;
            },
          },
          el(
            'summary',
            {},
            el(
              'span',
              { class: 'object-overview' },
              el('strong', {}, '观察对象'),
              el('span', {}, item.nodes.join(' · '))
            ),
            el('span', { class: 'expand-label' }, '交互图 ↕')
          ),
          el(
            'div',
            { id: 'model-slot', class: 'model-slot' },
            el('p', { class: 'muted' }, '正在打开交互模型……')
          )
        ),
    s.mode === 'model'
      ? el('p', { class: 'diagram-caption' }, '条件推演不计进度。回到排查后可继续检查。')
      : null
  );
  if (incident && canvasView(item, s) === 'scene') {
    const tools = graph.querySelector('.scene-tools');
    if (tools) graph.append(tools);
  }
  const action = incident ? caseActions(item, s) : lessonActions(item, s);
  return el(
    'div',
    { class: 'workspace' },
    topHeading(item, s),
    sectionTabs(s, item),
    el(
      'div',
      { class: `workbench ${s.observations.length ? 'has-observation' : ''}` },
      graph,
      terminal(item, s),
      el(
        'div',
        { class: 'workbench-bottom' },
        el(
          'span',
          {},
          incident
            ? s.fixed
              ? `修复后已查 ${s.afterSeen.length} / ${item.probes.length}`
              : `关键检查 ${item.required.filter((id) => s.seen.includes(id)).length} / ${item.required.length}`
            : `已运行 ${s.executed.length} / ${item.steps.length}`
        ),
        el('span', {}, s.hints ? `已使用 ${s.hints} 次提示` : '未用提示'),
        button(
          '记笔记',
          () => {
            setSection('timeline');
            document.getElementById('notes')?.focus();
          },
          'text-button'
        )
      )
    ),
    action,
    s.complete ? completionPanel(item) : null
  );
}
function selectProbe(id) {
  const s = currentState;
  const phase = (s.phase === 'verify' || s.fixed) && currentItem.verify.includes(id) ? 'verify' : 'evidence';
  if (s.phase !== phase && !event('phase', { value: phase }, false)) return;
  event('selectProbe', { id });
}
function mountScene(item, s) {
  const sceneHost = main.querySelector('.scene-host');
  if (sceneHost) {
    scenes.attach(exerciseKey(), sceneHost, {
      item,
      state: s,
      reason: renderReason,
      probeId: s.probe,
      embedded: true,
      onSelect: selectProbe,
      onExplain: () => {
        canvasViews.set(exerciseKey(), 'principle');
        renderExercise();
      },
    });
    renderReason = 'render';
    return;
  }
  const slot = document.getElementById('model-slot');
  if (!slot) return;
  if (!models?.mountModel) {
    slot.replaceChildren(
      el(
        'div',
        { class: 'empty' },
        el('p', {}, '原理图没有打开。检查项和命令仍可使用。'),
        button('刷新重试原理图', () => location.reload())
      )
    );
    return;
  }
  try {
    slot.replaceChildren();
    const inspecting = ['generic', 'topology'].includes(models.modelKind?.(item));
    modelCleanup = models.mountModel(slot, {
      item,
      inspecting,
      executed: s.executed,
      activeIndex: isCase(item) ? item.probes.findIndex((p) => p.id === s.probe) : s.step,
      mode: s.mode,
      lessonStep: isCase(item) ? undefined : Math.min(s.modelOrigin?.step ?? s.step, s.executed.length - 1),
      focus: isCase(item) ? s.focus : item.steps[s.modelOrigin?.step ?? s.step].focus,
      phase: s.phase,
      revealed: isCase(item) ? s.complete || s.revealed || s.mode === 'model' : s.executed.includes(s.step),
      fixed: s.fixed,
      seen: [...(isCase(item) && s.fixed ? s.afterSeen : s.seen)],
      values: inspecting ? s.diagram : s.values,
      onChange: (values, shortText) =>
        inspecting
          ? event('inspect', { values }, false)
          : event('model', { values, text: String(shortText ?? '调整模型条件') }),
      onLocate: (index) => {
        if (isCase(item)) {
          const id = item.probes[index].id;
          selectProbe(id);
        } else if (!event('step', { index })) return;
        const target = isCase(item)
          ? main.querySelector(`.probe-list [data-probe-id="${CSS.escape(currentState.probe)}"]`)
          : main.querySelector('.lesson-panel .current');
        target?.focus({ preventScroll: true });
      },
    });
  } catch {
    slot.replaceChildren(el('p', { class: 'empty' }, '这幅图暂时无法显示。可继续运行检查，或刷新重试。'));
  }
}
function latestObservation(item, s, probeId = isCase(item) ? selectedProbe(item, s).id : s.probe) {
  if (s.mode === 'model') {
    if (isCase(item) && item.id === 'service-selector' && models?.serviceSnapshot) {
      const p = item.probes.find((p) => p.id === probeId) ?? item.probes[0];
      try {
        return {
          command: probeCommand(p, s),
          output: models.serviceSnapshot(s.values, s.fixed).outputs[p.id],
          kind: '教学对照',
          label: p.label,
        };
      } catch {}
    }
    return {
      command: '',
      output: isCase(item)
        ? '条件已改变。图中显示推演结果，回到排查后可继续检查。'
        : '条件已改变。图中显示推演结果，回到实验后可继续。',
      kind: '教学对照',
      label: '推演结果',
    };
  }
  if (!isCase(item)) {
    const seq = currentAttempt.events
      .filter((e) => e.type === 'execute' && e.data.index === s.step)
      .at(-1)?.seq;
    return s.observations.find((o) => o.seq === seq);
  }
  const sequence = currentAttempt.events
    .filter((e) => e.type === 'probe' && e.data.id === probeId && (!s.fixed || e.seq > s.fixSeq))
    .at(-1)?.seq;
  return s.observations.find((o) => o.seq === sequence);
}
function normalizeCommand(command) {
  return command.trim().replace(/\s+/g, ' ');
}
function runCommand(command) {
  const item = currentItem,
    s = currentState,
    normal = normalizeCommand(command);
  if (!normal) return;
  if (normal === 'help' || normal === '帮助') {
    showDialog('本页可回放的命令', [
      el('p', {}, '这些命令与页面按钮运行同一项检查，只在浏览器中回放结果。'),
      el(
        'div',
        { class: 'command-list' },
        (isCase(item) ? item.probes : item.steps).map((p) =>
          el('code', {}, isCase(item) ? probeCommand(p, s) : p.command)
        )
      ),
    ]);
    return;
  }
  if (isCase(item)) {
    const p = item.probes.find((p) => normalizeCommand(probeCommand(p, s)) === normal);
    if (p) {
      event(s.mode === 'model' ? 'modelProbe' : 'probe', { id: p.id });
      return;
    }
    const outdated =
      s.fixed &&
      item.probes.find(
        (probe) => normalizeCommand(probe.command) === normal && probeCommand(probe, s) !== probe.command
      );
    if (outdated) {
      notify('这条命令查询的是修复前的对象。请使用当前检查中显示的修后命令。');
      return;
    }
    const index = item.fixes.findIndex((f) => normalizeCommand(f.command) === normal);
    if (index >= 0) {
      event('fix', { index });
      return;
    }
  } else {
    if (s.mode === 'model') {
      notify('先回到实验，再运行这一步。');
      return;
    }
    const matches = item.steps
      .map((p, index) => (normalizeCommand(p.command) === normal ? index : -1))
      .filter((index) => index >= 0);
    const index = matches.includes(s.step)
      ? s.step
      : (matches.find((index) => !s.executed.includes(index)) ?? matches[0]);
    if (index !== undefined) {
      event('execute', { index });
      return;
    }
  }
  notify('这条命令没有收录。输入 help 看本页命令，或直接选检查项。');
}
function terminal(item, s) {
  const o = latestObservation(item, s);
  return el(
    'section',
    { class: `terminal panel ${o ? 'has-result' : 'is-empty'}`, 'aria-label': '命令回放' },
    o
      ? el(
          'div',
          { class: 'terminal-heading' },
          el('strong', { class: 'terminal-title' }, icon('terminal'), '命令和输出'),
          el('span', {}, observationLabel(o.kind)),
          button('看记录', () => setSection('timeline'), 'terminal-link')
        )
      : null,
    o
      ? el(
          'div',
          { class: 'terminal-result', 'data-probe-id': isCase(item) ? selectedProbe(item, s).id : '' },
          el(
            'details',
            { class: 'raw-output' },
            el('summary', {}, '看完整输出'),
            el('code', { class: 'terminal-command' }, `$ ${o.command}`),
            el('pre', { tabindex: 0, 'aria-label': '本次命令输出，长行可左右滚动' }, o.output)
          )
        )
      : null,
    el(
      'form',
      {
        class: 'command-form',
        onsubmit: (e) => {
          e.preventDefault();
          if (e.isComposing) return;
          const input = e.currentTarget.elements.command,
            command = input.value;
          commandDraft = '';
          input.value = '';
          runCommand(command);
        },
      },
      el('label', { for: 'command-input', class: 'prompt' }, '$'),
      el('input', {
        id: 'command-input',
        name: 'command',
        value: commandDraft,
        oninput: (e) => {
          commandDraft = e.target.value;
        },
        placeholder: isCase(item) && s.fixed ? '输入当前检查的修后命令，或 help' : '输入本页命令，或 help',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-label': '输入回放命令',
        onkeydown: (e) => {
          if (e.isComposing && e.key === 'Enter') e.preventDefault();
        },
      }),
      button(
        '运行',
        () => {
          const input = document.getElementById('command-input'),
            command = input.value;
          commandDraft = '';
          input.value = '';
          runCommand(command);
        },
        'terminal-run'
      )
    ),
    el(
      'p',
      { class: 'terminal-foot' },
      s.mode === 'model'
        ? '按图中条件推演，排查进度不变。输入 help 看命令。'
        : '浏览器内回放。输入 help 看本页命令。'
    )
  );
}

function caseActions(item, s) {
  const labels = {
    evidence: s.fixed ? '接着复查哪里？' : s.seen.length ? '接着查哪里？' : '先查哪里？',
    diagnosis: '问题出在哪儿？',
    repair: '怎么恢复服务？',
    verify: s.fixed
      ? s.complete
        ? '复查完成'
        : s.verified.length
          ? '接着复查哪里？'
          : '先复查哪里？'
      : '先完成修复',
  };
  const p = selectedProbe(item, s);
  const observed = s.fixed ? s.afterSeen : s.seen;
  const stageTabs = el(
    'div',
    { class: 'stage-tabs phase-rail', 'aria-label': '调查阶段' },
    Object.entries(PHASES).map(([value, label]) =>
      button(label, () => event('phase', { value }), s.phase === value ? 'active' : '', {
        'aria-current': s.phase === value ? 'step' : null,
        'data-focus-key': `phase-${value}`,
      })
    )
  );
  const body = el(
    'div',
    { class: 'action-body' },
    el('h2', {}, labels[s.phase]),
    el(
      'p',
      { class: 'action-desc' },
      s.phase === 'evidence'
        ? '选择对象，运行一项检查。'
        : s.phase === 'diagnosis'
          ? '判断要能解释已经查到的结果。'
          : s.phase === 'repair'
            ? '点选一项修复后会立即尝试应用。'
            : s.fixed
              ? '修复后重新检查，故障时的结果不计入复查。'
              : '当前检查记录的仍是故障时的结果。'
    )
  );
  if (s.mode === 'model')
    body.append(
      el(
        'div',
        { class: 'inline-note' },
        '当前是条件推演，运行检查不推进排查。',
        button('回到排查', () => event('restore'), 'text-button')
      )
    );
  if (s.phase === 'evidence' || s.phase === 'verify') {
    const list = s.phase === 'verify' ? item.probes.filter((p) => item.verify.includes(p.id)) : item.probes;
    const current = p;
    const command = probeCommand(current, s);
    const o = latestObservation(item, s, current.id);
    const reading = o ? sceneReading(item.id, current.id, String(o.output)) : null;
    body.append(
      el(
        'div',
        { class: 'probe-command selected-command' },
        el('strong', { class: 'probe-title' }, current.label),
        command.length > 220 || command.includes('\n')
          ? el(
              'details',
              { class: 'full-probe-command' },
              el('summary', {}, '看完整命令'),
              el('code', {}, command)
            )
          : el('code', {}, command)
      ),
      button(s.fixed ? '重新检查 →' : '运行检查 →', () => runCommand(command), 'button primary full', {
        id: 'run-probe',
        'data-testid': 'run-probe',
        'data-focus-key': 'run-probe',
      }),
      o
        ? el(
            'div',
            {
              class: 'probe-feedback evidence-summary',
              role: 'status',
              'data-probe-id': current.id,
              'data-health': reading.matched ? reading.health : 'unknown',
              'data-matched': String(reading.matched),
            },
            el(
              'div',
              { class: 'probe-readout' },
              el('span', { class: 'evidence-kind' }, `${observationLabel(o.kind)} · `),
              reading.matched ? reading.chip : '结果已返回'
            ),
            button(
              '看完整输出',
              () => {
                const raw = main.querySelector('.raw-output');
                if (raw) {
                  raw.open = true;
                  raw.querySelector('pre')?.focus({ preventScroll: true });
                  raw.scrollIntoView({ block: 'nearest', behavior: 'auto' });
                }
              },
              'text-button',
              { 'data-focus-key': 'open-raw-output' }
            )
          )
        : el(
            'p',
            { class: 'probe-pending sr-only', 'data-probe-id': current.id },
            s.fixed ? '请重新检查这项结果。' : '已选中，运行后看结果。'
          ),
      el(
        'div',
        { class: 'probe-list', role: 'group', 'aria-label': '选择检查项', 'data-count': list.length },
        list.map((q) =>
          button(
            el(
              'span',
              {},
              el(
                'span',
                { class: 'check-mark', 'aria-hidden': 'true' },
                (s.phase === 'verify' ? s.verified : observed).includes(q.id) ? '✓' : '○'
              ),
              el('span', { class: 'probe-full' }, q.label),
              el('span', { class: 'probe-short', 'aria-hidden': 'true' }, probeShortLabel(item, q)),
              el(
                'small',
                { class: 'probe-state' },
                observed.includes(q.id) ? (s.fixed ? '已复查' : '已查') : s.fixed ? '待复查' : '未查'
              )
            ),
            () => selectProbe(q.id),
            `probe-option ${q.id === current.id ? 'selected' : ''}`,
            { 'data-probe-id': q.id, 'aria-label': q.label, 'aria-pressed': String(q.id === current.id) }
          )
        )
      )
    );
    if (s.phase === 'evidence')
      body.append(button('提交判断 →', () => event('phase', { value: 'diagnosis' }), 'button full'));
    else
      body.append(
        el(
          'p',
          { class: 'verification-status' },
          s.fixed
            ? `已复查 ${s.verified.length} / ${item.verify.length}${
                s.complete
                  ? ''
                  : ' · 还需：' +
                    item.verify
                      .filter((id) => !s.verified.includes(id))
                      .map((id) =>
                        probeShortLabel(
                          item,
                          item.probes.find((p) => p.id === id)
                        )
                      )
                      .join('、')
              }`
            : '还没有应用修复。当前检查只能记录故障时的结果。'
        ),
        s.complete
          ? button('看复盘 →', () => setSection('principle'), 'button full')
          : button('回到修复', () => event('phase', { value: 'repair' }), 'text-button')
      );
  } else {
    const hypotheses = s.phase === 'diagnosis';
    const options = hypotheses ? item.hypotheses : item.fixes;
    body.append(
      el(
        'div',
        { class: 'choices' },
        options.map((option, index) =>
          button(
            el(
              'span',
              {},
              el('span', { class: 'choice-letter' }, String.fromCharCode(65 + index)),
              el('span', {}, option.label)
            ),
            () => event(hypotheses ? 'hypothesis' : 'fix', { index }),
            `choice ${(hypotheses ? s.hypothesis : s.fix) === index ? 'chosen' : ''}`,
            { 'aria-pressed': String((hypotheses ? s.hypothesis : s.fix) === index) }
          )
        )
      )
    );
    const n = hypotheses ? s.hypothesis : s.fix;
    if (n !== null) {
      const option = options[n],
        ok = hypotheses ? option.correct : s.fixEffective;
      body.append(
        el(
          'div',
          { class: `feedback ${ok ? 'positive' : 'caution'}`, role: 'status' },
          el(
            'strong',
            {},
            hypotheses
              ? ok
                ? '这个解释说得通'
                : '这项判断还不成立'
              : ok
                ? '修复已应用，请重新检查'
                : option.correct
                  ? '关键检查还没齐，尚未改动'
                  : '没有改动，先看这项操作的影响'
          ),
          prose(option.reason),
          hypotheses && ok && !item.required.every((id) => s.seen.includes(id))
            ? el(
                'p',
                {},
                `还差 ${item.required.filter((id) => !s.seen.includes(id)).length} 项关键检查，补齐后再修复。`
              )
            : null
        )
      );
    }
    body.append(
      button(
        hypotheses ? '去修复 →' : '回到检查',
        () => event('phase', { value: hypotheses ? 'repair' : 'evidence' }),
        'button full'
      )
    );
  }
  return el(
    'aside',
    { class: 'action-panel panel' },
    stageTabs,
    body,
    el(
      'p',
      { class: 'interaction-feedback sr-only', role: 'status', 'data-feedback': feedbackSerial },
      feedbackText
    ),
    el(
      'div',
      { class: 'action-footer' },
      button(
        '看检查提示',
        () => {
          event('hint', { target: p.id });
          showDialog(
            '检查提示',
            [
              el('h3', {}, p.label),
              prose(probeHint(item, p)),
              el('code', { class: 'hint-command' }, probeCommand(p, s)),
            ],
            [
              {
                label: s.phase === 'verify' ? (s.fixed ? '继续复查' : '继续检查') : '回到检查',
                primary: true,
                run: (close) => {
                  close();
                  if (s.phase !== 'verify') event('phase', { value: 'evidence' });
                },
              },
            ]
          );
        },
        'text-button'
      ),
      button('读原理 ↗', () => setSection('principle'), 'text-button')
    )
  );
}
function lessonActions(item, s) {
  const step = item.steps[s.step],
    hasRun = s.executed.includes(s.step),
    preview = s.step > s.executed.length,
    prediction = step.predict;
  const selected = s.predictions[s.step];
  const predictionView = (measure = false) =>
    el(
      'div',
      {
        class: measure ? 'prediction-measure' : 'prediction',
        ...(measure ? { 'aria-hidden': 'true', inert: '' } : {}),
      },
      el('h3', {}, '你觉得会看到什么？'),
      el('p', {}, prediction.prompt),
      el(
        'div',
        { class: 'choices' },
        prediction.choices.map((value, index) =>
          measure
            ? el('span', { class: 'prediction-measure-choice' }, value)
            : button(
                value,
                () => event('predict', { index: s.step, choice: index }),
                `choice compact ${selected === index ? 'chosen' : ''}`,
                { 'aria-pressed': String(selected === index), 'data-focus-key': `predict-${s.step}-${index}` }
              )
        )
      )
    );
  const observation = () => {
    const observed = latestObservation(item, s);
    if (!observed) return null;
    const outputButton = button(
      '看完整输出',
      () => {
        const raw = main.querySelector('.raw-output');
        if (raw) {
          raw.open = true;
          raw.scrollIntoView({ block: 'nearest' });
        }
      },
      'text-button'
    );
    const lines = evidenceLines(item, null, observed.output).map((line) => el('div', {}, line));
    return el(
      'div',
      { class: 'lesson-observation evidence-summary', role: 'status' },
      ...(prediction
        ? [
            el('div', { class: 'lesson-result-heading' }, el('strong', {}, '这一步的结果'), outputButton),
            ...lines,
          ]
        : [el('strong', {}, '这一步的结果'), ...lines, outputButton])
    );
  };
  const predictionExplanation = () =>
    el(
      'details',
      { class: `feedback ${selected === prediction.answer ? 'positive' : 'caution'}` },
      el('summary', {}, selected === prediction.answer ? '预测正确 · 看解释' : '预测有误 · 看解释'),
      prose(prediction.reason)
    );
  const stepExplanation = () =>
    el(
      'details',
      { class: 'step-explanation' },
      el('summary', {}, '这次结果说明什么'),
      prose(step.explain),
      step.evidence ? el('p', { class: 'evidence-note' }, step.evidence) : null
    );
  if (s.mode === 'model') {
    const index = Math.min(s.modelOrigin?.step ?? s.step, s.executed.length - 1);
    return el(
      'aside',
      { class: 'action-panel panel lesson-panel' },
      el(
        'div',
        { class: 'action-body' },
        el('span', { class: 'eyebrow' }, '条件推演'),
        el('h2', {}, index < 0 ? '试改条件' : `从第 ${index + 1} 步开始推演`),
        el('p', { class: 'action-desc' }, index < 0 ? '当前使用模型的初始条件。' : item.steps[index].title),
        el('p', { class: 'action-desc' }, '图上的参数可以改变。推演会记入本次记录，实验进度保持原处。'),
        button('回到实验', () => event('restore'), 'button primary full')
      )
    );
  }
  const body = el(
    'div',
    { class: 'action-body' },
    el(
      'div',
      { class: 'lesson-step-head' },
      el('span', { class: 'eyebrow' }, `第 ${s.step + 1} 步`),
      el('span', { class: 'muted' }, `${s.step + 1} / ${item.steps.length}`)
    ),
    el('h2', {}, step.title),
    el('details', { class: 'step-purpose' }, el('summary', {}, '这一步看什么？'), prose(step.why))
  );
  if (preview) {
    body.append(
      el(
        'p',
        { class: 'action-desc', role: 'status' },
        `正在预览第 ${s.step + 1} 步。请先完成「${item.steps[s.executed.length].title}」。`
      )
    );
  } else if (prediction) {
    body.append(
      el(
        'div',
        { class: `lesson-cycle${hasRun ? ' has-result' : ''}` },
        hasRun ? predictionView(true) : predictionView(),
        hasRun
          ? el(
              'div',
              { class: 'lesson-result' },
              el('p', { class: 'prediction-recap' }, el('span', {}, '你选了：'), prediction.choices[selected]),
              observation(),
              el('div', { class: 'lesson-explanations' }, predictionExplanation(), stepExplanation()),
              el(
                'details',
                { class: 'prediction-review' },
                el('summary', {}, '回看预测，换个选项'),
                predictionView()
              )
            )
          : null
      )
    );
    body.append(
      el(
        'p',
        { class: 'prediction-recorded', role: 'status' },
        selected === undefined
          ? '选一个预测，再运行这一步。'
          : hasRun
            ? '预测和结果已记录。'
            : '预测已记录，可以运行了。'
      )
    );
  }
  body.append(
    el(
      'details',
      { class: 'lesson-command selected-command' },
      el('summary', {}, '看完整命令'),
      el('code', {}, step.command)
    ),
    preview
      ? button(
          `先做第 ${s.executed.length + 1} 步 →`,
          () => event('step', { index: s.executed.length }),
          'button primary full'
        )
      : button(
          hasRun ? '再运行一次 ↻' : '运行这一步 →',
          () => runCommand(step.command),
          'button primary full',
          {
            'data-testid': 'run-step',
            'data-focus-key': 'run-step',
            disabled: Boolean(prediction && selected === undefined),
          }
        )
  );
  if (hasRun && !prediction) body.append(observation());
  body.append(
    el(
      'div',
      { class: 'step-nav' },
      button('← 上一步', () => event('step', { index: s.step - 1 }), 'button', { disabled: s.step === 0 }),
      button(
        s.step === item.steps.length - 1 ? '回答课后题 ↓' : '下一步 →',
        () => {
          if (s.step === item.steps.length - 1) {
            document.getElementById('quiz')?.scrollIntoView({ behavior: 'auto', block: 'center' });
            document.getElementById('quiz')?.focus({ preventScroll: true });
          } else event('step', { index: s.step + 1 });
        },
        'button',
        { disabled: !hasRun, 'data-focus-key': 'lesson-next' }
      )
    )
  );
  if (hasRun && !prediction) body.append(stepExplanation());
  const panel = el(
    'aside',
    { class: 'action-panel panel lesson-panel' },
    el(
      'div',
      { class: 'lesson-progress' },
      item.steps.map((v, i) =>
        button(
          el('span', {}, s.executed.includes(i) ? '✓' : String(i + 1)),
          () => event('step', { index: i }),
          i === s.step ? 'current' : '',
          {
            'aria-label': `第 ${i + 1} 步：${v.title}`,
            'aria-current': i === s.step ? 'step' : null,
            'data-focus-key': `lesson-step-${i}`,
            onkeydown: (e) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
              e.preventDefault();
              const next =
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? item.steps.length - 1
                    : (i + (e.key === 'ArrowRight' ? 1 : -1) + item.steps.length) % item.steps.length;
              if (event('step', { index: next })) {
                const target = main.querySelector(`[data-focus-key="lesson-step-${next}"]`);
                target?.focus({ preventScroll: true });
                revealAction([target]);
              }
            },
          }
        )
      )
    ),
    body,
    el(
      'p',
      { class: 'interaction-feedback sr-only', role: 'status', 'data-feedback': feedbackSerial },
      feedbackText
    )
  );
  if (s.executed.length === item.steps.length) panel.append(quizView(item, s));
  return panel;
}
function quizView(item, s) {
  return el(
    'section',
    { id: 'quiz', class: 'quiz', tabindex: '-1' },
    el('span', { class: 'eyebrow' }, '课后题'),
    el('h3', {}, item.quiz.prompt),
    el(
      'div',
      { class: 'choices' },
      item.quiz.choices.map((c, i) =>
        button(c, () => event('quiz', { choice: i }), `choice compact ${s.quiz === i ? 'chosen' : ''}`, {
          'aria-pressed': String(s.quiz === i),
        })
      )
    ),
    s.quiz !== null
      ? el(
          'div',
          { class: `feedback ${s.quiz === item.quiz.answer ? 'positive' : 'caution'}` },
          el('strong', {}, s.quiz === item.quiz.answer ? '答对了' : '再看看题目里的条件'),
          prose(item.quiz.reason)
        )
      : null
  );
}
function completionPanel(item) {
  return el(
    'section',
    { class: 'completion panel' },
    el(
      'div',
      {},
      el('h2', {}, isCase(item) ? '本次排查已完成' : '实验和课后题已完成'),
      el('p', {}, '可导出这次记录，或与实测回放对照。')
    ),
    el(
      'div',
      { class: 'button-row' },
      button('下载复盘 Markdown', () => exportMarkdown(currentAttempt), 'button primary'),
      button('再练一次', () => restart(item), 'button'),
      ...item.related.slice(0, 1).map((id) => routeLink(id))
    )
  );
}
function principle(item, s) {
  const incident = isCase(item),
    selected = incident ? selectedProbe(item, s) : item.steps[s.step];
  const o = s.comparison || s.mode === 'model' ? null : latestObservation(item, s);
  const position = incident ? selected.label : `第 ${s.step + 1} / ${item.steps.length} 步`;
  const returnLabel = s.comparison
    ? '回到条件对照'
    : incident
      ? `回到排查：${selected.label}`
      : `回到第 ${s.step + 1} 步`;
  const returnAction = () => {
    setSection('experiment');
    main.querySelector(incident ? '#run-probe' : '[data-testid=run-step]')?.focus({ preventScroll: true });
  };
  const context = el(
    'section',
    {
      class: 'reading-context',
      'data-probe-id': incident ? selected.id : '',
      'data-step': incident ? '' : s.step,
    },
    el(
      'span',
      { class: 'eyebrow' },
      `${position} · ${s.comparison ? '条件对照' : s.mode === 'model' ? '条件推演' : s.fixed ? '修复后' : '当前练习'}`
    ),
    el('h3', {}, incident ? item.nodes[selected.focus] : selected.title),
    o
      ? el(
          'details',
          { class: 'reading-evidence', open: String(o.output).length < 240 },
          el('summary', {}, observationLabel(o.kind)),
          el('code', { class: 'reading-command' }, `$ ${o.command}`),
          el('pre', { class: 'light-code', tabindex: 0 }, o.output)
        )
      : el(
          'p',
          { class: 'reading-pending' },
          s.comparison
            ? '正在比较条件，原来的练习进度保留。'
            : s.mode === 'model'
              ? '当前是条件推演，实验进度保留。'
              : s.fixed
                ? '这项检查还没有修复后的结果。'
                : incident
                  ? '这项检查还没有运行。'
                  : '这一步还没有运行。'
        ),
    button(returnLabel, returnAction, 'button full', { 'data-focus-key': 'reading-return' })
  );
  const article = incident
    ? el(
        'div',
        {},
        el('h2', {}, s.fixed ? '故障时发生了什么？' : '这起故障的机制'),
        el(
          'details',
          {
            class: 'debrief',
            open: s.complete,
            ontoggle: (e) => {
              if (e.target.open && !s.complete && !e.target.dataset.logged) {
                e.target.dataset.logged = 'true';
                event('hint', { target: 'debrief' }, false);
              }
            },
          },
          el('summary', {}, s.complete ? '故障时的原因、机制与边界' : '看故障解释（会记为一次提示）'),
          Object.entries({
            cause: '故障原因',
            mechanism: '机制',
            prevention: '如何预防',
            boundary: '适用范围',
          }).map(([key, label]) => el('section', {}, el('h3', {}, label), readingProse(item.debrief[key])))
        )
      )
    : el(
        'div',
        {},
        item.deep.map((part, index) =>
          el(
            'section',
            { class: 'deep-section' },
            el('span', { class: 'chapter-index' }, String(index + 1).padStart(2, '0')),
            el('div', {}, el('h2', {}, technicalText(part.title)), readingProse(part.body))
          )
        )
      );
  return el(
    'div',
    { class: 'reading-layout principle-layout' },
    el(
      'article',
      { class: 'reading panel principle-reading' },
      el(
        'div',
        { class: 'reading-return-mobile' },
        button(returnLabel, returnAction, 'text-button', { 'data-focus-key': 'reading-return-mobile' })
      ),
      article,
      sourceBlock(item)
    ),
    el('aside', { class: 'reading-aside' }, context, related(item))
  );
}

function labPage(item) {
  const matches = observations.filter((o) => o.related.includes(item.id));
  return el(
    'div',
    { class: 'reading-layout' },
    el(
      'article',
      { class: 'reading panel' },
      el('span', { class: 'eyebrow' }, '复现实验'),
      el('h2', {}, '在自己的隔离环境复现'),
      el('div', { class: 'lab-condition' }, el('h3', {}, '复现前准备'), prose(item.lab.requires)),
      el('h3', {}, '实验命令'),
      el('pre', { class: 'light-code', tabindex: 0 }, item.lab.commands.join('\n')),
      el('h3', {}, '预期结果'),
      prose(item.lab.expect),
      el('div', { class: 'lab-cleanup' }, el('h3', {}, '清理与检查'), prose(item.lab.cleanup)),
      sourceBlock(item)
    ),
    el(
      'aside',
      { class: 'reading-aside' },
      el('h3', {}, '相关实测回放'),
      matches.length
        ? matches.map((o) =>
            link(
              el('span', {}, el('strong', {}, o.title), el('small', {}, `${o.date} · ${o.environment}`)),
              `#/labs/${o.id}`,
              'observation-link'
            )
          )
        : el(
            'p',
            { class: 'muted' },
            labFailure ? '实测数据没有载入，请从复现实验入口重试。' : '这项课程还没有直接对应的实测回放。'
          ),
      downloadLinks(),
      link('看全部实测 →', '#/labs', 'alt-link')
    )
  );
}
function eventLabel(e, item) {
  const d = e.data;
  switch (e.type) {
    case 'execute':
      return `操作第 ${d.index + 1} 步 · ${item.steps[d.index].title}`;
    case 'step':
      return `回到第 ${d.index + 1} 步`;
    case 'predict':
      return `第 ${d.index + 1} 步预测 · ${item.steps[d.index].predict.choices[d.choice]}`;
    case 'quiz':
      return `课后题 · ${item.quiz.choices[d.choice]}`;
    case 'probe':
      return `运行检查 · ${item.probes.find((p) => p.id === d.id).label}`;
    case 'selectProbe':
      return `选中检查 · ${item.probes.find((p) => p.id === d.id).label}`;
    case 'hypothesis':
      return `判断 · ${item.hypotheses[d.index].label}`;
    case 'fix':
      return `尝试修复 · ${item.fixes[d.index].label}`;
    case 'inspect': {
      const { pick, hop } = d.values;
      const target = item.nodes[pick] ?? '全部对象';
      return `读图 · ${target}${hop ? ' · 第 ' + hop + ' 段' : ''}`;
    }
    case 'compare':
      return comparisonLabel(item.contrast, d);
    case 'model':
      return `试改条件 · ${d.text}`;
    case 'modelProbe':
      return `推演检查 · ${item.probes.find((p) => p.id === d.id).label}`;
    case 'restore':
      return isCase(item) ? '回到排查' : '回到实验';
    case 'hint':
      return '查看提示或解释';
    case 'phase':
      return `进入${PHASES[d.value]}阶段`;
    case 'section':
      return `切换到${{ experiment: isCase(item) ? '排查' : '实验', principle: '原理', lab: '复现', timeline: '记录' }[d.value]}`;
    default:
      return e.type;
  }
}
function observationHistory(item, s) {
  const modeled = s.modelObservations.map((o) => {
    const p = item.probes.find((p) => p.id === o.id);
    let output = JSON.stringify(o.values, null, 2);
    if (item.id === 'service-selector' && models?.serviceSnapshot)
      output = models.serviceSnapshot(o.values, o.fixed).outputs[o.id];
    return {
      seq: o.seq,
      at: o.at,
      command: probeCommand(p, { fixed: o.fixed }),
      output,
      label: p.label,
      kind: '条件推演 · 不计进度',
    };
  });
  return [...s.observations, ...modeled].sort((a, b) => a.seq - b.seq);
}
function attemptTimeline(item, a, s, editable = true) {
  const history = observationHistory(item, s);
  return el(
    'div',
    { class: 'reading-layout' },
    el(
      'article',
      { class: 'reading panel' },
      el(
        'div',
        { class: 'timeline-heading' },
        el(
          'div',
          {},
          el('span', { class: 'eyebrow' }, '本次练习'),
          el('h2', {}, `${shortDate(a.createdAt)} 开始`)
        ),
        el(
          'span',
          { class: `status ${s.complete ? 'success' : ''}` },
          s.complete ? '已完成' : lastActivity(a) ? '练习中' : '未开始'
        )
      ),
      el('p', { class: 'muted' }, `课程版本 ${a.revision} · ${a.events.length} 次操作 · ${s.hints} 次提示`),
      el(
        'div',
        { class: 'timeline' },
        a.events.length
          ? a.events.map((e) =>
              el(
                'div',
                { class: 'timeline-event' },
                el('span', { class: 'event-seq' }, String(e.seq).padStart(2, '0')),
                el(
                  'div',
                  {},
                  el('p', {}, eventLabel(e, item)),
                  el('small', {}, shortDate(e.at)),
                  e.type === 'model'
                    ? el(
                        'details',
                        { class: 'model-conditions' },
                        el('summary', {}, '当时的推演条件'),
                        el('pre', { class: 'light-code', tabindex: 0 }, JSON.stringify(e.data.values, null, 2))
                      )
                    : null,
                  history.some((o) => o.seq === e.seq)
                    ? el(
                        'details',
                        {},
                        el('summary', {}, '看当时的命令和结果'),
                        history
                          .filter((o) => o.seq === e.seq)
                          .map((o) =>
                            el(
                              'div',
                              {},
                              el('span', { class: 'mode-label' }, observationLabel(o.kind)),
                              el('pre', { class: 'light-code', tabindex: 0 }, `$ ${o.command}\n${o.output}`)
                            )
                          )
                      )
                    : null
                )
              )
            )
          : el('p', { class: 'muted' }, '还没有运行过检查。运行后，命令和结果会按顺序列在这里。')
      )
    ),
    el(
      'aside',
      { class: 'reading-aside note-panel' },
      el('label', { for: 'notes' }, el('h3', {}, '本次笔记')),
      el('p', { class: 'muted' }, '记下判断依据和下一步。保存情况见页面提示。'),
      el('textarea', {
        id: 'notes',
        value: a.notes,
        maxlength: LIMITS.notes,
        rows: 9,
        readonly: !editable,
        oninput: editable ? noteChanged : () => {},
        placeholder: '哪条证据改变了判断？',
      }),
      el('small', { class: 'muted' }, `最多 ${LIMITS.notes} 字符`),
      button('下载本次复盘', () => exportMarkdown(a), 'button full'),
      editable
        ? button('再练一次', () => restart(item), 'button full')
        : button(
            '接着做这次练习',
            () => {
              archive.active[item.id] = a.id;
              save();
              navigate(routeFor(item));
            },
            'button primary full'
          ),
      link('全部学习记录 →', '#/records', 'alt-link')
    )
  );
}
function exportMarkdown(a) {
  const item = catalog.get(a.itemId),
    s = replay(a, item, validator);
  const history = observationHistory(item, s);
  const safeFence = (value) => {
    const runs = String(value).match(/`+/g) ?? [];
    return '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
  };
  const lines = [
    `# ${item.title}`,
    `\n- 开始时间：${a.createdAt}`,
    `- 内容修订：${a.revision}`,
    `- 网页练习：${s.complete ? '已完成' : lastActivity(a) ? '练习中' : '未开始'}`,
    `- 材料类型：${item.source.kind}`,
    `- 提示次数：${s.hints}`,
    '\n## 操作与证据',
  ];
  const markdownLabel = (text) =>
    String(text)
      .replace(/[\\`*_[\]<>]/g, (char) => `\\${char}`)
      .replace(/\r?\n/g, ' ');
  for (const e of a.events) {
    lines.push(`\n${e.seq}. ${markdownLabel(eventLabel(e, item))}（${e.at}）`);
    if (e.type === 'model')
      lines.push(
        `\n${safeFence(JSON.stringify(e.data.values))}json\n${JSON.stringify(e.data.values, null, 2)}\n${safeFence(JSON.stringify(e.data.values))}`
      );
    const o = history.find((o) => o.seq === e.seq);
    if (o) {
      const block = `$ ${o.command}\n${o.output}`,
        fence = safeFence(block);
      lines.push(`\n${observationLabel(o.kind)}\n\n${fence}text\n${block}\n${fence}`);
    }
  }
  lines.push(
    '\n## 笔记',
    a.notes ? `${safeFence(a.notes)}text\n${a.notes}\n${safeFence(a.notes)}` : '尚无笔记。',
    '\n## 来源与边界',
    item.source.note,
    ...item.source.links.map((x) => `- ${x.title}：${x.url}`),
    '\n以上是网页练习记录。实际环境的结果需另行核对。'
  );
  download(`kube-atlas-${item.id}-${a.id}.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
}
function catalogCard(item) {
  const attempted = archive.attempts.filter((a) => a.itemId === item.id),
    done = itemComplete(item.id);
  const status = done
    ? el('span', { class: 'status success' }, '已完成')
    : attempted.length
      ? el(
          'span',
          { class: 'status' },
          attempted.some((a) => a.events.some((e) => ['probe', 'execute'].includes(e.type)))
            ? '练习中'
            : '未开始'
        )
      : null;
  const metadata = el(
    'div',
    { class: 'card-meta' },
    el('span', { class: 'chapter-index' }, String(item.order).padStart(2, '0')),
    el('span', {}, `${item.minutes} 分钟`),
    status
  );
  const bottom = el(
    'div',
    { class: 'card-bottom' },
    el('span', { class: 'source-kind' }, item.source.kind),
    el('span', {}, isCase(item) ? item.level : item.tags.slice(0, 2).join(' · '))
  );
  return link(
    el(
      'div',
      {},
      metadata,
      el('h3', {}, item.title),
      el('p', {}, item.summary),
      bottom,
      el('span', { class: 'card-arrow', 'aria-hidden': 'true' }, '↗')
    ),
    routeFor(item),
    'catalog-card'
  );
}
function indexPage(incident) {
  const items = [...catalog.values()].filter((i) => isCase(i) === incident);
  const filter = el('input', {
    type: 'search',
    id: 'catalog-search',
    class: 'full-input',
    value: catalogQueries[incident ? 'cases' : 'courses'],
    placeholder: incident ? '搜索症状、错误文本、对象或命令' : '搜索主题、原理、对象或命令',
    'aria-label': '筛选目录',
  });
  const results = el('div', { id: 'catalog-results' });
  function update() {
    catalogQueries[incident ? 'cases' : 'courses'] = filter.value;
    const q = filter.value.toLocaleLowerCase().trim();
    const filtered = items.filter((item) => itemSearchText(item).includes(q));
    results.replaceChildren(
      ...(incident ? ['incidents'] : ['kernel', 'runtime', 'cluster'])
        .map((group) => {
          const rows = filtered.filter((i) => i.group === group).sort((a, b) => a.order - b.order);
          return rows.length
            ? el(
                'section',
                { class: 'catalog-group' },
                el(
                  'div',
                  { class: 'group-heading' },
                  el('span', { class: 'group-number' }, GROUPNO[group]),
                  el('h2', {}, GROUPS[group]),
                  el('span', { class: 'muted' }, `${rows.length} ${incident ? '案' : '课'}`)
                ),
                el('div', { class: 'catalog-grid' }, rows.map(catalogCard))
              )
            : null;
        })
        .filter(Boolean)
    );
    if (!filtered.length)
      results.append(
        el(
          'div',
          { class: 'empty' },
          el('h2', {}, '没有匹配的内容'),
          el('p', {}, '换一个症状、命令或组件名称试试。')
        )
      );
  }
  filter.addEventListener('input', update);
  update();
  return el(
    'div',
    { class: 'explore-page' },
    explorerEntry(incident),
    el(
      'div',
      { class: 'catalog-toolbar' },
      filter,
      incident
        ? link('从 Service 排障开始 →', '#/case/service-selector', 'button primary')
        : link('做一次 PID 实验 →', '#/learn/pid-proc', 'button primary')
    ),
    results
  );
}
function explorerEntry(incident) {
  if (explorer?.buildExplorer) {
    try {
      const entry = explorer.buildExplorer({
        incident,
        catalog,
        itemComplete,
        routeFor,
        activeIds: activeItemIds(archive.attempts),
      });
      if (entry instanceof HTMLElement) return entry;
    } catch {}
  }
  return el(
    'header',
    { class: 'index-heading compact-index' },
    el('h1', {}, incident ? '值班演练' : '课程地图'),
    el('p', { class: 'lead', role: 'status' }, explorerFailure ?? '地图正在载入，可先从目录选择。')
  );
}
function openSearch() {
  if (searchSession?.dialog.isConnected) {
    searchSession.input.focus();
    return searchSession;
  }
  searchSession = openFind(catalog, observations, { loading: !bootReady });
  return searchSession;
}
function downloadLinks() {
  return el(
    'div',
    { class: 'download-links' },
    el('h3', {}, '下载复现实验包'),
    link('↓ Linux 实验包（ZIP）', './downloads/linux.zip', 'button full', { download: true }),
    link('↓ Kubernetes 实验包（ZIP）', './downloads/kubernetes.zip', 'button full', { download: true }),
    el('p', { class: 'muted' }, '包内有准备、预检、步骤和清理说明。只在有权限的隔离环境运行。')
  );
}
function labsIndex() {
  const linux =
    observations.find((o) => o.id === 'linux-container-stack') ??
    observations.find((o) => o.id === 'linux-veth-bridge');
  const rollout = observations.find((o) => o.id === 'k8s-rollout-stall');
  const featured = [linux, rollout].filter(Boolean);
  const content = el(
    'div',
    { class: 'labs-overview' },
    el(
      'header',
      { class: 'index-heading labs-heading' },
      el(
        'div',
        {},
        el('span', { class: 'eyebrow' }, '实测回放'),
        el('h1', {}, '复现实验'),
        el('p', { class: 'lead' }, '先回放命令和输出，再核对版本、环境与复现范围。')
      ),
      link('从容器原理课程开始 →', '#/courses', 'alt-link')
    )
  );
  if (labFailure)
    content.append(
      el(
        'div',
        { class: 'empty' },
        el('h2', {}, '实测记录载入失败'),
        el('p', {}, '课程和本机记录仍可使用。请重试读取实测数据。'),
        button('重新读取实测', () => loadObservations().then(renderRoute), 'button primary')
      )
    );
  else if (!observations.length)
    content.append(
      el(
        'div',
        { class: 'empty' },
        el('h2', {}, '还没有可用的实测记录'),
        el('p', {}, '可先阅读课程中的复现条件。')
      )
    );
  else {
    if (featured.length)
      content.append(
        el(
          'section',
          { class: 'lab-features', 'aria-label': '实测回放入口' },
          featured.map((o) =>
            link(
              el(
                'div',
                {},
                el(
                  'div',
                  { class: 'lab-feature-meta' },
                  el('span', {}, o.group === 'linux' ? 'Linux · 容器与网络' : 'Kubernetes · 发布与恢复'),
                  el('span', {}, `${o.steps.length} 步实测`)
                ),
                el('h2', {}, o.title),
                el('p', {}, o.question),
                el('span', { class: 'lab-feature-action' }, '进入回放', icon('right'))
              ),
              `#/labs/${o.id}`,
              `lab-feature ${o.group === 'linux' ? 'lab-feature-linux' : 'lab-feature-kubernetes'}`
            )
          )
        )
      );
    content.append(
      el(
        'section',
        { class: 'lab-download-bar', 'aria-label': '复现实验包' },
        el('div', {}, el('h2', {}, '复现实验包'), el('p', {}, '包含复现前准备、预检、步骤与清理说明。')),
        el(
          'div',
          { class: 'button-row' },
          link('↓ Linux ZIP', './downloads/linux.zip', 'button', { download: true }),
          link('↓ Kubernetes ZIP', './downloads/kubernetes.zip', 'button', { download: true })
        )
      )
    );
    for (const group of ['linux', 'kubernetes']) {
      const rows = observations.filter((o) => o.group === group);
      if (!rows.length) continue;
      content.append(
        el(
          'section',
          { class: 'lab-group' },
          el(
            'div',
            { class: 'group-heading' },
            el('h2', {}, group === 'linux' ? 'Linux · 容器与内核' : 'Kubernetes · 工作负载与请求'),
            el('span', { class: 'muted' }, `${rows.length} 项实测`)
          ),
          el(
            'div',
            { class: 'observations-grid lab-rows' },
            rows.map((o, index) => {
              const row = link(
                el(
                  'span',
                  { class: 'lab-row-number', 'aria-hidden': 'true' },
                  String(index + 1).padStart(2, '0')
                ),
                `#/labs/${o.id}`,
                'lab-observation-row',
                { 'aria-label': `${o.title}，${o.steps.length} 步，进入回放` }
              );
              row.append(
                el('h3', {}, o.question),
                el('span', { class: 'lab-row-steps' }, `${o.steps.length} 步`),
                el('span', { class: 'lab-row-action' }, '进入回放', icon('right'))
              );
              return row;
            })
          )
        )
      );
    }
  }
  return content;
}
function observationPage(o) {
  const index = Number(currentRoute().split('/')[3] ?? 0),
    step = o.steps[index];
  if (!Number.isInteger(index) || !step) return missingPage('当前实测步骤不存在。');
  const goTo = (i, keyboard = false) => {
    if (i < 0 || i >= o.steps.length) return;
    if (keyboard) routeFocusKey = `lab-step-${i}`;
    navigate(`#/labs/${o.id}/${i}`);
  };
  return el(
    'div',
    {},
    el(
      'header',
      { class: 'page-heading' },
      el(
        'div',
        { class: 'heading-copy' },
        link('← 全部实测', '#/labs', 'eyebrow'),
        el('h1', {}, o.title),
        el('p', { class: 'lead' }, o.question),
        el(
          'div',
          { class: 'meta' },
          el('span', { class: 'status success' }, '实测回放'),
          el('span', {}, o.date),
          el('span', {}, o.environment)
        )
      ),
      button('复制链接', share, 'text-button')
    ),
    el(
      'div',
      { class: 'reading-layout' },
      el(
        'article',
        { class: 'reading observation-reading' },
        el(
          'div',
          { class: 'observation-steps', role: 'group', 'aria-label': '实测步骤' },
          button('← 上一步', () => goTo(index - 1), 'button', {
            disabled: index === 0,
            'data-focus-key': 'lab-previous',
          }),
          o.steps.map((v, i) =>
            button(String(i + 1), () => goTo(i), i === index ? 'button primary' : 'button', {
              'aria-label': `回放第 ${i + 1} 步`,
              'aria-current': i === index ? 'step' : null,
              'data-focus-key': `lab-step-${i}`,
              onkeydown: (e) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
                e.preventDefault();
                goTo(
                  e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? o.steps.length - 1
                      : (i + (e.key === 'ArrowRight' ? 1 : -1) + o.steps.length) % o.steps.length,
                  true
                );
              },
            })
          ),
          button('下一步 →', () => goTo(index + 1), 'button', {
            disabled: index === o.steps.length - 1,
            'data-focus-key': 'lab-next',
          })
        ),
        el('h2', { class: 'sr-only' }, `观察 ${index + 1} / ${o.steps.length}`),
        el('div', { id: 'trace-slot' }),
        el('pre', { class: 'light-code', tabindex: 0 }, `$ ${step.command}`),
        el('pre', { class: 'record-output', tabindex: 0 }, step.output),
        prose(step.explain)
      ),
      el(
        'aside',
        { class: 'reading-aside' },
        el('h3', {}, '这份实测说明的范围'),
        prose(o.boundary),
        el('h3', {}, '清理'),
        prose(o.cleanup),
        el('h3', {}, '相关课程和演练'),
        el(
          'div',
          { class: 'related-links' },
          o.related.map((id) => routeLink(id))
        ),
        downloadLinks()
      )
    )
  );
}
function mountObservationTrace() {
  const slot = document.getElementById('trace-slot');
  if (!slot) return;
  const id = currentRoute().split('/')[2],
    o = observations.find((o) => o.id === id);
  if (!o) return;
  if (!trace?.mountTrace) {
    slot.replaceChildren(
      el('p', { class: 'muted', role: 'status' }, traceFailure ?? '正在读取图示，原始命令和输出可先查看。')
    );
    return;
  }
  try {
    traceCleanup = trace.mountTrace(
      slot,
      o,
      Number(currentRoute().split('/')[3] ?? 0),
      (index) => {
        if (Number.isInteger(index) && index >= 0 && index < o.steps.length)
          navigate(`#/labs/${o.id}/${index}`);
      },
      { navigation: false }
    );
    // The host owns the primary timeline; in-diagram evidence comparisons remain available.
    slot.querySelector('.ka-trace-stages')?.remove();
  } catch {
    slot.replaceChildren(el('p', { class: 'muted' }, '此步读图暂不可用，可继续核对下方原始输出。'));
  }
}
function recordsPage() {
  const done = new Set(archive.attempts.filter(complete).map((a) => a.itemId)),
    practiced = new Set(
      archive.attempts
        .filter((a) => a.events.some((e) => ['execute', 'probe'].includes(e.type)))
        .map((a) => a.itemId)
    );
  const attempts = recentAttempts(archive.attempts),
    needsReview = attempts.filter((a) => reviewReasons(a, catalog.get(a.itemId)).length);
  const content = el(
    'div',
    {},
    el(
      'header',
      { class: 'index-heading records-heading' },
      el('h1', {}, '学习记录'),
      el('p', { class: 'lead' }, '接着做，也可以回看上次的命令和判断。')
    ),
    recordChannels(catalog, done, practiced),
    el(
      'p',
      { class: 'record-legend muted' },
      '已完成 · 练习中 · 未开始。每格是一课或一起演练，按目录顺序排列。'
    ),
    el(
      'div',
      { class: 'records-bar' },
      el('div', { class: 'record-count' }, el('b', {}, done.size), ' 项已完成'),
      el('div', { class: 'record-count' }, el('b', {}, practiced.size), ' 项练习过'),
      el('div', { class: 'record-count' }, el('b', {}, archive.attempts.length), ' 次练习'),
      el(
        'div',
        { class: 'button-row' },
        button('导出 JSON', () => download('kube-atlas-records.json', encodedArchive()), 'button primary'),
        button('导入记录', openImport, 'button')
      )
    )
  );
  if (!persistenceAvailable)
    content.append(el('p', { class: 'inline-note' }, '这次记录只在当前页面。关闭前，请先导出 JSON。'));
  if (originalRaw !== null && storageLocked)
    content.append(
      el(
        'div',
        { class: 'warning-panel' },
        el('h3', {}, '原文件还在'),
        el('p', {}, '原文件暂时无法恢复，仍可下载。当前页面的新练习可另行导出。'),
        button('下载原文件', () => download('kube-atlas-preserved.json', originalRaw), 'button')
      )
    );
  if (!attempts.length)
    content.append(
      el(
        'div',
        { class: 'empty' },
        el('h2', {}, '还没开始练习'),
        el('p', {}, '跑一次检查，回来就能看到命令和结果。'),
        link('从一次 Service 故障开始 →', '#/case/service-selector', 'button primary')
      )
    );
  else {
    const rows = el('div', { class: 'record-list' }),
      all = button('全部记录', () => update(false), 'record-filter active', { 'aria-pressed': 'true' }),
      review = button(`需要复习（${needsReview.length}）`, () => update(true), 'record-filter', {
        'aria-pressed': 'false',
      });
    function update(onlyReview) {
      all.classList.toggle('active', !onlyReview);
      review.classList.toggle('active', onlyReview);
      all.setAttribute('aria-pressed', String(!onlyReview));
      review.setAttribute('aria-pressed', String(onlyReview));
      const list = onlyReview ? needsReview : attempts;
      rows.replaceChildren(
        ...list.map((a) => {
          const item = catalog.get(a.itemId),
            s = replay(a, item, validator),
            reasons = reviewReasons(a, item),
            at = lastActivity(a);
          return el(
            'article',
            { class: 'record-row', 'data-attempt-id': a.id },
            el(
              'div',
              { class: 'record-copy' },
              el('span', { class: 'eyebrow' }, GROUPS[item.group]),
              el('h3', {}, item.title),
              el(
                'p',
                { class: 'muted' },
                `${at ? '最近操作' : '仅浏览'} ${shortDate(at ?? a.createdAt)} · ${a.events.length} 次操作`
              ),
              reasons.length
                ? el(
                    'p',
                    { class: 'review-reason' },
                    reasons.slice(0, 2).join('；'),
                    reasons.length > 2 ? `；另 ${reasons.length - 2} 项` : null
                  )
                : null
            ),
            el(
              'span',
              { class: `status ${s.complete ? 'success' : ''}` },
              s.complete ? '已完成' : at ? '练习中' : '未开始'
            ),
            el(
              'div',
              { class: 'button-row' },
              button('看上次的结果', () => openAttempt(a), 'button'),
              button(
                '继续',
                () => {
                  archive.active[item.id] = a.id;
                  save();
                  navigate(routeFor(item));
                },
                'button'
              ),
              button('再练一次', () => restart(item), 'text-button')
            )
          );
        })
      );
      if (!list.length)
        rows.append(
          el(
            'div',
            { class: 'empty' },
            el('h2', {}, '暂时没有需要复习的练习'),
            el('p', {}, '答错过的预测、判断和课后题，以及用过的提示会列在这里。')
          )
        );
    }
    update(false);
    content.append(
      el(
        'div',
        { class: 'record-filters', 'aria-label': '记录视图' },
        all,
        review,
        el('span', { class: 'muted' }, '按最近实际操作排序')
      ),
      rows,
      el(
        'div',
        { class: 'records-footer' },
        el(
          'p',
          { class: 'muted' },
          `上限：2 MiB、${LIMITS.attempts} 次练习、每次 ${LIMITS.events} 次操作、总计 ${LIMITS.totalEvents} 次操作。`
        ),
        button('清理本站此路径的记录', clearRecords, 'text-button danger')
      )
    );
  }
  return content;
}
function openAttempt(a) {
  const item = catalog.get(a.itemId),
    s = replay(a, item, validator),
    reasons = reviewReasons(a, item);
  showDialog(
    item.title,
    [
      el(
        'p',
        { class: 'muted' },
        `${shortDate(a.createdAt)} · ${s.complete ? '已完成' : lastActivity(a) ? '练习中' : '未开始'} · ${a.events.length} 次操作`
      ),
      el(
        'div',
        { class: 'compact-timeline' },
        a.events.map((e) => el('p', {}, el('span', { class: 'muted' }, `${e.seq}. `), eventLabel(e, item)))
      ),
      reasons.length
        ? el(
            'section',
            { class: 'review-detail' },
            el('h3', {}, '需要复习'),
            el(
              'ul',
              {},
              reasons.map((reason) => el('li', {}, reason))
            )
          )
        : null,
      el('h3', {}, '笔记'),
      el('p', { class: 'preserve-lines' }, a.notes || '尚无笔记。'),
    ],
    [
      { label: '下载 Markdown', run: () => exportMarkdown(a) },
      {
        label: '接着做这次练习',
        primary: true,
        run: (close) => {
          archive.active[item.id] = a.id;
          save();
          close();
          navigate(routeFor(item));
        },
      },
    ]
  );
}
function openImport() {
  importPreview = null;
  let readVersion = 0;
  const input = el('input', {
      type: 'file',
      accept: '.json,application/json',
      'aria-label': '选择 JSON 记录文件',
    }),
    message = el(
      'p',
      { class: 'muted', role: 'status' },
      '先检查文件，再决定怎么恢复。确认前，本机记录不会改变。'
    ),
    preview = el('div', {}),
    strategy = el(
      'select',
      { 'aria-label': '恢复策略' },
      el('option', { value: 'merge' }, '合并：保留本机练习，同一次练习的内容必须一致'),
      el('option', { value: 'replace' }, '替换：用文件中的全部记录覆盖本站此路径的记录')
    );
  const preserved =
    originalRaw !== null && storageLocked
      ? el(
          'div',
          { class: 'warning-panel' },
          el('p', {}, '原文件无法恢复。先下载备份，再决定是否用有效文件替换。'),
          button('下载原文件', () => download('kube-atlas-preserved.json', originalRaw), 'button')
        )
      : null;
  const { dialog, close } = showDialog(
    '导入学习记录',
    [
      el('p', {}, '选择本站导出的 JSON，最多 2 MiB。版本、课程修订或操作记录不兼容时不会导入。'),
      preserved,
      input,
      message,
      preview,
      strategy,
    ],
    [
      {
        label: '确认恢复',
        primary: true,
        run: () => {
          if (!importPreview) {
            message.textContent = '先选择一个检查通过的记录文件。';
            return;
          }
          try {
            const next =
              strategy.value === 'merge'
                ? mergeArchives(archive, importPreview, catalog, validator, observations)
                : validateRecords(JSON.stringify(importPreview));
            if (storageLocked && !(originalRaw !== null && strategy.value === 'replace')) {
              message.textContent =
                originalRaw !== null
                  ? '原文件无法恢复。先下载备份，再明确选择替换。'
                  : '另一个标签页有新进度。先导出这页，再刷新恢复。';
              return;
            }
            if (storageLocked && originalRaw !== null) {
              if (localStorage.getItem(storageKey) !== lastSaved) {
                message.textContent = '另一个标签页已经更新原文件。请先导出这页，再刷新。';
                return;
              }
              storageLocked = false;
            }
            archive = next;
            const stored = save();
            close();
            navigate(archive.lastRoute);
            renderRoute();
            notify(
              stored && persistenceAvailable
                ? '记录已恢复并保存在此浏览器。'
                : '记录已在当前页面恢复，但没有保存成功。关闭前，请先导出 JSON。'
            );
          } catch (error) {
            message.textContent = displayError(error);
          }
        },
      },
    ]
  );
  input.addEventListener('change', async () => {
    const version = ++readVersion;
    importPreview = null;
    preview.replaceChildren();
    const file = input.files[0];
    if (!file) return;
    if (file.size > LIMITS.bytes) {
      message.textContent = '文件超过 2 MiB，没有读取。本机记录没有改动。';
      return;
    }
    try {
      const raw = await file.text();
      if (!dialog.isConnected || version !== readVersion) return;
      const incoming = validateRecords(raw);
      importPreview = incoming;
      const conflicts = incoming.attempts.filter((a) =>
        archive.attempts.some((old) => old.id === a.id && JSON.stringify(old) !== JSON.stringify(a))
      ).length;
      message.textContent = '文件检查通过。选择合并或替换，再确认恢复。';
      preview.replaceChildren(
        el(
          'div',
          { class: 'import-summary' },
          el(
            'strong',
            {},
            `${incoming.attempts.length} 次练习 · ${incoming.attempts.reduce((n, a) => n + a.events.length, 0)} 次操作`
          ),
          el('p', {}, `本机已有 ${archive.attempts.length} 次练习；${conflicts} 次练习与本机内容不同。`),
          el('p', {}, `导出时间：${incoming.exportedAt}`)
        )
      );
    } catch (error) {
      if (dialog.isConnected && version === readVersion) message.textContent = displayError(error);
    }
  });
}
function clearRecords() {
  showDialog(
    '清理本站此路径的记录',
    [
      el(
        'p',
        {},
        '将删除本站此路径的全部练习和笔记，无法撤销。其他路径和外观设置不受影响。请先导出 JSON 备份。'
      ),
      button('先导出 JSON', () => download('kube-atlas-records.json', encodedArchive()), 'button'),
    ],
    [
      {
        label: '确认清理',
        primary: true,
        run: (close) => {
          try {
            localStorage.removeItem(storageKey);
            lastSaved = null;
            archive = emptyArchive();
            originalRaw = null;
            storageLocked = false;
            document.querySelector('#storage-warning').hidden = true;
            close();
            renderRoute();
            notify('本站此路径的记录已清理。');
          } catch {
            notify('浏览器没有允许删除，记录未清理。可到浏览器设置中处理。');
          }
        },
      },
    ]
  );
}
function privacy() {
  showDialog('本机存档说明', [
    el(
      'p',
      {},
      '练习和笔记保存在当前浏览器，不上传。不同站点和路径各存一份。同源页面的脚本可能访问这些记录，请勿写入凭据或敏感日志。'
    ),
    el(
      'p',
      {},
      '浏览器清理站点数据、隐私模式或存储额度不足都可能影响保存。可在学习记录页导出 JSON，并在另一入口预检后恢复。'
    ),
    el('p', {}, 'JSON 上限为 2 MiB、300 次练习、每次 2000 次操作、共 20000 次操作；笔记每次最多 12000 字符。'),
    link('打开学习记录 →', '#/records', 'button', { onclick: () => document.querySelector('dialog')?.close() }),
  ]);
}
function missingPage(message = '没找到这个页面') {
  return el(
    'div',
    { class: 'empty' },
    el('span', { class: 'eyebrow' }, 'KUBE ATLAS'),
    el('h1', {}, message),
    el('p', {}, '可从课程地图或值班演练继续。已有记录没有改动。'),
    el(
      'div',
      { class: 'button-row' },
      link('课程地图', '#/courses', 'button primary'),
      link('值班演练', '#/cases', 'button'),
      button('重新载入页面', () => location.reload(), 'button')
    )
  );
}
function renderRoute(options = {}) {
  const persist = options.persist !== false;
  if (!bootReady) {
    main.dataset.loading = 'true';
    return;
  }
  delete main.dataset.loading;
  const route = currentRoute(),
    parts = route.slice(2).split('/');
  let routeSaved = false;
  const focusBeforeRoute = captureFocus(main),
    scrollBeforeRoute = window.scrollY;
  const sameLab = parts[0] === 'labs' && parts[1] && lastRenderedRoute?.split('/')[2] === parts[1];
  if (sameLab) pendingScroll = false;
  modelCleanup?.();
  modelCleanup = null;
  traceCleanup?.();
  traceCleanup = null;
  const previousItem = currentItem?.id;
  const previousKey = exerciseKey();
  const routeScreen = {
    case: 'case',
    learn: 'lesson',
    courses: 'courses',
    cases: 'cases',
    records: 'records',
    labs: parts[1] ? 'lab' : 'labs',
  };
  main.dataset.screen = routeScreen[parts[0]] ?? 'missing';
  delete main.dataset.section;
  currentItem = null;
  currentAttempt = null;
  currentState = null;
  document.querySelectorAll('[data-nav]').forEach((a) => {
    const page = parts[0] === 'case' ? 'cases' : parts[0] === 'learn' ? 'courses' : parts[0];
    if (a.dataset.nav === page) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  try {
    if (['case', 'learn'].includes(parts[0])) {
      const item = catalog.get(parts[1]);
      if (!item || isCase(item) !== (parts[0] === 'case')) {
        scenes.release();
        main.dataset.screen = 'missing';
        main.replaceChildren(missingPage('这个课程或演练暂时没有载入。'));
        return;
      }
      currentItem = item;
      currentAttempt = activeAttempt(item);
      currentState = replay(currentAttempt, item, validator);
      scenes.release(exerciseKey());
      if (previousKey !== exerciseKey()) {
        feedbackText = '';
        renderReason = 'render';
        commandDraft = '';
      }
      pendingScroll = previousItem !== item.id;
      renderExercise();
      document.title = `${item.title} · Kube Atlas`;
    } else if (parts[0] === 'courses' || parts[0] === 'cases') {
      scenes.release();
      main.replaceChildren(indexPage(parts[0] === 'cases'));
      requestExplorer(route);
      document.title = `${parts[0] === 'cases' ? '值班演练' : '课程地图'} · Kube Atlas`;
    } else if (parts[0] === 'records') {
      scenes.release();
      if (persist) {
        archive.lastRoute = route;
        save();
        routeSaved = true;
      }
      main.replaceChildren(recordsPage());
      document.title = '学习记录 · Kube Atlas';
    } else if (parts[0] === 'labs') {
      scenes.release();
      const o = parts[1] && observations.find((o) => o.id === parts[1]);
      main.replaceChildren(
        parts[1] ? (o ? observationPage(o) : missingPage('这份实测记录暂时没有载入。')) : labsIndex()
      );
      mountObservationTrace();
      if (o) requestTrace(route);
      document.title = `${o?.title ?? '复现实验'} · Kube Atlas`;
    } else {
      scenes.release();
      main.replaceChildren(missingPage());
    }
    const destination = canonicalRoute(route, catalog, observations);
    if (destination && persist && !routeSaved) {
      archive.lastRoute = destination;
      save();
    }
    if (failures.length)
      main.prepend(
        el(
          'div',
          { class: 'data-warning', role: 'status' },
          `部分课程数据载入失败（${failures.join('、')}）。`,
          button('重试', () => location.reload(), 'text-button')
        )
      );
    if (pendingScroll) {
      window.scrollTo(0, 0);
      pendingScroll = false;
    } else if (sameLab) {
      restoreFocus(main, focusBeforeRoute);
      window.scrollTo(0, scrollBeforeRoute);
    }
    if (routeFocusKey) {
      main.querySelector(`[data-focus-key="${CSS.escape(routeFocusKey)}"]`)?.focus({ preventScroll: true });
      routeFocusKey = null;
    }
    lastRenderedRoute = route;
  } catch (error) {
    scenes.release();
    main.dataset.screen = 'missing';
    delete main.dataset.section;
    main.replaceChildren(missingPage(displayError(error)));
  }
}
async function loadModels() {
  try {
    const result = await import('./models.js');
    if (typeof result.mountModel !== 'function' || typeof result.validateModelValues !== 'function')
      throw new Error();
    models = result;
    modelFailure = null;
  } catch {
    modelFailure = '图形模块未载入';
  }
}
function loadExplorer() {
  if (explorer) return Promise.resolve(explorer);
  if (!explorerPromise)
    explorerPromise = import('./explore.js')
      .then((module) => {
        if (typeof module.buildExplorer !== 'function') throw new Error();
        explorer = module;
        explorerFailure = null;
        return module;
      })
      .catch(() => {
        explorerFailure = '课程地图没有载入。仍可使用下方目录。';
        return null;
      });
  return explorerPromise;
}
function requestExplorer(route) {
  if (explorer || explorerFailure) return;
  loadExplorer().then(() => {
    if (!bootReady || currentRoute() !== route) return;
    const focus = captureFocus(main),
      scroll = scrollY;
    pendingScroll = false;
    renderRoute({ persist: false });
    restoreFocus(main, focus);
    window.scrollTo(0, scroll);
  });
}
function loadTrace() {
  if (trace) return Promise.resolve(trace);
  if (!tracePromise)
    tracePromise = import('./trace.js')
      .then((module) => {
        if (typeof module.mountTrace !== 'function') throw new Error();
        trace = module;
        traceFailure = null;
        return module;
      })
      .catch(() => {
        traceFailure = '读图没有载入，原始命令和输出仍可读。';
        return null;
      });
  return tracePromise;
}
function requestTrace(route) {
  if (trace || traceFailure) return;
  loadTrace().then(() => {
    if (bootReady && currentRoute() === route) mountObservationTrace();
  });
}

async function readJSON(path) {
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error();
  return response.json();
}
async function loadObservations() {
  try {
    const rows = await readJSON('./data/observations.json');
    if (
      !Array.isArray(rows) ||
      rows.some((o) => !o.id || !Array.isArray(o.steps) || !o.steps.length || !Array.isArray(o.related))
    )
      throw new Error();
    observations = rows;
    labFailure = null;
  } catch {
    labFailure = '实测数据未载入';
  }
}
async function boot() {
  const groups = ['kernel', 'runtime', 'cluster', 'incidents'];
  await Promise.all([
    loadModels(),
    loadObservations(),
    ...groups.map(async (group) => {
      try {
        const rows = await readJSON(`./data/${group}.json`);
        if (!Array.isArray(rows)) throw new Error();
        for (const row of rows) {
          if (
            row.group !== group ||
            !row.id ||
            !Number.isInteger(row.revision) ||
            !Array.isArray(row.tags) ||
            !Array.isArray(row.related) ||
            !(group === 'incidents' ? Array.isArray(row.probes) : Array.isArray(row.steps))
          )
            throw new Error();
        }
        for (const row of rows) {
          if (catalog.has(row.id)) throw new Error();
          catalog.set(row.id, row);
        }
      } catch {
        failures.push(GROUPS[group]);
      }
    }),
  ]);
  try {
    const raw = localStorage.getItem(storageKey);
    lastSaved = raw;
    if (raw !== null) {
      try {
        archive = validateRecords(raw);
      } catch (error) {
        originalRaw = raw;
        storageLocked = true;
        storageNotice(`原文件未恢复：${displayError(error)} 可到学习记录下载原文件。`);
      }
    }
  } catch {
    storageNotice('浏览器没有允许读取记录。这次练习可继续，关闭前请导出 JSON。');
  }
  bootReady = true;
  renderRoute();
  searchSession?.refresh(catalog, observations);
}
document.querySelector('#search-open').addEventListener('click', openSearch);
document.querySelector('#privacy-open').addEventListener('click', privacy);
document.querySelector('.skip-link').addEventListener('click', (e) => {
  e.preventDefault();
  main.focus();
});
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLocaleLowerCase() === 'k') {
    e.preventDefault();
    if (!document.querySelector('dialog')) openSearch();
  }
});
window.addEventListener('hashchange', () => {
  pendingScroll = true;
  renderRoute();
});
window.addEventListener('storage', (e) => {
  if (bootReady && e.key === storageKey && e.newValue !== lastSaved) {
    storageLocked = true;
    storageNotice('另一个标签页有新进度。先导出这页的记录，再刷新。');
  }
});
boot();
