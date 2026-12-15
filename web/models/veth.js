// veth pair 模型：两端分处两个 netns，链路状态与地址决定一次 ping 在哪里停下，以及双向计数。
import { oneOf, legend, matchFocus } from './core.js';

export function vethModel(p) {
  const addrB = p.addrB === 'same' ? '192.0.2.2/24' : '198.51.100.2/24';
  const stA = p.linkA === 'down' ? 'DOWN' : p.linkB === 'down' ? 'NO-CARRIER' : 'UP';
  const stB = p.linkB === 'down' ? 'DOWN' : p.linkA === 'down' ? 'NO-CARRIER' : 'UP';
  let stop;
  let result;
  let counters;
  if (p.linkA === 'down') {
    stop = 'route';
    result = 'connect: Network is unreachable（A 端已停用，直连路由随之移除）';
    counters = { atx: 0, arx: 0, btx: 0, brx: 0 };
  } else if (p.linkB === 'down') {
    stop = 'cable';
    result = '1 发 0 收。对端已停用，A 端显示 NO-CARRIER，无法把报文交给对端';
    counters = { atx: 0, arx: 0, btx: 0, brx: 0 };
  } else if (p.addrB === 'other') {
    stop = 'peer';
    result = '1 发 0 收。ARP 请求到了 B，但 B 没有 192.0.2.2，未作回复';
    counters = { atx: 1, arx: 0, btx: 0, brx: 1 };
  } else {
    stop = '';
    result = '1 发 1 收，ARP 和 ICMP 各往返一次';
    counters = { atx: 2, arx: 2, btx: 2, brx: 2 };
  }
  return { addrA: '192.0.2.1/24', addrB, stA, stB, stop, ok: !stop, result, counters };
}

function drawBridged(R, variant, m) {
  const g = R.kit(variant);
  const wide = variant === 'w';
  const names = ['peer-a', 'host-a', 'br-lab', 'host-b', 'peer-b'];
  const knownLinks = !R.projected || R.frame.linksKnown;
  const countKnown = !R.projected || R.frame.countersKnown;
  const resultKnown = !R.projected || R.frame.resultKnown;
  const status = [
    R.params.linkA === 'up' ? 'UP' : 'NO-CARRIER',
    R.params.linkA === 'up' ? 'UP' : 'DOWN',
    '网桥',
    R.params.linkB === 'up' ? 'UP' : 'DOWN',
    R.params.linkB === 'up' ? 'UP' : 'NO-CARRIER',
  ];
  const kids = [];
  names.forEach((name, i) => {
    const x = wide ? 8 + i * 172 : 60;
    const y = wide ? 56 : 10 + i * 94;
    const failed = i !== 2 && status[i] !== 'UP';
    const sub = [
      i === 0 ? m.addrA : i === 4 ? m.addrB : i === 2 ? '连接两对 veth' : '外层私有 netns',
      knownLinks ? status[i] : '链路还没查',
    ];
    if (countKnown && i !== 2) {
      const a = i < 2;
      sub.push(`ΔRX ${a ? m.counters.arx : m.counters.brx} · ΔTX ${a ? m.counters.atx : m.counters.btx}`);
    }
    kids.push(
      g.box(x, y, wide ? 156 : 210, 76, {
        title: name,
        sub,
        tone: i === 2 ? 'purple' : !knownLinks ? 'unknown' : failed ? 'red' : 'green',
        lh: 17,
      })
    );
    if (i > 0) {
      const kind = !knownLinks ? 'view' : m.ok ? 'forward' : i >= 3 ? 'fail' : 'forward';
      kids.push(
        g.arrow(wide ? `M${x - 16} ${y + 38}h12` : `M165 ${y - 18}v14`, kind, {
          noHead: !resultKnown,
          both: resultKnown && m.ok,
        })
      );
    }
  });
  const result = !resultKnown ? '请求还没查' : R.projected && !m.ok ? '1 发 0 收 · host-b 已停用' : m.result;
  kids.push(
    g.text(
      wide ? 430 : 165,
      wide ? 30 : 488,
      wide ? result : !resultKnown ? '请求还没查' : m.ok ? '1 发 1 收' : '1 发 0 收 · host-b DOWN',
      { anchor: 'middle', cls: 'ka-model-t-note' }
    )
  );
  return g.root(
    wide ? 860 : 330,
    wide ? 146 : 502,
    `两对 veth 经 br-lab 相连，路径为 peer-a → host-a → br-lab → host-b → peer-b。${result}。`,
    kids
  );
}

function draw(R, variant, m) {
  const g = R.kit(variant);
  const hot = matchFocus(R.item, R.ctx.focus, {
    a: ['veth-a', 'ns-a', '左', 'left', 'ping'],
    b: ['veth-b', 'ns-b', '右', 'right'],
    cable: ['pair', '成对', 'peer', '链路'],
  });
  const c = m.counters;
  const toneOf = (st) => (st === 'UP' ? 'green' : 'red');
  const label = `veth pair：veth-a ${m.stA}，veth-b ${m.stB}，B 地址 ${m.addrB}；${m.result}`;
  if (variant === 'w') {
    const kids = [
      g.zone(8, 40, 300, 200, 'netns A', { tone: 'blue' }),
      g.zone(552, 40, 300, 200, 'netns B', { tone: 'green' }),
      g.box(24, 108, 120, 76, { tone: 'blue', title: 'ping', sub: ['192.0.2.2'], mono: true }),
      g.box(168, 102, 128, 88, {
        tone: toneOf(m.stA),
        title: 'veth-a',
        sub: [m.addrA, m.stA, `ΔTX ${c.atx} · ΔRX ${c.arx}`],
        mono: true,
        hot: hot === 'a',
        lh: 18,
      }),
      g.box(564, 102, 128, 88, {
        tone: toneOf(m.stB),
        title: 'veth-b',
        sub: [m.addrB, m.stB, `ΔTX ${c.btx} · ΔRX ${c.brx}`],
        mono: true,
        hot: hot === 'b',
        lh: 18,
      }),
      g.box(716, 108, 120, 76, {
        tone: m.stop === 'peer' ? 'amber' : 'green',
        title: '协议栈',
        sub: [m.stop === 'peer' ? '无目标地址' : '应答 ARP/ICMP'],
      }),
      g.arrow('M296 146H560', 'muted', { noHead: true }),
      g.text(428, 138, 'veth pair：一端进，另一端出', { anchor: 'middle', cls: 'ka-model-t-edge' }),
    ];
    kids[kids.length - 2].classList.add(hot === 'cable' ? 'ka-model-cable-hot' : 'ka-model-cable');
    // 去程
    const reqStop = { route: 156, cable: 428, peer: 776 }[m.stop];
    if (m.stop === 'route') {
      kids.push(g.arrow('M84 106V86H150', 'fail', { label: '去程', lx: 120, ly: 78 }));
      kids.push(g.cross(156, 86, 7));
      kids.push(g.arrow('M170 86H776V104', 'muted', {}));
    } else if (m.stop === 'cable') {
      kids.push(g.arrow('M84 106V86H420', 'forward', { label: '去程：ARP 请求', lx: 250, ly: 78 }));
      kids.push(g.cross(reqStop, 86, 7));
      kids.push(g.arrow('M438 86H776V104', 'muted', {}));
    } else {
      kids.push(
        g.arrow('M84 106V86H776V104', 'forward', { label: '去程：ARP 请求 → ICMP echo', lx: 428, ly: 78 })
      );
    }
    // 回程
    if (m.ok)
      kids.push(
        g.arrow('M776 184V206H84V188', 'return', { label: '回程：ARP 应答 → ICMP reply', lx: 428, ly: 226 })
      );
    else {
      if (m.stop === 'peer') kids.push(g.cross(776, 206, 7));
      kids.push(g.arrow('M776 184V206H84V188', 'muted', { label: '无回程', lx: 428, ly: 226 }));
    }
    return g.root(860, 250, label, kids);
  }
  const kids = [
    g.zone(6, 6, 318, 116, 'netns A', { tone: 'blue' }),
    g.zone(6, 252, 318, 116, 'netns B', { tone: 'green' }),
    g.box(18, 32, 104, 78, { tone: 'blue', title: 'ping', sub: ['192.0.2.2'], mono: true }),
    g.box(150, 28, 162, 84, {
      tone: toneOf(m.stA),
      title: 'veth-a',
      sub: [m.addrA, m.stA, `ΔTX ${c.atx} · ΔRX ${c.arx}`],
      mono: true,
      hot: hot === 'a',
      lh: 17,
    }),
    g.box(150, 270, 162, 84, {
      tone: toneOf(m.stB),
      title: 'veth-b',
      sub: [m.addrB, m.stB, `ΔTX ${c.btx} · ΔRX ${c.brx}`],
      mono: true,
      hot: hot === 'b',
      lh: 17,
    }),
    g.box(18, 274, 104, 78, {
      tone: m.stop === 'peer' ? 'amber' : 'green',
      title: '协议栈',
      sub: [m.stop === 'peer' ? '无目标地址' : '应答'],
    }),
  ];
  const cable = g.arrow('M231 112V270', 'muted', { noHead: true });
  cable.classList.add(hot === 'cable' ? 'ka-model-cable-hot' : 'ka-model-cable');
  kids.push(cable);
  kids.push(g.text(238, 196, 'veth pair', { cls: 'ka-model-t-edge' }));
  // 去程沿右侧，回程沿左侧
  if (m.stop === 'route') {
    kids.push(g.arrow('M122 70H138', 'fail', {}));
    kids.push(g.cross(142, 70, 5));
  } else if (m.stop === 'cable') {
    kids.push(g.arrow('M318 112V180', 'forward', {}));
    kids.push(g.cross(318, 190, 6));
  } else kids.push(g.arrow('M318 112V266', 'forward', { label: '去程', lx: 312, ly: 160, anchor: 'end' }));
  if (m.ok) kids.push(g.arrow('M70 274V112', 'return', { label: '回程', lx: 78, ly: 196, anchor: 'start' }));
  else {
    if (m.stop === 'peer') kids.push(g.cross(70, 262, 6));
    kids.push(g.arrow('M70 252V112', 'muted', { label: '无回程', lx: 78, ly: 196, anchor: 'start' }));
  }
  return g.root(330, 376, label, kids);
}

export default {
  kind: 'veth',
  title: 'veth pair 两端',
  ids: ['veth-pair'],
  previewLabels: [
    'netns A',
    'netns B',
    'veth-a',
    'veth-b',
    'ping',
    '协议栈',
    'veth pair',
    'veth pair：一端进，另一端出',
  ],
  schema() {
    return { linkA: oneOf('up', 'down'), linkB: oneOf('up', 'down'), addrB: oneOf('same', 'other') };
  },
  defaults() {
    return { linkA: 'up', linkB: 'up', addrB: 'same' };
  },
  lessonFrame(index, item) {
    const step = item.steps?.[index];
    if (!step || index > 4) return null;
    return {
      values: { linkA: 'up', linkB: index === 3 ? 'down' : 'up', addrB: 'same' },
      bridged: true,
      linksKnown: index >= 1,
      countersKnown: index === 2,
      resultKnown: index >= 2,
      schematic: false,
      caption: [
        '先认清接口，两对 veth 通过 br-lab 相连。这一步还没读回链路状态和请求结果。',
        '已核对出接口和直连路由，图中显示的是查到的地址与状态。这一步还没有执行 ping。',
        '请求成功时，四个接口各有 ΔRX=2、ΔTX=2，包含 ARP 和 ICMP。箭头只标路径，不还原逐包时序。',
        '只关闭 host-b 后，请求变为 1 发 0 收。图里对端失载只作机制示意，这一步没有各接口的失败计数。',
        '重新打开 host-b 后，请求恢复为 1 发 1 收。这一步没有新的接口计数，hostLinksEqual 用来核对退出后的清理结果。',
      ][index],
      readouts: [
        [
          ['左侧 veth', 'peer-a ↔ host-a'],
          ['右侧 veth', 'host-b ↔ peer-b'],
          ['连接', 'host-a / host-b 接入 br-lab'],
        ],
        [
          ['出接口', 'peer-a'],
          ['网关', '无'],
          ['桥端口', 'host-a、host-b'],
        ],
        [
          ['ping', '1 发 1 收'],
          ['四个接口增量', '各 ΔRX=2、ΔTX=2'],
        ],
        [
          ['host-b 配置状态', 'DOWN'],
          ['ping', '1 发 0 收，rc=1'],
        ],
        [
          ['host-b 配置状态', 'UP'],
          ['ping', '1 发 1 收，rc=0'],
          ['退出后宿主链路', '与起点一致'],
        ],
      ][index].map(([label, value], i) => ({ k: `observation-${i}`, label, value, tone: 'blue' })),
    };
  },
  compute: vethModel,
  say(p, m) {
    return m.result;
  },
  render(R) {
    const m = R.state;
    return {
      wide: R.frame?.bridged ? drawBridged(R, 'w', m) : draw(R, 'w', m),
      narrow: R.frame?.bridged ? drawBridged(R, 'n', m) : draw(R, 'n', m),
      legend: legend([
        { line: 'forward', text: '去程（A → B）' },
        { line: 'return', text: '回程（B → A）' },
        { line: 'fail', text: '报文在此停止' },
        { line: 'muted', text: '未发生' },
        { tone: 'green', text: '端口 UP' },
        { tone: 'red', text: 'DOWN 或 NO-CARRIER' },
      ]),
      controls: [
        R.seg('linkA', R.frame?.bridged ? 'host-a 链路' : 'veth-a 链路', [
          { v: 'up', t: 'up' },
          { v: 'down', t: 'down' },
        ]),
        R.seg('linkB', R.frame?.bridged ? 'host-b 链路' : 'veth-b 链路', [
          { v: 'up', t: 'up' },
          { v: 'down', t: 'down' },
        ]),
        R.seg('addrB', R.frame?.bridged ? 'peer-b 地址' : 'veth-b 地址', [
          { v: 'same', t: '192.0.2.2/24' },
          { v: 'other', t: '198.51.100.2/24' },
        ]),
      ],
      readouts: [
        { k: 'res', label: 'ping -c 1 -W 1 192.0.2.2', value: m.result, tone: m.ok ? 'green' : 'red' },
        {
          k: 'a',
          label: 'veth-a 状态与计数',
          value: `${m.stA} · ΔTX ${m.counters.atx} ΔRX ${m.counters.arx}`,
          tone: m.stA === 'UP' ? 'green' : 'red',
        },
        {
          k: 'b',
          label: 'veth-b 状态与计数',
          value: `${m.stB} · ΔTX ${m.counters.btx} ΔRX ${m.counters.brx}`,
          tone: m.stB === 'UP' ? 'green' : 'red',
        },
      ],
      boundary:
        '这里从空 ARP 缓存开始，只做一次 ping，等待 1 秒。计数包含 ARP，与实测桥接链路每端 ΔRX=2、ΔTX=2 的统计口径相同。停用端口后的丢弃计数随内核版本不同，模型只记成功收发。地址采用文档保留网段。',
    };
  },
};
