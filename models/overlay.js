// OverlayFS 合并视图模型：查找顺序 upper → whiteout → lowerdir（从左到右），写入触发复制，删除生成 whiteout。
import { h, oneOf, opsOf, legend, matchFocus } from './core.js';

const FILES = ['base', 'same', 'gone'];
const LOWER = {
  a: { name: 'lower-a', files: { 'same.txt': 'A', 'base.txt': 'base' } },
  b: { name: 'lower-b', files: { 'same.txt': 'B', 'gone.txt': 'keep lower' } },
};
const VOCAB = new Set([
  'append:base',
  'append:same',
  'append:gone',
  'delete:base',
  'delete:same',
  'delete:gone',
  'create:gone',
]);

function lowersOf(order) {
  return order === 'ba' ? [LOWER.b, LOWER.a] : [LOWER.a, LOWER.b];
}

function lookup(file, upper, lowers) {
  const u = upper[file];
  if (u && u.kind === 'whiteout') return { layer: 'whiteout', content: null };
  if (u) return { layer: 'upper', content: u.content };
  for (const l of lowers) if (file in l.files) return { layer: l.name, content: l.files[file] };
  return { layer: null, content: null };
}

// 逐条执行操作；返回最终状态与第一处非法操作的位置（-1 表示全部合法）。
export function overlayModel(p) {
  const lowers = lowersOf(p.order);
  const upper = {};
  const log = [];
  let bad = -1;
  let last = null;
  p.ops.forEach((op, i) => {
    const [verb, f] = op.split(':');
    const file = `${f}.txt`;
    const vis = lookup(file, upper, lowers);
    const inLower = lowers.some((l) => file in l.files);
    if (verb === 'append') {
      if (vis.layer === 'upper') {
        upper[file] = { kind: 'file', content: `${vis.content}\nchanged` };
        last = { file, what: '直接追加到 upper' };
      } else if (vis.content !== null) {
        upper[file] = { kind: 'file', content: `${vis.content}\nchanged`, copied: vis.layer };
        last = { file, what: `从 ${vis.layer} 复制到 upper 后追加` };
      } else {
        upper[file] = { kind: 'file', content: 'changed' };
        last = { file, what: '在 upper 新建' };
      }
    } else if (verb === 'delete') {
      if (vis.content === null) {
        if (bad < 0) bad = i;
        last = { file, what: '文件不存在，返回 ENOENT', bad: true };
        return;
      }
      if (inLower) {
        upper[file] = { kind: 'whiteout' };
        last = { file, what: '在 upper 写入 whiteout，保留 lower 文件' };
      } else {
        delete upper[file];
        last = { file, what: '从 upper 删除' };
      }
    } else if (verb === 'create') {
      upper[file] = { kind: 'file', content: 'keep lower' };
      last = { file, what: vis.layer === 'whiteout' ? '覆盖 whiteout，写入新文件' : '写入 upper' };
    }
    log.push(op);
  });
  const view = {};
  for (const f of FILES) view[`${f}.txt`] = lookup(`${f}.txt`, upper, lowers);
  return {
    lowers,
    upper,
    view,
    bad,
    last,
    whiteouts: Object.values(upper).filter((u) => u.kind === 'whiteout').length,
    upperFiles: Object.values(upper).filter((u) => u.kind === 'file').length,
  };
}

function short(content) {
  if (content === null || content === undefined) return ['（不存在）'];
  const lines = String(content).split('\n');
  return lines.length <= 2 ? lines : [lines[0], `+${lines.length - 1} 行 changed`];
}

const VERB = { append: '追加', delete: '删除', create: '重建' };

function draw(R, variant, m) {
  const g = R.kit(variant);
  const wide = variant === 'w';
  const hot = matchFocus(R.item, R.ctx.focus, {
    merged: ['merged', '合并', '容器'],
    upper: ['upper', '可写', 'copy', '复制'],
    lower: ['lower', '只读', '镜像'],
    white: ['whiteout', '删除'],
  });
  const unmounted = R.projected && R.frame.unmounted;
  const rows = [
    { key: 'merged', label: 'merged', sub: unmounted ? '已卸载' : '容器看到' },
    { key: 'upper', label: 'upper', sub: '可写层' },
    { key: m.lowers[0].name, label: m.lowers[0].name, sub: 'lowerdir 第 1 层' },
    { key: m.lowers[1].name, label: m.lowers[1].name, sub: 'lowerdir 第 2 层' },
  ];
  const W = wide ? 860 : 330;
  const colX0 = wide ? 168 : 8;
  const colW = wide ? 228 : 106;
  const cellW = colW - (wide ? 34 : 22);
  const rowH = wide ? 52 : 46;
  const rowGap = wide ? 14 : 30;
  const top = wide ? 30 : 30;
  const rowY = (i) => top + i * (rowH + rowGap) + (wide ? 0 : 16);
  const kids = [];
  FILES.forEach((f, c) => {
    kids.push(
      g.text(colX0 + c * colW + cellW / 2, wide ? 20 : 18, `${f}.txt`, {
        anchor: 'middle',
        cls: 'ka-model-t-title ka-model-t-mono',
      })
    );
  });
  rows.forEach((row, r) => {
    const y = rowY(r);
    if (wide) {
      kids.push(g.text(14, y + 22, row.label, { cls: 'ka-model-t-title ka-model-t-mono' }));
      kids.push(g.text(14, y + 42, row.sub, { cls: 'ka-model-t-sub' }));
    } else {
      kids.push(g.text(8, y - 8, `${row.label} · ${row.sub}`, { cls: 'ka-model-t-sub' }));
    }
    FILES.forEach((f, c) => {
      const file = `${f}.txt`;
      const x = colX0 + c * colW;
      const vis = m.view[file];
      let tone = 'gray';
      let lines;
      let dash = false;
      let tag = '';
      if (row.key === 'merged') {
        lines = unmounted ? ['已卸载'] : short(vis.content);
        tone = unmounted || vis.content === null ? 'unknown' : 'ink-soft';
        dash = unmounted || vis.content === null;
      } else if (row.key === 'upper') {
        const u = m.upper[file];
        if (!u) {
          lines = ['—'];
          tone = 'gray';
          dash = true;
        } else if (u.kind === 'whiteout') {
          lines = ['whiteout', 'c 0:0'];
          tone = 'red';
        } else {
          lines = short(u.content);
          tone = 'green';
          tag = u.copied ? '复制写' : '';
        }
      } else {
        const l = m.lowers.find((x2) => x2.name === row.key);
        if (file in l.files) {
          lines = short(l.files[file]);
          const hit = vis.layer === row.key;
          tone = hit ? 'blue' : 'gray';
          tag = hit ? '' : '被遮蔽';
        } else {
          lines = ['—'];
          dash = true;
        }
      }
      const hitHere = row.key === vis.layer || (row.key === 'upper' && vis.layer === 'whiteout');
      const isHot =
        (hot === 'merged' && row.key === 'merged') ||
        (hot === 'upper' && row.key === 'upper') ||
        (hot === 'lower' && row.key.startsWith('lower')) ||
        (hot === 'white' && row.key === 'upper' && m.upper[file] && m.upper[file].kind === 'whiteout');
      kids.push(
        g.box(x, y, cellW, rowH, {
          tone,
          sub: lines,
          title: '',
          dash,
          mono: true,
          hot: isHot,
          cls: hitHere && row.key !== 'merged' ? 'ka-model-hit' : '',
          lh: 17,
        })
      );
      if (tag && wide)
        kids.push(
          g.text(x + cellW - 6, y + 14, tag, {
            anchor: 'end',
            cls: tag === '复制写' ? 'ka-model-t-good' : 'ka-model-t-note',
          })
        );
      // 命中连线：merged 单元右侧竖线指向命中层
      if (row.key === 'merged' && vis.layer && !unmounted) {
        const target = vis.layer === 'whiteout' ? 1 : rows.findIndex((x2) => x2.key === vis.layer);
        const gx = x + cellW + (wide ? 16 : 11);
        const y1 = y + rowH / 2;
        const y2 = rowY(target) + rowH / 2;
        kids.push(
          g.arrow(
            `M${x + cellW} ${y1}H${gx}V${y2}H${x + cellW + 3}`,
            vis.layer === 'whiteout' ? 'fail' : 'view',
            {}
          )
        );
      }
    });
  });
  const Hh = rowY(3) + rowH + 12;
  const label = unmounted
    ? 'OverlayFS 合并挂载已卸载。图中 lower 与 upper 保留卸载前的文件内容，供对照。'
    : `OverlayFS：${FILES.map((f) => {
        const v = m.view[`${f}.txt`];
        return `${f}.txt ${v.content === null ? (v.layer === 'whiteout' ? '被 whiteout 隐藏' : '不存在') : `来自 ${v.layer}`}`;
      }).join('，')}。`;
  return g.root(W, Hh, label, kids);
}

const def = {
  kind: 'overlay',
  title: 'OverlayFS 合并视图',
  ids: ['overlay-copy'],
  previewLabels: [
    'base.txt',
    'same.txt',
    'gone.txt',
    'merged',
    'upper',
    'lower-a',
    'lower-b',
    '容器看到',
    '可写层',
    'lowerdir 第 1 层',
    'lowerdir 第 2 层',
    'merged · 容器看到',
    'upper · 可写层',
    'lower-a · lowerdir 第 1 层',
    'lower-b · lowerdir 第 2 层',
  ],
  schema() {
    return { order: oneOf('ab', 'ba'), ops: opsOf((op) => VOCAB.has(op), 12) };
  },
  check(item, values) {
    const p = { order: values.order || 'ab', ops: values.ops || [] };
    return overlayModel(p).bad < 0;
  },
  defaults() {
    return { order: 'ab', ops: [] };
  },
  lessonFrame(index, item) {
    const step = item.steps?.[index];
    if (!step || index > 5) return null;
    const ops =
      index < 2
        ? []
        : index === 2
          ? ['append:base']
          : index === 3
            ? ['append:base', 'delete:gone']
            : ['append:base', 'delete:gone', 'create:gone'];
    const captions = [
      '历史挂载共有 12 层。图里先用两层和示例文件说明各层作用，还没有对应本轮的读写结果。',
      '这次读取时，lower-a 排在前面，same.txt=A。读取没有把 base.txt 复制到 upper，图里省略了文件末尾的换行。',
      '追加后，upper 中的 base.txt 多了 changed，lower 的内容仍在。图里省略了文件末尾的换行。',
      '删除后，upper 的 whiteout 遮住了 gone.txt，lower 里的文件仍在。',
      '恢复文件并调整层顺序后，gone.txt 的恢复内容留在 upper，same.txt 则从 lower-b 读到 B。',
      '卸载后，merged 已不再是 OverlayFS 入口。下方仍可对照卸载前各层的文件。',
    ];
    return {
      values: { order: index >= 4 ? 'ba' : 'ab', ops },
      caption: captions[index],
      schematic: index === 0,
      unmounted: index === 5,
      readouts: [
        [
          ['历史 lower 层数', '12'],
          ['挂载角色', 'lower / upper / work → merged'],
        ],
        [
          ['merged/same.txt', 'A'],
          ['upper/base.txt', '不存在'],
          ['upper 与 work', '同一文件系统'],
        ],
        [
          ['lower/base.txt', 'base'],
          ['upper 与 merged/base.txt', 'base + changed'],
        ],
        [
          ['merged/gone.txt', '不存在'],
          ['lower/gone.txt', '仍存在'],
          ['whiteout', '字符设备 0:0'],
        ],
        [
          ['恢复内容', 'keep lower'],
          ['merged/same.txt', 'B'],
          ['upper 历史修改', '仍保留'],
        ],
        [
          ['私有挂载', '已移除'],
          ['受控组', '为空'],
          ['宿主相关挂载', '0'],
        ],
      ][index].map(([label, value], i) => ({ k: `observation-${i}`, label, value, tone: 'blue' })),
    };
  },
  compute: overlayModel,
  op(op, params) {
    if (op === 'pop') {
      if (!params.ops.length) return { error: '还没有操作可撤销' };
      return { params: { ...params, ops: params.ops.slice(0, -1) }, text: '已撤销上一步' };
    }
    if (!VOCAB.has(op)) return null;
    if (params.ops.length >= 12) return { error: '已记满 12 条，先撤销或还原再试' };
    const next = { ...params, ops: [...params.ops, op] };
    const m = overlayModel(next);
    if (m.bad >= 0)
      return { error: `${op.split(':')[1]}.txt 在合并视图中不存在。删除返回 ENOENT，状态没有变化` };
    const [verb, f] = op.split(':');
    return { params: next, text: `${VERB[verb]} ${f}.txt：${m.last.what}` };
  },
  render(R) {
    const m = R.state;
    const p = R.params;
    const vis = (f) => m.view[`${f}.txt`].content !== null;
    const controls = [
      R.seg('order', 'lowerdir 顺序（重新挂载生效）', [
        { v: 'ab', t: 'lower-a 在前' },
        { v: 'ba', t: 'lower-b 在前' },
      ]),
      h(
        'div',
        { class: 'ka-model-field' },
        h('span', { class: 'ka-model-field-label', text: '在 merged 中操作' }),
        h(
          'div',
          { class: 'ka-model-acts' },
          R.act('append:base', '追加 base.txt'),
          R.act('append:same', '追加 same.txt'),
          R.act('delete:gone', '删除 gone.txt', { disabled: !vis('gone') }),
          R.act('delete:same', '删除 same.txt', { disabled: !vis('same') }),
          R.act('create:gone', '重建 gone.txt'),
          R.act('pop', '撤销上一步', { disabled: !p.ops.length })
        )
      ),
    ];
    const readouts = ['base', 'same', 'gone'].map((f) => {
      const v = m.view[`${f}.txt`];
      const src =
        v.content === null ? (v.layer === 'whiteout' ? '被 whiteout 隐藏' : '不存在') : `来自 ${v.layer}`;
      return {
        k: f,
        label: `merged/${f}.txt`,
        value: src,
        tone: v.content === null ? 'red' : v.layer === 'upper' ? 'green' : 'blue',
      };
    });
    readouts.push({
      k: 'upper',
      label: 'upper 内容',
      value: `${m.upperFiles} 个文件 · ${m.whiteouts} 个 whiteout`,
      tone: 'gray',
    });
    readouts.push({ k: 'lower', label: 'lower 层', value: '内容没有改动', tone: 'green' });
    const extra = p.ops.length
      ? h(
          'ol',
          { class: 'ka-model-log', 'aria-label': '操作记录' },
          p.ops.map((op) => {
            const [verb, f] = op.split(':');
            return h('li', { text: `${VERB[verb]} ${f}.txt` });
          })
        )
      : h('p', {
          class: 'ka-model-note',
          text: '先想一想，追加 base.txt 后，lower-a/base.txt 会变吗？再动手试。',
        });
    return {
      wide: draw(R, 'w', m),
      narrow: draw(R, 'n', m),
      legend: legend([
        { line: 'view', text: '合并视图读到的层' },
        { line: 'fail', text: 'whiteout 隐藏文件' },
        { tone: 'green', text: 'upper 中的副本' },
        { tone: 'blue', text: '命中的 lower 文件' },
        { tone: 'red', text: 'whiteout（字符设备 0:0）' },
        { tone: 'unknown', dash: true, text: '不存在' },
      ]),
      controls,
      readouts,
      extra,
      boundary:
        '文件和层名取自 2026-12-15 实验，whiteout 沿用这次内核的 0:0 字符设备表示。模型没有展开元数据复制、目录 opaque 标记、redirect_dir 与大文件性能。',
    };
  },
};

export default def;
