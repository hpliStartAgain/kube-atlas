// Kube Atlas 场景模型的公共框架：原生 DOM/SVG 构造、参数校验、控件、焦点恢复与挂载。
// 所有文字经 textContent 或文本节点写入，不解析 HTML。

const SVGNS = 'http://www.w3.org/2000/svg';
let seq = 0;

// ---------- DOM / SVG 构造 ----------

function setAttrs(node, attrs) {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') node.textContent = String(v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
}

function append(node, kids) {
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
  }
}

export function h(tag, attrs, ...kids) {
  const node = document.createElement(tag);
  setAttrs(node, attrs);
  append(node, kids);
  return node;
}

export function s(tag, attrs, ...kids) {
  const node = document.createElementNS(SVGNS, tag);
  setAttrs(node, attrs);
  append(node, kids);
  return node;
}

// ---------- 参数模式 ----------

export const oneOf = (...values) => ({ type: 'enum', values });
export const intIn = (min, max) => ({ type: 'int', min, max });
export const opsOf = (accept, max) => ({ type: 'ops', accept, max });

export function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function checkParam(spec, v) {
  if (!spec) return false;
  if (spec.type === 'enum') return spec.values.some((x) => x === v);
  if (spec.type === 'int') return Number.isInteger(v) && v >= spec.min && v <= spec.max;
  if (spec.type === 'ops') {
    return (
      Array.isArray(v) && v.length <= spec.max && v.every((op) => typeof op === 'string' && spec.accept(op))
    );
  }
  return false;
}

export function validateWith(def, item, values) {
  if (!isPlainObject(values)) return false;
  const schema = def.schema(item || {});
  for (const [k, v] of Object.entries(values)) {
    if (!Object.prototype.hasOwnProperty.call(schema, k)) return false;
    if (!checkParam(schema[k], v)) return false;
  }
  return def.check ? def.check(item || {}, values) !== false : true;
}

function same(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
  }
  return a === b;
}

export function deltaOf(params, defaults) {
  const out = {};
  for (const [k, v] of Object.entries(params)) {
    if (!same(v, defaults[k])) out[k] = Array.isArray(v) ? v.slice() : v;
  }
  return out;
}

// ---------- 上下文辅助 ----------

export function isIncident(item) {
  return Boolean(item && (item.group === 'incidents' || Array.isArray(item.probes)));
}

export function focusName(item, focus) {
  const nodes = item && Array.isArray(item.nodes) ? item.nodes : [];
  return Number.isInteger(focus) && focus >= 0 && focus < nodes.length ? String(nodes[focus]) : '';
}

// 将当前步骤的节点名映射到模型内元素：keymap = {元素键: [关键词]}。
export function matchFocus(item, focus, keymap) {
  const name = focusName(item, focus).toLowerCase();
  if (!name) return '';
  for (const [key, words] of Object.entries(keymap)) {
    if (words.some((w) => name.includes(String(w).toLowerCase()))) return key;
  }
  return '';
}

// ---------- SVG 绘图工具 ----------

const ARROW_KINDS = ['forward', 'return', 'control', 'fail', 'view', 'muted', 'flood'];

function markers(pfx) {
  return s(
    'defs',
    null,
    ARROW_KINDS.map((k) =>
      s(
        'marker',
        {
          id: `${pfx}-${k}`,
          viewBox: '0 0 10 10',
          refX: '9',
          refY: '5',
          markerWidth: '7',
          markerHeight: '7',
          orient: 'auto-start-reverse',
          markerUnits: 'userSpaceOnUse',
        },
        s('path', { d: 'M0 0L10 5L0 10z', class: `ka-model-mk ka-model-mk-${k}` })
      )
    )
  );
}

export function kit(pfx, variant) {
  const mk = `${pfx}-${variant}`;
  const k = {
    root(w, hgt, label, ...kids) {
      return s(
        'svg',
        {
          viewBox: `0 0 ${w} ${hgt}`,
          class: `ka-model-svg ka-model-svg-${variant}`,
          role: 'img',
          'aria-label': label,
          preserveAspectRatio: 'xMidYMid meet',
          focusable: 'false',
        },
        markers(mk),
        kids
      );
    },
    text(x, y, str, o = {}) {
      return s(
        'text',
        {
          x,
          y,
          class: ['ka-model-t', o.cls].filter(Boolean).join(' '),
          'text-anchor': o.anchor || 'start',
          'font-size': o.size || null,
          'font-weight': o.weight || null,
        },
        String(str)
      );
    },
    lines(x, y, list, o = {}) {
      const gap = o.gap || 18;
      return s(
        'text',
        {
          x,
          y,
          class: ['ka-model-t', o.cls].filter(Boolean).join(' '),
          'text-anchor': o.anchor || 'start',
          'font-size': o.size || null,
          'font-weight': o.weight || null,
        },
        list.map((t, i) => s('tspan', { x, dy: i === 0 ? 0 : gap }, String(t)))
      );
    },
    // 卡片：tone 为 blue/green/amber/red/purple/gray/unknown/ink
    box(x, y, w, hgt, o = {}) {
      const cls = [
        'ka-model-box',
        `ka-model-tone-${o.tone || 'gray'}`,
        o.hot ? 'ka-model-hot' : '',
        o.dim ? 'ka-model-dim' : '',
        o.cls || '',
      ]
        .filter(Boolean)
        .join(' ');
      const g = s('g', { class: cls, 'data-ka-el': o.key || null });
      if (o.hot)
        g.append(
          s('rect', {
            x: x - 4,
            y: y - 4,
            width: w + 8,
            height: hgt + 8,
            rx: (o.rx ?? 10) + 4,
            class: 'ka-model-halo',
          })
        );
      g.append(
        s('rect', { x, y, width: w, height: hgt, rx: o.rx ?? 10, class: o.dash ? 'ka-model-dash' : null })
      );
      const cx = o.align === 'start' ? x + 12 : x + w / 2;
      const anchor = o.align === 'start' ? 'start' : 'middle';
      const lines = [o.title, ...(Array.isArray(o.sub) ? o.sub : o.sub ? [o.sub] : [])].filter(
        (t) => t !== undefined && t !== null && t !== ''
      );
      const lh = o.lh || 19;
      const top = y + hgt / 2 - ((lines.length - 1) * lh) / 2 + 5;
      lines.forEach((t, i) => {
        g.append(
          k.text(cx, top + i * lh, t, {
            anchor,
            cls: i === 0 ? 'ka-model-t-title' : o.mono ? 'ka-model-t-sub ka-model-t-mono' : 'ka-model-t-sub',
          })
        );
      });
      return g;
    },
    zone(x, y, w, hgt, label, o = {}) {
      const g = s('g', {
        class: `ka-model-zone ka-model-tone-${o.tone || 'gray'}${o.dim ? ' ka-model-dim' : ''}`,
      });
      g.append(
        s('rect', {
          x,
          y,
          width: w,
          height: hgt,
          rx: o.rx ?? 14,
          class: o.dash === false ? null : 'ka-model-dash',
        })
      );
      if (label) g.append(k.text(x + 12, y + 20, label, { cls: 'ka-model-t-zone' }));
      return g;
    },
    arrow(d, kind = 'forward', o = {}) {
      const g = s('g', {
        class: `ka-model-edge ka-model-edge-${kind}${o.hot ? ' ka-model-hot' : ''}${o.dim ? ' ka-model-dim' : ''}`,
        'data-ka-el': o.key || null,
      });
      g.append(
        s('path', {
          d,
          class: 'ka-model-edge-line',
          fill: 'none',
          'marker-end': o.noHead ? null : `url(#${mk}-${kind})`,
          'marker-start': o.both ? `url(#${mk}-${kind})` : null,
        })
      );
      if (o.label) {
        const t = k.text(o.lx, o.ly, o.label, { anchor: o.anchor || 'middle', cls: 'ka-model-t-edge' });
        g.append(t);
      }
      return g;
    },
    pill(x, y, str, tone = 'gray', o = {}) {
      const w = o.w || Math.max(34, measure(str) + 16);
      const g = s('g', { class: `ka-model-pill ka-model-tone-${tone}` });
      const x0 = o.anchor === 'middle' ? x - w / 2 : x;
      g.append(s('rect', { x: x0, y: y - 15, width: w, height: 22, rx: 11 }));
      g.append(k.text(x0 + w / 2, y + 1, str, { anchor: 'middle', cls: 'ka-model-t-pill' }));
      return g;
    },
    cross(x, y, r = 8) {
      return s(
        'g',
        { class: 'ka-model-cross' },
        s('circle', { cx: x, cy: y, r: r + 4 }),
        s('path', {
          d: `M${x - r / 1.6} ${y - r / 1.6}L${x + r / 1.6} ${y + r / 1.6}M${x + r / 1.6} ${y - r / 1.6}L${x - r / 1.6} ${y + r / 1.6}`,
        })
      );
    },
    tick(x, y, r = 8) {
      return s(
        'g',
        { class: 'ka-model-tick' },
        s('circle', { cx: x, cy: y, r: r + 4 }),
        s('path', { d: `M${x - r / 1.7} ${y}L${x - r / 6} ${y + r / 2}L${x + r / 1.5} ${y - r / 2}` })
      );
    },
    cube(x, y, cls = '') {
      return s('path', {
        class: `ka-model-cube ${cls}`,
        d: `M${x} ${y - 11}l10 5.5v11L${x} ${y + 11}l-10-5.5v-11zM${x - 10} ${y - 5.5}L${x} ${y}l10-5.5M${x} ${y}v11`,
      });
    },
    cyl(x, y, w, hgt, cls = '') {
      const ry = 6;
      return s(
        'g',
        { class: `ka-model-cyl ${cls}` },
        s('path', { d: `M${x} ${y + ry}v${hgt - 2 * ry}a${w / 2} ${ry} 0 0 0 ${w} 0v${-(hgt - 2 * ry)}` }),
        s('ellipse', { cx: x + w / 2, cy: y + ry, rx: w / 2, ry })
      );
    },
  };
  return k;
}

// 估算等宽度：中文按 14px，ASCII 按 7.6px。
export function measure(str, size = 14) {
  let w = 0;
  for (const ch of String(str)) w += ch.charCodeAt(0) > 0x2e80 ? size : size * 0.56;
  return Math.round(w);
}

// ---------- 图例 ----------

const LEGEND_LINE = {
  forward: '数据转发',
  return: '回包',
  control: '控制关系',
  fail: '中断或失败',
  view: '视图关系',
  muted: '未生效',
  flood: '泛洪',
};

export function legend(items) {
  return h(
    'ul',
    { class: 'ka-model-legend', 'aria-label': '图例' },
    items.map((it) => {
      let sw;
      if (it.line) {
        sw = s(
          'svg',
          {
            viewBox: '0 0 34 12',
            class: `ka-model-sw ka-model-edge ka-model-edge-${it.line}`,
            'aria-hidden': 'true',
          },
          s('path', { d: 'M2 6H26', class: 'ka-model-edge-line', fill: 'none' }),
          s('path', { d: 'M24 1.5L32 6L24 10.5z', class: `ka-model-mk ka-model-mk-${it.line}` })
        );
      } else {
        sw = s(
          'svg',
          {
            viewBox: '0 0 18 14',
            class: `ka-model-sw ka-model-box ka-model-tone-${it.tone || 'gray'}`,
            'aria-hidden': 'true',
          },
          s('rect', { x: 1, y: 1, width: 16, height: 12, rx: 3, class: it.dash ? 'ka-model-dash' : null })
        );
      }
      return h('li', null, sw, h('span', { text: it.text || LEGEND_LINE[it.line] || '' }));
    })
  );
}

// ---------- 挂载框架 ----------

const instances = new WeakMap();

// 课堂条件与用户差量分别合并，供挂载和无 DOM 的状态回放共用。
export function resolveModel(def, item = {}, ctx = {}) {
  const lesson = !isIncident(item) && Number.isInteger(ctx.lessonStep);
  const candidate =
    lesson && ctx.lessonStep >= 0 && typeof def.lessonFrame === 'function'
      ? def.lessonFrame(ctx.lessonStep, item)
      : null;
  const base = def.defaults(item, ctx);
  const frame =
    candidate && isPlainObject(candidate.values) && validateWith(def, item, { ...base, ...candidate.values })
      ? candidate
      : null;
  const defaults = { ...base, ...(frame ? frame.values : {}) };
  const supplied = ctx.values ?? {};
  const invalid = !validateWith(def, item, supplied) || !validateWith(def, item, { ...defaults, ...supplied });
  const values = invalid ? {} : deltaOf({ ...defaults, ...supplied }, defaults);
  const params = { ...defaults, ...values };
  const modified = Object.keys(values).length > 0;
  const projected = Boolean(frame && !modified && ctx.mode !== 'model');
  const waiting =
    lesson && typeof def.lessonFrame === 'function' && ctx.lessonStep < 0 && !modified && ctx.mode !== 'model';
  const context = { ...ctx, frame, projected };
  return {
    defaults,
    values,
    params,
    invalid,
    modified,
    frame,
    lesson,
    projected,
    waiting,
    ctx: context,
    state: def.compute(params, item, context),
  };
}

// 尚未操作时保留对象与连接关系，观察结果用未知占位。
function lessonPreview(svg, def, item) {
  if (!svg) return svg;
  const labels = new Set(def.previewLabels || item.nodes || []);
  const placeholder = (text) => def.previewText?.[text] ?? (labels.has(text) ? text : '待观察');
  svg.setAttribute('aria-label', '图中读数还未观察。运行这一步后看结果，也可试改条件单独推演。');
  for (const node of svg.querySelectorAll('text')) {
    if (!labels.has(node.textContent)) {
      if (node.querySelector('tspan')) {
        for (const span of node.querySelectorAll('tspan')) span.textContent = placeholder(span.textContent);
      } else node.textContent = placeholder(node.textContent);
      const width = Number(svg.getAttribute('viewBox').split(' ')[2]);
      const anchor = node.getAttribute('text-anchor');
      const x = Number(node.getAttribute('x'));
      const nx = Math.max(
        anchor === 'end' ? 50 : anchor === 'middle' ? 26 : 8,
        Math.min(x, width - (anchor === 'start' || !anchor ? 50 : anchor === 'middle' ? 26 : 8))
      );
      node.setAttribute('x', nx);
      for (const span of node.querySelectorAll('tspan')) span.setAttribute('x', nx);
    }
  }
  for (const node of svg.querySelectorAll(
    '.ka-model-cross,.ka-model-tick,.ka-model-budget,.ka-model-run,.ka-model-throttle,.ka-model-exhaust,.ka-model-req-line,.ka-model-t-bad,.ka-model-t-req'
  ))
    node.remove();
  for (const node of svg.querySelectorAll('[class]')) {
    const cls = node.getAttribute('class');
    node.setAttribute(
      'class',
      cls
        .replace(/ka-model-tone-(green|red|amber|ink-soft)/g, 'ka-model-tone-unknown')
        .replace(/ka-model-edge-(forward|return|fail|flood)/g, 'ka-model-edge-muted')
    );
  }
  return svg;
}

function inst(el) {
  let it = instances.get(el);
  if (!it) {
    it = { token: 0, focusKey: '', focusAt: 0, text: '', textAt: 0, read: null, uid: ++seq };
    instances.set(el, it);
  }
  return it;
}

function keyOf(node) {
  const n = node && node.closest ? node.closest('[data-ka-key]') : null;
  return n ? n.getAttribute('data-ka-key') : '';
}

export function mountWith(def, el, ctx = {}) {
  const me = inst(el);
  const token = ++me.token;
  const item = ctx.item && typeof ctx.item === 'object' ? ctx.item : {};
  const pfx = `kam${me.uid}t${token}`;
  const resolved = resolveModel(def, item, ctx);
  const { defaults, values, params, state, modified, invalid, frame, projected, waiting } = resolved;
  ctx = resolved.ctx;

  const R = {
    item,
    ctx,
    params,
    state,
    defaults,
    modified,
    frame,
    projected,
    pfx,
    incident: isIncident(item),
    known(probeId) {
      if (!isIncident(item) || ctx.revealed) return true;
      return Array.isArray(ctx.seen) && ctx.seen.includes(probeId);
    },
    kit: (variant) => kit(pfx, variant),
    seg(key, label, options, o = {}) {
      const cur = params[key];
      const gid = `${pfx}-${key}`;
      return h(
        'div',
        { class: 'ka-model-field' },
        h('span', { class: 'ka-model-field-label', id: gid, text: label }),
        h(
          'div',
          { class: 'ka-model-seg', role: 'radiogroup', 'aria-labelledby': gid },
          options.map((op) => {
            const on = same(op.v, cur);
            const dis = Boolean(o.disabled || op.disabled);
            return h(
              'button',
              {
                type: 'button',
                role: 'radio',
                'aria-checked': on ? 'true' : 'false',
                tabindex: on ? '0' : '-1',
                class: 'ka-model-seg-btn',
                disabled: dis,
                'data-ka-key': `${key}=${JSON.stringify(op.v)}`,
                'data-ka-set': key,
                'data-ka-val': JSON.stringify(op.v),
                'data-ka-say': `${label}：${op.t}`,
                title: op.title || op.t,
              },
              op.t
            );
          })
        ),
        o.hint ? h('span', { class: 'ka-model-field-hint', text: o.hint }) : null
      );
    },
    act(op, text, o = {}) {
      return h(
        'button',
        {
          type: 'button',
          class: `ka-model-act${o.primary ? ' ka-model-act-primary' : ''}`,
          'data-ka-key': o.key || `op:${op}`,
          'data-ka-op': op,
          disabled: Boolean(o.disabled),
          title: o.title || null,
          'aria-label': o.aria || null,
        },
        text
      );
    },
  };

  const view = { ...def.render(R) };
  if (projected && Array.isArray(frame.readouts)) view.readouts = frame.readouts;
  if (waiting) {
    view.wide = lessonPreview(view.wide, def, item);
    view.narrow = lessonPreview(view.narrow, def, item);
    view.legend = legend([
      { line: 'view', text: '对象与关系' },
      { tone: 'unknown', dash: true, text: '还未运行' },
    ]);
    view.readouts = [{ k: 'observation', label: '本步结果', value: '还未运行', tone: 'gray' }];
    view.extra = null;
    view.boundary = '运行这一步后，图中会显示对应结果。试改条件可单独推演，实验进度不变。';
  }
  const root = h('div', {
    class: `ka-model ka-model-k-${def.kind}`,
    'data-model': def.kind,
    'data-phase': typeof ctx.phase === 'string' ? ctx.phase : null,
  });

  // 头部：标题、模式、关注节点、还原
  const fname = focusName(item, ctx.focus);
  const badge = ctx.inspecting
    ? { t: '读图', tone: 'blue' }
    : modified || ctx.mode === 'model'
      ? { t: '模型推演', tone: 'amber' }
      : waiting
        ? { t: '简化示意', tone: 'blue' }
        : projected
          ? { t: frame.schematic ? '简化示意' : '本步结果', tone: 'blue' }
          : view.badge || { t: '推演示例', tone: 'blue' };
  root.append(
    h(
      'div',
      { class: 'ka-model-head' },
      h('span', { class: 'ka-model-title', text: view.title || def.title }),
      h('span', { class: `ka-model-badge ka-model-badge-${badge.tone}`, text: badge.t }),
      fname ? h('span', { class: 'ka-model-focus', text: `看这里：${fname}` }) : null,
      h('span', { class: 'ka-model-sp' }),
      h(
        'button',
        {
          type: 'button',
          class: 'ka-model-reset',
          'data-ka-key': 'op:reset',
          'data-ka-op': 'reset',
          disabled: !modified,
          'aria-label': frame ? '还原本步条件' : '还原默认条件',
        },
        '↺ 还原条件'
      )
    )
  );

  if (frame?.caption)
    root.append(
      h('p', {
        class: 'ka-model-frame',
        text: modified
          ? `本步结果：${frame.caption} 条件已改动，图中读数为推演结果。`
          : ctx.mode === 'model'
            ? `本步结果：${frame.caption} 这次沿用本步条件，图中读数为推演结果。`
            : frame.caption,
      })
    );

  if (invalid) {
    root.append(
      h('p', {
        class: 'ka-model-warn',
        role: 'alert',
        text: '这组条件无法使用，现显示起始条件。原记录仍保留。',
      })
    );
  }

  if (view.wide) {
    root.append(
      h(
        'figure',
        { class: `ka-model-fig${view.narrow ? ' ka-model-fig-dual' : ''}` },
        view.wide,
        view.narrow || null,
        view.legend ? h('figcaption', null, view.legend) : null
      )
    );
  }

  // 读数：与上一版比较，标记变化项
  const vjson = JSON.stringify([item.id, ctx.lessonStep, values, ctx.mode]);
  if (!me.read || me.read.json !== vjson)
    me.read = { json: vjson, before: me.read ? me.read.now : null, now: {} };
  const prev = me.read.before;
  const nextRead = me.read.now;
  if (view.readouts && view.readouts.length) {
    root.append(
      h(
        'dl',
        { class: 'ka-model-read' },
        view.readouts.map((r) => {
          const val = String(r.value);
          nextRead[r.k] = val;
          const changed = prev && Object.prototype.hasOwnProperty.call(prev, r.k) && prev[r.k] !== val;
          return h(
            'div',
            {
              class: `ka-model-read-item ka-model-tone-${r.tone || 'gray'}${changed ? ' ka-model-changed' : ''}`,
              'data-ka-read': r.k,
            },
            h('dt', { text: r.label }),
            h('dd', { text: val })
          );
        })
      )
    );
  }

  if (view.controls && view.controls.length) {
    root.append(
      h(
        'div',
        { class: 'ka-model-controls' },
        h(
          'div',
          { class: 'ka-model-controls-heading' },
          h('b', { text: ctx.inspecting ? '沿图看关系' : '试改条件' }),
          h('span', { text: ctx.inspecting ? '点对象，查看对应操作' : '推演结果，进度不变' })
        ),
        view.controls
      )
    );
  }

  for (const x of [].concat(view.extra || [])) if (x) root.append(x);

  const fresh = me.text && Date.now() - me.textAt < 4000;
  root.append(
    h('p', { class: 'ka-model-status', role: 'status', 'aria-live': 'polite', text: fresh ? me.text : '' })
  );
  if (view.boundary)
    root.append(h('p', { class: 'ka-model-bound' }, h('b', { text: '适用范围' }), ' ', view.boundary));

  // 事件
  const rerender = () => {
    if (me.token === token && root.isConnected) mountWith(def, el, ctx);
  };
  const emit = (nextParams, text, focusKey) => {
    const nextValues = deltaOf(nextParams, defaults);
    me.focusKey = focusKey || '';
    me.focusAt = Date.now();
    me.text = text || '';
    me.textAt = Date.now();
    if (typeof ctx.onChange === 'function') ctx.onChange(nextValues, text || '');
    if (me.token === token && root.isConnected) mountWith(def, el, { ...ctx, values: nextValues });
  };
  const say = (text, focusKey) => {
    me.text = text;
    me.textAt = Date.now();
    me.focusKey = focusKey || '';
    me.focusAt = Date.now();
    rerender();
  };

  const activate = (btn) => {
    if (!btn || btn.disabled) return;
    const fk = keyOf(btn);
    if (btn.hasAttribute('data-ka-set')) {
      const key = btn.getAttribute('data-ka-set');
      const val = JSON.parse(btn.getAttribute('data-ka-val'));
      if (same(params[key], val)) return;
      let next = { ...params, [key]: val };
      if (def.adjust) next = def.adjust(next, key);
      const extra = def.say ? def.say(next, def.compute(next, item, { ...ctx, projected: false })) : '';
      emit(next, [btn.getAttribute('data-ka-say'), extra].filter(Boolean).join('；'), fk);
      return;
    }
    const op = btn.getAttribute('data-ka-op');
    if (op === 'reset') {
      emit({ ...defaults }, frame ? '已还原本步条件' : '已还原默认条件', 'op:reset');
      return;
    }
    const res = def.op ? def.op(op, params, state, item) : null;
    if (!res) return;
    if (res.error) {
      say(res.error, fk);
      return;
    }
    emit(res.params, res.text, res.focus || fk);
  };

  const onClick = (ev) => {
    const btn = ev.target.closest('button[data-ka-set],button[data-ka-op],[data-ka-pick]');
    if (!btn || !root.contains(btn)) return;
    if (btn.hasAttribute('data-ka-pick') && !btn.matches('button')) {
      const b = root.querySelector(`button[data-ka-key="${btn.getAttribute('data-ka-pick')}"]`);
      if (b) activate(b);
      return;
    }
    activate(btn);
  };

  const onKey = (ev) => {
    const btn = ev.target;
    if (!(btn instanceof Element)) return;
    const group = btn.closest('[role="radiogroup"]');
    if (!group || btn.getAttribute('role') !== 'radio') return;
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: 'first', End: 'last' };
    if (!(ev.key in keys)) return;
    const list = [...group.querySelectorAll('button[role="radio"]:not([disabled])')];
    if (!list.length) return;
    let i = list.indexOf(btn);
    const step = keys[ev.key];
    if (step === 'first') i = 0;
    else if (step === 'last') i = list.length - 1;
    else i = (i + step + list.length) % list.length;
    ev.preventDefault();
    const target = list[i];
    if (target.getAttribute('aria-checked') === 'true') {
      target.focus();
      return;
    }
    activate(target);
  };

  const onFocus = (ev) => {
    const k = keyOf(ev.target);
    if (k) {
      me.focusKey = k;
      me.focusAt = Date.now();
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKey);
  root.addEventListener('focusin', onFocus);

  const had = el.contains(document.activeElement);
  el.replaceChildren(root);

  // 焦点恢复：仅限最近一次本模型内的操作
  if (me.focusKey && (had || Date.now() - me.focusAt < 3000)) {
    const want = me.focusKey;
    const act = document.activeElement;
    if (had || !act || act === document.body || el.contains(act)) {
      let target = root.querySelector(`[data-ka-key="${cssEscape(want)}"]`);
      if (!target || target.disabled) {
        const group = want.split('=')[0];
        target =
          root.querySelector(`[data-ka-set="${cssEscape(group)}"][aria-checked="true"]`) ||
          root.querySelector('.ka-model-reset:not([disabled])') ||
          root.querySelector('button:not([disabled])');
      }
      if (target) target.focus({ preventScroll: true });
    }
  }

  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('keydown', onKey);
    root.removeEventListener('focusin', onFocus);
    if (root.parentNode === el) root.remove();
  };
}

function cssEscape(v) {
  return String(v).replace(/["\\]/g, '\\$&');
}
