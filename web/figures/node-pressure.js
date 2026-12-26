// node-pressure：两个场景——（1）内存赛跑：默认 100 MiB、抬高 500 MiB 慢涨、500 MiB 遇 2 秒突增，对比水位线、kubelet 排队与内核 OOM 打分；（2）node-3 断电失联时间线：50 秒宽限摘流、300 秒容忍补建、通电清理。
// 实测时刻与读数取自课文 content/course/node-pressure.md。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  race: {
    label: '内存赛跑',
    steps: [
      {
        id: 'normal',
        title: '起点：可用 966 MiB，两边都没动手',
        short: '1. 起点：可用 966 MiB',
        avail: 966,
        th: 100,
        actor: 'none',
        taint: '',
        say: '五个 Pod 在 2.4 GiB 的 node-2 上跑着，硬阈值是默认的 100 MiB。kubelet 算出还有 966 MiB 可用，它和内核都没动手。over 每秒再多要 5 MiB。',
      },
      {
        id: 'oom100',
        title: '默认 100 MiB + 慢涨：227 MiB 撞内核底线，内核先杀 over',
        short: '2. 默认 100M：内核先杀 over',
        avail: 227,
        th: 100,
        actor: 'kernel1',
        taint: 'MemoryPressure=False',
        say: '默认硬阈值 100 MiB 时，over 涨到可用 227 MiB 就撞上内核底线（页表与保命水位未计入 kubelet 账本）。kubelet 未出手，内核先杀 over 并原地重启。',
      },
      {
        id: 'evict500',
        title: '抬到 500 MiB + 慢涨：481 MiB 触发 kubelet 排队请走 over',
        short: '3. 抬到 500M：kubelet 请走 over',
        avail: 481,
        rebound: 921,
        th: 500,
        actor: 'kubelet',
        taint: '污点 memory-pressure',
        say: '硬阈值抬到 500 MiB（平时少分 400 MiB）后，水位刚跌到 481 MiB，kubelet 按「超申请→优先级→超出量」排队，不问 PDB 请走 over；可用弹回 921 MiB，内核杀 0 个。',
      },
      {
        id: 'rush500',
        title: '抬到 500 MiB + 2 秒突增：巡查赶不上，内核先杀 vip 再杀 rush',
        short: '4. 2 秒突增：内核先杀 vip',
        avail: 0,
        read: '没赶上读数（前一次 909 MiB）',
        th: 500,
        actor: 'kernel2',
        taint: '10 秒巡查未到点',
        say: 'rush 每秒要 2000 MiB，不到 2 秒耗尽内存，kubelet 每 10 秒巡查赶不上。内核不看优先级，按「占比 + oom_score_adj」打分：第一次动手，vip 1287 分，rush 才 1164 分，先杀 vip；半秒后 rush 涨到 1470 分，才轮到它。',
      },
    ],
  },
  loss: {
    label: '断电失联时间线',
    steps: [
      {
        t: 0,
        clock: '10:22:46',
        title: '10:22:46 正常运转：每 10 秒续约，Service 3 个后端',
        short: '1. 10:22:46 正常（3 后端）',
        ready: 'Ready=True',
        taint: '无污点',
        ep: 3,
        fail: '全部 200',
        pods3: [{ n: 'fgcsr', s: 'ok' }, { n: 'loner', s: 'ok' }],
        pods2: [{ n: 'klv28', s: 'ok' }],
        pods1: [{ n: 'snd4p', s: 'ok' }],
        say: '三份 notes 分散在三台节点，另有无主 Pod loner 在 node-3，PDB 写着至少留 3 份。node-3 每 10 秒续一次租约，Service 3 个后端全部可接请求。',
      },
      {
        t: 1,
        clock: '10:22:50',
        title: '10:22:50 node-3 断电：租约停更，约 1/3 请求撞上超时',
        short: '2. 10:22:50 断电（1/3 超时）',
        ready: 'Ready=True（未察觉）',
        taint: '无污点',
        ep: 3,
        fail: '510 次里 12 次超时',
        pods3: [{ n: 'fgcsr', s: 'warn' }, { n: 'loner', s: 'warn' }],
        pods2: [{ n: 'klv28', s: 'ok' }],
        pods1: [{ n: 'snd4p', s: 'ok' }],
        say: '10:22:41 最后一次续约后，10:22:50 node-3 断电。接下来约 45 秒控制面尚未判失联，Service 仍把约三分之一流量发给死掉的 fgcsr，共超时 12 次。',
      },
      {
        t: 2,
        clock: '10:23:34',
        title: '10:23:34 断电后 44 秒：超 50 秒宽限，判 Unknown 并摘流',
        short: '3. 10:23:34 判失联并摘流',
        ready: 'Ready=Unknown',
        taint: 'unreachable 污点',
        ep: 2,
        fail: '10:23:35 后全通',
        pods3: [{ n: 'fgcsr[未就绪]', s: 'bad' }, { n: 'loner[未就绪]', s: 'bad' }],
        pods2: [{ n: 'klv28', s: 'ok' }],
        pods1: [{ n: 'snd4p', s: 'ok' }],
        say: '距最后续约 53 秒（超控制面默认 50 秒宽限，不是租约上的 40 秒），节点控制器判 node-3 为 Unknown、打上 unreachable 污点，Service 摘除 fgcsr，流量立刻恢复。',
      },
      {
        t: 3,
        clock: '10:28:35',
        title: '10:28:35 满 300 秒容忍：标「要删」，ReplicaSet 1 秒补 x7sb4',
        short: '4. 10:28:35 满 300s 补 x7sb4',
        ready: 'Ready=Unknown',
        taint: 'unreachable 污点',
        ep: 3,
        fail: '新副本 1 秒就绪',
        pods3: [{ n: 'fgcsr[要删]', s: 'gone' }, { n: 'loner[要删]', s: 'gone' }],
        pods2: [{ n: 'klv28', s: 'ok' }, { n: 'x7sb4 新补', s: 'route' }],
        pods1: [{ n: 'snd4p', s: 'ok' }],
        say: '污点满 300 秒容忍后，污点驱逐控制器不问 PDB 给两只旧 Pod 标上删除时间戳，ReplicaSet 1 秒在 node-2 补出 x7sb4；旧对象仍挂着等 node-3 确认。',
      },
      {
        t: 4,
        clock: '10:29:55',
        title: '10:29:55 通电回归：确认旧 Pod 已停，污点撤掉、loner 消失',
        short: '5. 10:29:55 通电清理完毕',
        ready: 'Ready=True',
        taint: '无污点',
        ep: 3,
        fail: '全部 200',
        pods3: [],
        pods2: [{ n: 'klv28', s: 'ok' }, { n: 'x7sb4', s: 'ok' }],
        pods1: [{ n: 'snd4p', s: 'ok' }],
        say: '10:29:31 通电，10:29:55 kubelet 回来确认旧进程已不在，两个挂着「要删」的对象消失、污点撤掉。无控制器管的 loner 永久消失，三份 notes 稳定运行。',
      },
    ],
  },
};

export const init = () => ({ mode: 'race', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'race';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css(
    'node-pressure',
    '.fig-node-pressure.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-node-pressure.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-node-pressure.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}',
  );
  let s = init();
  const f = frame(host, 'node-pressure', {
    label: '节点内存压力赛跑与断电失联时间线',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('场景', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'race', (m) => {
    s.mode = m;
    s.step = 0;
    f.say(view(s).say);
    draw(true);
  });
  const bNext = f.btn('下一步', () => {
    const v = view(s);
    if (!v.done) {
      s.step++;
      f.say(view(s).say);
      draw(true);
    }
  });
  const bReset = f.btn('重来', () => {
    s.step = 0;
    f.say(view(s).say);
    draw(false);
  });

  function racePods(v) {
    if (v.id === 'normal') {
      return [
        { n: 'over', m: '200→涨 / 申100', st: 'route', tag: '普通' },
        { n: 'quiet', m: '几M / 申0', st: 'ok', tag: '普通' },
        { n: 'vip', m: '750 / 申50', st: 'ok', tag: '优先1000' },
        { n: 'keep', m: '150 / 申200', st: 'ok', tag: '未超' },
        { n: 'within', m: '100 / 申200', st: 'ok', tag: '未超' },
      ];
    }
    if (v.id === 'oom100') {
      return [
        { n: 'over', m: '1016M · adj 960', st: 'bad', tag: '内核先杀→重启1' },
        { n: 'vip', m: '750M · adj 980', st: 'ok', tag: '存活' },
        { n: 'quiet', m: '几M · adj 1000', st: 'ok', tag: '存活' },
        { n: 'keep', m: '150M · adj -997', st: 'ok', tag: '存活' },
        { n: 'within', m: '100M · adj 919', st: 'ok', tag: '存活' },
      ];
    }
    if (v.id === 'evict500') {
      return [
        { n: '1. over', m: '超270M · 优先0', st: 'bad', tag: 'Evicted(不问PDB)' },
        { n: '2. quiet', m: '超几M · 优先0', st: 'warn', tag: '排第2 未动' },
        { n: '3. vip', m: '超700M · 优先1000', st: 'ok', tag: '高优先 保住' },
        { n: '4. keep', m: '未超申请', st: 'ok', tag: '后半截' },
        { n: '5. within', m: '未超申请', st: 'ok', tag: '后半截' },
      ];
    }
    return [
      { n: '先杀 vip', m: '307‰+980=1287', st: 'bad', tag: '优先1000→重启1' },
      { n: '再杀 rush', m: '先1164→后1470', st: 'bad', tag: '半秒以后' },
      { n: 'quiet', m: '几M · adj 1000', st: 'ok', tag: '存活' },
      { n: 'keep', m: '150M · adj -997', st: 'ok', tag: '存活' },
      { n: 'within', m: '100M · adj 919', st: 'ok', tag: '存活' },
    ];
  }

  function drawRace(W, N, v) {
    const col = v.actor === 'kubelet' ? 'var(--ok)' : v.actor === 'none' ? 'var(--route)' : 'var(--bad)';
    let o = txt(0, 20, N ? v.short : v.title, 'h', { f: col, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const pods = racePods(v);
    const maxAvail = 1200;
    const pct = (a) => Math.max(0.04, Math.min(1, a / maxAvail));

    if (N) {
      // 窄屏（< 960）：上 水平内存水位槽 -> 中 两位选手状态 -> 下 5 个 Pod 排队列表
      const yTank = 54, hTank = 42, x0 = 4, wT = W - 8;
      const usedW = Math.round(wT * (1 - pct(v.avail)));
      o += txt(x0, yTank - 12, v.rebound ? `跌到 ${v.avail} MiB → 弹回 ${v.rebound} MiB` : v.read || `可用 ${v.avail} MiB（node-2 共 2453 MiB）`, 'm', { f: col, w: 600, z: 11 });
      o += `<rect x="${x0}" y="${yTank}" width="${wT}" height="${hTank}" rx="4" fill="var(--sea)" stroke="var(--rule)"/>`;
      o += `<rect data-hot x="${x0}" y="${yTank}" width="${usedW}" height="${hTank}" rx="4" fill="${v.actor === 'none' ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${col}" stroke-width="1.5"/>`;

      // 三条竖线：从右往左量可用内存（右端=0 可用）
      const xAt = (mb) => x0 + Math.round(wT * (1 - pct(mb)));
      const x500 = xAt(500), xCliff = xAt(227), x100 = xAt(100);
      if (v.th === 500) {
        o += `<line x1="${x500}" y1="${yTank - 4}" x2="${x500}" y2="${yTank + hTank + 4}" stroke="var(--ok)" stroke-width="2" stroke-dasharray="4 3"/>`;
        o += txt(x500, yTank + hTank + 15, '500M线', 's', { a: 'middle', f: 'var(--ok)', w: 600, z: 9.5 });
      } else {
        o += `<line x1="${x100}" y1="${yTank - 4}" x2="${x100}" y2="${yTank + hTank + 4}" stroke="var(--ink-3)" stroke-width="1.8" stroke-dasharray="4 3"/>`;
        o += txt(x100, yTank + hTank + 15, '100M', 's', { a: 'end', f: 'var(--ink-2)', w: 600, z: 9.5 });
      }
      o += `<line x1="${xCliff}" y1="${yTank}" x2="${xCliff}" y2="${yTank + hTank}" stroke="var(--bad)" stroke-width="1.8"/>`;
      if (!v.read) o += txt(xCliff - 4, yTank - 12, '内核动手处', 's', { a: 'end', f: 'var(--bad)', z: 9.5 });

      // 中间两位选手并排
      const yAct = yTank + hTank + 28, g = 8, aw = Math.floor((W - g) / 2);
      const kHit = v.actor === 'kubelet', oHit = v.actor === 'kernel1' || v.actor === 'kernel2';
      const kText = kHit ? '出手：按 3 规则排队' : v.actor === 'kernel2' ? '10s 巡查未到点' : '未破线，不动';
      const oText = v.actor === 'kernel1' ? '出手：按分数杀 over' : v.actor === 'kernel2' ? '出手：连杀 vip 与 rush' : '空闲够，未触发';

      o += `<rect${kHit ? ' data-hot' : ''} x="0" y="${yAct}" width="${aw}" height="46" rx="4" fill="var(--sea)" stroke="${kHit ? 'var(--ok)' : 'var(--rule)'}" stroke-width="${kHit ? 2 : 1}"/>`;
      o += txt(10, yAct + 18, 'kubelet 驱逐', 's', { f: kHit ? 'var(--ok)' : 'var(--ink)', w: 600, z: 10.5 });
      o += txt(10, yAct + 36, kText, 's', { f: kHit ? 'var(--ok)' : 'var(--ink-2)', z: 9.5 });

      o += `<rect${oHit ? ' data-hot' : ''} x="${aw + g}" y="${yAct}" width="${aw}" height="46" rx="4" fill="var(--sea)" stroke="${oHit ? 'var(--bad)' : 'var(--rule)'}" stroke-width="${oHit ? 2 : 1}"/>`;
      o += txt(aw + g + 10, yAct + 18, '内核 OOM', 's', { f: oHit ? 'var(--bad)' : 'var(--ink)', w: 600, z: 10.5 });
      o += txt(aw + g + 10, yAct + 36, oText, 's', { f: oHit ? 'var(--bad)' : 'var(--ink-2)', z: 9.5 });

      // 下方 Pod 名单
      const yList = yAct + 58;
      o += txt(0, yList + 12, v.actor === 'kubelet' ? 'kubelet 排队名单（一次请走第 1 名）' : v.actor === 'kernel2' ? '内核 OOM 打分次序（不看 PriorityClass）' : 'node-2 上的五个 Pod', 's', { f: 'var(--ink-2)', w: 600, z: 10 });
      pods.forEach((p, i) => {
        const py = yList + 20 + i * 32;
        const pc = p.st === 'bad' ? 'bad' : p.st === 'warn' ? 'warn' : p.st === 'route' ? 'route' : 'ok';
        o += `<rect${p.st === 'bad' ? ' data-hot' : ''} x="0" y="${py}" width="${W}" height="26" rx="3" fill="${p.st === 'bad' ? 'var(--shoal)' : 'var(--sea)'}" stroke="var(--${pc})"${p.st === 'bad' ? ' stroke-width="1.6"' : ''}/>`;
        o += txt(8, py + 17, p.n, 'm', { f: `var(--${pc})`, w: 600, z: 10.5 });
        o += txt(Math.round(W * 0.34), py + 17, p.m, 's', { f: 'var(--ink-2)', z: 9.5 });
        o += txt(W - 8, py + 17, p.tag, 's', { a: 'end', f: `var(--${pc})`, w: 600, z: 9.5 });
      });

      f.draw(o, yList + 20 + pods.length * 32 + 8);
      return;
    }

    // 宽屏（>= 960）：左 竖向内存水位计 -> 中 赛跑通道（kubelet vs 内核） -> 右 Pod 队列与结果
    const y0 = 44, hBody = 258;
    const xT = 0, wT = Math.round(W * 0.24);
    const xMid = wT + Math.round(W * 0.04), wMid = Math.round(W * 0.28);
    const xR = xMid + wMid + Math.round(W * 0.04), wR = W - xR;

    // 左侧内存水位计（底部=0 可用，顶部=1200 可用，可用越少红色水位越高）
    const yGauge = y0 + 22, hGauge = hBody - 42;
    const yAt = (mb) => yGauge + Math.round(hGauge * (1 - pct(mb)));
    const yFill = yAt(v.avail);
    o += txt(xT, y0 + 12, 'node-2 可用内存水位', 's', { f: 'var(--ink-2)', w: 600, z: 11.5 });
    o += `<rect x="${xT}" y="${yGauge}" width="${wT}" height="${hGauge}" rx="4" fill="var(--sea)" stroke="var(--rule)"/>`;
    // 顶部空白=可用余量，底部实色=已逼近红线的填充水位
    o += `<rect data-hot x="${xT}" y="${yFill}" width="${wT}" height="${yGauge + hGauge - yFill}" rx="3" fill="${v.actor === 'none' ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${col}" stroke-width="1.6"/>`;

    // 红线标注
    const y500 = yAt(500), yCliff = yAt(227), y100 = yAt(100);
    o += `<line x1="${xT - 4}" y1="${y500}" x2="${xT + wT + 4}" y2="${y500}" stroke="${v.th === 500 ? 'var(--ok)' : 'var(--ink-3)'}" stroke-width="${v.th === 500 ? 2 : 1.2}" stroke-dasharray="5 3"/>`;
    o += txt(xT + wT - 6, y500 - 5, v.th === 500 ? '硬阈值 500 MiB（生效）' : '500 MiB 参考线', 's', { a: 'end', f: v.th === 500 ? 'var(--ok)' : 'var(--ink-3)', w: v.th === 500 ? 600 : 400, z: 10 });

    o += `<line x1="${xT - 4}" y1="${yCliff}" x2="${xT + wT + 4}" y2="${yCliff}" stroke="var(--bad)" stroke-width="1.8"/>`;
    o += txt(xT + wT - 6, yCliff - 5, '内核在这附近动手（227）', 's', { a: 'end', f: 'var(--bad)', w: 600, z: 10 });

    o += `<line x1="${xT - 4}" y1="${y100}" x2="${xT + wT + 4}" y2="${y100}" stroke="${v.th === 100 ? 'var(--warn)' : 'var(--ink-3)'}" stroke-width="${v.th === 100 ? 2 : 1.2}" stroke-dasharray="4 3"/>`;
    o += txt(xT + wT - 6, y100 + 13, v.actor === 'kernel1' ? '默认 100 MiB（未到）' : v.th === 100 ? '硬阈值 100 MiB（生效）' : '默认 100 MiB', 's', { a: 'end', f: v.th === 100 ? 'var(--warn)' : 'var(--ink-3)', z: 10 });

    // 当前水位读数
    o += txt(xT + 10, yGauge + 22, v.read || `当前可用：${v.avail} MiB`, 'm', { f: col, w: 600, z: 12.5 });
    if (v.rebound) {
      o += txt(xT + 10, yGauge + 42, `赶完弹回 → ${v.rebound} MiB`, 's', { f: 'var(--ok)', w: 600, z: 11 });
    } else if (v.actor === 'kernel1') {
      o += txt(xT + 10, yGauge + 42, '内核自用未计入账本', 's', { f: 'var(--bad)', z: 10.5 });
    } else if (v.actor === 'kernel2') {
      o += txt(xT + 10, yGauge + 42, 'rush <2 秒吃光余量', 's', { f: 'var(--bad)', z: 10.5 });
    }
    o += txt(xT, y0 + hBody - 4, v.taint || '状态正常，无污点', 's', { f: v.actor === 'kubelet' ? 'var(--warn)' : 'var(--ink-2)', z: 10.5 });

    // 中间赛跑通道：上 kubelet，下 内核 OOM
    const kHit = v.actor === 'kubelet', oHit = v.actor === 'kernel1' || v.actor === 'kernel2';
    o += txt(xMid, y0 + 12, '谁先动手', 's', { f: 'var(--ink-2)', w: 600, z: 11.5 });

    const yK = y0 + 26, hCard = 94;
    o += `<rect${kHit ? ' data-hot' : ''} x="${xMid}" y="${yK}" width="${wMid}" height="${hCard}" rx="5" fill="${kHit ? 'var(--shoal)' : 'var(--sea)'}" stroke="${kHit ? 'var(--ok)' : 'var(--rule)'}" stroke-width="${kHit ? 2.2 : 1.2}"/>`;
    o += txt(xMid + 12, yK + 22, 'kubelet 驱逐管理器', 'm', { f: kHit ? 'var(--ok)' : 'var(--ink)', w: 600, z: 12.5 });
    o += txt(xMid + 12, yK + 42, '每 10 秒看一次整机工作集', 's', { f: 'var(--ink-2)', z: 10.5 });
    o += txt(xMid + 12, yK + 60, '规则：超申请 → 优先级 → 超出量', 's', { f: 'var(--ink-2)', z: 10.5 });
    o += txt(
      xMid + 12,
      yK + 80,
      kHit ? '先到！请走第 1 名（不问 PDB）' : v.actor === 'kernel2' ? '落败：10 秒巡查还没到点' : '按兵不动（未跌破阈值）',
      's',
      { f: kHit ? 'var(--ok)' : 'var(--ink-3)', w: 600, z: 11 },
    );

    const yO = yK + hCard + 22;
    o += `<rect${oHit ? ' data-hot' : ''} x="${xMid}" y="${yO}" width="${wMid}" height="${hCard}" rx="5" fill="${oHit ? 'var(--shoal)' : 'var(--sea)'}" stroke="${oHit ? 'var(--bad)' : 'var(--rule)'}" stroke-width="${oHit ? 2.2 : 1.2}"/>`;
    o += txt(xMid + 12, yO + 22, 'Linux 内核 OOM 杀手', 'm', { f: oHit ? 'var(--bad)' : 'var(--ink)', w: 600, z: 12.5 });
    o += txt(xMid + 12, yO + 42, '分不出一页物理内存时当场出手', 's', { f: 'var(--ink-2)', z: 10.5 });
    o += txt(xMid + 12, yO + 60, '规则：内存占比 + oom_score_adj', 's', { f: 'var(--ink-2)', z: 10.5 });
    o += txt(
      xMid + 12,
      yO + 80,
      v.actor === 'kernel1' ? '先到！直接杀 over（原地重启）' : v.actor === 'kernel2' ? '先到！不看优先级，先杀 vip 再杀 rush' : '未触发（内核杀了 0 个）',
      's',
      { f: oHit ? 'var(--bad)' : 'var(--ink-3)', w: 600, z: 11 },
    );

    // 连接箭头：左水位 -> 中胜出者 -> 右 Pod 队列
    if (kHit) {
      o += `<line data-act x1="${xT + wT + 4}" y1="${y500}" x2="${xMid - 5}" y2="${yK + 47}" stroke="var(--ok)" stroke-width="2.2" marker-end="${f.arrow('ok')}"/>`;
      o += `<line data-act x1="${xMid + wMid + 4}" y1="${yK + 47}" x2="${xR - 5}" y2="${y0 + 46}" stroke="var(--ok)" stroke-width="2.2" marker-end="${f.arrow('ok')}"/>`;
    } else if (oHit) {
      o += `<line data-act x1="${xT + wT + 4}" y1="${yCliff}" x2="${xMid - 5}" y2="${yO + 47}" stroke="var(--bad)" stroke-width="2.2" marker-end="${f.arrow('bad')}"/>`;
      o += `<line data-act x1="${xMid + wMid + 4}" y1="${yO + 47}" x2="${xR - 5}" y2="${y0 + 46}" stroke="var(--bad)" stroke-width="2.2" marker-end="${f.arrow('bad')}"/>`;
      if (v.actor === 'kernel2') {
        o += `<line data-act x1="${xMid + wMid + 4}" y1="${yO + 58}" x2="${xR - 5}" y2="${y0 + 88}" stroke="var(--bad)" stroke-width="1.8" stroke-dasharray="4 3" marker-end="${f.arrow('bad')}"/>`;
      }
    }

    // 右侧 Pod 队列与命运
    const rTitle = v.actor === 'kubelet' ? 'kubelet 排出的驱逐次序' : v.actor === 'kernel2' ? '内核按分数连杀次序' : v.actor === 'kernel1' ? '内核选中分最高的进程' : 'node-2 上的五个 Pod';
    o += txt(xR, y0 + 12, rTitle, 's', { f: 'var(--ink-2)', w: 600, z: 11.5 });
    pods.forEach((p, i) => {
      const py = y0 + 26 + i * 44;
      const pc = p.st === 'bad' ? 'bad' : p.st === 'warn' ? 'warn' : p.st === 'route' ? 'route' : 'ok';
      const shift = p.st === 'bad' && v.actor === 'kubelet' ? 10 : 0;
      o += `<rect${p.st === 'bad' ? ' data-hot' : ''} x="${xR + shift}" y="${py}" width="${wR - shift}" height="36" rx="4" fill="${p.st === 'bad' ? 'var(--shoal)' : 'var(--sea)'}" stroke="var(--${pc})" stroke-width="${p.st === 'bad' ? 1.8 : 1.1}"${p.st === 'bad' && v.actor === 'kubelet' ? ' stroke-dasharray="5 3"' : ''}/>`;
      o += txt(xR + shift + 10, py + 22, p.n, 'm', { f: `var(--${pc})`, w: 600, z: 12 });
      o += txt(xR + shift + Math.round((wR - shift) * 0.34), py + 22, p.m, 's', { f: 'var(--ink-2)', z: 11 });
      o += txt(xR + wR - 10, py + 22, p.tag, 's', { a: 'end', f: `var(--${pc})`, w: 600, z: 11 });
    });

    f.draw(o, y0 + hBody + 8);
  }

  function drawLoss(W, N, v) {
    const col = v.t === 0 || v.t === 4 ? 'var(--ok)' : v.t === 3 ? 'var(--route)' : 'var(--bad)';
    let o = txt(0, 20, N ? v.short : v.title, 'h', { f: col, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // 顶部时间标尺：5 个实测节点
    const pts = [
      { lb: '22:46', sub: '正常' },
      { lb: '22:50', sub: '断电' },
      { lb: '23:34', sub: '+44s 摘流' },
      { lb: '28:35', sub: '+300s 补建' },
      { lb: '29:55', sub: '通电清场' },
    ];
    const xL = N ? 22 : 44, xR = W - (N ? 22 : 44), yBar = 52;
    const sx = (i) => xL + ((xR - xL) * i) / (pts.length - 1);

    o += `<line x1="${xL}" y1="${yBar}" x2="${xR}" y2="${yBar}" stroke="var(--rule)" stroke-width="2.5"/>`;
    if (v.t > 0) {
      o += `<line data-act x1="${xL}" y1="${yBar}" x2="${sx(v.t)}" y2="${yBar}" stroke="${col}" stroke-width="3"/>`;
    }
    // 两段关键等待标注
    o += txt((sx(1) + sx(2)) / 2, yBar - 12, N ? '50s宽限' : '失联宽限 ~50s', 's', { a: 'middle', f: v.t >= 2 ? 'var(--bad)' : 'var(--ink-3)', w: 600, z: N ? 9 : 10.5 });
    o += txt((sx(2) + sx(3)) / 2, yBar - 12, N ? '300s容忍' : 'NoExecute 容忍 300s', 's', { a: 'middle', f: v.t >= 3 ? 'var(--route)' : 'var(--ink-3)', w: 600, z: N ? 9 : 10.5 });

    pts.forEach((pt, i) => {
      const cx = sx(i), active = i === v.t, past = i < v.t;
      o += `<circle${active ? ' data-hot' : ''} cx="${cx}" cy="${yBar}" r="${active ? 6.5 : 4}" fill="${active ? col : past ? 'var(--ink)' : 'var(--rule)'}"/>`;
      o += txt(cx, yBar + 18, pt.lb, 's', { a: 'middle', f: active ? col : 'var(--ink-2)', w: active ? 600 : 400, z: N ? 9 : 10.5 });
      if (!N) o += txt(cx, yBar + 32, pt.sub, 's', { a: 'middle', f: active ? col : 'var(--ink-3)', z: 9.5 });
    });

    // 状态摘要条（Service 后端与业务流量）
    const yStat = N ? 84 : 102;
    const epCol = v.ep === 3 && v.t !== 1 ? 'var(--ok)' : v.t === 1 ? 'var(--bad)' : 'var(--warn)';
    o += `<rect data-hot x="0" y="${yStat}" width="${W}" height="${N ? 46 : 38}" rx="4" fill="var(--sea)" stroke="${epCol}" stroke-width="1.5"/>`;
    if (N) {
      o += txt(10, yStat + 18, `node-3：${v.ready} · ${v.taint}`, 's', { f: col, w: 600, z: 10 });
      o += txt(10, yStat + 36, `Service 可接请求 ${v.ep} 个 · ${v.fail}`, 's', { f: epCol, w: 600, z: 10 });
    } else {
      o += txt(14, yStat + 23, `node-3：${v.ready}  |  ${v.taint}`, 'm', { f: col, w: 600, z: 12 });
      o += txt(W - 14, yStat + 23, `Service 可接请求 ${v.ep} 个  |  ${v.fail}  |  PDB minAvailable=3（不拦）`, 's', { a: 'end', f: epCol, w: 600, z: 11.5 });
    }

    // 三台节点与 Pod 迁移
    const yNodes = yStat + (N ? 58 : 52), hNode = N ? 114 : 134, g = N ? 6 : 14;
    const nw = Math.floor((W - g * 2) / 3);
    const nodes = [
      { name: 'node-1', sub: 'Ready', warn: false, pods: v.pods1 },
      { name: 'node-2', sub: v.t >= 3 ? '补建落点' : 'Ready', warn: false, pods: v.pods2 },
      { name: 'node-3', sub: v.t === 0 || v.t === 4 ? 'Ready' : v.t === 1 ? '刚断电' : 'Unknown', warn: v.t >= 1 && v.t <= 3, pods: v.pods3 },
    ];
    nodes.forEach((nd, i) => {
      const nx = i * (nw + g);
      o += `<rect x="${nx}" y="${yNodes}" width="${nw}" height="${hNode}" rx="4" fill="var(--sea)" stroke="${nd.warn ? 'var(--bad)' : 'var(--rule)'}" stroke-width="${nd.warn ? 1.8 : 1.1}"${v.t >= 1 && v.t <= 3 && i === 2 ? ' stroke-dasharray="5 3"' : ''}/>`;
      o += txt(nx + nw / 2, yNodes + 18, nd.name, 'm', { a: 'middle', f: nd.warn ? 'var(--bad)' : 'var(--ink)', w: 600, z: N ? 11 : 12.5 });
      o += txt(nx + nw / 2, yNodes + 34, nd.sub, 's', { a: 'middle', f: nd.warn ? 'var(--bad)' : 'var(--ink-2)', z: N ? 9 : 10.5 });
      nd.pods.forEach((p, j) => {
        const py = yNodes + (N ? 44 : 48) + j * (N ? 32 : 38);
        const pc = p.s === 'ok' ? 'ok' : p.s === 'route' ? 'route' : p.s === 'warn' ? 'warn' : 'bad';
        o += `<rect${p.s !== 'ok' ? ' data-hot' : ''} x="${nx + 8}" y="${py}" width="${nw - 16}" height="${N ? 25 : 30}" rx="3" fill="${p.s === 'gone' ? 'transparent' : 'var(--shoal)'}" stroke="var(--${pc})"${p.s === 'gone' ? ' stroke-dasharray="4 3"' : ''}/>`;
        o += txt(nx + nw / 2, py + (N ? 16 : 19), p.n, 's', { a: 'middle', f: `var(--${pc})`, w: 600, z: N ? 9 : 11 });
      });
      if (!nd.pods.length) {
        o += txt(nx + nw / 2, yNodes + (N ? 76 : 86), '旧 Pod 已清空', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 9.5 : 11 });
      }
    });

    f.draw(o, yNodes + hNode + 10);
  }

  function draw(hot) {
    const N = !f.wide;
    const W = f.W;
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });

    if (v.mode === 'race') drawRace(W, N, v);
    else drawLoss(W, N, v);

    if (hot) {
      f.svg.querySelectorAll('[data-hot],[data-act]').forEach((el) => {
        f.anim(el, [{ opacity: 0.25, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 380 });
      });
    }
  }

  draw(false);
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
