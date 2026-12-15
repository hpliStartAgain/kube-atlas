// PID Namespace 与 procfs 视角模型。
// 进程身份由所在 PID Namespace 决定；/proc 挂载只决定「从哪个空间看」，重挂不会改变进程编号。
import { h, oneOf, legend, matchFocus } from './core.js';

const UNSHARE = 4320;
const TARGET = 4321;

export function pidModel(p) {
  const newNs = p.pidns === 'new';
  const inNew = newNs && p.fork === 'yes';
  const exited = newNs && p.init === 'exited';
  const nsPid = inNew ? 1 : TARGET;
  // procfs 归属取挂载者（目标进程）当前所在的 PID Namespace。
  const procOwner = p.proc === 'remount' && inNew ? 'new' : 'host';
  const selfView = procOwner === 'new' ? nsPid : TARGET;
  const targetGone = exited && inNew;
  const hostAffected = p.proc === 'remount' && p.mnt === 'host';
  let nspid;
  if (!inNew) nspid = String(TARGET);
  else nspid = procOwner === 'host' ? `${TARGET} 1` : '1';
  const ps =
    procOwner === 'new'
      ? ['PID  CMD', '  1  python3', '  2  ps']
      : [
          'PID   CMD',
          '    1  systemd',
          '  812  sshd',
          `${UNSHARE}  unshare`,
          `${TARGET}  python3`,
          '  …   宿主其余进程',
        ];
  let forkResult = '正常';
  if (newNs && p.fork === 'no')
    forkResult = exited ? 'ENOMEM：新空间的 PID 1 已退出' : '子进程进入新空间，首个为 PID 1';
  if (targetGone) forkResult = '空间已终止：PID 1 退出，其余成员被 SIGKILL';
  return {
    newNs,
    inNew,
    exited,
    targetGone,
    nsPid,
    procOwner,
    selfView,
    selfMatches: !targetGone && selfView === nsPid,
    nspid,
    ps,
    hostAffected,
    forkResult,
    measured: newNs && p.fork === 'yes' && p.mnt === 'private' && p.init === 'alive' ? p.proc : '',
  };
}

const FOCUS = {
  proc: ['proc', '挂载', 'mount', 'ps'],
  target: ['pid 1', 'pid1', '子进程', 'python', '目标', 'getpid', 'init'],
  unshare: ['unshare', 'fork', '父'],
  ns: ['namespace', '命名空间', 'nspid', '空间'],
};

function draw(R, variant, m) {
  const g = R.kit(variant);
  const p = R.params;
  const hot = matchFocus(R.item, R.ctx.focus, FOCUS);
  const unmounted = R.projected && R.frame.unmounted;
  const procUnknown = R.projected && R.frame.procUnknown;
  const processName = R.projected && R.frame.processName ? R.frame.processName : 'python3';
  const psLines = m.ps.map((line) => line.replace('python3', processName));
  const label = `PID 视角：目标进程${m.targetGone ? '已退出' : `在${m.inNew ? '新' : '宿主'} PID Namespace，getpid=${m.nsPid}`}；${unmounted ? '/proc 已卸载' : procUnknown ? 'procfs 视角尚未观察' : `/proc 属于${m.procOwner === 'new' ? '新' : '宿主'}空间，/proc/self=${m.selfView}（外层编号为示例）`}。`;
  const targetSub = m.targetGone
    ? ['已退出']
    : [`本空间 PID ${m.nsPid}`, m.inNew ? `宿主 PID ${TARGET}（同一进程）` : '未进入新空间'];
  const procSub = unmounted
    ? ['挂载已移除']
    : procUnknown
      ? ['视角待观察']
      : [
          m.procOwner === 'new' ? '视图：新 PID 空间' : '视图：宿主 PID 空间',
          p.mnt === 'private' ? '位于私有挂载空间' : '位于宿主挂载空间',
        ];
  const procTone = m.hostAffected ? 'red' : 'purple';

  if (variant === 'w') {
    const kids = [
      g.zone(8, 8, 556, 284, '宿主 PID Namespace', { tone: 'gray', dash: false }),
      m.newNs
        ? g.zone(232, 40, 316, 160, '新 PID Namespace', { tone: 'green', dim: m.targetGone })
        : g.zone(232, 40, 316, 160, '新 PID Namespace（未创建）', { tone: 'unknown', dim: true }),
      g.box(28, 70, 176, 62, {
        tone: 'gray',
        title: 'unshare',
        sub: [`宿主 PID ${UNSHARE}`],
        hot: hot === 'unshare',
      }),
    ];
    if (m.inNew) {
      kids.push(
        g.box(256, 82, 270, 70, {
          tone: m.targetGone ? 'red' : 'green',
          title: `${processName}（目标进程）`,
          sub: targetSub,
          hot: hot === 'target',
        })
      );
      kids.push(g.arrow('M204 112H252', 'control', { label: 'fork', lx: 228, ly: 104 }));
    } else {
      kids.push(
        g.box(28, 172, 176, 70, {
          tone: 'blue',
          title: `${processName}（目标进程）`,
          sub: targetSub,
          hot: hot === 'target',
        })
      );
      kids.push(
        g.arrow(p.pidns === 'new' ? 'M116 132V168' : 'M116 132V168', 'control', {
          label: p.fork === 'no' ? 'exec（不 fork）' : 'fork',
          lx: 124,
          ly: 155,
          anchor: 'start',
        })
      );
      if (m.newNs) {
        kids.push(
          g.box(256, 82, 270, 70, {
            tone: m.exited ? 'red' : 'green',
            title: '目标进程的首个子进程',
            sub: m.exited ? ['已退出，空间内无 PID 1'] : ['本空间 PID 1'],
            hot: hot === 'target',
          })
        );
        kids.push(
          g.arrow('M204 207H226Q232 207 232 201V123Q232 117 238 117H252', 'control', {
            label: 'fork',
            lx: 214,
            ly: 198,
          })
        );
      }
    }
    // /proc 与 ps 视图
    kids.push(
      g.box(604, 30, 236, 74, {
        tone: procTone,
        title: unmounted
          ? '/proc（已卸载）'
          : procUnknown
            ? '/proc（待观察）'
            : p.proc === 'remount'
              ? '/proc（已重挂）'
              : '/proc（继承）',
        sub: procSub,
        hot: hot === 'proc',
      })
    );
    if (!unmounted && !procUnknown) {
      if (m.procOwner === 'new') kids.push(g.arrow('M604 67H552', 'view', { label: '反映', lx: 578, ly: 59 }));
      else kids.push(g.arrow('M604 90H586V262H568', 'view', { label: '反映', lx: 586, ly: 284 }));
    }
    const psG = g.box(604, 124, 236, 126, { tone: 'ink', title: '', sub: [], cls: 'ka-model-term' });
    psG.append(
      g.lines(
        618,
        146,
        unmounted
          ? ['挂载已移除', '受控工作负载已退出']
          : procUnknown
            ? ['ps：待观察']
            : m.targetGone
              ? ['ps：进程已退出']
              : psLines.slice(0, 6),
        {
          cls: 'ka-model-t-term',
          gap: 17,
        }
      )
    );
    kids.push(psG);
    kids.push(g.text(722, 270, 'ps 读取 /proc 得到的列表', { anchor: 'middle', cls: 'ka-model-t-note' }));
    if (m.hostAffected) {
      kids.push(g.cross(540, 262, 7));
      kids.push(g.text(526, 267, '宿主 /proc 也被改变', { anchor: 'end', cls: 'ka-model-t-bad' }));
    }
    return g.root(860, 300, label, kids);
  }

  const kids = [
    g.zone(6, 6, 318, 300, '宿主 PID Namespace', { tone: 'gray', dash: false }),
    m.newNs
      ? g.zone(18, 102, 294, 146, '新 PID Namespace', { tone: 'green', dim: m.targetGone })
      : g.zone(18, 102, 294, 146, '新 PID Namespace（未创建）', { tone: 'unknown', dim: true }),
    g.box(18, 32, 136, 58, { tone: 'gray', title: 'unshare', sub: [`PID ${UNSHARE}`], hot: hot === 'unshare' }),
  ];
  if (m.inNew) {
    kids.push(
      g.box(30, 132, 270, 66, {
        tone: m.targetGone ? 'red' : 'green',
        title: `${processName}（目标进程）`,
        sub: targetSub,
        hot: hot === 'target',
      })
    );
    kids.push(g.arrow('M154 61H244V128', 'control', { label: 'fork', lx: 200, ly: 53 }));
  } else {
    kids.push(
      g.box(176, 32, 136, 58, {
        tone: 'blue',
        title: processName,
        sub: [`PID ${TARGET}`],
        hot: hot === 'target',
      })
    );
    kids.push(g.arrow('M154 61H172', 'control', {}));
    if (m.newNs) {
      kids.push(
        g.box(30, 132, 270, 66, {
          tone: m.exited ? 'red' : 'green',
          title: '首个子进程',
          sub: m.exited ? ['已退出'] : ['本空间 PID 1'],
          hot: hot === 'target',
        })
      );
      kids.push(g.arrow('M244 90V128', 'control', { label: 'fork', lx: 252, ly: 114, anchor: 'start' }));
    }
  }
  kids.push(
    g.box(6, 322, 318, 62, {
      tone: procTone,
      title: unmounted
        ? '/proc（已卸载）'
        : procUnknown
          ? '/proc（待观察）'
          : p.proc === 'remount'
            ? '/proc（已重挂）'
            : '/proc（继承）',
      sub: [procSub.join(' · ')],
      hot: hot === 'proc',
    })
  );
  if (!unmounted && !procUnknown && m.procOwner === 'new')
    kids.push(g.arrow('M250 322V252', 'view', { label: '反映', lx: 258, ly: 290, anchor: 'start' }));
  else if (!unmounted && !procUnknown)
    kids.push(g.arrow('M80 322V262', 'view', { label: '反映宿主 PID 空间', lx: 90, ly: 290, anchor: 'start' }));
  const psG = g.box(6, 398, 318, 118, { tone: 'ink', title: '', sub: [], cls: 'ka-model-term' });
  psG.append(
    g.lines(
      20,
      420,
      unmounted
        ? ['挂载已移除', '受控工作负载已退出']
        : procUnknown
          ? ['ps：待观察']
          : m.targetGone
            ? ['ps：进程已退出']
            : psLines.slice(0, 6),
      { cls: 'ka-model-t-term', gap: 17 }
    )
  );
  kids.push(psG);
  if (m.hostAffected)
    kids.push(g.text(300, 296, '宿主 /proc 也被改变', { anchor: 'end', cls: 'ka-model-t-bad' }));
  return g.root(330, 524, label, kids);
}

export default {
  kind: 'pid',
  title: 'PID 身份与 procfs 视角',
  ids: ['pid-proc'],
  previewText: {
    '/proc（继承）': '/proc',
    '视图：宿主 PID 空间': '视图：待观察',
    位于私有挂载空间: '挂载空间：对照条件',
    '视图：宿主 PID 空间 · 位于私有挂载空间': '视图与挂载：待观察',
    '本空间 PID 1': '本空间 PID：待观察',
    '宿主 PID 4321（同一进程）': '外层 PID：示例',
    '宿主 PID 4320': '外层进程',
    'PID 4320': '外层进程',
    'PID  CMD': 'ps：待观察',
    'PID   CMD': 'ps：待观察',
    '    1  systemd': '进程编号：待观察',
    '  812  sshd': '进程列表：待观察',
    '4320  unshare': '',
    '4321  python3': '',
    '  …   宿主其余进程': '',
  },
  previewLabels: [
    '宿主 PID Namespace',
    '新 PID Namespace',
    'unshare',
    'python3（目标进程）',
    'fork',
    '反映',
    'ps 读取 /proc 得到的列表',
  ],
  schema() {
    return {
      pidns: oneOf('host', 'new'),
      fork: oneOf('yes', 'no'),
      mnt: oneOf('private', 'host'),
      proc: oneOf('inherit', 'remount'),
      init: oneOf('alive', 'exited'),
    };
  },
  defaults() {
    return { pidns: 'new', fork: 'yes', mnt: 'private', proc: 'inherit', init: 'alive' };
  },
  lessonFrame(index, item) {
    const step = item.steps?.[index];
    if (!step || index > 5) return null;
    const values = {
      pidns: 'new',
      fork: index === 3 ? 'no' : 'yes',
      mnt: index === 3 ? 'host' : 'private',
      proc: index === 2 || index >= 4 ? 'remount' : 'inherit',
      init: index === 3 || index === 5 ? 'exited' : 'alive',
    };
    const captions = [
      '编号采样点：隔离子进程 getpid=1；procfs 视角待后续观察。外层 PID 使用示例编号。',
      '旧 procfs 采样：进程在新 PID 空间，读取视角仍来自外层。外层 PID 与 ps 列表为机制示例。',
      '新 procfs 采样：私有挂载空间内重挂后，进程 PID 与 /proc/self 一致。外层编号为示例。',
      '历史反例：选取首个子进程退出后的时刻；bash 仍在外层，后续 fork 返回 ENOMEM。编号为示例。',
      '历史 syscall 顺序：选取子进程挂好 procfs 后、退出前的瞬间；图仅投影 PID 与挂载关系。',
      '清理终点：受控工作负载退出，procfs 已卸载；组为空与挂载无残留分别核对。',
    ];
    return {
      values,
      caption: captions[index],
      schematic: index === 4,
      procUnknown: index === 0,
      processName: index === 3 || index === 4 ? 'bash' : 'python3',
      unmounted: index === 5,
      readouts: [
        [
          ['getpid()', '1'],
          ['版本', 'Linux 5.14 / util-linux 2.37.4'],
        ],
        [
          ['getpid()', '1'],
          ['procSelfEqualsGetpid', 'false'],
          ['proc1SamePidNamespace', 'false'],
          ['NSpid 深度', '2'],
        ],
        [
          ['getpid()', '1'],
          ['procSelfEqualsGetpid', 'true'],
          ['proc1SamePidNamespace', 'true'],
        ],
        [
          ['bash PID', '外层编号'],
          ['首个子进程', '成为 PID 1 后退出'],
          ['后续 fork', 'ENOMEM'],
        ],
        [
          ['历史 syscall 顺序', 'unshare → clone → mount → sethostname'],
          ['procfs', '子进程内重挂'],
        ],
        [
          ['受控组为空', '两组均为 true'],
          ['宿主相关挂载', '0'],
        ],
      ][index].map(([label, value], i) => ({ k: `observation-${i}`, label, value, tone: 'blue' })),
    };
  },
  compute: pidModel,
  say(p, m) {
    if (m.targetGone) return '新空间的 PID 1 已退出';
    return `getpid=${m.nsPid}，/proc/self=${m.selfView}${m.selfMatches ? '，两者一致' : '，两者不一致'}`;
  },
  render(R) {
    const m = R.state;
    const p = R.params;
    const controls = [
      R.seg('pidns', 'PID Namespace', [
        { v: 'host', t: '沿用宿主' },
        { v: 'new', t: '新建' },
      ]),
      R.seg(
        'fork',
        'unshare 方式',
        [
          { v: 'yes', t: '--fork' },
          { v: 'no', t: '不加 --fork' },
        ],
        { disabled: p.pidns === 'host' }
      ),
      R.seg('mnt', '挂载空间', [
        { v: 'private', t: '私有' },
        { v: 'host', t: '共享宿主' },
      ]),
      R.seg('proc', '/proc', [
        { v: 'inherit', t: '继承' },
        { v: 'remount', t: '重新挂载' },
      ]),
      R.seg(
        'init',
        '新空间的 PID 1',
        [
          { v: 'alive', t: '运行' },
          { v: 'exited', t: '已退出' },
        ],
        { disabled: p.pidns === 'host' }
      ),
    ];
    const gone = m.targetGone;
    const readouts = [
      {
        k: 'getpid',
        label: 'getpid()',
        value: gone ? '进程已退出' : String(m.nsPid),
        tone: gone ? 'red' : m.inNew ? 'green' : 'blue',
      },
      {
        k: 'self',
        label: 'readlink /proc/self',
        value: gone ? '—' : String(m.selfView),
        tone: gone ? 'gray' : m.selfMatches ? 'green' : 'amber',
      },
      { k: 'nspid', label: 'NSpid（/proc/self/status）', value: gone ? '—' : m.nspid, tone: 'gray' },
      {
        k: 'ps',
        label: 'ps 可见',
        value: gone ? '—' : m.procOwner === 'new' ? '仅本空间 2 个进程' : '宿主全部进程',
        tone: gone ? 'gray' : m.procOwner === 'new' ? 'green' : 'amber',
      },
      {
        k: 'fork',
        label: '后续 fork()',
        value: m.forkResult,
        tone: /ENOMEM|终止/.test(m.forkResult) ? 'red' : 'gray',
      },
      {
        k: 'host',
        label: '宿主 /proc',
        value: m.hostAffected ? '被本次挂载改变' : '不受影响',
        tone: m.hostAffected ? 'red' : 'green',
      },
    ];
    let extra = null;
    if (m.measured && !R.projected) {
      extra = h(
        'p',
        { class: 'ka-model-anchor' },
        h('b', { text: '对应实测' }),
        ' ',
        m.measured === 'inherit'
          ? '2026-12-15 记录：getpid=1，procSelfEqualsGetpid=false，重挂前 NSpid 深度为 2。'
          : '2026-12-15 记录：在私有挂载空间重挂 procfs 后 getpid=1，procSelfEqualsGetpid=true。'
      );
    }
    return {
      wide: draw(R, 'w', m),
      narrow: draw(R, 'n', m),
      legend: legend([
        { line: 'control', text: '进程创建（fork/exec）' },
        { line: 'view', text: '/proc 反映的 PID 空间' },
        { tone: 'green', text: '新 PID 空间内' },
        { tone: 'purple', text: 'procfs 挂载' },
        { tone: 'red', text: '退出或波及宿主' },
      ]),
      controls,
      readouts,
      extra,
      boundary:
        '宿主进程编号 4320、4321 为示例。模型只区分 PID 与挂载两类 Namespace；重挂 /proc 只改变读取视角，不改变进程身份。未模拟信号语义与孤儿回收。',
    };
  },
};
