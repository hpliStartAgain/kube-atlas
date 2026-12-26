// volume-mount：画容器重启、同机重建 Pod、换机重建 Pod 三次变化里，可写层、emptyDir 和 hostPath 数据的去留。
// 实测取自课文 content/course/volume-mount.md：写入「周三开会」，kill -KILL 重启容器，node-2 重建 Pod，node-3 重建 Pod。
import { frame, txt } from './_kit.js';

export const STEPS = [
  {
    stage: 0,
    name: '初始写入：三个 Pod 在 node-2 各存下「周三开会」',
    short: '1. 初始：三份都在 node-2',
    say: '三个 Pod 用同一份 notes 镜像跑在 node-2，但落盘位置不同：in-layer 落在容器可写层，in-empty 落在 Pod 专属目录，in-host 落在宿主机 /var/tmp/notes-lab。',
  },
  {
    stage: 1,
    name: '容器重启（kill -KILL，RESTARTS=1）：只有可写层丢了',
    short: '2. 容器重启：in-layer 清空',
    say: '杀掉三个容器进程，kubelet 在原 Pod 内原地拉起新容器。in-layer 的可写层随旧容器丢弃；in-empty 和 in-host 的目录在容器外面，新容器接回后笔记仍在。',
  },
  {
    stage: 2,
    name: '删 Pod 在 node-2 重建（新 UID）：emptyDir 也空了',
    short: '3. 同机重建 Pod：emptyDir 清空',
    say: '删掉三个 Pod 再按同一份 YAML 在 node-2 重建。Pod 换了新 UID，旧 Pod 的 emptyDir 被 kubelet 清除；只有留在宿主机目录里的 in-host 还在。',
  },
  {
    stage: 3,
    name: '删 Pod 换到 node-3 重建：三份全空，旧数据留在 node-2',
    short: '4. 换机到 node-3：三份全空',
    say: '新 Pod 落到 node-3 后，三份全都读不到笔记。数据没丢，仍躺在 node-2 的 /var/tmp/notes-lab 里；node-3 自动建了空目录且没有任何报错。',
  },
];

export const init = () => ({ step: 0 });
export function view(s) {
  const idx = Math.max(0, Math.min(s.step, STEPS.length - 1));
  return { step: idx, total: STEPS.length, done: idx === STEPS.length - 1, ...STEPS[idx] };
}

export default function mount(host, ctx = {}) {
  let s = init();
  const f = frame(host, 'volume-mount', {
    label: '容器重启与 Pod 重建时可写层、emptyDir 与 hostPath 的数据去留',
    render: draw,
    onSay: ctx.onSay,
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
    draw();
  });

  function badge(x, y, w, h, hasData, label, hot) {
    const col = hasData ? 'var(--ok)' : 'var(--bad)';
    const bg = hasData ? 'var(--route-wash)' : 'var(--shoal)';
    return (
      `<g${hot ? ' data-hot' : ''}>`
      + `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${bg}" stroke="${col}" stroke-width="1.6"${hasData ? '' : ' stroke-dasharray="4 3"'}/>`
      + txt(x + w / 2, y + h / 2 + 4, label, 's', { a: 'middle', f: col, w: 600, z: 10.5 })
      + `</g>`
    );
  }

  function draw(hot) {
    const W = f.W;
    const N = W < 880;
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });

    const layerOk = v.stage === 0;
    const emptyOk = v.stage <= 1;
    const hostOk = v.stage <= 2;
    const onNode3 = v.stage === 3;

    const titleCol = v.stage === 3 ? 'var(--bad)' : v.stage === 0 ? 'var(--ok)' : 'var(--route)';
    let o = txt(0, 20, W < 640 ? v.short : v.name, 'h', { f: titleCol, z: W < 640 ? 13 : 15 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    if (N) {
      // 窄屏：按当前所在节点展示三张卡片，第 4 步底部附加「留在 node-2 的旧文件」提示卡
      const nodeName = onNode3 ? 'node-3（新调度机器）' : 'node-2';
      let y = 38;
      o += `<rect x="2" y="${y}" width="${W - 4}" height="248" rx="4" fill="var(--sea)" stroke="var(--rule)"/>`;
      o += txt(12, y + 19, `当前运行节点：${nodeName}`, 'm', { w: 600, z: 11.5 });
      y += 30;

      const rows = [
        {
          name: 'in-layer',
          where: '归容器：可写层',
          ok: layerOk,
          val: layerOk ? '周三开会' : '空（旧容器层已丢）',
          hot: v.stage === 1,
        },
        {
          name: 'in-empty',
          where: '归 Pod：emptyDir',
          ok: emptyOk,
          val: emptyOk ? '周三开会' : '空（随旧 Pod 清除）',
          hot: v.stage === 2,
        },
        {
          name: 'in-host',
          where: '归节点：/var/tmp/notes-lab',
          ok: hostOk,
          val: hostOk ? '周三开会' : '空（node-3 新建空目录）',
          hot: v.stage === 3,
        },
      ];

      rows.forEach((r) => {
        const col = r.ok ? 'var(--ok)' : 'var(--bad)';
        o += `<g${r.hot ? ' data-hot' : ''}>`;
        o += `<rect x="10" y="${y}" width="${W - 20}" height="62" rx="3" fill="var(--shoal)" stroke="${col}" stroke-width="${r.ok ? 1.4 : 1.7}"/>`;
        o += txt(18, y + 19, r.name, 'm', { w: 600, z: 11.5 });
        o += txt(W - 18, y + 19, r.where, 's', { a: 'end', f: 'var(--ink-2)', z: 9.5 });
        o += badge(18, y + 29, W - 36, 24, r.ok, r.val, false);
        o += `</g>`;
        y += 70;
      });

      if (onNode3) {
        y += 16;
        o += `<g data-hot>`;
        o += `<rect x="2" y="${y}" width="${W - 4}" height="52" rx="4" fill="var(--sea)" stroke="var(--warn)" stroke-dasharray="4 3" stroke-width="1.6"/>`;
        o += txt(12, y + 20, '原 node-2：/var/tmp/notes-lab', 'm', { f: 'var(--warn)', w: 600, z: 11 });
        o += txt(12, y + 40, 'notes.txt 仍在：周三开会（node-3 看不见）', 's', { f: 'var(--ink)', z: 10 });
        o += `</g>`;
        y += 62;
      } else {
        y += 14;
      }

      f.draw(o, y);
      if (hot) {
        const el = f.svg.querySelector('[data-hot]');
        if (el) f.anim(el, [{ opacity: 0.25 }, { opacity: 1 }], { duration: 360 });
      }
      return;
    }

    // 宽屏：左右两台机器（node-2 与 node-3），每台内部画出 3 列嵌套边界：容器层 / Pod 层 / 宿主机层
    const yTop = 40, hNode = 264;
    const w2 = onNode3 ? Math.round(W * 0.48) : Math.round(W * 0.72);
    const x2 = 0;
    const x3 = w2 + 24;
    const w3 = W - x3;

    // node-2 外框
    o += `<rect x="${x2}" y="${yTop}" width="${w2}" height="${hNode}" rx="5" fill="var(--sea)" stroke="${onNode3 ? 'var(--warn)' : 'var(--ink-2)'}" stroke-width="${onNode3 ? 1.6 : 1.3}"/>`;
    o += txt(x2 + 14, yTop + 22, onNode3 ? 'node-2（旧 Pod 已删除，宿主机目录仍在）' : 'node-2（宿主机）', 'm', {
      f: onNode3 ? 'var(--warn)' : 'var(--ink)',
      w: 600,
      z: 12.5,
    });

    const drawPodCols = (nx, nw, active, isN3) => {
      const pad = 12, gap = 10;
      const cw = Math.floor((nw - pad * 2 - gap * 2) / 3);
      const yPod = yTop + 36, hPod = 148;
      const yHost = yPod + hPod + 12, hHost = 56;

      const cols = [
        {
          id: 'in-layer',
          scope: '数据归容器',
          ok: isN3 ? false : layerOk,
          inContainer: true,
          hot: !isN3 && v.stage === 1,
        },
        {
          id: 'in-empty',
          scope: '数据归 Pod',
          ok: isN3 ? false : emptyOk,
          inPod: true,
          hot: !isN3 && v.stage === 2,
        },
        {
          id: 'in-host',
          scope: '数据归节点',
          ok: isN3 ? false : hostOk,
          inHost: true,
          hot: isN3 && v.stage === 3,
        },
      ];

      let sOut = '';
      if (active) {
        cols.forEach((c, idx) => {
          const cx = nx + pad + idx * (cw + gap);
          const podTag = v.stage === 1 ? '原 Pod · 新容器' : v.stage >= 2 ? '新 Pod' : 'Pod';
          // Pod 框
          sOut += `<rect x="${cx}" y="${yPod}" width="${cw}" height="${hPod}" rx="4" fill="var(--shoal)" stroke="var(--rule)"/>`;
          sOut += txt(cx + cw / 2, yPod + 17, c.id, 'm', { a: 'middle', w: 600, z: 11.5 });
          sOut += txt(cx + cw / 2, yPod + 32, `${podTag} · ${c.scope}`, 's', { a: 'middle', f: 'var(--ink-2)', z: 9.5 });

          // 容器框（嵌套在 Pod 内部）
          const cy = yPod + 40, ch = 54;
          sOut += `<rect x="${cx + 8}" y="${cy}" width="${cw - 16}" height="${ch}" rx="3" fill="var(--sea)" stroke="${c.inContainer && !c.ok ? 'var(--bad)' : 'var(--ink-3)'}"/>`;
          sOut += txt(cx + cw / 2, cy + 15, '容器可写层', 's', { a: 'middle', f: 'var(--ink-2)', z: 9.5 });
          if (c.inContainer) {
            sOut += badge(cx + 14, cy + 22, cw - 28, 24, c.ok, c.ok ? '周三开会' : '空（已丢弃）', c.hot);
          } else {
            sOut += txt(cx + cw / 2, cy + 38, '/data -> 外部卷', 's', { a: 'middle', f: 'var(--ink-3)', z: 9.5 });
          }

          // Pod 底部区域：emptyDir 槽位或连线到宿主机
          if (c.inPod) {
            sOut += badge(cx + 8, yPod + 106, cw - 16, 30, c.ok, c.ok ? 'emptyDir：周三开会' : 'emptyDir：空', c.hot);
          } else if (c.inHost) {
            sOut += `<line x1="${cx + cw / 2}" y1="${cy + ch}" x2="${cx + cw / 2}" y2="${yHost - 4}" stroke="${c.ok ? 'var(--ok)' : 'var(--bad)'}" stroke-width="1.8" marker-end="${f.arrow(c.ok ? 'ok' : 'bad')}"/>`;
          }
        });
      } else {
        // 未运行的机器区分：前 3 步 node-3 为备用空节点，第 4 步 node-2 已删除迁移
        sOut += `<rect x="${nx + pad}" y="${yPod}" width="${nw - pad * 2}" height="${hPod}" rx="4" fill="none" stroke="var(--rule)" stroke-dasharray="4 4"/>`;
        sOut += txt(nx + nw / 2, yPod + hPod / 2 + 4, isN3 ? '尚无 Pod 运行' : '3 个 Pod 已删除（迁移至 node-3）', 's', { a: 'middle', f: 'var(--ink-3)', z: 11.5 });
      }

      // 宿主机目录条（/var/tmp/notes-lab）
      const hostHas = !isN3;
      const hostStroke = isN3 ? (active ? 'var(--bad)' : 'var(--rule)') : (onNode3 ? 'var(--warn)' : 'var(--ok)');
      sOut += `<g${isN3 && onNode3 ? ' data-hot' : ''}>`;
      sOut += `<rect x="${nx + pad}" y="${yHost}" width="${nw - pad * 2}" height="${hHost}" rx="4" fill="${hostHas ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${hostStroke}" stroke-width="1.6"${!hostHas && active ? ' stroke-dasharray="4 3"' : ''}/>`;
      sOut += txt(nx + pad + 12, yHost + 21, '宿主机目录：/var/tmp/notes-lab', 'm', { f: hostHas ? 'var(--ink)' : 'var(--ink-2)', w: 600, z: 11 });
      const hostMsg = !isN3
        ? (onNode3 ? 'notes.txt 仍在：周三开会（滞留本机，node-3 看不见）' : 'notes.txt：周三开会（归 node-2 管，Pod 重建还在）')
        : (active ? '自动新建空目录（total 0 · 无报错）' : '尚无 Pod 调度到此节点');
      sOut += txt(nx + pad + 12, yHost + 42, hostMsg, 's', { f: !isN3 ? (onNode3 ? 'var(--warn)' : 'var(--ok)') : (active ? 'var(--bad)' : 'var(--ink-3)'), w: 600, z: 10.5 });
      sOut += `</g>`;
      return sOut;
    };

    o += drawPodCols(x2, w2, !onNode3, false);

    // node-3 外框
    o += `<rect x="${x3}" y="${yTop}" width="${w3}" height="${hNode}" rx="5" fill="var(--sea)" stroke="${onNode3 ? 'var(--bad)' : 'var(--rule)'}" stroke-width="${onNode3 ? 1.8 : 1.2}"/>`;
    o += txt(x3 + 14, yTop + 22, onNode3 ? 'node-3（新调度节点，三份均为空）' : 'node-3（备用节点）', 'm', {
      f: onNode3 ? 'var(--bad)' : 'var(--ink-3)',
      w: 600,
      z: 12.5,
    });
    o += drawPodCols(x3, w3, onNode3, true);

    f.draw(o, yTop + hNode + 14);
    if (hot) {
      const el = f.svg.querySelector('[data-hot]');
      if (el) f.anim(el, [{ opacity: 0.25 }, { opacity: 1 }], { duration: 360 });
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
