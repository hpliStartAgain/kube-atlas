// config-secret：画 node-2 挂载目录里的 ..data 符号链接原子切换，以及 by-env、by-file、by-subpath 三种注入方式的变化。
// 实测时刻与路径取自课文 content/course/config-secret.md：02:20:25 初始、02:20:33 patch、02:21:40 (+67s) ..data 切换、02:22:49 重启容器。
import { frame, txt } from './_kit.js';

export const STEPS = [
  {
    stage: 0,
    name: '02:20:25 初始状态：三份 Pod 都读到「第一版标题」',
    short: '1. 初始：三份均为第一版',
    say: '三个 Pod 用同一份镜像。by-env 启动时把值抄进进程内存；by-file 挂整个 conf 目录走 ..data 链接；by-subpath 在挂载瞬间已直绑到旧时间戳目录里的文件。',
  },
  {
    stage: 1,
    name: '02:20:33 修改 ConfigMap：kubelet 准备新时间戳目录',
    short: '2. 02:20:33 改配置，写新目录',
    say: '执行 patch 改为「第二版标题」。kubelet 不会原地覆写旧文件，而是在下一次同步时先新建目录 ..18_21_40 写完新内容并造出临时链接 ..data_tmp，此时 ..data 仍指旧目录。',
  },
  {
    stage: 2,
    name: '02:21:40（+67 秒）：rename 原子切换 ..data，只有 by-file 变新',
    short: '3. 02:21:40 原子切换 ..data',
    say: 'kubelet 用一次原子 rename 把 ..data_tmp 覆盖成 ..data，by-file 立刻读到「第二版标题」。by-env 留在进程内存，by-subpath 仍绑在旧文件，两者都停在第一版。',
  },
  {
    stage: 3,
    name: '02:22:49 重启 by-env 与 by-subpath 容器：全部变为第二版',
    short: '4. 02:22:49 重启容器后更新',
    say: '杀掉这两个容器的进程让 kubelet 原地重启（RESTARTS 变为 1）。新容器重新读取环境变量并重新解析 subPath 链接，三个 Pod 全部返回「第二版标题」。',
  },
];

export const init = () => ({ step: 0 });
export function view(s) {
  const idx = Math.max(0, Math.min(s.step, STEPS.length - 1));
  return { step: idx, total: STEPS.length, done: idx === STEPS.length - 1, ...STEPS[idx] };
}

export default function mount(host, ctx = {}) {
  let s = init();
  const f = frame(host, 'config-secret', {
    label: 'ConfigMap ..data 符号链接原子切换与三种注入方式对比',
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

  function draw(hot) {
    const W = f.W;
    const N = W < 880;
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });

    const titleCol = v.stage === 3 ? 'var(--ok)' : v.stage === 2 ? 'var(--route)' : 'var(--ink)';
    let o = txt(0, 20, W < 640 ? v.short : v.name, 'h', { f: titleCol, z: W < 640 ? 13 : 15 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const flipped = v.stage >= 2;
    const restarted = v.stage >= 3;

    if (N) {
      // 窄屏与中屏（< 880）：上下两段，避免左右硬挤把时间戳目录框压扁
      const yDir = 36, hDir = 158;
      o += `<rect x="2" y="${yDir}" width="${W - 4}" height="${hDir}" rx="4" fill="var(--sea)" stroke="var(--rule)"/>`;
      o += txt(12, yDir + 18, 'node-2 挂载目录 conf/', 'm', { w: 600, z: 11.5 });

      // 左侧链接框
      const lx = 12, lw = Math.min(180, Math.max(112, Math.round(W * 0.32)));
      o += `<rect x="${lx}" y="${yDir + 30}" width="${lw}" height="34" rx="3" fill="var(--shoal)" stroke="var(--ink-2)"/>`;
      o += txt(lx + lw / 2, yDir + 45, 'NOTES_TITLE', 's', { a: 'middle', w: 600, z: 10 });
      o += txt(lx + lw / 2, yDir + 58, '-> ..data/...', 's', { a: 'middle', f: 'var(--ink-2)', z: 9.5 });

      const dStroke = flipped ? 'var(--ok)' : 'var(--route)';
      o += `<rect x="${lx}" y="${yDir + 78}" width="${lw}" height="34" rx="3" fill="var(--shoal)" stroke="${dStroke}" stroke-width="1.6"/>`;
      o += txt(lx + lw / 2, yDir + 93, '..data (符号链接)', 's', { a: 'middle', f: dStroke, w: 600, z: 10 });
      o += txt(lx + lw / 2, yDir + 106, flipped ? '-> ..18_21_40' : '-> ..18_20_23', 's', { a: 'middle', f: dStroke, z: 9.5 });

      if (v.stage === 1) {
        o += `<rect data-hot x="${lx}" y="${yDir + 120}" width="${lw}" height="28" rx="3" fill="var(--route-wash)" stroke="var(--route)" stroke-dasharray="4 3"/>`;
        o += txt(lx + lw / 2, yDir + 138, '..data_tmp (临时)', 's', { a: 'middle', f: 'var(--route)', w: 600, z: 9.5 });
      }

      // 右侧两个时间戳目录
      const rx = lx + lw + 36, rw = W - rx - 12;
      const oldOp = restarted ? 0.45 : flipped ? 0.72 : 1;
      o += `<g opacity="${oldOp}">`;
      o += `<rect x="${rx}" y="${yDir + 30}" width="${rw}" height="46" rx="3" fill="var(--shoal)" stroke="${flipped ? 'var(--ink-3)' : 'var(--route)'}"${flipped ? ' stroke-dasharray="4 3"' : ''}/>`;
      o += txt(rx + 8, yDir + 47, '..18_20_23/ (旧·UTC)', 's', { w: 600, z: 10 });
      o += txt(rx + 8, yDir + 64, 'NOTES_TITLE: 第一版标题', 's', { f: 'var(--ink-2)', z: 9.5 });
      o += `</g>`;

      if (v.stage >= 1) {
        o += `<g${v.stage === 1 || v.stage === 2 ? ' data-hot' : ''}>`;
        o += `<rect x="${rx}" y="${yDir + 96}" width="${rw}" height="46" rx="3" fill="${flipped ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="var(--ok)" stroke-width="${flipped ? 1.8 : 1.3}"/>`;
        o += txt(rx + 8, yDir + 113, '..18_21_40/ (新·UTC)', 's', { f: 'var(--ok)', w: 600, z: 10 });
        o += txt(rx + 8, yDir + 130, 'NOTES_TITLE: 第二版标题', 's', { f: 'var(--ok)', w: 600, z: 9.5 });
        o += `</g>`;
      }

      // ..data 指向箭头
      const yFrom = yDir + 95;
      const yTo = flipped ? yDir + 118 : yDir + 53;
      o += `<path d="M${lx + lw} ${yFrom} C${lx + lw + 18} ${yFrom} ${rx - 18} ${yTo} ${rx - 4} ${yTo}" fill="none" stroke="${dStroke}" stroke-width="2" marker-end="${f.arrow(flipped ? 'ok' : 'route')}"/>`;
      if (v.stage === 1) {
        o += `<path d="M${lx + lw} ${yDir + 134} L${rx - 4} ${yDir + 128}" fill="none" stroke="var(--route)" stroke-width="1.5" stroke-dasharray="3 3" marker-end="${f.arrow('route')}"/>`;
      }

      // 下方三个 Pod 行
      const pods = [
        {
          id: 'by-env',
          how: restarted ? '重启后重读 ConfigMap' : '启动时抄进进程内存',
          val: restarted ? '第二版标题' : '第一版标题',
          st: restarted ? 'ok' : flipped ? 'bad' : 'route',
          note: restarted ? 'RESTARTS=1' : flipped ? '内存不变' : '初始值',
        },
        {
          id: 'by-file',
          how: '挂整个目录 -> 走 ..data',
          val: flipped ? '第二版标题' : '第一版标题',
          st: flipped ? 'ok' : 'route',
          note: flipped ? '原子切新' : '初始值',
        },
        {
          id: 'by-subpath',
          how: restarted ? '重启后重绑新目录文件' : '直绑 ..18_20_23 旧文件',
          val: restarted ? '第二版标题' : '第一版标题',
          st: restarted ? 'ok' : flipped ? 'bad' : 'route',
          note: restarted ? 'RESTARTS=1' : flipped ? '绕过 ..data' : '初始值',
        },
      ];
      let py = yDir + hDir + 14;
      pods.forEach((p) => {
        const col = `var(--${p.st})`;
        o += `<rect x="2" y="${py}" width="${W - 4}" height="46" rx="3" fill="var(--sea)" stroke="${col}" stroke-width="${p.st === 'route' ? 1.2 : 1.7}"/>`;
        o += txt(12, py + 18, p.id, 'm', { w: 600, z: 11.5 });
        o += txt(106, py + 18, p.how, 's', { f: 'var(--ink-2)', z: 10 });
        o += txt(12, py + 36, `返回：# ${p.val}`, 's', { f: col, w: 600, z: 10.5 });
        o += txt(W - 12, py + 36, p.note, 's', { a: 'end', f: col, w: 600, z: 10 });
        py += 54;
      });

      f.draw(o, py + 4);
      if (hot) {
        const el = f.svg.querySelector('[data-hot]');
        if (el) f.anim(el, [{ opacity: 0.25 }, { opacity: 1 }], { duration: 360 });
      }
      return;
    }

    // 宽屏：左侧 node-2 挂载目录结构（含 ..data 链接翻转），右侧 3 个 Pod 并画出真实连接线
    const yTop = 40, hPanel = 264;
    const xL = 0, wL = Math.round(W * 0.52);
    const xR = wL + 56, wR = W - xR;

    // 左侧：node-2 conf 目录框架
    o += `<rect x="${xL}" y="${yTop}" width="${wL}" height="${hPanel}" rx="5" fill="var(--sea)" stroke="var(--rule)"/>`;
    o += txt(xL + 16, yTop + 22, 'node-2 宿主机：.../kubernetes.io~configmap/conf/', 'm', { w: 600, z: 12.5 });

    // 左列两个符号链接：NOTES_TITLE、..data（以及步骤 1 的 ..data_tmp）
    const sx = xL + 14, sw = Math.min(178, Math.round(wL * 0.35));
    const yKey = yTop + 44;
    const yData = yTop + 114;
    const yTmp = yTop + 188;

    o += `<rect x="${sx}" y="${yKey}" width="${sw}" height="48" rx="3" fill="var(--shoal)" stroke="var(--ink-2)"/>`;
    o += txt(sx + 12, yKey + 20, 'NOTES_TITLE', 'm', { w: 600, z: 12 });
    o += txt(sx + 12, yKey + 38, '-> ..data/NOTES_TITLE', 's', { f: 'var(--ink-2)', z: 11 });

    // NOTES_TITLE 指向 ..data 的小竖箭头
    o += `<line x1="${sx + sw / 2}" y1="${yKey + 48}" x2="${sx + sw / 2}" y2="${yData - 4}" stroke="var(--ink-2)" stroke-width="1.5" marker-end="${f.arrow('ink-3')}"/>`;

    const dCol = flipped ? 'ok' : 'route';
    o += `<g${v.stage === 2 ? ' data-hot' : ''}>`;
    o += `<rect x="${sx}" y="${yData}" width="${sw}" height="52" rx="3" fill="${flipped ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="var(--${dCol})" stroke-width="1.8"/>`;
    o += txt(sx + 12, yData + 21, '..data（符号链接）', 'm', { f: `var(--${dCol})`, w: 600, z: 12 });
    o += txt(sx + 12, yData + 40, flipped ? '-> ..18_21_40 (已 rename)' : '-> ..18_20_23', 's', { f: `var(--${dCol})`, z: 11 });
    o += `</g>`;

    if (v.stage === 1) {
      o += `<g data-hot>`;
      o += `<rect x="${sx}" y="${yTmp}" width="${sw}" height="48" rx="3" fill="var(--route-wash)" stroke="var(--route)" stroke-dasharray="4 3" stroke-width="1.5"/>`;
      o += txt(sx + 12, yTmp + 20, '..data_tmp（临时）', 'm', { f: 'var(--route)', w: 600, z: 12 });
      o += txt(sx + 12, yTmp + 38, '准备 rename 覆盖 ..data', 's', { f: 'var(--ink-2)', z: 10.5 });
      o += `</g>`;
    }

    // 中列两个时间戳目录：..18_20_23 (旧) 与 ..18_21_40 (新)
    const gapMid = Math.min(54, Math.max(32, Math.round(wL * 0.09)));
    const dx = sx + sw + gapMid, dw = wL - (dx - xL) - 14;
    const yOld = yTop + 44;
    const yNew = yTop + 162;

    const oldOp = restarted ? 0.42 : flipped ? 0.72 : 1;
    o += `<g opacity="${oldOp}">`;
    o += `<rect x="${dx}" y="${yOld}" width="${dw}" height="74" rx="4" fill="var(--shoal)" stroke="${flipped ? 'var(--ink-3)' : 'var(--route)'}" stroke-width="1.5"${flipped ? ' stroke-dasharray="4 3"' : ''}/>`;
    o += txt(dx + 12, yOld + 21, '..18_20_23/ (旧目录·UTC)', 'm', { w: 600, z: 11.5 });
    o += txt(dx + 12, yOld + 42, 'NOTES_TITLE = "第一版标题"', 's', { f: 'var(--ink)', z: 11 });
    o += txt(dx + 12, yOld + 61, flipped ? '新打开不再走这里' : '当前生效目录', 's', { f: 'var(--ink-2)', z: 10.5 });
    o += `</g>`;

    if (v.stage >= 1) {
      o += `<g${v.stage === 1 || v.stage === 2 ? ' data-hot' : ''}>`;
      o += `<rect x="${dx}" y="${yNew}" width="${dw}" height="74" rx="4" fill="${flipped ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="var(--ok)" stroke-width="${flipped ? 2 : 1.4}"/>`;
      o += txt(dx + 12, yNew + 21, '..18_21_40/ (新目录·UTC)', 'm', { f: 'var(--ok)', w: 600, z: 11.5 });
      o += txt(dx + 12, yNew + 42, 'NOTES_TITLE = "第二版标题"', 's', { f: 'var(--ok)', w: 600, z: 11 });
      o += txt(dx + 12, yNew + 61, flipped ? '02:21:40 原子生效' : 'kubelet 正在写入', 's', { f: 'var(--ink-2)', z: 10.5 });
      o += `</g>`;
    } else {
      o += `<rect x="${dx}" y="${yNew}" width="${dw}" height="74" rx="4" fill="none" stroke="var(--rule)" stroke-dasharray="4 4"/>`;
      o += txt(dx + dw / 2, yNew + 41, '改配置后在此新建时间戳目录', 's', { a: 'middle', f: 'var(--ink-3)', z: 11 });
    }

    // ..data -> 旧目录 或 新目录 的弯曲箭头
    const cyFrom = yData + 26;
    const cyTo = flipped ? yNew + 37 : yOld + 37;
    o += `<path d="M${sx + sw} ${cyFrom} C${sx + sw + 28} ${cyFrom} ${dx - 28} ${cyTo} ${dx - 5} ${cyTo}" fill="none" stroke="var(--${dCol})" stroke-width="2.2" marker-end="${f.arrow(dCol)}"/>`;
    if (v.stage === 1) {
      o += `<path d="M${sx + sw} ${yTmp + 24} C${sx + sw + 24} ${yTmp + 24} ${dx - 24} ${yNew + 48} ${dx - 5} ${yNew + 48}" fill="none" stroke="var(--route)" stroke-width="1.6" stroke-dasharray="4 3" marker-end="${f.arrow('route')}"/>`;
    }

    // 右侧三个 Pod 卡片（纵向排开，高度和左侧对齐）
    const podH = 74, podGap = 21;
    const podSpecs = [
      {
        id: 'by-env',
        sub: restarted ? '重启容器后重新读取环境变量' : '进程启动时抄进内存，不走磁盘',
        val: restarted ? '# 第二版标题' : '# 第一版标题',
        st: restarted ? 'ok' : flipped ? 'bad' : 'route',
        tag: restarted ? 'RESTARTS=1 已更新' : flipped ? '留在旧版' : '环境变量',
      },
      {
        id: 'by-file',
        sub: '挂载整个 conf 目录 -> 每次解析 ..data',
        val: flipped ? '# 第二版标题' : '# 第一版标题',
        st: flipped ? 'ok' : 'route',
        tag: flipped ? '随 ..data 原子更新' : '目录挂载',
      },
      {
        id: 'by-subpath',
        sub: restarted ? '重启后重新 bind mount 到新文件' : '启动时直绑 ..18_20_23/NOTES_TITLE',
        val: restarted ? '# 第二版标题' : '# 第一版标题',
        st: restarted ? 'ok' : flipped ? 'bad' : 'route',
        tag: restarted ? 'RESTARTS=1 已更新' : flipped ? '绕过 ..data 留在旧版' : '单文件绑定',
      },
    ];

    podSpecs.forEach((p, idx) => {
      const py = yTop + idx * (podH + podGap);
      const col = `var(--${p.st})`;
      o += `<g${(idx === 1 && v.stage === 2) || (idx !== 1 && v.stage === 3) ? ' data-hot' : ''}>`;
      o += `<rect x="${xR}" y="${py}" width="${wR}" height="${podH}" rx="4" fill="var(--sea)" stroke="${col}" stroke-width="${p.st === 'route' ? 1.4 : 2}"/>`;
      o += txt(xR + 14, py + 21, p.id, 'm', { w: 600, z: 13 });
      o += txt(xR + wR - 14, py + 21, p.tag, 's', { a: 'end', f: col, w: 600, z: 11 });
      o += txt(xR + 14, py + 42, p.sub, 's', { f: 'var(--ink-2)', z: 11 });
      o += txt(xR + 14, py + 62, `页面输出：${p.val}`, 'm', { f: col, w: 600, z: 12 });
      o += `</g>`;
    });

    // 连线：展示每个 Pod 究竟连着谁
    // 1) by-env：虚线标明「不读目录」
    const yP0 = yTop + podH / 2;
    o += `<line x1="${wL + 8}" y1="${yP0}" x2="${xR - 6}" y2="${yP0}" stroke="var(--ink-3)" stroke-width="1.3" stroke-dasharray="3 4"/>`;
    o += txt((wL + xR) / 2, yP0 - 6, restarted ? '重读' : '内存', 's', { a: 'middle', f: 'var(--ink-3)', z: 10 });

    // 2) by-file：从 conf 目录（走 ..data）连到 by-file
    const yP1 = yTop + (podH + podGap) + podH / 2;
    const cFile = flipped ? 'ok' : 'route';
    o += `<line x1="${wL}" y1="${yP1}" x2="${xR - 5}" y2="${yP1}" stroke="var(--${cFile})" stroke-width="2" marker-end="${f.arrow(cFile)}"/>`;
    o += txt((wL + xR) / 2, yP1 - 6, '目录', 's', { a: 'middle', f: `var(--${cFile})`, w: 600, z: 10 });

    // 3) by-subpath：未重启时从旧目录直连到 by-subpath；重启后从新目录连过去
    const yP2 = yTop + 2 * (podH + podGap) + podH / 2;
    const subStartY = restarted ? yNew + 44 : yOld + 54;
    const cSub = restarted ? 'ok' : flipped ? 'bad' : 'route';
    o += `<path d="M${dx + dw} ${subStartY} C${wL + 22} ${subStartY} ${wL + 26} ${yP2} ${xR - 5} ${yP2}" fill="none" stroke="var(--${cSub})" stroke-width="2"${!restarted && flipped ? ' stroke-dasharray="5 3"' : ''} marker-end="${f.arrow(cSub)}"/>`;
    o += txt((wL + xR) / 2, yP2 + 14, restarted ? '新文件' : '旧文件', 's', { a: 'middle', f: `var(--${cSub})`, w: 600, z: 10 });

    f.draw(o, yTop + hPanel + 14);
    if (hot) {
      const el = f.svg.querySelector('[data-hot]');
      if (el) f.anim(el, [{ opacity: 0.25 }, { opacity: 1 }], { duration: 360 });
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
