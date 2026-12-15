// v1.34 LIST/WATCH 教学模型：版本标记只做相等与原样传递，进度按内部事件索引计算。
import { h, oneOf, opsOf, legend } from './core.js';
import { lessonDiagram, lessonFrameOf, lessonLegend } from './journey.js';
const ACCEPT = (op) => ['list', 'watch', 'disconnect', 'write', 'delete', 'expire'].includes(op);
const DEFAULT = { window: 2, ops: [] };
const token = (index) => `rv:${String.fromCharCode(97 + index)}~q`;

export function watchModel(input = {}) {
  const p = { ...DEFAULT, ...input };
  let index = 0,
    floor = 0,
    cursor = null,
    source = 'blue',
    cache = null,
    listed = false,
    status = 'empty';
  let bad = -1,
    writes = 0,
    skipped = 0,
    last = '先 LIST，建立本地对象快照和集合 resourceVersion';
  const events = [],
    received = [],
    history = [];
  p.ops.forEach((op, i) => {
    if (bad >= 0) return;
    if (!ACCEPT(op)) {
      bad = i;
      return;
    }
    if (op === 'list') {
      if (status === 'watching') {
        bad = i;
        return;
      }
      if (listed) skipped += index - cursor;
      cache = source;
      cursor = index;
      listed = true;
      status = 'listed';
      last = `LIST 替换本地缓存，获得集合版本 ${token(index)}；中间事件不会逐条重放`;
    } else if (op === 'watch') {
      if (!listed || status === 'watching' || status === 'gone') {
        bad = i;
        return;
      }
      if (cursor < floor) {
        status = 'gone';
        last = '410 Gone：所请求的事件历史已不可用，需重新 LIST';
      } else {
        const replay = events.filter((e) => e.index > cursor);
        replay.forEach((e) => {
          cache = e.value;
          received.push(e);
        });
        cursor = index;
        status = 'watching';
        last = replay.length
          ? `重连重放 ${replay.length} 个事件；缓存追上源状态`
          : `从 ${token(cursor)} 发起 WATCH，等待新事件`;
      }
    } else if (op === 'disconnect') {
      if (status !== 'watching') {
        bad = i;
        return;
      }
      status = 'disconnected';
      last = '连接断开：源端仍可写入，本地缓存暂停更新';
    } else if (op === 'expire') {
      if (status !== 'disconnected' || cursor === index) {
        bad = i;
        return;
      }
      floor = index;
      last = '模拟服务端不再保留断线期间所需的事件历史；下次连接检查版本';
    } else {
      if (op === 'delete' && source === null) {
        bad = i;
        return;
      }
      const type = op === 'delete' ? 'DELETED' : source === null ? 'ADDED' : 'MODIFIED';
      writes += 1;
      index += 1;
      source = op === 'delete' ? null : `value-${writes}`;
      const ev = { index, rv: token(index), type, value: source };
      events.push(ev);
      floor = Math.max(floor, index - p.window);
      if (status === 'watching') {
        cache = source;
        cursor = index;
        received.push(ev);
      }
      last = `${type} 提交到源端 ${token(index)}；${status === 'watching' ? '事件已送达本地缓存' : '本地尚未接收'}`;
    }
    history.push({ op, index, floor, cursor, source, cache, status });
  });
  return {
    index,
    floor,
    cursor,
    source,
    cache,
    listed,
    status,
    bad,
    last,
    events,
    received,
    skipped,
    history,
    sourceRV: token(index),
    cacheRV: cursor === null ? '未取得' : token(cursor),
    lag: cursor === null ? null : index - cursor,
    same: listed && status !== 'gone' && cache === source,
    stale: listed && cursor !== index,
  };
}

export function watchLessonFrame(index, item) {
  const r = (k, label, value, tone = 'blue') => ({ k, label, value, tone });
  const frames = [
    {
      values: { ops: ['write'] },
      caption:
        '教学样例：本步只读写 ConfigMap demo，选取 patch 后 k=v2；12345 与 12389 只作为不透明版本标记，不推断 informer 已建立缓存。',
      readouts: [
        r('source', 'ConfigMap demo', 'k=v → k=v2'),
        r('versions', '对象 resourceVersion', '12345 → 12389（示意）'),
        r('client', '客户端处理', '原封传回；不作数字排序'),
      ],
    },
    {
      values: { ops: ['list', 'watch', 'disconnect', 'write', 'expire', 'watch'] },
      caption:
        '教学样例：本步过旧 WATCH 请求的是 pods，不是上一步的 ConfigMap。图聚焦错误响应；控制器重新 LIST 是恢复方法，本步尚未执行。',
      readouts: [
        r('resource', 'WATCH 资源', 'pods，resourceVersion=1'),
        r('response', '服务端响应', '410 Gone / too old resource version: 1', 'red'),
        r('recovery', '客户端下一动作', '重新 LIST，再从返回版本 WATCH', 'amber'),
      ],
    },
    {
      values: { ops: ['list', 'watch', 'write'] },
      caption:
        '教学样例：选取 ConfigMap WATCH 已收到 MODIFIED 后的 k=v3；图中版本来自课文，事件索引模型中的 rv 标记只用于独立对照。',
      readouts: [
        r('event', '已收到事件', 'MODIFIED', 'green'),
        r('source', 'ConfigMap demo', 'k=v3', 'green'),
        r('version', '事件 resourceVersion', '12420（示意）'),
      ],
    },
    {
      values: { ops: [] },
      caption:
        '教学样例：本步聚焦 readyz、etcd 大小与告警；不推断新增 WATCH 事件，也不把 readyz 通过等同于所有历史版本仍可用。',
      readouts: [
        r('readyz', 'API 就绪检查', 'readyz check passed', 'green'),
        r('etcd', 'etcd 状态样例', 'DB SIZE 约数十 MiB，RAFT TERM 一致'),
        r('alarm', '告警样例', '无 alarm', 'green'),
      ],
    },
    {
      values: { ops: [] },
      caption: '教学样例：本步聚焦成员与法定多数的只读观察，未执行恢复操作；本图不表示一次新的 LIST 或 WATCH。',
      readouts: [
        r('members', '成员健康样例', 'members: 3, healthy: 3', 'green'),
        r('quorum', '提交所需多数', '3 个成员需至少 2 个'),
        r('recovery', '恢复边界', 'snapshot 恢复需独立授权与维护流程', 'amber'),
      ],
    },
  ];
  return lessonFrameOf(index, item, 'etcd-watch', frames);
}

function draw(R, variant) {
  if (R.projected && R.frame?.schematic) return lessonDiagram(R, variant);
  const m = R.state,
    g = R.kit(variant),
    wide = variant === 'w',
    kids = [];
  const val = (v) => (v === null ? '对象不存在' : `demo = ${v}`);
  const boxes = [
    ['源状态', [val(m.source), m.sourceRV], 'green'],
    [
      'API 事件历史',
      [`保留最近 ${R.params.window} 个事件`, m.status === 'gone' ? '请求版本不可用' : 'LIST 快照 / WATCH 增量'],
      m.status === 'gone' ? 'red' : 'blue',
    ],
    [
      m.status === 'gone' ? '本地旧快照（失效）' : '控制器本地缓存',
      [m.listed ? val(m.cache) : '尚未 LIST', m.cacheRV],
      m.status === 'gone' ? 'red' : m.stale ? 'amber' : m.listed ? 'green' : 'gray',
    ],
  ];
  boxes.forEach(([title, sub, tone], i) => {
    const x = wide ? 12 + i * 294 : 15,
      y = wide ? 24 : 12 + i * 120;
    kids.push(g.box(x, y, wide ? 248 : 280, 84, { title, sub, tone }));
    if (i < 2) {
      const kind = i === 1 && m.status !== 'watching' ? 'fail' : 'control';
      kids.push(g.arrow(wide ? `M${x + 248} 66h42` : `M155 ${y + 84}v32`, kind));
    }
  });
  kids.push(
    g.text(15, wide ? 145 : 392, `状态：${m.status} · ${m.received.length} 个事件已送达`, {
      cls: 'ka-model-t-sub',
    })
  );
  return g.root(
    wide ? 860 : 310,
    wide ? 166 : 414,
    `源 ${val(m.source)} ${m.sourceRV}；本地 ${m.listed ? val(m.cache) : '未列举'} ${m.cacheRV}；状态 ${m.status}；${m.last}`,
    kids
  );
}

export default {
  lessonFrame: watchLessonFrame,
  kind: 'etcd-watch',
  ids: ['etcd-watch'],
  title: '源状态与本地缓存的距离',
  defaults: () => ({ ...DEFAULT, ops: [] }),
  schema: () => ({ window: oneOf(2, 5), ops: opsOf(ACCEPT, 24) }),
  check: (item, values) => watchModel(values).bad < 0,
  adjust: (p) => ({ ...p, ops: [] }),
  compute: watchModel,
  op(op, p) {
    if (op === 'pop')
      return p.ops.length
        ? { params: { ...p, ops: p.ops.slice(0, -1) }, text: '已回退一步，源与缓存一起恢复' }
        : { error: '尚无可回退的事件' };
    if (!ACCEPT(op)) return null;
    if (p.ops.length >= 24) return { error: '已记录 24 步，请回退或还原' };
    const next = { ...p, ops: [...p.ops, op] },
      n = watchModel(next);
    return n.bad < 0
      ? { params: next, text: n.last }
      : {
          error:
            op === 'watch'
              ? '需要先 LIST；410 后须重新 LIST，再建立 WATCH'
              : op === 'expire'
                ? '先断线并产生新事件，才能使恢复所需历史过期'
                : '当前阶段不能执行此操作，请检查连接和对象状态',
        };
  },
  render(R) {
    const p = R.params,
      m = R.state;
    const eventText = m.received.length
      ? m.received.map((e) => `${e.type} ${e.rv}`).join(' → ')
      : '尚未接收事件';
    return {
      wide: draw(R, 'w'),
      narrow: draw(R, 'n'),
      legend: R.projected
        ? lessonLegend()
        : legend([
            { line: 'control', text: '快照或增量状态' },
            { line: 'fail', text: '连接中断或历史不可用' },
            { tone: 'amber', text: '本地尚未追上' },
          ]),
      controls: [
        h(
          'div',
          { class: 'ka-model-acts' },
          R.act('list', '重新 LIST', { primary: true }),
          R.act('watch', '连接 WATCH'),
          R.act('write', '写入源对象'),
          R.act('delete', '删除源对象', { disabled: m.source === null }),
          R.act('disconnect', '断开连接', { disabled: m.status !== 'watching' }),
          R.act('expire', '使所需历史过期'),
          R.act('pop', '回退一步', { disabled: !p.ops.length })
        ),
        R.seg(
          'window',
          '服务端事件保留量（更改开始新试验）',
          [2, 5].map((v) => ({ v, t: `最近 ${v} 个` }))
        ),
      ],
      readouts: [
        {
          k: 'connection',
          label: '连接状态',
          value: m.status === 'gone' ? '410 Gone · 必须重新 LIST' : m.status,
          tone: m.status === 'gone' ? 'red' : 'blue',
        },
        { k: 'versions', label: '源版本 / 本地游标', value: `${m.sourceRV} / ${m.cacheRV}` },
        {
          k: 'lag',
          label: '尚未逐条消费的事件',
          value: m.lag === null ? '尚未建立快照' : `${m.lag} 个；重新 LIST 已略过 ${m.skipped} 个`,
          tone: m.stale ? 'amber' : 'green',
        },
        { k: 'last', label: '最近一步', value: m.last },
      ],
      extra: R.projected
        ? null
        : h(
            'details',
            { class: 'ka-model-more' },
            h('summary', { text: `查看已接收事件（${m.received.length} 个）` }),
            h('p', { class: 'ka-model-code', text: eventText })
          ),
      boundary:
        '按 Kubernetes v1.34 常规 LIST/WATCH 建模，固定一个 ConfigMap；resourceVersion 为不透明标记，内部用事件索引推进。LIST 替换缓存而不补发中间事件；410 后旧快照失效，仅供对照；重新 LIST 才建立有效缓存。保留量是教学窗口，未模拟书签、分页、watch-list 或 etcd Raft；etcd 压缩不必然使 API WATCH 返回 410。',
    };
  },
};
