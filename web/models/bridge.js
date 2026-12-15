// Linux 网桥 FDB 学习模型：入端口学习源 MAC，已知目的单播，未知目的与广播泛洪，端口停用时清除其动态表项。
import { h, oneOf, opsOf, legend, matchFocus } from './core.js';

const HOSTS = ['a', 'b', 'c'];
const MAC = { a: '02:00:00:00:00:0a', b: '02:00:00:00:00:0b', c: '02:00:00:00:00:0c' };
const NAME = { a: 'A', b: 'B', c: 'C' };
const PORT = { a: 'host-a', b: 'host-b', c: 'host-c' };
const FRAME = /^([abc])>([abc*])$/;
const PORTOP = /^(down|up):([abc])$/;

function accept(op) {
  const f = FRAME.exec(op);
  if (f) return f[1] !== f[2];
  return PORTOP.test(op) || op === 'flush';
}

export function bridgeModel(p) {
  const fdb = {};
  const up = { a: true, b: true, c: true };
  const cnt = { a: { rx: 0, tx: 0 }, b: { rx: 0, tx: 0 }, c: { rx: 0, tx: 0 } };
  let last = null;
  let learned = '';
  p.sends.forEach((op) => {
    const po = PORTOP.exec(op);
    if (po) {
      up[po[2]] = po[1] === 'up';
      if (po[1] === 'down') for (const [mac, port] of Object.entries(fdb)) if (port === po[2]) delete fdb[mac];
      last = { kind: 'port', port: po[2], up: po[1] === 'up' };
      learned = '';
      return;
    }
    if (op === 'flush') {
      for (const mac of Object.keys(fdb)) delete fdb[mac];
      last = { kind: 'flush' };
      learned = '';
      return;
    }
    const [, src, dst] = FRAME.exec(op);
    if (!up[src]) {
      last = { kind: 'frame', src, dst, mode: 'ingress-down', out: [], delivered: false };
      learned = '';
      return;
    }
    cnt[src].rx += 1;
    learned = fdb[MAC[src]] === src ? '' : MAC[src];
    fdb[MAC[src]] = src;
    let mode;
    let out;
    if (dst === '*') {
      mode = 'broadcast';
      out = HOSTS.filter((x) => x !== src && up[x]);
    } else if (fdb[MAC[dst]]) {
      const port = fdb[MAC[dst]];
      mode = port === src ? 'filtered' : 'unicast';
      out = port === src || !up[port] ? [] : [port];
    } else {
      mode = 'flood';
      out = HOSTS.filter((x) => x !== src && up[x]);
    }
    out.forEach((x) => {
      cnt[x].tx += 1;
    });
    const delivered = dst === '*' ? out.length > 0 : out.includes(dst);
    last = { kind: 'frame', src, dst, mode, out, delivered };
  });
  return { fdb, up, cnt, last, learned };
}

const MODE_TEXT = {
  broadcast: '广播帧发往除入端口外的全部端口',
  flood: '还没学到目的 MAC，向其余端口泛洪',
  unicast: '已学到目的 MAC，只从对应端口发出',
  filtered: '目的端口就是入端口，丢弃这帧',
  'ingress-down': '入端口已停用，网桥收不到这帧',
};

function describe(last) {
  if (!last) return '还没发送帧';
  if (last.kind === 'port') return `${PORT[last.port]} 已${last.up ? '启用' : '停用，并清除该端口学到的表项'}`;
  if (last.kind === 'flush') return '已清空 FDB 动态表项';
  const target = last.dst === '*' ? '广播' : NAME[last.dst];
  return `${NAME[last.src]} → ${target}：${MODE_TEXT[last.mode]}${last.dst !== '*' && !last.delivered && last.mode !== 'ingress-down' ? '，未送达' : ''}`;
}

function draw(R, variant, m) {
  const g = R.kit(variant);
  const hot = matchFocus(R.item, R.ctx.focus, {
    fdb: ['fdb', '转发表', 'mac', '学习'],
    bridge: ['bridge', '网桥', 'br-'],
    ports: ['host-', '端口', 'port'],
  });
  const last = m.last && m.last.kind === 'frame' ? m.last : null;
  const unobserved = R.projected && R.ctx.lessonStep === 0;
  const label = unobserved
    ? '网桥 br-lab 的成员已查到 host-a 与 host-b，动态 FDB 还没查。'
    : `网桥 br-lab。${describe(m.last)}。FDB 共 ${Object.keys(m.fdb).length} 条，仅作教学示意。`;
  const wide = variant === 'w';
  const hosts = R.projected && R.frame.twoPorts ? ['a', 'b'] : HOSTS;
  // 端点、端口坐标
  const L = wide
    ? {
        W: 860,
        H: 286,
        host: { a: [20, 104, 150, 76], b: [690, 28, 150, 76], c: [690, 182, 150, 76] },
        port: { a: [320, 120, 96, 44], b: [520, 66, 96, 44], c: [520, 172, 96, 44] },
        br: [300, 40, 336, 206],
        link: { a: 'M170 142H320', b: 'M616 88H690', c: 'M616 194H690' },
        inA: { a: 'M170 128H316', b: 'M690 76H620', c: 'M690 206H620' },
        outA: { a: 'M316 156H174', b: 'M620 100H686', c: 'M620 182H686' },
        mid: [468, 142],
        inner: { a: 'M416 142H452', b: 'M484 136L520 98', c: 'M484 148L520 184' },
      }
    : {
        W: 330,
        H: 420,
        host: { a: [90, 8, 150, 64], b: [8, 344, 148, 64], c: [174, 344, 148, 64] },
        port: { a: [117, 116, 96, 40], b: [24, 236, 104, 40], c: [202, 236, 104, 40] },
        br: [14, 96, 302, 196],
        link: { a: 'M165 72V116', b: 'M76 276V344', c: 'M254 276V344' },
        inA: { a: 'M155 72V112', b: 'M66 344V280', c: 'M244 344V280' },
        outA: { a: 'M175 112V76', b: 'M86 280V340', c: 'M264 280V340' },
        mid: [165, 200],
        inner: { a: 'M165 156V186', b: 'M155 212L90 236', c: 'M175 212L240 236' },
      };
  const kids = [g.zone(...L.br, 'br-lab（Linux 网桥）', { tone: 'purple' })];
  kids.push(
    g.box(L.mid[0] - 40, L.mid[1] - 18, 80, 36, {
      tone: 'purple',
      title: unobserved ? 'FDB 待观察' : 'FDB 查表',
      hot: hot === 'fdb' || hot === 'bridge',
      rx: 18,
    })
  );
  hosts.forEach((x) => {
    const [hx, hy, hw, hh] = L.host[x];
    kids.push(
      g.box(hx, hy, hw, hh, {
        tone: m.up[x] ? 'blue' : 'gray',
        title: `netns ${NAME[x]}`,
        sub: [MAC[x]],
        mono: true,
        dim: !m.up[x],
      })
    );
    const [px, py, pw, ph] = L.port[x];
    kids.push(
      g.box(px, py, pw, ph, {
        tone: m.up[x] ? 'green' : 'red',
        title: PORT[x],
        sub: [],
        mono: true,
        hot: hot === 'ports',
      })
    );
    if (!m.up[x])
      kids.push(g.text(px + pw / 2, py + ph + 16, 'DOWN', { anchor: 'middle', cls: 'ka-model-t-bad' }));
    const link = g.arrow(L.link[x], 'muted', { noHead: true });
    link.classList.add('ka-model-cable');
    kids.push(link);
  });
  if (last) {
    kids.push(g.arrow(L.inA[last.src], last.mode === 'ingress-down' ? 'fail' : 'forward', {}));
    if (last.mode !== 'ingress-down') {
      kids.push(g.arrow(L.inner[last.src], 'forward', { noHead: true }));
      const kind = last.mode === 'unicast' ? 'forward' : 'flood';
      hosts
        .filter((x) => x !== last.src)
        .forEach((x) => {
          if (last.out.includes(x)) {
            kids.push(g.arrow(L.inner[x], kind, { noHead: true }));
            kids.push(g.arrow(L.outA[x], kind, {}));
          } else if (last.dst === x || (last.mode !== 'unicast' && last.mode !== 'filtered')) {
            const [px, py, pw, ph] = L.port[x];
            kids.push(g.cross(px + pw / 2, py + ph / 2, 6));
          }
        });
    } else {
      const [px, py, pw, ph] = L.port[last.src];
      kids.push(g.cross(px + pw / 2, py + ph / 2, 6));
    }
  }
  return g.root(L.W, L.H, label, kids);
}

export default {
  kind: 'bridge',
  title: '网桥 FDB 学习与转发',
  ids: ['bridge-fdb'],
  previewLabels: [
    'br-lab（Linux 网桥）',
    'FDB 查表',
    'host-a',
    'host-b',
    'host-c',
    'netns A',
    'netns B',
    'netns C',
  ],
  schema() {
    return { src: oneOf('a', 'b', 'c'), dst: oneOf('a', 'b', 'c', '*'), sends: opsOf(accept, 12) };
  },
  check(item, values) {
    return (values.src || 'a') !== (values.dst || 'b');
  },
  adjust(next, key) {
    if (key === 'src' && next.dst === next.src) return { ...next, dst: HOSTS.find((x) => x !== next.src) };
    return next;
  },
  defaults() {
    return { src: 'a', dst: 'b', sends: [] };
  },
  lessonFrame(index, item) {
    const step = item.steps?.[index];
    if (!step || index > 4) return null;
    const sends =
      index < 2
        ? []
        : index === 2
          ? ['a>*', 'b>a']
          : index === 3
            ? ['a>*', 'b>a', 'a>b']
            : ['a>*', 'b>a', 'a>b', 'down:b', 'a>b', 'up:b', 'a>*', 'b>a', 'a>b'];
    return {
      values: { src: 'a', dst: 'b', sends },
      twoPorts: true,
      schematic: index > 0 && index < 4,
      caption: [
        '这次查到的成员只有 host-a、host-b。还没采集动态 FDB，图中暂不显示学习结果。',
        '先从没有右端动态表项的时刻看起。这是教学示意，MAC 采用本地管理地址示例。',
        '再看 ARP reply 返回的时刻，网桥已学到 A 与 B。这是教学示意，本轮没有 FDB 抓包实测。',
        '接着看后继的 A→B 单播帧。FDB 和邻居表各记各的内容，本轮未实采这两张表，图中只作教学示意。',
        'host-b 恢复后，请求重新成功。图中的 FDB 和帧顺序只示意恢复过程，未实采。',
      ][index],
      readouts: [
        [
          ['桥成员', 'host-a、host-b'],
          ['端口字段对照', 'forwarding / learning / flood'],
        ],
        [
          ['左端邻居表', '无 192.0.2.2'],
          ['动态 FDB', '无右端 MAC'],
        ],
        [
          ['ARP request', 'host-a 入，host-b 出'],
          ['学习结果', 'MAC-A→host-a；MAC-B→host-b'],
        ],
        [
          ['后继帧', '按 FDB 从 host-b 单播'],
          ['左端邻居', '192.0.2.2 → MAC-B'],
        ],
        [
          ['正常 / 关闭 / 恢复', 'rc=0 → rc=1 → rc=0'],
          ['终点', 'host-b 已恢复'],
        ],
      ][index].map(([label, value], i) => ({ k: `observation-${i}`, label, value, tone: 'blue' })),
    };
  },
  compute: bridgeModel,
  op(op, params, state) {
    let next;
    if (op === 'send') {
      if (params.src === params.dst) return { error: '源和目的相同，换一个目的再发' };
      next = `${params.src}>${params.dst}`;
    } else if (op === 'pop') {
      if (!params.sends.length) return { error: '还没有操作可撤销' };
      return { params: { ...params, sends: params.sends.slice(0, -1) }, text: '已撤销上一步' };
    } else if (op === 'flush' || PORTOP.test(op)) next = op;
    else return null;
    if (params.sends.length >= 12) return { error: '已记满 12 条，先撤销或还原再试' };
    const np = { ...params, sends: [...params.sends, next] };
    const m = bridgeModel(np);
    return {
      params: np,
      text: `${describe(m.last)}${m.learned ? `；新学习 ${m.learned} → ${PORT[np.src]}` : ''}`,
    };
  },
  render(R) {
    const m = R.state;
    const p = R.params;
    const rows = Object.entries(m.fdb);
    const table = h(
      'table',
      { class: 'ka-model-table' },
      h('caption', { text: 'bridge fdb show br-lab（动态表项）' }),
      h(
        'thead',
        null,
        h('tr', null, h('th', { text: 'MAC' }), h('th', { text: '端口' }), h('th', { text: '说明' }))
      ),
      h(
        'tbody',
        null,
        rows.length
          ? rows.map(([mac, port]) =>
              h(
                'tr',
                { class: mac === m.learned ? 'ka-model-row-new' : null },
                h('td', { class: 'ka-model-mono', text: mac }),
                h('td', { class: 'ka-model-mono', text: PORT[port] }),
                h('td', { text: mac === m.learned ? '这帧新学到' : '已学习' })
              )
            )
          : h('tr', null, h('td', { colspan: '3', text: '还没学到源 MAC，表中暂无记录' }))
      )
    );
    const controls = [
      R.seg(
        'src',
        '源',
        HOSTS.map((x) => ({ v: x, t: NAME[x] }))
      ),
      R.seg('dst', '目的', [
        ...HOSTS.map((x) => ({ v: x, t: NAME[x], disabled: x === p.src })),
        { v: '*', t: '广播' },
      ]),
      h(
        'div',
        { class: 'ka-model-acts' },
        R.act('send', '发送一帧', { primary: true, disabled: p.src === p.dst }),
        ...HOSTS.map((x) =>
          R.act(`${m.up[x] ? 'down' : 'up'}:${x}`, `${m.up[x] ? '停用' : '启用'} ${PORT[x]}`, {
            key: `port:${x}`,
          })
        ),
        R.act('flush', '清空 FDB'),
        R.act('pop', '撤销', { disabled: !p.sends.length })
      ),
    ];
    const last = m.last && m.last.kind === 'frame' ? m.last : null;
    return {
      wide: draw(R, 'w', m),
      narrow: draw(R, 'n', m),
      legend: legend([
        { line: 'forward', text: '入端口和单播方向' },
        { line: 'flood', text: '泛洪或广播' },
        { line: 'fail', text: '入端口停用' },
        { tone: 'green', text: '端口启用' },
        { tone: 'red', text: '端口停用' },
      ]),
      controls,
      readouts: [
        {
          k: 'last',
          label: '最近一步',
          value: describe(m.last),
          tone: !last ? 'gray' : last.delivered ? (last.mode === 'unicast' ? 'green' : 'amber') : 'red',
        },
        { k: 'fdb', label: 'FDB 表项', value: `${rows.length} 条`, tone: 'gray' },
        {
          k: 'cnt',
          label: '端口 rx/tx（进/出网桥）',
          value: HOSTS.map((x) => `${PORT[x]} ${m.cnt[x].rx}/${m.cnt[x].tx}`).join(' · '),
          tone: 'gray',
        },
      ],
      extra: R.projected && R.ctx.lessonStep === 0 ? null : table,
      boundary:
        '发一帧，看网桥怎样学习源 MAC，再单播或泛洪。停用端口会清除这个端口的动态表项。模型不含 STP、VLAN 过滤、老化计时与 hairpin，MAC 采用本地管理地址示例。',
    };
  },
};
