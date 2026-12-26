// stateful-identity：两个场景——（1）删掉 notes-0 后名字、域名与 PVC 跟着回来，对照 web 换随机新名；（2）node-3 失联的实测比例时间轴，展示 web 迅速补位而 notes-1 因旧进程仍在跑停在 Terminating。
// 所有时刻与 IP 取自课文 content/course/stateful-identity.md（02:42:53 断网至 02:45:04.9 重建就绪；实验已将驱逐等待由默认 300 秒缩为 10 秒）。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  del0: {
    label: '删掉 0 号',
    steps: [
      {
        stage: 0,
        name: '初始：notes-0 绑着固定域名和专属 PVC，web 则是随机名',
        short: '1. 初始：稳定身份 vs 随机名',
        say: 'notes-0 跑在 node-2（.71），通过 notes-0.notes 定位并挂着 data-notes-0（「我是 0 号」）。web-qz8f2 没有固定名字也没有专属盘。',
      },
      {
        stage: 1,
        name: '删除两个 Pod：notes-0 的域名槽位和 PVC 原地留守',
        short: '2. 删除 Pod：PVC 原地保留',
        say: '同时删掉 notes-0 和 web-qz8f2。两个 Pod 消失，但 data-notes-0 这张 PVC 和数据原封不动留在 node-2。',
      },
      {
        stage: 2,
        name: '重建完成：notes-0 接回同名、同盘、同数据，只换了 IP（.71 -> .72）',
        short: '3. 重建：身份和盘不变，只换 IP',
        say: '新起的仍是 notes-0，自动接回 data-notes-0 读出「我是 0 号」，唯一变化是 IP 从 .71 变成 .72；web 则补上全新随机名 kjllj。',
      },
    ],
  },
  lost: {
    label: 'node-3 失联',
    steps: [
      {
        cut: 52,
        name: '02:43:45（+52 秒）：node-3 失联变 NotReady，两 Pod 摘流',
        short: '1. 43:45 node-3 变 NotReady',
        say: '02:42:53 切断 node-3 与控制面通信。约 52 秒收不到心跳后，node-3 标记 NotReady，上面的 web 与 notes-1 变为未就绪。',
      },
      {
        cut: 65,
        name: '02:43:55（+10 秒驱逐）：web 在 node-2 立刻补位，notes-1 不补',
        short: '2. 43:55 web 补位，notes-1 卡住',
        say: '实验把驱逐等待由默认 300 秒缩成 10 秒。02:43:55 两 Pod 都被标记删除：web 1 秒后在 node-2 补出 ghlcz，notes-1 停在 Terminating。',
      },
      {
        cut: 102,
        name: '02:44:34：控制面以为在删，node-3 上进程 118493 其实还在跑',
        short: '3. 44:34 旧进程 118493 仍活着',
        say: '在 node-3 本机查看，notes-1 的进程 118493 已连续运行 2 分 17 秒。控制面分不清断电还是断网，此时另建 1 号会出现双写。',
      },
      {
        cut: 132,
        name: '02:44:53 恢复网络 -> 停旧进程 -> 02:45:04.9 新 notes-1 就绪',
        short: '4. 44:53 恢复后先停旧再建新',
        say: '网络恢复后，node-3 的 kubelet 收到删除命令停掉旧进程；确认旧对象消失后，控制器才建出新的 notes-1 并于 02:45:04.9 就绪。',
      },
    ],
  },
};

export const init = () => ({ mode: 'del0', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'del0';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

function textW(str, z) {
  return [...str].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e00 ? z : z * 0.64), 0);
}
function fitLabel(w, z, full, short = '') {
  if (full && textW(full, z) + 8 <= w) return full;
  if (short && textW(short, z) + 8 <= w) return short;
  return '';
}

export default function mount(host, ctx = {}) {
  css('stateful-identity', '.fig-stateful-identity.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-stateful-identity.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-stateful-identity.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'stateful-identity', {
    label: 'StatefulSet 删除 0 号重建与 node-3 失联实测时间线对比',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('场景', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'del0', (m) => {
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

  function drawDel0(W, N, v) {
    const stack = W < 840;
    const col = v.stage === 2 ? 'var(--ok)' : v.stage === 1 ? 'var(--bad)' : 'var(--route)';
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: col, z: N ? 13 : 15.5 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const gone = v.stage === 1;
    const rebuilt = v.stage === 2;

    if (stack) {
      let y = 38;
      o += `<rect x="2" y="${y}" width="${W - 4}" height="150" rx="4" fill="var(--sea)" stroke="var(--${rebuilt ? 'ok' : gone ? 'route' : 'ink-2'})" stroke-width="1.5"/>`;
      o += txt(12, y + 19, 'StatefulSet：notes-0', 'm', { w: 600, z: 12 });
      o += txt(W - 12, y + 19, rebuilt ? '只换 IP (.71->.72)' : gone ? 'Pod 已删，盘留着' : 'node-2', 's', { a: 'end', f: rebuilt ? 'var(--ok)' : 'var(--route)', w: 600, z: 9.5 });

      o += `<g${v.stage > 0 ? ' data-hot' : ''}>`;
      o += `<rect x="12" y="${y + 28}" width="${W - 24}" height="44" rx="3" fill="${gone ? 'var(--shoal)' : 'var(--route-wash)'}" stroke="var(--${gone ? 'bad' : 'ok'})"${gone ? ' stroke-dasharray="4 3"' : ''}/>`;
      o += txt(20, y + 46, gone ? 'Pod notes-0（已删除）' : rebuilt ? 'Pod notes-0（同名回归）' : 'Pod notes-0', 's', { f: gone ? 'var(--bad)' : 'var(--ink)', w: 600, z: 10.5 });
      o += txt(20, y + 63, gone ? '等待控制器按 0 号重建' : `DNS: notes-0.notes · IP: ${rebuilt ? '.72 (已变)' : '.71'}`, 's', { f: rebuilt ? 'var(--route)' : 'var(--ink-2)', w: rebuilt ? 600 : 400, z: 9.5 });
      o += `</g>`;

      if (!gone) {
        o += `<line x1="${W / 2}" y1="${y + 72}" x2="${W / 2}" y2="${y + 88}" stroke="var(--ok)" stroke-width="1.8" marker-end="${f.arrow('ok')}"/>`;
      }
      o += `<rect x="12" y="${y + 90}" width="${W - 24}" height="48" rx="3" fill="var(--shoal)" stroke="var(--ok)" stroke-width="1.6"/>`;
      o += txt(20, y + 109, 'PVC: data-notes-0（始终保留）', 's', { f: 'var(--ok)', w: 600, z: 10.5 });
      o += txt(20, y + 128, '内容：我是 0 号（归 0 号专用）', 's', { f: 'var(--ink)', z: 10 });

      y += 164;
      o += `<rect x="2" y="${y}" width="${W - 4}" height="82" rx="4" fill="var(--sea)" stroke="var(--rule)"/>`;
      o += txt(12, y + 19, '对照 Deployment：web', 'm', { w: 600, z: 12 });
      o += `<rect${v.stage > 0 ? ' data-hot' : ''} x="12" y="${y + 28}" width="${W - 24}" height="42" rx="3" fill="var(--shoal)" stroke="var(--${gone ? 'bad' : rebuilt ? 'route' : 'ink-2'})"${gone ? ' stroke-dasharray="4 3"' : ''}/>`;
      o += txt(20, y + 46, gone ? 'web-565c8655f-qz8f2（已删除）' : rebuilt ? 'web-565c8655f-kjllj（全新随机名）' : 'web-565c8655f-qz8f2', 's', { f: gone ? 'var(--bad)' : rebuilt ? 'var(--route)' : 'var(--ink)', w: 600, z: 10.5 });
      o += txt(20, y + 62, rebuilt ? '与旧 Pod 没有任何身份关联' : '无固定域名，无专属 PVC', 's', { f: 'var(--ink-2)', z: 9.5 });

      f.draw(o, y + 92);
      return;
    }

    const y1 = 42, h1 = 128;
    o += `<rect x="0" y="${y1}" width="${W}" height="${h1}" rx="5" fill="var(--sea)" stroke="var(--${rebuilt ? 'ok' : 'ink-2'})" stroke-width="1.5"/>`;
    o += txt(16, y1 + 22, 'StatefulSet：notes-0（固定编号 + 固定域名 + 专属 PVC）', 'm', { w: 600, z: 13 });
    o += txt(W - 16, y1 + 22, rebuilt ? '重建后：名字/域名/盘全部不变，仅 IP 变更' : gone ? '删除中：Pod 消失，域名与 PVC 原地留守' : 'node-2', 's', {
      a: 'end',
      f: rebuilt ? 'var(--ok)' : gone ? 'var(--bad)' : 'var(--ink-2)',
      w: 600,
      z: 11,
    });

    const bw = Math.floor((W - 128) / 3);
    const xA = 16, xB = xA + bw + 48, xC = xB + bw + 48;
    const by = y1 + 38, bh = 74;

    o += `<rect x="${xA}" y="${by}" width="${bw}" height="${bh}" rx="4" fill="var(--shoal)" stroke="var(--ok)" stroke-width="1.6"/>`;
    o += txt(xA + 12, by + 22, '固定域名（Headless）', 's', { f: 'var(--ok)', w: 600, z: 11 });
    o += txt(xA + 12, by + 43, 'notes-0.notes', 'm', { w: 600, z: 12.5 });
    o += txt(xA + 12, by + 62, gone ? '等待新 0 号就绪更新解析' : `解析到 198.51.100.${rebuilt ? '72' : '71'}`, 's', { f: rebuilt ? 'var(--route)' : 'var(--ink-2)', w: rebuilt ? 600 : 400, z: 10.5 });

    o += `<g${v.stage > 0 ? ' data-hot' : ''}>`;
    o += `<rect x="${xB}" y="${by}" width="${bw}" height="${bh}" rx="4" fill="${gone ? 'var(--shoal)' : 'var(--route-wash)'}" stroke="var(--${gone ? 'bad' : rebuilt ? 'ok' : 'route'})" stroke-width="1.8"${gone ? ' stroke-dasharray="5 3"' : ''}/>`;
    o += txt(xB + 12, by + 22, gone ? 'Pod notes-0（已删除）' : 'Pod notes-0', 'm', { f: gone ? 'var(--bad)' : 'var(--ink)', w: 600, z: 12.5 });
    o += txt(xB + 12, by + 44, gone ? '旧容器已停，按同编号 0 重建' : `IP: 198.51.100.${rebuilt ? '72（已变）' : '71'}`, 's', { f: rebuilt ? 'var(--route)' : 'var(--ink-2)', w: rebuilt ? 600 : 400, z: 11 });
    o += txt(xB + 12, by + 62, gone ? '状态：已删除' : '节点：node-2 · 状态：Running', 's', { f: 'var(--ink-2)', z: 10.5 });
    o += `</g>`;

    o += `<rect x="${xC}" y="${by}" width="${bw}" height="${bh}" rx="4" fill="var(--shoal)" stroke="var(--ok)" stroke-width="1.6"/>`;
    o += txt(xC + 12, by + 22, '专属 PVC（按编号认主）', 's', { f: 'var(--ok)', w: 600, z: 11 });
    o += txt(xC + 12, by + 43, 'data-notes-0 (Bound)', 'm', { w: 600, z: 12 });
    o += txt(xC + 12, by + 62, '数据内容：我是 0 号', 's', { f: 'var(--ok)', w: 600, z: 11 });

    const aCol = gone ? 'ink-3' : 'ok';
    o += `<line x1="${xA + bw + 2}" y1="${by + bh / 2}" x2="${xB - 5}" y2="${by + bh / 2}" stroke="var(--${aCol})" stroke-width="2"${gone ? ' stroke-dasharray="4 3"' : ''} marker-end="${f.arrow(aCol)}"/>`;
    o += `<line x1="${xB + bw + 2}" y1="${by + bh / 2}" x2="${xC - 5}" y2="${by + bh / 2}" stroke="var(--${aCol})" stroke-width="2"${gone ? ' stroke-dasharray="4 3"' : ''} marker-end="${f.arrow(aCol)}"/>`;

    const y2 = y1 + h1 + 18, h2 = 96;
    o += `<rect x="0" y="${y2}" width="${W}" height="${h2}" rx="5" fill="var(--sea)" stroke="var(--rule)"/>`;
    o += txt(16, y2 + 22, '对照 Deployment：web（可互换副本，无专属名字与磁盘）', 'm', { f: 'var(--ink-2)', w: 600, z: 12.5 });
    const wBoxW = Math.min(360, bw + 60);
    o += `<rect${v.stage > 0 ? ' data-hot' : ''} x="${xB}" y="${y2 + 34}" width="${wBoxW}" height="50" rx="4" fill="var(--shoal)" stroke="var(--${gone ? 'bad' : rebuilt ? 'route' : 'ink-3'})"${gone ? ' stroke-dasharray="4 3"' : ''}/>`;
    o += txt(xB + 12, y2 + 54, gone ? 'web-565c8655f-qz8f2（已删除）' : rebuilt ? 'web-565c8655f-kjllj（全新随机后缀）' : 'web-565c8655f-qz8f2', 'm', {
      f: gone ? 'var(--bad)' : rebuilt ? 'var(--route)' : 'var(--ink)',
      w: 600,
      z: 12,
    });
    o += txt(xB + 12, y2 + 74, rebuilt ? '与被删旧 Pod 没有任何身份或数据延续' : '没有独立域名，也没有按编号绑定的 PVC', 's', { f: 'var(--ink-2)', z: 10.5 });

    f.draw(o, y2 + h2 + 14);
  }

  function drawLost(W, N, v) {
    const span = 134;
    const col = v.cut >= 130 ? 'var(--ok)' : v.cut >= 65 ? 'var(--bad)' : 'var(--route)';
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: col, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const x0 = N ? 76 : 148, x1 = W - 10;
    const sx = (t) => x0 + ((x1 - x0) * Math.min(span, Math.max(0, t))) / span;
    const cutX = sx(v.cut);
    const lh = 34, gap = 12, top = 46;
    const lanes = [
      N ? 'node-3' : 'node-3 节点状态',
      N ? 'web' : 'Deployment web',
      N ? 'notes-1' : 'StatefulSet notes-1',
      N ? '进程 118493' : 'node-3 真实进程',
    ];
    const bot = top + lanes.length * (lh + gap);

    lanes.forEach((lb, i) => {
      const y = top + i * (lh + gap);
      o += txt(0, y + lh / 2 + 4, lb, 's', { f: 'var(--ink)', w: 600, z: N ? 10 : 12 });
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh}" fill="var(--sea)" stroke="var(--rule)"/>`;
    });

    const fz = N ? 9 : 10.5;
    const seg = (laneIdx, tA, tB, fill, stroke, fullLb, shortLb, textCol, hatch) => {
      if (v.cut <= tA) return '';
      const a = sx(tA), b = sx(Math.min(tB, v.cut)), w = Math.max(2, b - a);
      const y = top + laneIdx * (lh + gap) + 3;
      let r = `<rect x="${a}" y="${y}" width="${w}" height="${lh - 6}" fill="${hatch ? f.hatch : fill}" stroke="${stroke}" stroke-width="1.3"/>`;
      const lb = fitLabel(w, fz, fullLb, shortLb);
      if (lb) {
        r += txt(a + w / 2, y + (lh - 6) / 2 + 4, lb, 's', { a: 'middle', f: textCol, w: 600, z: fz });
      }
      return r;
    };

    // 泳道 0：node-3 状态
    o += seg(0, 0, 52, 'var(--route-wash)', 'var(--ok)', 'Ready', 'Ready', 'var(--ok)');
    o += seg(0, 52, 130, 'var(--shoal)', 'var(--bad)', 'NotReady (失联)', 'NotReady', 'var(--bad)', true);
    o += seg(0, 130, 134, 'var(--route-wash)', 'var(--ok)', '', '', 'var(--ok)');

    // 泳道 1：Deployment web
    o += seg(1, 0, 52, 'var(--route-wash)', 'var(--ok)', 'tnqdx Running', 'Running', 'var(--ok)');
    o += seg(1, 52, 63.5, 'var(--shoal)', 'var(--warn)', '', '', 'var(--warn)');
    o += seg(1, 63.5, 134, 'var(--route-wash)', 'var(--ok)', N ? 'node-2 补位 Ready' : 'node-2 补出 ghlcz Ready (43:56.5)', 'node-2 补位', 'var(--ok)');

    // 泳道 2：StatefulSet notes-1
    o += seg(2, 0, 52, 'var(--route-wash)', 'var(--ok)', 'Running', 'Running', 'var(--ok)');
    o += seg(2, 52, 62.6, 'var(--shoal)', 'var(--warn)', '', '', 'var(--warn)');
    o += seg(2, 62.6, 120.7, 'var(--shoal)', 'var(--bad)', N ? 'Terminating 不补' : 'Terminating（等待旧 Pod 消失，不建替补）', '不补', 'var(--bad)', true);
    o += seg(2, 120.7, 131.9, 'var(--shoal)', 'var(--route)', '', '', 'var(--route)');
    if (v.cut >= 131.9) {
      o += `<circle data-hot cx="${sx(131.9)}" cy="${top + 2 * (lh + gap) + lh / 2}" r="5" fill="var(--ok)"/>`;
    }

    // 泳道 3：node-3 上真实进程 118493（按当前推进时刻切换文案，不提前剧透 44:34）
    const procFull = v.cut >= 100
      ? (N ? '进程 118493 仍在运行' : 'node-3 上进程 118493 一直活着（44:34 实测在跑）')
      : (N ? '进程 118493 运行中' : 'node-3 上进程 118493 仍在运行');
    o += seg(3, 0, 120.7, 'var(--route-wash)', 'var(--ok)', procFull, '进程仍在跑', 'var(--ok)');
    o += seg(3, 120.7, 134, 'var(--shoal)', 'var(--ink-3)', '', '', 'var(--ink-3)');

    const ticks = N
      ? [[0, '42:53'], [52, '43:45'], [120, '44:53']]
      : W < 860
        ? [[0, '42:53 断网'], [52, '43:45 NotReady'], [120, '44:53 恢复']]
        : [[0, '42:53 断网'], [52, '43:45 NotReady'], [63, '43:56'], [101, '44:34 ps 仍在'], [120, '44:53 恢复'], [132, '45:05']];
    ticks.forEach(([t, lb], i) => {
      const x = sx(t);
      o += `<line x1="${x}" y1="${top - 4}" x2="${x}" y2="${bot}" stroke="var(--ink-3)" stroke-dasharray="2 4"/>`;
      o += txt(x, bot + 15, lb, 's', { a: i === 0 ? 'start' : (i === ticks.length - 1 ? 'end' : 'middle'), f: 'var(--ink-2)', z: N ? 9 : 10.5 });
    });

    o += `<line data-hot x1="${cutX}" y1="${top - 8}" x2="${cutX}" y2="${bot + 2}" stroke="var(--route)" stroke-width="2"/>`;
    o += txt(0, bot + 34, N ? '注：实验将驱逐等待由默认 300 秒缩为 10 秒' : '注：为便于观察，实验将驱逐等待 tolerationSeconds 由默认 300 秒缩短为 10 秒（默认约 6 分钟后才标记删除）', 's', {
      f: 'var(--ink-2)',
      z: N ? 9.5 : 11,
    });

    f.draw(o, bot + 44);
  }

  function draw(hot) {
    const N = !f.wide;
    const W = f.W;
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (v.mode === 'del0') drawDel0(W, N, v);
    else drawLost(W, N, v);
    if (hot) {
      f.svg.querySelectorAll('[data-hot]').forEach((el) => {
        f.anim(el, [{ opacity: 0.25, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 380 });
      });
    }
  }

  draw(false);
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
