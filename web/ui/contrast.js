// SPDX-License-Identifier: MIT
import { button, el } from './dom.js';
import { icon } from './icons.js';

const at = (index, axis) => (axis === 0 ? Math.floor(index / 2) : index % 2);
const pair = ({ axes }, n) => axes.map(({ choices }, i) => choices[at(n, i)]).join(' · ');

export function comparisonLabel(c, { cell, base }) {
  return `条件推演 · ${pair(c, cell)} → ${c.cells[cell].signal}（参照组为 ${pair(c, base)}）`;
}

function matrix(c, { cell, base }, select) {
  const [rows, columns] = c.axes;
  function move(event, index) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = {
      ArrowUp: index - 2,
      ArrowDown: index + 2,
      ArrowLeft: index % 2 === 1 ? index - 1 : -1,
      ArrowRight: index % 2 === 0 ? index + 1 : -1,
      Home: 0,
      End: 3,
    }[event.key];
    if (!(target >= 0 && target <= 3)) return;
    event.preventDefault();
    select(target);
  }
  function tile(i) {
    const active = i === cell,
      pinned = i === base,
      key = String.fromCharCode(65 + i);
    const status = [active ? '当前' : '', pinned ? '参照' : ''].filter(Boolean).join(' · ');
    const data = c.cells[i];
    return el(
      'td',
      {},
      button(
        [
          el('span', { class: 'compare-code' }, el('b', {}, key), status),
          el('span', { class: 'compare-signal' }, data.signal),
        ],
        () => select(i),
        'compare-cell' + (pinned ? ' pinned' : ''),
        {
          id: 'combination-' + i,
          'data-cell': i,
          'aria-label': [key, pair(c, i), data.signal, status].filter(Boolean).join('，'),
          'aria-pressed': String(active),
          onkeydown: (e) => move(e, i),
        }
      )
    );
  }
  return el(
    'table',
    { class: 'compare-matrix', 'aria-label': '两项条件，共四种组合。点选或按方向键切换。' },
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        el(
          'th',
          { class: 'compare-corner' },
          el('span', {}, icon('right'), columns.label),
          el('span', {}, icon('down'), rows.label)
        ),
        columns.choices.map((x, i) =>
          el('th', { scope: 'col', class: at(cell, 1) === i ? 'highlight' : '' }, x)
        )
      )
    ),
    el(
      'tbody',
      {},
      rows.choices.map((x, r) =>
        el(
          'tr',
          {},
          el('th', { scope: 'row', class: at(cell, 0) === r ? 'highlight' : '' }, x),
          tile(2 * r),
          tile(2 * r + 1)
        )
      )
    )
  );
}

function quantities(plot, current) {
  if (!plot) return null;
  return el(
    'div',
    { class: 'compare-bars' },
    plot.series.map(({ label, values }) => {
      const count = values[current];
      const meter = el('span', { class: 'compare-track', 'aria-hidden': 'true' });
      if (plot.scale <= 16) {
        for (let j = 0; j < plot.scale; j++) meter.append(el('i', { class: j < count ? 'filled' : '' }));
      } else {
        const fill = el('i', { class: 'filled' });
        fill.style.width = (100 * count) / plot.scale + '%';
        meter.append(fill);
        meter.classList.add('continuous');
      }
      return el('div', {}, el('span', {}, label), meter, el('b', {}, count + ' ' + plot.unit));
    })
  );
}

function result(c, { cell, base }, pin) {
  const now = c.cells[cell],
    reference = c.cells[base];
  const changed = c.axes.filter((a, i) => at(cell, i) !== at(base, i));
  const hint =
    changed.length === 0
      ? '当前就是参照组。换到相邻一格，只改变一个条件。'
      : changed.length === 1
        ? `与参照组相比，只改了「${changed[0].label}」${now.signal === reference.signal ? '，信号相同。留意两种解释。' : '。'}`
        : '与参照组相比，两项条件都变了。选相邻的一格，可以只改其中一项。';
  return el(
    'aside',
    { class: 'compare-result', 'aria-label': '当前组合的结果与解释' },
    el(
      'div',
      { class: 'compare-result-top' },
      el('span', {}, String.fromCharCode(65 + cell) + ' 组'),
      button('设为参照', pin, 'text-button', { id: 'compare-pin', disabled: base === cell })
    ),
    el(
      'div',
      { class: 'compare-reading', 'aria-live': 'polite', 'aria-atomic': 'true' },
      el('p', { class: 'compare-pair' }, pair(c, cell)),
      el('h3', { class: 'compare-actual' }, now.signal),
      quantities(c.plot, cell),
      cell !== base
        ? el(
            'div',
            { class: 'compare-reference' },
            el('span', {}, '参照 ' + String.fromCharCode(65 + base) + ' · ' + pair(c, base)),
            el('strong', {}, reference.signal)
          )
        : null,
      el('p', { class: 'compare-hint' }, hint),
      el('h4', {}, '为什么会这样'),
      el('p', { class: 'compare-why' }, now.why),
      el('h4', {}, '怎么核对'),
      el('p', { class: 'compare-check' }, now.check)
    )
  );
}

export function comparisonPanel(item, state, { change, close }) {
  const c = item.contrast;
  function update(cell, base) {
    if (cell !== state.cell || base !== state.base) {
      if (!change(cell, base)) return;
    }
    document.getElementById('combination-' + cell)?.focus({ preventScroll: true });
  }
  return el(
    'section',
    { class: 'panel comparison', 'aria-labelledby': 'compare-title' },
    el(
      'div',
      { class: 'panel-rail' },
      el('div', {}, icon('diagram'), el('strong', {}, '条件对照')),
      el('span', { class: 'mode-label model-mode' }, '推演结果，进度不变'),
      button(item.group === 'incidents' ? '回到排查' : '回到实验', close, 'text-button', {
        'data-testid': 'close-comparison',
      })
    ),
    el(
      'div',
      { class: 'compare-view' },
      el(
        'div',
        { class: 'compare-design' },
        el('h2', { id: 'compare-title', tabindex: -1 }, c.question),
        el('p', { class: 'compare-fixed' }, el('strong', {}, '固定条件'), c.fixed),
        el(
          'div',
          { class: 'compare-axes' },
          el('span', {}, icon('down'), c.axes[0].label),
          el('span', {}, icon('right'), c.axes[1].label)
        ),
        matrix(c, state, (cell) => update(cell, state.base)),
        el('div', { class: 'compare-help' }, icon('diagram'), '点选组合或按方向键切换。'),
        el(
          'div',
          { class: 'compare-tools' },
          button('回到参照组', () => update(state.base, state.base), 'text-button', {
            id: 'compare-to-base',
            disabled: state.cell === state.base,
          }),
          button('还原初始对照', () => update(0, 0), 'text-button', {
            id: 'compare-reset',
            disabled: state.cell === 0 && state.base === 0,
          })
        )
      ),
      result(c, state, () => update(state.cell, state.cell))
    ),
    el(
      'div',
      { class: 'compare-return' },
      button(item.group === 'incidents' ? '← 回到排查' : '← 回到实验', close, 'button')
    )
  );
}
