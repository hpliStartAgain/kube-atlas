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
  validateArchive,
  mergeArchives,
} from './state.js';
import { icon } from './ui/icons.js';
import { comparisonPanel, comparisonLabel } from './ui/contrast.js';
import { lastActivity, recentAttempts, reviewReasons, activeItemIds } from './ui/records.js';

const main = document.querySelector('#main');
const GROUPS = {
  kernel: '从进程到文件系统',
  runtime: '从容器到网络',
  cluster: '从 API 到请求成功',
  incidents: '值班演练',
};
const GROUPNO = { kernel: '01', runtime: '02', cluster: '03', incidents: '04' };
const PHASES = { evidence: '取证', diagnosis: '诊断', repair: '修复', verify: '验证' };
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
const desktopLayout = matchMedia('(min-width: 821px)');
let mobileGraphOpen = false;
desktopLayout.addEventListener('change', () => {
  const graph = main.querySelector('details.graph-details');
  if (graph) graph.open = desktopLayout.matches || mobileGraphOpen;
});
let pendingScroll = true;
let persistenceAvailable = false;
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
  box.replaceChildren(el('span', {}, message), link('导出与恢复', '#/records'));
  box.hidden = false;
}
function encodedArchive() {
  return JSON.stringify({ ...archive, exportedAt: new Date().toISOString() });
}
function withinCapacity(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length <= LIMITS.bytes;
}
function save() {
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
      storageNotice('另一标签页已更新记录。当前操作保留在此页面，请先导出，再刷新同步。');
      return false;
    }
    localStorage.setItem(storageKey, raw);
    lastSaved = raw;
    persistenceAvailable = true;
    return true;
  } catch {
    persistenceAvailable = false;
    storageNotice('本机保存暂不可用。当前记录保留在此页面，请在关闭前导出 JSON。');
    return false;
  }
}
function activeAttempt(item) {
  let a = archive.attempts.find((a) => a.id === archive.active[item.id] && a.itemId === item.id);
  if (!a) {
    if (archive.attempts.length >= LIMITS.attempts)
      throw new Error('已达 300 次尝试上限。请先导出存档，在学习记录中清理本路径记录。');
    a = newAttempt(item);
    archive.attempts.push(a);
    archive.active[item.id] = a.id;
    save();
  }
  return a;
}
function event(type, data = {}, rerender = true) {
  try {
    const next = appendEvent(currentAttempt, currentItem, type, data, validator);
    const total = archive.attempts.reduce((n, a) => n + a.events.length, 0);
    if (total >= LIMITS.totalEvents) throw new Error('总事件已达 20000 上限，请导出后清理本应用记录。');
    const index = archive.attempts.findIndex((a) => a.id === next.id);
    const attempts = archive.attempts.map((a, i) => (i === index ? next : a));
    if (!withinCapacity({ ...archive, attempts }))
      throw new Error('档案已达 2 MiB 上限。现有记录已保留，请导出后清理。');
    archive.attempts = attempts;
    currentAttempt = next;
    currentState = replay(next, currentItem, validator);
    save();
    if (rerender) {
      renderExercise();
      if (['probe', 'execute', 'modelProbe', 'fix', 'hypothesis', 'quiz'].includes(type)) {
        const target = document.querySelector(
          ['fix', 'hypothesis', 'quiz'].includes(type) ? '.feedback:last-of-type' : '.terminal-result'
        );
        const box = target?.getBoundingClientRect();
        if (box && (box.top < 12 || box.bottom > innerHeight - 16))
          target.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      }
    }
    return true;
  } catch (error) {
    notify(error.message);
    return false;
  }
}
function noteChanged(e) {
  const old = currentAttempt.notes;
  currentAttempt.notes = e.target.value;
  if (!withinCapacity(archive)) {
    currentAttempt.notes = old;
    e.target.value = old;
    notify('档案已达 2 MiB 上限，笔记仍保留上次内容。请先导出。');
    return;
  }
  save();
}
function restart(item) {
  showDialog(
    '开始新一次练习',
    [el('p', {}, '当前尝试与笔记会留在学习记录中。新尝试从初始条件开始。')],
    [
      {
        label: '开始重练',
        primary: true,
        run: (close) => {
          if (archive.attempts.length >= LIMITS.attempts) {
            notify('尝试已达上限，请先导出并清理记录。');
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
    if (ok) notify('已复制当前页面链接。');
    else
      showDialog('复制页面链接', [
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
    el('div', { class: 'eyebrow' }, '来源与适用范围'),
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
    el('h3', {}, '继续追问'),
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
        el(
          'span',
          {},
          `${incident ? '演练' : '课程'} ${String(item.order).padStart(2, '0')} · 约 ${item.minutes} 分钟`
        ),
        el(
          'span',
          { class: `status ${s.complete ? 'success' : ''}` },
          s.complete ? '✓ 已验证' : incident ? PHASES[s.phase] : '学习中'
        ),
        el('span', { class: 'source-kind' }, item.source.kind)
      ),
      el('h1', {}, incident ? item.title : item.question),
      el('p', { class: 'lead' }, incident ? item.symptom : item.summary)
    ),
    el(
      'div',
      { class: 'heading-actions' },
      link(
        incident ? '从 PID 实验开始 →' : '返回课程地图 →',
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
      ['experiment', isCase(item) ? '调查现场' : '动手学习'],
      ['principle', '原理与讲解'],
      ['lab', '复现与实测'],
      ['timeline', '本次记录'],
    ].map(([value, label]) =>
      button(label, () => setSection(value), `section-tab ${s.section === value ? 'active' : ''}`, {
        role: 'tab',
        'aria-selected': String(s.section === value),
      })
    )
  );
}
function renderExercise() {
  const active = document.activeElement;
  const focusDescriptor = active?.closest('#main')
    ? {
        id: active.id,
        name: active.name,
        index: [...main.querySelectorAll('input,button,select,textarea')].indexOf(active),
        start: active.selectionStart,
        end: active.selectionEnd,
      }
    : null;
  const item = currentItem,
    s = (currentState = replay(currentAttempt, item, validator)),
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
  main.replaceChildren(topHeading(item, s), sectionTabs(s, item), content);
  if (s.section === 'experiment') mountScene(item, s);
  if (s.section === 'lab') mountObservationTrace();
  if (focusDescriptor) {
    const target =
      (focusDescriptor.id && document.getElementById(focusDescriptor.id)) ||
      (focusDescriptor.name && main.querySelector(`[name="${CSS.escape(focusDescriptor.name)}"]`)) ||
      main.querySelectorAll('input,button,select,textarea')[focusDescriptor.index];
    target?.focus({ preventScroll: true });
    if (target?.setSelectionRange && typeof focusDescriptor.start === 'number')
      try {
        target.setSelectionRange(focusDescriptor.start, focusDescriptor.end);
      } catch {}
  }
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
    { class: 'diagram panel', 'aria-label': '交互原理图' },
    el(
      'div',
      { class: 'panel-rail' },
      el('div', {}, icon('diagram'), el('strong', {}, incident ? '调查路径' : '原理模型')),
      el(
        'span',
        { class: `mode-label ${s.mode === 'model' ? 'model-mode' : ''}` },
        s.mode === 'model' ? '教学对照 · 不计进度' : incident ? '教学演练' : '课堂回放'
      ),
      button(
        s.mode === 'model' ? '还原现场' : '重练',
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
                  '改变条件 →',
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
            : el(
                'span',
                {},
                `再取得 ${item.required.filter((id) => !s.seen.includes(id)).length} 项关键证据，就能改变条件做对照。`
              )
        )
      : null,
    el(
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
      el('div', { id: 'model-slot', class: 'model-slot' }, el('p', { class: 'muted' }, '正在打开交互模型……'))
    ),
    s.mode === 'model'
      ? el('p', { class: 'diagram-caption' }, '教学对照不计进度。还原现场可继续原调查。')
      : null
  );
  const action = incident ? caseActions(item, s) : lessonActions(item, s);
  return el(
    'div',
    { class: 'workspace' },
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
              ? `处置后新检查 ${s.afterSeen.length} / ${item.probes.length}`
              : `关键证据 ${item.required.filter((id) => s.seen.includes(id)).length} / ${item.required.length}`
            : `已操作 ${s.executed.length} / ${item.steps.length}`
        ),
        el('span', {}, s.hints ? `已使用 ${s.hints} 次提示` : '独立观察'),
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
function mountScene(item, s) {
  const slot = document.getElementById('model-slot');
  if (!slot) return;
  if (!models?.mountModel) {
    slot.replaceChildren(
      el(
        'div',
        { class: 'empty' },
        el('p', {}, '交互图暂时无法载入。当前操作和证据仍可使用。'),
        button('重新加载图形', () => loadModels().then(() => renderExercise()))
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
          const phase = s.fixed && item.verify.includes(id) ? 'verify' : 'evidence';
          if (s.phase !== phase && !event('phase', { value: phase }, false)) return;
          if (!event('selectProbe', { id })) return;
        } else if (!event('step', { index })) return;
        const target = document.querySelector(isCase(item) ? '#probe-select' : '.lesson-panel .current');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'center', behavior: 'auto' });
      },
    });
  } catch {
    slot.replaceChildren(el('p', { class: 'empty' }, '当前图形无法显示。可继续用命令检查，或重新打开页面。'));
  }
}
function latestObservation(item, s) {
  if (s.mode === 'model') {
    if (isCase(item) && item.id === 'service-selector' && models?.serviceSnapshot) {
      const p = item.probes.find((p) => p.id === s.probe) ?? item.probes[0];
      try {
        return {
          command: p.command,
          output: models.serviceSnapshot(s.values, s.fixed).outputs[p.id],
          kind: '教学对照',
          label: p.label,
        };
      } catch {}
    }
    return {
      command: '',
      output: '教学模型已改变。请在图中查看输入、计算结果与适用条件。还原现场后继续取证。',
      kind: '教学对照',
      label: '模型观察',
    };
  }
  if (!isCase(item)) {
    const seq = currentAttempt.events
      .filter((e) => e.type === 'execute' && e.data.index === s.step)
      .at(-1)?.seq;
    return s.observations.find((o) => o.seq === seq);
  }
  return s.observations.at(-1);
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
    showDialog('可用命令', [
      el('p', {}, '选择检查项与键入命令使用同一份操作。命令只回放本页提供的结果。'),
      el(
        'div',
        { class: 'command-list' },
        (isCase(item) ? item.probes : item.steps).map((p) => el('code', {}, p.command))
      ),
    ]);
    return;
  }
  if (isCase(item)) {
    const p = item.probes.find((p) => normalizeCommand(p.command) === normal);
    if (p) {
      event(s.mode === 'model' ? 'modelProbe' : 'probe', { id: p.id });
      return;
    }
    const index = item.fixes.findIndex((f) => normalizeCommand(f.command) === normal);
    if (index >= 0) {
      event('fix', { index });
      return;
    }
  } else {
    if (s.mode === 'model') {
      notify('请先回到课堂步骤，再运行课堂命令。');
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
  notify('未识别此命令。输入 help 或选择本页操作；未执行任何主机命令。');
}
function terminal(item, s) {
  const o = latestObservation(item, s);
  const lesson = !isCase(item);
  const preview = lesson && s.step > s.executed.length;
  const waiting = preview ? '步骤预览' : lesson ? `等待第 ${s.step + 1} 步操作` : '等待首次操作';
  return el(
    'section',
    { class: 'terminal panel', 'aria-label': '演练终端' },
    el(
      'div',
      { class: 'terminal-heading' },
      el('strong', { class: 'terminal-title' }, icon('terminal'), '观察终端'),
      el('span', {}, o?.kind ?? waiting),
      button('查看记录', () => setSection('timeline'), 'terminal-link')
    ),
    el(
      'div',
      { class: 'terminal-result', 'aria-live': 'polite', 'aria-atomic': 'true' },
      o
        ? el(
            'div',
            {},
            el('div', { class: 'terminal-command' }, el('span', { class: 'prompt' }, '$ '), o.command),
            String(o.output)
              .split('\n')
              .some((line) => line.length > 50)
              ? el('p', { class: 'terminal-output-hint' }, '长行可在结果区左右滚动 ↔')
              : null,
            el('pre', { tabindex: 0, 'aria-label': '命令输出，可横向滚动' }, o.output)
          )
        : el(
            'div',
            { class: 'terminal-empty' },
            el('span', { class: 'terminal-cursor' }, '›'),
            el(
              'div',
              {},
              el('p', {}, lesson ? item.steps[s.step].title : '从一个观察点开始'),
              el(
                'p',
                { class: 'terminal-hint' },
                preview
                  ? `先完成第 ${s.executed.length + 1} 步，再沿用它的结果。`
                  : lesson
                    ? '执行本步后，在这里核对命令输出。'
                    : '选择检查项，结果会出现在这里。'
              )
            )
          )
    ),
    el(
      'form',
      {
        class: 'command-form',
        onsubmit: (e) => {
          e.preventDefault();
          const input = e.currentTarget.elements.command;
          runCommand(input.value);
          input.value = '';
        },
      },
      el('label', { for: 'command-input', class: 'prompt' }, '$'),
      el('input', {
        id: 'command-input',
        name: 'command',
        placeholder: '输入列出的命令，或 help',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-label': '演练命令',
      }),
      button(
        '执行',
        (e) => {
          const input = document.getElementById('command-input');
          runCommand(input.value);
          input.value = '';
        },
        'terminal-run'
      )
    ),
    el('div', { class: 'terminal-foot' }, '本地浏览器回放 · 不连接主机')
  );
}
function caseActions(item, s) {
  const labels = {
    evidence: '先检查什么？',
    diagnosis: '哪条判断有证据支持？',
    repair: '选择一项处置',
    verify: '恢复了吗？重新查证',
  };
  const p = item.probes.find((p) => p.id === s.probe) ?? item.probes[0];
  const observed = s.fixed ? s.afterSeen : s.seen;
  const stageTabs = el(
    'div',
    { class: 'stage-tabs', 'aria-label': '调查阶段' },
    Object.entries(PHASES).map(([value, label]) =>
      button(label, () => event('phase', { value }), s.phase === value ? 'active' : '', {
        'aria-current': s.phase === value ? 'step' : null,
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
        ? '自由取证，修复后再检查一次。'
        : s.phase === 'diagnosis'
          ? '猜中还不够：关键观察需要能排除其他原因。'
          : s.phase === 'repair'
            ? '在演练中预览处置效果，再验证服务状态与实际请求。'
            : '处置前的观察不能证明恢复。逐项取得新的结果。'
    )
  );
  if (s.mode === 'model')
    body.append(
      el(
        'div',
        { class: 'inline-note' },
        '当前为教学对照，观察不计入正式证据。',
        button('还原调查现场', () => event('restore'), 'text-button')
      )
    );
  if (s.phase === 'evidence' || s.phase === 'verify') {
    const list = s.phase === 'verify' ? item.probes.filter((p) => item.verify.includes(p.id)) : item.probes;
    body.append(
      el('label', { class: 'field-label', for: 'probe-select' }, '当前观察点'),
      el(
        'select',
        {
          id: 'probe-select',
          class: 'probe-select',
          value: list.some((v) => v.id === p.id) ? p.id : list[0].id,
          onchange: (e) => event('selectProbe', { id: e.target.value }),
        },
        list.map((q) =>
          el(
            'option',
            { value: q.id },
            `${s.phase === 'verify' && s.verified.includes(q.id) ? '✓ ' : observed.includes(q.id) ? '已取证 · ' : ''}${q.label}`
          )
        )
      )
    );
    const current = list.find((q) => q.id === p.id) ?? list[0];
    body.append(
      el('div', { class: 'selected-command' }, el('code', {}, current.command)),
      button(
        s.phase === 'verify' ? '重新执行检查 →' : '执行检查 →',
        () => runCommand(current.command),
        'button primary full',
        { 'data-testid': 'run-probe' }
      ),
      el(
        'div',
        { class: 'probe-list' },
        list.map((q) =>
          button(
            el(
              'span',
              {},
              el(
                'span',
                { class: 'check-mark' },
                (s.phase === 'verify' ? s.verified : observed).includes(q.id) ? '✓' : '○'
              ),
              q.label
            ),
            () => event('selectProbe', { id: q.id }),
            `probe-option ${q.id === current.id ? 'selected' : ''}`,
            { 'aria-pressed': String(q.id === current.id) }
          )
        )
      )
    );
    if (s.phase === 'evidence')
      body.append(button('提出假设 →', () => event('phase', { value: 'diagnosis' }), 'button full'));
    else
      body.append(
        el(
          'p',
          { class: 'verification-status' },
          s.fixed ? `新的验证 ${s.verified.length} / ${item.verify.length}` : '先完成有证据支持的有效处置。'
        ),
        s.complete
          ? button('查看结案复盘 →', () => setSection('principle'), 'button full')
          : button('返回处置', () => event('phase', { value: 'repair' }), 'text-button')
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
                ? '这条判断与机制相符'
                : '这条判断还不能成立'
              : ok
                ? '处置已生效，仍需验证'
                : option.correct
                  ? '取证不足，处置未生效'
                  : '此处置未采用，先预览影响'
          ),
          prose(option.reason),
          hypotheses && ok && !item.required.every((id) => s.seen.includes(id))
            ? el('p', {}, '还需补齐关键证据，才能执行有效处置。')
            : null
        )
      );
    }
    body.append(
      button(
        hypotheses ? '前往处置 →' : '返回取证',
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
      'div',
      { class: 'action-footer' },
      button(
        '需要一点提示？',
        () => {
          event('hint', { target: s.probe ?? s.phase });
          showDialog(
            '检查提示',
            [el('h3', {}, p.label), prose(p.interpret)],
            [
              {
                label: '回到取证',
                primary: true,
                run: (close) => {
                  close();
                  event('phase', { value: 'evidence' });
                },
              },
            ]
          );
        },
        'text-button'
      ),
      button('原理 ↗', () => setSection('principle'), 'text-button')
    )
  );
}
function lessonActions(item, s) {
  const step = item.steps[s.step],
    hasRun = s.executed.includes(s.step),
    preview = s.step > s.executed.length,
    prediction = step.predict;
  const selected = s.predictions[s.step];
  if (s.mode === 'model') {
    const index = Math.min(s.modelOrigin?.step ?? s.step, s.executed.length - 1);
    return el(
      'aside',
      { class: 'action-panel panel lesson-panel' },
      el(
        'div',
        { class: 'action-body' },
        el('span', { class: 'eyebrow' }, '教学对照'),
        el('h2', {}, index < 0 ? '试着改变一个条件' : `从第 ${index + 1} 步开始推演`),
        el('p', { class: 'action-desc' }, index < 0 ? '当前是模型的初始条件。' : item.steps[index].title),
        el('p', { class: 'action-desc' }, '用图中的控件比较结果。推演会保存在本次记录中，课堂进度停在原处。'),
        button('回到课堂步骤', () => event('restore'), 'button primary full')
      )
    );
  }
  const body = el(
    'div',
    { class: 'action-body' },
    el(
      'div',
      { class: 'lesson-step-head' },
      el('span', { class: 'eyebrow' }, `STEP ${String(s.step + 1).padStart(2, '0')}`),
      el('span', { class: 'muted' }, `${s.step + 1} / ${item.steps.length}`)
    ),
    el('h2', {}, step.title),
    el('p', { class: 'action-desc' }, step.why)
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
        { class: 'prediction' },
        el('h3', {}, '先预测，再观察'),
        el('p', {}, prediction.prompt),
        el(
          'div',
          { class: 'choices' },
          prediction.choices.map((v, i) =>
            button(
              v,
              () => event('predict', { index: s.step, choice: i }),
              `choice compact ${selected === i ? 'chosen' : ''}`,
              { 'aria-pressed': String(selected === i) }
            )
          )
        )
      )
    );
    if (selected !== undefined)
      body.append(
        hasRun
          ? el(
              'div',
              { class: `feedback ${selected === prediction.answer ? 'positive' : 'caution'}` },
              el('strong', {}, selected === prediction.answer ? '预测成立' : '对照结果，重新检查预测'),
              prose(prediction.reason)
            )
          : el('p', { class: 'prediction-recorded', role: 'status' }, '预测已记录。执行本步后核对结果。')
      );
  }
  body.append(
    el('div', { class: 'selected-command' }, el('code', {}, step.command)),
    preview
      ? button(
          `先做第 ${s.executed.length + 1} 步 →`,
          () => {
            if (event('step', { index: s.executed.length }))
              document.querySelector('.lesson-panel .current')?.focus();
          },
          'button primary full'
        )
      : button(hasRun ? '再次观察 ↻' : '执行本步 →', () => runCommand(step.command), 'button primary full', {
          'data-testid': 'run-step',
        })
  );
  if (hasRun)
    body.append(
      el(
        'div',
        { class: 'step-explanation' },
        el('h3', {}, '这条观察说明什么'),
        prose(step.explain),
        step.evidence ? el('p', { class: 'evidence-note' }, step.evidence) : null
      )
    );
  body.append(
    el(
      'div',
      { class: 'step-nav' },
      button('← 上一步', () => event('step', { index: s.step - 1 }), 'button', { disabled: s.step === 0 }),
      button(
        s.step === item.steps.length - 1 ? '迁移检验 ↓' : '下一步 →',
        () => {
          if (s.step === item.steps.length - 1) {
            document.getElementById('quiz')?.scrollIntoView({ behavior: 'auto', block: 'center' });
            document.getElementById('quiz')?.focus();
          } else event('step', { index: s.step + 1 });
        },
        'button',
        { disabled: !hasRun }
      )
    )
  );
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
          { 'aria-label': `第 ${i + 1} 步：${v.title}`, 'aria-current': i === s.step ? 'step' : null }
        )
      )
    ),
    body
  );
  if (s.executed.length === item.steps.length) panel.append(quizView(item, s));
  return panel;
}
function quizView(item, s) {
  return el(
    'section',
    { id: 'quiz', class: 'quiz', tabindex: '-1' },
    el('span', { class: 'eyebrow' }, '迁移检验'),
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
          el('strong', {}, s.quiz === item.quiz.answer ? '✓ 能把原理用到新情形' : '再核对一次适用条件'),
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
      el('span', { class: 'eyebrow' }, '✓ 本次练习已验证'),
      el('h2', {}, isCase(item) ? '从现象到恢复，证据已齐。' : '操作与迁移检验已完成。'),
      el('p', {}, '这里记录网页内的练习。实际环境的执行结果请在实验回放与复现材料中核对。')
    ),
    el(
      'div',
      { class: 'button-row' },
      button('下载复盘 Markdown', () => exportMarkdown(currentAttempt), 'button primary'),
      button('再练一次', () => restart(item), 'button'),
      ...item.related.slice(0, 1).map((id) => routeLink(id, '继续关联课程 →'))
    )
  );
}
function principle(item, s) {
  const intro = isCase(item)
    ? el(
        'div',
        {},
        el('h2', {}, s.complete ? '结案复盘' : '先建立判断依据'),
        el(
          'p',
          { class: 'lead' },
          s.complete
            ? item.debrief.cause
            : '从相关原理寻找能区分假设的观察。需要直接查看本案机制时，可以主动展开。'
        ),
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
          el('summary', {}, s.complete ? '原因、机制与边界' : '查看本案解释（记为一次提示）'),
          Object.entries({ cause: '原因', mechanism: '机制', prevention: '预防', boundary: '适用边界' }).map(
            ([key, label]) => el('section', {}, el('h3', {}, label), prose(item.debrief[key]))
          )
        )
      )
    : el(
        'div',
        {},
        el('span', { class: 'eyebrow' }, '理解机制'),
        el('h2', {}, '原理与边界'),
        item.deep.map((p, i) =>
          el(
            'section',
            { class: 'deep-section' },
            el('span', { class: 'chapter-index' }, `0${i + 1}`),
            el('div', {}, el('h3', {}, p.title), prose(p.body))
          )
        )
      );
  return el(
    'div',
    { class: 'reading-layout' },
    el('article', { class: 'reading panel' }, intro, sourceBlock(item)),
    el(
      'aside',
      { class: 'reading-aside' },
      related(item),
      el(
        'div',
        { class: 'aside-note' },
        el('h3', {}, '带着问题回到操作'),
        el('p', {}, '改变一个条件，观察哪个对象先发生变化，再用证据解释。'),
        button('返回当前操作 →', () => setSection('experiment'), 'button full')
      )
    )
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
      el('span', { class: 'eyebrow' }, '在隔离环境中复现'),
      el('h2', {}, '从网页观察走向实际操作'),
      el('div', { class: 'lab-condition' }, el('h3', {}, '运行前提'), prose(item.lab.requires)),
      el('h3', {}, '实验命令'),
      el('pre', { class: 'light-code', tabindex: 0 }, item.lab.commands.join('\n')),
      el('h3', {}, '预期观察'),
      prose(item.lab.expect),
      el('div', { class: 'lab-cleanup' }, el('h3', {}, '停止与清理'), prose(item.lab.cleanup)),
      sourceBlock(item)
    ),
    el(
      'aside',
      { class: 'reading-aside' },
      el('h3', {}, '关联实测回放'),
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
            labFailure ? '实测记录尚未载入，请从复现实验入口重试。' : '本条目暂无直接关联的实测回放。'
          ),
      downloadLinks(),
      link('浏览全部实测 →', '#/labs', 'alt-link')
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
      return `迁移检验 · ${item.quiz.choices[d.choice]}`;
    case 'probe':
      return `取得证据 · ${item.probes.find((p) => p.id === d.id).label}`;
    case 'selectProbe':
      return `选择观察点 · ${item.probes.find((p) => p.id === d.id).label}`;
    case 'hypothesis':
      return `判断 · ${item.hypotheses[d.index].label}`;
    case 'fix':
      return `尝试处置 · ${item.fixes[d.index].label}`;
    case 'inspect': {
      const { pick, hop } = d.values;
      const target = item.nodes[pick] ?? '全部对象';
      return `读图 · ${target}${hop ? ' · 第 ' + hop + ' 段' : ''}`;
    }
    case 'compare':
      return comparisonLabel(item.contrast, d);
    case 'model':
      return `教学对照 · ${d.text} · ${JSON.stringify(d.values)}`;
    case 'modelProbe':
      return `教学对照观察 · ${item.probes.find((p) => p.id === d.id).label}`;
    case 'restore':
      return '还原记录现场';
    case 'hint':
      return '查看提示或解释';
    case 'phase':
      return `进入${PHASES[d.value]}阶段`;
    case 'section':
      return `切换到${{ experiment: '操作', principle: '原理', lab: '复现', timeline: '记录' }[d.value]}`;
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
    return { seq: o.seq, at: o.at, command: p.command, output, label: p.label, kind: '教学对照 · 不计证据' };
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
          el('span', { class: 'eyebrow' }, '有序尝试记录'),
          el('h2', {}, `${shortDate(a.createdAt)} 开始`)
        ),
        el(
          'span',
          { class: `status ${s.complete ? 'success' : ''}` },
          s.complete ? '✓ 已验证' : a.events.length ? '练习中' : '已浏览'
        )
      ),
      el('p', { class: 'muted' }, `内容修订 ${a.revision} · ${a.events.length} 个动作 · ${s.hints} 次提示`),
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
                  history.some((o) => o.seq === e.seq)
                    ? el(
                        'details',
                        {},
                        el('summary', {}, '查看当时的命令与结果'),
                        history
                          .filter((o) => o.seq === e.seq)
                          .map((o) =>
                            el(
                              'div',
                              {},
                              el('span', { class: 'mode-label' }, o.kind),
                              el('pre', { class: 'light-code', tabindex: 0 }, `$ ${o.command}\n${o.output}`)
                            )
                          )
                      )
                    : null
                )
              )
            )
          : el('p', { class: 'muted' }, '还没有操作记录。执行一次检查后，命令与结果会按顺序保留。')
      )
    ),
    el(
      'aside',
      { class: 'reading-aside note-panel' },
      el('label', { for: 'notes' }, el('h3', {}, '本次笔记')),
      el('p', { class: 'muted' }, '记录判断依据和下一步。仅保存在此浏览器。'),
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
        ? button('开始新一次练习', () => restart(item), 'button full')
        : button(
            '继续这次尝试',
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
    `- 网页练习：${s.complete ? '已验证' : '未完成'}`,
    `- 材料类型：${item.source.kind}`,
    `- 提示次数：${s.hints}`,
    '\n## 操作与证据',
  ];
  for (const e of a.events) {
    lines.push(`\n${e.seq}. ${eventLabel(e, item)}（${e.at}）`);
    const o = history.find((o) => o.seq === e.seq);
    if (o) {
      const block = `$ ${o.command}\n${o.output}`,
        fence = safeFence(block);
      lines.push(`\n${o.kind}\n\n${fence}text\n${block}\n${fence}`);
    }
  }
  lines.push(
    '\n## 笔记',
    a.notes || '尚无笔记。',
    '\n## 来源与边界',
    item.source.note,
    ...item.source.links.map((x) => `- ${x.title}：${x.url}`),
    '\n网页内的练习记录与实际主机执行分别核对。'
  );
  download(`kube-atlas-${item.id}-${a.id}.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
}
function catalogCard(item) {
  const attempted = archive.attempts.filter((a) => a.itemId === item.id),
    done = itemComplete(item.id);
  const status = done
    ? el('span', { class: 'status success' }, '✓ 已验证')
    : attempted.length
      ? el(
          'span',
          { class: 'status' },
          attempted.some((a) => a.events.some((e) => ['probe', 'execute'].includes(e.type)))
            ? '动手过'
            : '已浏览'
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
    const filtered = items.filter((item) => searchText(item).includes(q));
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
        : link('从 PID 实验开始 →', '#/learn/pid-proc', 'button primary')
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
    el('p', { class: 'lead' }, '按主题检索并进入练习。')
  );
}
function searchText(item) {
  return [
    item.title,
    item.summary,
    item.question,
    item.symptom,
    ...item.tags,
    ...(item.probes ?? item.steps).map((v) => v.command),
  ]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase();
}
function openSearch() {
  const input = el('input', {
      type: 'search',
      class: 'full-input',
      placeholder: '如 EndpointSlice、ENOMEM、CPU 或 kubectl',
      'aria-label': '全站搜索',
    }),
    results = el('div', { class: 'search-results' });
  const { close } = showDialog('搜索课程与故障', [
    input,
    el('p', { class: 'muted' }, '按主题、现象和命令搜索；按 Esc 关闭。'),
    results,
  ]);
  function update() {
    const q = input.value.trim().toLocaleLowerCase();
    const matches = [...catalog.values()]
      .filter((i) =>
        q
          ? searchText(i).includes(q)
          : ['pid-proc', 'service-selector', 'cpu-quota', 'pod-journey'].includes(i.id)
      )
      .slice(0, 20);
    results.replaceChildren(
      ...matches.map((item) =>
        link(
          el(
            'div',
            {},
            el('span', { class: 'eyebrow' }, GROUPS[item.group]),
            el('strong', {}, item.title),
            el('small', {}, item.summary)
          ),
          routeFor(item),
          'search-result',
          { onclick: close }
        )
      )
    );
    if (!matches.length) results.append(el('p', { class: 'empty' }, '没有匹配结果。请换一个关键词。'));
  }
  input.addEventListener('input', update);
  update();
  input.focus();
}
function downloadLinks() {
  return el(
    'div',
    { class: 'download-links' },
    el('h3', {}, '可下载的复现实验'),
    link('↓ Linux 实验包（ZIP）', './downloads/linux.zip', 'button full', { download: true }),
    link('↓ Kubernetes 实验包（ZIP）', './downloads/kubernetes.zip', 'button full', { download: true }),
    el('p', { class: 'muted' }, '包内说明包含前提、预检、执行与清理。实际操作仅限有权使用的隔离环境。')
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
        el('h1', {}, '沿一个问题，核对每一步证据。'),
        el('p', { class: 'lead' }, '从容器原理到集群排障，回看命令、输出与当时的适用条件。')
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
          { class: 'lab-features', 'aria-label': '经典对照路径' },
          featured.map((o) =>
            link(
              el(
                'div',
                {},
                el(
                  'div',
                  { class: 'lab-feature-meta' },
                  el('span', {}, o.group === 'linux' ? 'LINUX / 容器与网络' : 'KUBERNETES / 发布与恢复'),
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
        el('div', {}, el('h2', {}, '复现实验包'), el('p', {}, '包含运行前提、预检、步骤与清理说明。')),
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
  const goTo = (i) => navigate(`#/labs/${o.id}/${i}`);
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
          el('span', { class: 'status success' }, '实测记录 · 只读回放'),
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
          { class: 'observation-steps' },
          o.steps.map((v, i) =>
            button(String(i + 1), () => goTo(i), i === index ? 'button primary' : 'button', {
              'aria-label': `回放第 ${i + 1} 步`,
              'aria-current': i === index ? 'step' : null,
            })
          )
        ),
        el('h2', { class: 'sr-only' }, `观察 ${index + 1} / ${o.steps.length}`),
        el('div', { id: 'trace-slot' }),
        el('pre', { class: 'light-code', tabindex: 0 }, `$ ${step.command}`),
        el('pre', { class: 'record-output', tabindex: 0 }, step.output),
        prose(step.explain),
        el(
          'div',
          { class: 'step-nav' },
          button('← 上一步', () => goTo(index - 1), 'button', { disabled: index === 0 }),
          button('下一步 →', () => goTo(index + 1), 'button', { disabled: index === o.steps.length - 1 })
        )
      ),
      el(
        'aside',
        { class: 'reading-aside' },
        el('h3', {}, '观察边界'),
        prose(o.boundary),
        el('h3', {}, '清理'),
        prose(o.cleanup),
        el('h3', {}, '关联学习'),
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
    slot.replaceChildren(el('p', { class: 'muted' }, '读图暂未载入，可继续核对下方原始记录。'));
    return;
  }
  try {
    traceCleanup = trace.mountTrace(slot, o, Number(currentRoute().split('/')[3] ?? 0), (index) => {
      if (Number.isInteger(index) && index >= 0 && index < o.steps.length) navigate(`#/labs/${o.id}/${index}`);
    });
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
      el('p', { class: 'lead' }, '继续练习，回看证据与曾经的误判。')
    ),
    el(
      'div',
      { class: 'records-bar' },
      el('div', { class: 'record-count' }, el('b', {}, done.size), ' 个条目已验证'),
      el('div', { class: 'record-count' }, el('b', {}, practiced.size), ' 个条目动手过'),
      el('div', { class: 'record-count' }, el('b', {}, archive.attempts.length), ' 次尝试'),
      el(
        'div',
        { class: 'button-row' },
        button('导出 JSON', () => download('kube-atlas-records.json', encodedArchive()), 'button primary'),
        button('导入档案', openImport, 'button')
      )
    )
  );
  if (!persistenceAvailable)
    content.append(
      el('p', { class: 'inline-note' }, '当前记录仅保留在此页面，尚未持久化。关闭前请导出 JSON。')
    );
  if (originalRaw !== null && storageLocked)
    content.append(
      el(
        'div',
        { class: 'warning-panel' },
        el('h3', {}, '原存档已保留'),
        el('p', {}, '现有存档无法直接恢复。可下载原文件，核对内容版本；本页新尝试可单独导出。'),
        button('下载保留的原档', () => download('kube-atlas-preserved.json', originalRaw), 'button')
      )
    );
  if (!attempts.length)
    content.append(
      el(
        'div',
        { class: 'empty' },
        el('h2', {}, '从一次观察开始'),
        el('p', {}, '执行操作后，证据与判断会保留在这里。'),
        link('进入 Service 排障 →', '#/case/service-selector', 'button primary')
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
                `${at ? '最近操作' : '仅浏览'} ${shortDate(at ?? a.createdAt)} · ${a.events.length} 个动作`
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
              s.complete ? '✓ 已验证' : s.observations.length ? '练习中' : '已浏览'
            ),
            el(
              'div',
              { class: 'button-row' },
              button('回看记录', () => openAttempt(a), 'button'),
              button(
                '继续',
                () => {
                  archive.active[item.id] = a.id;
                  save();
                  navigate(routeFor(item));
                },
                'button'
              ),
              button('重练', () => restart(item), 'text-button')
            )
          );
        })
      );
      if (!list.length)
        rows.append(
          el(
            'div',
            { class: 'empty' },
            el('h2', {}, '暂时没有需要复习的尝试'),
            el('p', {}, '答错、误判、处置选择和提示使用会自动归入此视图。')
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
          `上限：2 MiB、${LIMITS.attempts} 次尝试、每次 ${LIMITS.events} 个事件、总计 ${LIMITS.totalEvents} 个事件。`
        ),
        button('清理此路径的学习记录', clearRecords, 'text-button danger')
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
        `${shortDate(a.createdAt)} · ${s.complete ? '已验证' : '未完成'} · ${a.events.length} 个动作`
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
        label: '继续此尝试',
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
  const input = el('input', { type: 'file', accept: '.json,application/json', 'aria-label': '选择 JSON 档案' }),
    message = el('p', { class: 'muted', role: 'status' }, '读取文件后先预检，确认恢复之前不会改变现有记录。'),
    preview = el('div', {}),
    strategy = el(
      'select',
      { 'aria-label': '恢复策略' },
      el('option', { value: 'merge' }, '合并：保留本机尝试，相同 ID 必须一致'),
      el('option', { value: 'replace' }, '替换：以导入文件作为当前档案')
    );
  const preserved =
    originalRaw !== null && storageLocked
      ? el(
          'div',
          { class: 'warning-panel' },
          el('p', {}, '原档无法载入。可先下载保留文件，再选择「替换」恢复当前版本的有效档案。'),
          button('下载保留的原档', () => download('kube-atlas-preserved.json', originalRaw), 'button')
        )
      : null;
  const { dialog, close } = showDialog(
    '恢复学习档案',
    [
      el('p', {}, '支持本版 JSON，最多 2 MiB。未知版本、课文修订、事件或超限数据会被拒绝。'),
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
            message.textContent = '请先选择通过预检的档案。';
            return;
          }
          try {
            const next =
              strategy.value === 'merge'
                ? mergeArchives(archive, importPreview, catalog, validator, observations)
                : validateArchive(JSON.stringify(importPreview), catalog, validator, observations);
            if (storageLocked && !(originalRaw !== null && strategy.value === 'replace')) {
              message.textContent =
                originalRaw !== null
                  ? '原档无法载入。请先下载备份，再明确选择替换。'
                  : '另一标签页已更新，请先导出此页，刷新后再恢复。';
              return;
            }
            if (storageLocked && originalRaw !== null) {
              if (localStorage.getItem(storageKey) !== lastSaved) {
                message.textContent = '另一标签页已更新原档。请先导出并刷新。';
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
                ? '档案已恢复并保存在此浏览器；进度由有序事件重建。'
                : '档案已在当前页面恢复，尚未持久化。关闭前请导出 JSON。'
            );
          } catch (error) {
            message.textContent = error.message;
          }
        },
      },
    ]
  );
  input.addEventListener('change', async () => {
    importPreview = null;
    preview.replaceChildren();
    const file = input.files[0];
    if (!file) return;
    if (file.size > LIMITS.bytes) {
      message.textContent = '文件超出 2 MiB，未读取。现有记录保持原状。';
      return;
    }
    try {
      const incoming = validateArchive(await file.text(), catalog, validator, observations);
      if (!dialog.isConnected) return;
      importPreview = incoming;
      const conflicts = incoming.attempts.filter((a) =>
        archive.attempts.some((old) => old.id === a.id && JSON.stringify(old) !== JSON.stringify(a))
      ).length;
      message.textContent = '预检通过。请选择合并或替换，再确认恢复。';
      preview.replaceChildren(
        el(
          'div',
          { class: 'import-summary' },
          el(
            'strong',
            {},
            `${incoming.attempts.length} 次尝试 · ${incoming.attempts.reduce((n, a) => n + a.events.length, 0)} 个事件`
          ),
          el('p', {}, `本机已有 ${archive.attempts.length} 次尝试；${conflicts} 个相同 ID 内容冲突。`),
          el('p', {}, `导出时间：${incoming.exportedAt}`)
        )
      );
    } catch (error) {
      message.textContent = error.message;
    }
  });
}
function clearRecords() {
  showDialog(
    '清理此路径的学习记录',
    [
      el('p', {}, '将清理本页面路径下的 Kube Atlas 学习档案。此操作无法撤销，建议先下载 JSON。'),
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
            notify('已清理此路径的 Kube Atlas 记录。');
          } catch {
            notify('浏览器拒绝清理，请在浏览器设置中处理。');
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
      '学习尝试与笔记保存在此浏览器的 localStorage，不上传。记录按站点来源与路径区分；同源页面的脚本在浏览器权限下可能访问同源存储，请勿记录敏感信息。'
    ),
    el(
      'p',
      {},
      '浏览器清理站点数据、隐私模式或存储额度不足都可能影响保存。可在学习记录页导出 JSON，并在另一入口预检后恢复。'
    ),
    el('p', {}, 'JSON 上限为 2 MiB、300 次尝试、每次 2000 个事件、共 20000 个事件；笔记每次最多 12000 字符。'),
    link('打开学习记录 →', '#/records', 'button', { onclick: () => document.querySelector('dialog')?.close() }),
  ]);
}
function missingPage(message = '此页面不存在。') {
  return el(
    'div',
    { class: 'empty' },
    el('span', { class: 'eyebrow' }, 'KUBE ATLAS'),
    el('h1', {}, message),
    el('p', {}, '可从目录查找条目；现有学习记录保持原状。'),
    el(
      'div',
      { class: 'button-row' },
      link('课程地图', '#/courses', 'button primary'),
      link('值班演练', '#/cases', 'button'),
      button('重新读取数据', () => location.reload(), 'button')
    )
  );
}
function renderRoute() {
  const route = currentRoute(),
    parts = route.slice(2).split('/');
  modelCleanup?.();
  modelCleanup = null;
  traceCleanup?.();
  traceCleanup = null;
  const previousItem = currentItem?.id;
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
        main.replaceChildren(missingPage('当前课程或演练未载入。'));
        return;
      }
      currentItem = item;
      currentAttempt = activeAttempt(item);
      currentState = replay(currentAttempt, item, validator);
      pendingScroll = previousItem !== item.id;
      renderExercise();
      document.title = `${item.title} · Kube Atlas`;
    } else if (parts[0] === 'courses' || parts[0] === 'cases') {
      main.replaceChildren(indexPage(parts[0] === 'cases'));
      document.title = `${parts[0] === 'cases' ? '值班演练' : '课程地图'} · Kube Atlas`;
    } else if (parts[0] === 'records') {
      main.replaceChildren(recordsPage());
      document.title = '学习记录 · Kube Atlas';
    } else if (parts[0] === 'labs') {
      const o = parts[1] && observations.find((o) => o.id === parts[1]);
      main.replaceChildren(
        parts[1] ? (o ? observationPage(o) : missingPage('当前实测记录未载入。')) : labsIndex()
      );
      mountObservationTrace();
      document.title = `${o?.title ?? '复现实验'} · Kube Atlas`;
    } else main.replaceChildren(missingPage());
    const destination = canonicalRoute(route, catalog, observations);
    if (destination) {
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
    }
  } catch (error) {
    main.replaceChildren(missingPage(error.message));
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
async function loadExplorer() {
  try {
    const module = await import('./explore.js');
    if (typeof module.buildExplorer === 'function') explorer = module;
  } catch {}
}
async function loadTrace() {
  try {
    trace = await import('./trace.js');
    traceFailure = null;
  } catch {
    traceFailure = '读图模块未载入';
  }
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
    loadTrace(),
    loadExplorer(),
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
        archive = validateArchive(raw, catalog, validator, observations);
      } catch (error) {
        originalRaw = raw;
        storageLocked = true;
        storageNotice(`存档未载入：${error.message} 原始内容已保留，可在学习记录中导出。`);
      }
    }
  } catch {
    storageNotice('此浏览器无法读取本机存档。当前练习仍可使用，请及时导出 JSON。');
  }
  renderRoute();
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
  if (e.key === storageKey && e.newValue !== lastSaved) {
    storageLocked = true;
    storageNotice('另一标签页已更新学习记录。请先导出此页，再刷新同步。');
  }
});
boot();
