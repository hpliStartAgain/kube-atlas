// 控制器调谐模型：期望（spec.replicas）与实际（Pod 数）分开记录，事件入队，调谐按差值创建或删除，失败时重新入队。
import { h, s, oneOf, opsOf, legend, matchFocus } from './core.js';
import { lessonDiagram, lessonFrameOf, lessonLegend } from './journey.js';

const SCALE = /^scale:([0-6])$/;
const accept = (op) => op === 'kill' || op === 'tick' || SCALE.test(op);
const START = 3;

export function controllerModel(p) {
  const limit = p.quota === '4' ? 4 : Infinity;
  let desired = START;
  let pods = ['web-1', 'web-2', 'web-3'];
  let next = 4;
  let generation = 1;
  let observed = 1;
  let queued = false;
  let retries = 0;
  let bad = -1;
  let last = { op: '', text: '起点期望 3、实际 3，队列为空' };
  const hist = [{ desired, actual: pods.length, fail: false, op: '' }];
  p.ops.forEach((op, i) => {
    let fail = false;
    if (op === 'kill') {
      if (!pods.length) {
        if (bad < 0) bad = i;
        return;
      }
      const gone = pods.shift();
      queued = true;
      last = { op, text: `从外部删除 ${gone} 后，informer 收到 DELETE 事件，将键入队` };
    } else if (SCALE.test(op)) {
      const n = Number(SCALE.exec(op)[1]);
      if (n === desired) {
        if (bad < 0) bad = i;
        return;
      }
      desired = n;
      generation += 1;
      queued = true;
      last = { op, text: `spec.replicas 改为 ${n}：generation=${generation}，键入队` };
    } else if (op === 'tick') {
      if (!queued) {
        last = { op, text: '队列为空，没有事件要处理，这轮不调谐，也不会重复创建' };
      } else {
        const diff = desired - pods.length;
        observed = generation;
        if (diff > 0) {
          const room = Math.max(0, limit - pods.length);
          const made = Math.min(diff, room);
          for (let k = 0; k < made; k += 1) {
            pods.push(`web-${next}`);
            next += 1;
          }
          if (made < diff) {
            fail = true;
            retries += 1;
            last = {
              op,
              text: `创建 ${made} 个，${diff - made} 个被 ResourceQuota 拒绝：exceeded quota，按退避重新入队`,
            };
          } else {
            queued = false;
            retries = 0;
            last = { op, text: `差值 +${diff}，创建 ${made} 个 Pod 后，期望和实际一致` };
          }
        } else if (diff < 0) {
          const removed = pods.slice(diff);
          pods = pods.slice(0, diff);
          queued = false;
          retries = 0;
          last = { op, text: `差值 ${diff}：删除 ${removed.join('、')}` };
        } else {
          queued = false;
          last = { op, text: '差值为 0，只更新 status，不创建或删除 Pod' };
        }
      }
    }
    hist.push({ desired, actual: pods.length, fail, op });
  });
  return { desired, pods, actual: pods.length, generation, observed, queued, retries, bad, last, hist, limit };
}

export function controllersLessonFrame(index, item) {
  const r = (k, label, value, tone = 'blue') => ({ k, label, value, tone });
  const baseline = ['scale:2', 'tick'];
  return lessonFrameOf(index, item, 'controllers', [
    {
      values: { quota: 'none', ops: baseline },
      caption:
        '先看 wait Available 后的 RS 列表，期望、当前与 Ready 都为 2。这是教学样例，模型内部从 3 调到 2 的合成历史不代表本课 API 代次。',
      readouts: [
        r('desired', 'DESIRED', '2'),
        r('current', 'CURRENT', '2', 'green'),
        r('ready', 'READY', '2', 'green'),
      ],
    },
    {
      values: { quota: 'none', ops: [...baseline, 'kill', 'tick'] },
      caption:
        '看一次删除怎样引起补位。这个教学样例中的命令按标签可选中多个 Running Pod，课文没有给出这一时刻的完整副本数，图中也不补出固定总数。',
      readouts: [
        r('original', '原对象', '原 Pod Terminating', 'amber'),
        r('created', '补位对象', '新后缀、新 UID；ContainerCreating', 'amber'),
        r('event', '创建事件', 'SuccessfulCreate'),
      ],
    },
    {
      values: { quota: 'none', ops: [...baseline, 'scale:5', 'tick'] },
      caption:
        '这份教学样例跨越了批量创建的多个时刻，图中先看 CURRENT 达到 5 的结果。READY 随后跟上，课文没有给出此时的准确就绪数。',
      readouts: [
        r('desired', 'DESIRED', '5'),
        r('current', 'CURRENT 变化', '2 → 3 → 5', 'green'),
        r('ready', 'READY', '随后跟上；本步未给固定数值', 'amber'),
        r('events', '创建事件', '多条 SuccessfulCreate'),
      ],
    },
    {
      values: { quota: 'none', ops: [...baseline, 'scale:5', 'tick'] },
      caption:
        '先看教学样例的健康分支，Warning 为空。课文还给出了 FailedCreate / exceeded quota 条件反例，可以调整 ResourceQuota 单独试算。这不表示本步实际发生了配额失败。',
      readouts: [
        r('warning', '当前健康分支', '无 Warning 事件', 'green'),
        r('failure', '若配额不足的条件示例', 'FailedCreate；exceeded quota', 'amber'),
        r('condition', 'ReplicaFailure 条件', '仅在持续失败时出现（条件说明）', 'amber'),
      ],
    },
    {
      values: { quota: 'none', ops: baseline },
      caption:
        '图中只显示这份教学样例给出的 2 2 2 2 2 2。命令先读字段再 scale 回 2，与上一步扩到 5 不能拼成同一连续采样。缩容后的实际状态还要重新读回。',
      readouts: [
        r('generation', 'generation / observedGeneration', '2 / 2'),
        r('replicas', '期望 / 实际 / Ready / available', '2 / 2 / 2 / 2', 'green'),
        r('scale', '本步最后的命令', 'scale deployment/atlas-web --replicas=2'),
      ],
    },
  ]);
}

const OP_TEXT = (op) =>
  op === 'kill' ? '删 Pod' : op === 'tick' ? '调谐' : op ? `扩缩到 ${op.split(':')[1]}` : '';

function draw(R, variant, m) {
  if (R.projected && R.frame?.schematic) return lessonDiagram(R, variant);
  const g = R.kit(variant);
  const wide = variant === 'w';
  const op = m.last.op;
  const hot = matchFocus(R.item, R.ctx.focus, {
    queue: ['队列', 'queue'],
    sync: ['调谐', 'sync', 'reconcile'],
    api: ['api'],
    cache: ['informer', '缓存', 'watch'],
  });
  const hotEdges = op === 'tick' ? ['qs', 'sa'] : op === 'kill' || SCALE.test(op) ? ['ac', 'cq'] : [];
  const kids = [];
  // 控制回路
  const B = wide
    ? { q: [16, 30, 170, 64], s: [226, 30, 170, 64], a: [226, 170, 170, 64], c: [16, 170, 170, 64] }
    : { q: [8, 28, 146, 60], s: [176, 28, 146, 60], a: [176, 138, 146, 60], c: [8, 138, 146, 60] };
  const qSub = m.queued ? [`atlas/web 待处理${m.retries ? `（重试 ${m.retries}）` : ''}`] : ['空'];
  kids.push(
    g.box(...B.q, { tone: m.queued ? 'amber' : 'gray', title: '工作队列', sub: qSub, hot: hot === 'queue' })
  );
  kids.push(
    g.box(...B.s, {
      tone: op === 'tick' ? (m.hist[m.hist.length - 1].fail ? 'red' : 'green') : 'blue',
      title: '调谐函数',
      sub: [`期望 ${m.desired} / 实际 ${m.actual}`],
      hot: hot === 'sync',
    })
  );
  kids.push(
    g.box(...B.a, {
      tone: 'purple',
      title: 'API server',
      sub: [`generation ${m.generation}`],
      hot: hot === 'api',
    })
  );
  kids.push(
    g.box(...B.c, {
      tone: 'gray',
      title: 'informer 缓存',
      sub: [`观测到 ${m.actual} 个 Pod`],
      hot: hot === 'cache',
    })
  );
  const E = wide
    ? { qs: 'M186 62H222', sa: 'M311 94V166', ac: 'M226 202H190', cq: 'M101 170V98' }
    : { qs: 'M154 58H172', sa: 'M249 88V134', ac: 'M176 168H158', cq: 'M81 138V92' };
  const lab = wide
    ? { qs: ['取出键', 204, 54], sa: ['创建/删除', 319, 134], ac: ['watch', 208, 194], cq: ['入队', 109, 138] }
    : { qs: ['', 0, 0], sa: ['写', 255, 116], ac: ['', 0, 0], cq: ['入队', 88, 118] };
  for (const [k, d] of Object.entries(E)) {
    const kind = k === 'sa' ? 'forward' : 'control';
    const failing = k === 'sa' && op === 'tick' && m.hist[m.hist.length - 1].fail;
    kids.push(
      g.arrow(d, failing ? 'fail' : kind, {
        hot: hotEdges.includes(k),
        dim: hotEdges.length > 0 && !hotEdges.includes(k),
        label: lab[k][0],
        lx: lab[k][1],
        ly: lab[k][2],
        anchor: k === 'sa' || k === 'cq' ? 'start' : 'middle',
      })
    );
  }
  // 期望/实际阶梯图
  const C = wide ? { x: 470, y: 30, w: 370, h: 190 } : { x: 34, y: 232, w: 284, h: 150 };
  const n = Math.max(6, m.hist.length - 1);
  const sx = (i) => C.x + (C.w * i) / n;
  const sy = (v) => C.y + C.h - (C.h * v) / 6;
  for (let v = 0; v <= 6; v += 2) {
    kids.push(s('path', { d: `M${C.x} ${sy(v)}H${C.x + C.w}`, class: 'ka-model-axis-faint' }));
    kids.push(g.text(C.x - 8, sy(v) + 5, String(v), { anchor: 'end', cls: 'ka-model-t-sub ka-model-t-mono' }));
  }
  if (m.limit !== Infinity) {
    kids.push(s('path', { d: `M${C.x} ${sy(m.limit)}H${C.x + C.w}`, class: 'ka-model-limit' }));
    kids.push(g.text(C.x + 4, sy(m.limit) - 6, 'ResourceQuota 上限 4', { cls: 'ka-model-t-bad' }));
  }
  const stepPath = (key) =>
    m.hist.map((pt, i) => (i === 0 ? `M${sx(0)} ${sy(pt[key])}` : `H${sx(i)}V${sy(pt[key])}`)).join('');
  kids.push(s('path', { d: stepPath('desired'), class: 'ka-model-line-desired', fill: 'none' }));
  kids.push(s('path', { d: stepPath('actual'), class: 'ka-model-line-actual', fill: 'none' }));
  m.hist.forEach((pt, i) => {
    if (i === 0) return;
    if (pt.fail) kids.push(g.cross(sx(i), sy(pt.actual), 4));
    if (wide || m.hist.length <= 9)
      kids.push(
        g.text(sx(i), C.y + C.h + 18, OP_TEXT(pt.op).slice(0, wide ? 6 : 2), {
          anchor: 'middle',
          cls: 'ka-model-t-note',
        })
      );
  });
  kids.push(g.text(C.x, C.y - 10, '期望与实际副本数（按操作序号）', { cls: 'ka-model-t-zone' }));
  const label = `控制器调谐：期望 ${m.desired}，实际 ${m.actual}，队列${m.queued ? '有待处理键' : '为空'}；${m.last.text}。`;
  return g.root(wide ? 860 : 330, wide ? 250 : 410, label, kids);
}

export default {
  lessonFrame: controllersLessonFrame,
  kind: 'controllers',
  title: '控制器调谐回路',
  ids: ['controllers'],
  schema() {
    return { quota: oneOf('none', '4'), ops: opsOf(accept, 16) };
  },
  check(item, values) {
    return controllerModel({ quota: values.quota || 'none', ops: values.ops || [] }).bad < 0;
  },
  defaults() {
    return { quota: 'none', ops: [] };
  },
  compute: controllerModel,
  op(op, params, state) {
    if (op === 'pop') {
      if (!params.ops.length) return { error: '还没有时间步可回退' };
      return { params: { ...params, ops: params.ops.slice(0, -1) }, text: '已回退一步' };
    }
    if (op === 'scale:up' || op === 'scale:down') {
      const n = state.desired + (op === 'scale:up' ? 1 : -1);
      if (n < 0 || n > 6) return { error: '副本数只能设为 0 到 6' };
      op = `scale:${n}`;
    }
    if (!accept(op)) return null;
    if (op === 'kill' && !state.actual) return { error: '现在没有 Pod 可删除' };
    if (params.ops.length >= 16) return { error: '已记满 16 个时间步，先回退或还原再试' };
    const np = { ...params, ops: [...params.ops, op] };
    return { params: np, text: controllerModel(np).last.text };
  },
  render(R) {
    const m = R.state;
    const p = R.params;
    return {
      wide: draw(R, 'w', m),
      narrow: draw(R, 'n', m),
      legend: R.projected
        ? lessonLegend()
        : legend([
            { line: 'control', text: '事件入队（控制关系）' },
            { line: 'forward', text: '对 API 的写入' },
            { line: 'fail', text: '写入被拒绝' },
            { tone: 'amber', text: '期望（spec）阶梯线' },
            { tone: 'green', text: '实际（Pod 数）阶梯线' },
          ]),
      controls: [
        h(
          'div',
          { class: 'ka-model-acts' },
          R.act('kill', '外部删除一个 Pod', { disabled: !m.actual }),
          R.act('scale:up', '期望 +1', { disabled: m.desired >= 6 }),
          R.act('scale:down', '期望 −1', { disabled: m.desired <= 0 }),
          R.act('tick', '运行一次调谐', { primary: true }),
          R.act('pop', '回退一步', { disabled: !p.ops.length })
        ),
        R.seg('quota', 'ResourceQuota', [
          { v: 'none', t: '不限制' },
          { v: '4', t: '最多 4 个 Pod' },
        ]),
      ],
      readouts: [
        { k: 'last', label: '最近一步', value: m.last.text, tone: /拒绝/.test(m.last.text) ? 'red' : 'blue' },
        {
          k: 'gap',
          label: '期望 / 实际',
          value: `${m.desired} / ${m.actual}`,
          tone: m.desired === m.actual ? 'green' : 'amber',
        },
        {
          k: 'gen',
          label: 'generation / observedGeneration',
          value: `${m.generation} / ${m.observed}`,
          tone: m.generation === m.observed ? 'green' : 'amber',
        },
        { k: 'pods', label: 'Pod', value: m.pods.length ? m.pods.join('、') : '无', tone: 'gray' },
      ],
      boundary:
        '这里简化了 ReplicaSet 控制器的处理过程。新建 Pod 立即计入实际数，不区分 Pending 与 Ready。删除时优先选最新 Pod，真实实现则按就绪与年龄排序。模型省略了批量慢启动与 expectations 缓存。',
    };
  },
};
