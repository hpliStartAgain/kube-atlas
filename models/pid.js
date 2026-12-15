// PID Namespace 与 procfs 视角模型。
// 进程身份由所在 PID Namespace 决定；/proc 挂载只决定「从哪个空间看」，重挂不会改变进程编号。
import { h, s, oneOf, legend, matchFocus } from './core.js';
import { device } from '../ui/devices.js';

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
  const wide = variant === 'w';
  const hot = matchFocus(R.item, R.ctx.focus, FOCUS);
  const unmounted = R.projected && R.frame.unmounted;
  const procUnknown = R.projected && R.frame.procUnknown;
  const processName = R.projected && R.frame.processName ? R.frame.processName : 'python3';
  const psLines = m.ps.map((line) => line.replace('python3', processName));
  const label = `PID 视角：目标进程${m.targetGone ? '已退出' : `在${m.inNew ? '新' : '宿主'} PID Namespace，getpid=${m.nsPid}`}；${unmounted ? '/proc 已卸载' : procUnknown ? 'procfs 视角尚未观察' : `/proc 属于${m.procOwner === 'new' ? '新' : '宿主'}空间，/proc/self=${m.selfView}（外层编号为示例）`}。`;
  const kids = [];
  const instrument = (kind, key, x, y, size, dim = false) => {
    const svg = device(kind, `${R.pfx}-${variant}-${key}`);
    svg.setAttribute('x', x - size / 2);
    svg.setAttribute('y', y - size * 0.66);
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    const node = s('g', {
      class: `ka-pid-device${hot === key ? ' ka-model-hot' : ''}${dim ? ' ka-model-dim' : ''}`,
    });
    node.append(svg);
    return node;
  };
  const outer = { x: 6, y: 6, w: wide ? 556 : 318, h: 330 };
  kids.push(
    s('rect', { x: outer.x, y: outer.y, width: outer.w, height: outer.h, rx: 14, class: 'ka-pid-boundary' })
  );
  // Dots sit within the PID boundary; neither their color nor the device implies evidence.
  for (let x = 23; x < outer.w; x += 19)
    for (let y = 48; y < outer.h - 8; y += 19)
      kids.push(s('circle', { cx: x, cy: y, r: 0.7, class: 'ka-pid-dots' }));
  kids.push(g.text(22, 30, '宿主 PID Namespace', { cls: 'ka-model-t-zone' }));
  const inner = wide ? { x: 238, y: 68, w: 306, h: 250 } : { x: 18, y: 134, w: 294, h: 184 };
  kids.push(
    s('rect', {
      x: inner.x,
      y: inner.y,
      width: inner.w,
      height: inner.h,
      rx: 11,
      class: m.newNs ? 'ka-pid-inner' : 'ka-pid-boundary ka-model-dash',
    })
  );
  kids.push(
    g.text(inner.x + 14, inner.y + 24, m.newNs ? '新 PID Namespace' : '新 PID Namespace（未创建）', {
      cls: 'ka-model-t-zone',
    })
  );
  const ux = wide ? 110 : 76,
    uy = wide ? 130 : 82;
  kids.push(instrument('terminal', 'unshare', ux, uy, wide ? 142 : 96));
  kids.push(
    g.text(wide ? ux : 156, wide ? 191 : 66, 'unshare', {
      anchor: wide ? 'middle' : 'start',
      cls: 'ka-model-t-title ka-pid-secondary',
    })
  );
  kids.push(
    g.text(wide ? ux : 156, wide ? 213 : 88, wide ? `宿主 PID ${UNSHARE}` : `PID ${UNSHARE}`, {
      anchor: wide ? 'middle' : 'start',
      cls: 'ka-model-t-sub',
    })
  );
  if (!m.inNew) {
    const x = wide ? 110 : 247,
      y = wide ? 266 : 92;
    kids.push(instrument('threads', 'target', x, y, wide ? 80 : 58));
    kids.push(
      g.text(wide ? x : 247, wide ? 298 : 125, processName, { anchor: 'middle', cls: 'ka-model-t-sub' })
    );
    kids.push(g.arrow(wide ? 'M110 219V230' : 'M211 79H230', 'control', {}));
  }
  if (m.inNew || m.newNs) {
    const x = wide ? 390 : 165,
      y = wide ? 162 : 218;
    const gone = m.inNew ? m.targetGone : m.exited;
    kids.push(instrument('threads', 'target', x, y, wide ? 154 : 116, gone));
    kids.push(
      g.text(x, wide ? 224 : 269, m.inNew ? `${processName}（目标进程）` : '首个子进程', {
        anchor: 'middle',
        cls: 'ka-model-t-title',
      })
    );
    kids.push(
      g.text(x, wide ? 252 : 295, gone ? '已退出' : 'PID 1', { anchor: 'middle', cls: 'ka-pid-primary' })
    );
    if (wide)
      kids.push(
        g.text(x, 278, m.inNew ? `宿主 PID ${TARGET}（同一进程）` : '目标进程仍在外层', {
          anchor: 'middle',
          cls: 'ka-model-t-sub',
        })
      );
    kids.push(
      g.arrow(wide ? (m.inNew ? 'M178 153H328' : 'M160 272H211V195H328') : 'M273 100V192H220', 'control', {
        label: 'fork',
        lx: wide ? 210 : 282,
        ly: wide ? 145 : 162,
        anchor: wide ? 'middle' : 'start',
      })
    );
  }
  const procTitle = unmounted
    ? '/proc（已卸载）'
    : procUnknown
      ? '/proc（待观察）'
      : p.proc === 'remount'
        ? '/proc（已重挂）'
        : '/proc（继承）';
  kids.push(instrument('folder', 'proc', wide ? 721 : 69, wide ? 98 : 399, wide ? 142 : 102, unmounted));
  kids.push(
    g.text(wide ? 721 : 141, wide ? 166 : 374, procTitle, {
      anchor: wide ? 'middle' : 'start',
      cls: 'ka-model-t-title ka-pid-secondary',
    })
  );
  const procLines = unmounted
    ? ['挂载已移除']
    : procUnknown
      ? ['视角待观察']
      : [
          m.procOwner === 'new' ? '视图：新 PID 空间' : '视图：宿主 PID 空间',
          p.mnt === 'private' ? '位于私有挂载空间' : '位于宿主挂载空间',
        ];
  kids.push(
    g.lines(wide ? 721 : 141, wide ? 188 : 397, procLines, {
      anchor: wide ? 'middle' : 'start',
      cls: 'ka-model-t-sub',
      gap: 20,
    })
  );
  if (!unmounted && !procUnknown)
    kids.push(
      g.arrow(
        wide
          ? m.procOwner === 'new'
            ? 'M658 88H608V156H548'
            : 'M658 88H608V30H454'
          : m.procOwner === 'new'
            ? 'M70 351V324'
            : 'M15 370H2V33H8',
        'view',
        {
          label: '反映',
          lx: wide ? 601 : m.procOwner === 'new' ? 80 : 17,
          ly: wide ? (m.procOwner === 'new' ? 145 : 58) : 348,
          anchor: 'start',
        }
      )
    );
  const termY = wide ? 228 : 456,
    termX = wide ? 594 : 6,
    termW = wide ? 254 : 318;
  const term = g.box(termX, termY, termW, 120, { tone: 'ink', cls: 'ka-model-term' });
  term.append(
    g.lines(
      termX + 14,
      termY + 22,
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
  kids.push(term);
  if (m.hostAffected)
    kids.push(
      g.text(wide ? 287 : 165, wide ? 359 : 600, '宿主 /proc 也被改变', {
        anchor: 'middle',
        cls: 'ka-model-t-bad',
      })
    );
  return g.root(wide ? 860 : 330, wide ? 370 : 610, label, kids);
}

export default {
  kind: 'pid',
  title: '同一个进程，两种 PID 视角',
  ids: ['pid-proc'],
  previewText: {
    '/proc（继承）': '/proc',
    '视图：宿主 PID 空间': '视图：待观察',
    位于私有挂载空间: '挂载空间：对照条件',
    '视图：宿主 PID 空间 · 位于私有挂载空间': '视图与挂载：待观察',
    'PID 1': 'PID：待观察',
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
      '第一步：子进程的 getpid() 返回 1。procfs 视角留到下一步观察，外层 PID 为示例编号。',
      '第二步：子进程已进入新 PID 空间，继承的 procfs 仍显示外层进程。外层 PID 和 ps 列表是说明机制的示例。',
      '第三步：另一组进程在私有挂载空间内重挂 procfs，getpid() 与 /proc/self 一致。外层编号为示例。',
      '第四步的历史反例：首个子进程成为 PID 1 后退出，bash 留在外层，后续 fork 返回 ENOMEM。编号为示例。',
      '第五步的历史 syscall 片段：子进程已挂好 procfs、尚未退出。图中只画 PID 与挂载关系。',
      '第六步清理后，受控工作负载已退出，procfs 已卸载。组为空、宿主挂载无残留要分别检查。',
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
        { v: 'inherit', t: '沿用原挂载' },
        { v: 'remount', t: '重新挂载' },
      ]),
      R.seg(
        'init',
        '新空间里的 PID 1',
        [
          { v: 'alive', t: '运行中' },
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
        label: 'ps 读取的进程',
        value: gone ? '—' : m.procOwner === 'new' ? '新空间的 2 个进程（示例）' : '宿主进程列表（示例）',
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
        h('b', { text: '实测对照' }),
        ' ',
        m.measured === 'inherit'
          ? '2026 年 12 月 15 日：getpid=1，procSelfEqualsGetpid=false，重挂前 NSpid 深度为 2。'
          : '2026 年 12 月 15 日：在私有挂载空间重挂 procfs 后 getpid=1，procSelfEqualsGetpid=true。'
      );
    }
    return {
      wide: draw(R, 'w', m),
      narrow: draw(R, 'n', m),
      legend: legend([
        { line: 'control', text: '进程创建（fork/exec）' },
        { line: 'view', text: '/proc 反映的 PID 空间' },
        { tone: 'blue', text: '新 PID 空间' },
        { tone: 'purple', text: 'procfs 挂载' },
        { tone: 'red', text: '进程退出或影响宿主' },
      ]),
      controls,
      readouts,
      extra,
      boundary:
        '宿主进程编号 4320、4321 为示例。这里只区分 PID 与挂载两类 Namespace。重挂 /proc 改变读取视角，进程身份不变。信号语义与孤儿进程回收未作模拟。',
    };
  },
};
