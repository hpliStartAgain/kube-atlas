// operator：缩容搬笔记在半路崩溃后如何按 UID 记号重入不重复搬，以及删除时控制器在与不在的两种结果。
// 读数与时刻取自 content/course/operator.md（UTC 23:20:13 至 23:20:14，与删除 0.19s / 退出码 124）。
import { frame, css, txt } from './_kit.js';

export const CRASH_STEPS = [
  {
    t: '23:20:13',
    op: 'run',
    opNote: '看到要 1 份，现有 2 份',
    sts: 2,
    d0: ['diary-0 笔记', 'from diary-2'],
    d1: 'diary-1 笔记',
    d1State: 'run',
    moved: false,
    check: false,
    say: '23:20:13，用户把 diary 缩到 1 份。控制器看到 StatefulSet 还是 2 份，准备先把 diary-1 的笔记搬到 diary-0。',
  },
  {
    t: '23:20:13',
    op: 'dead',
    opNote: '搬完立刻崩溃退出',
    sts: 2,
    d0: ['diary-0 笔记', 'from diary-2', 'from diary-1 UID'],
    d1: 'diary-1 笔记',
    d1State: 'run',
    moved: true,
    check: false,
    say: '23:20:13，笔记带着 UID 记号搬进了 diary-0，控制器却在改份数前崩溃。StatefulSet 仍是 2 份，diary-1 还在。',
  },
  {
    t: '23:20:14',
    op: 'check',
    opNote: '重启查现状：已搬过，跳过',
    sts: 2,
    d0: ['diary-0 笔记', 'from diary-2', 'from diary-1 UID'],
    d1: 'diary-1 笔记',
    d1State: 'run',
    moved: false,
    check: true,
    say: '23:20:14，控制器重启后从头对账。它读到 diary-0 里已有 diary-1 的 UID 记号，直接跳过搬运，不会搬第二遍。',
  },
  {
    t: '23:20:14',
    op: 'done',
    opNote: '改 StatefulSet 为 1 份',
    sts: 1,
    d0: ['diary-0 笔记', 'from diary-2', 'from diary-1 UID'],
    d1: '正在退出',
    d1State: 'gone',
    moved: false,
    check: false,
    say: '23:20:14，控制器把 StatefulSet 份数改成 1，diary-1 退出，三条笔记都完好留在 diary-0。',
  },
];

export const DEL_STEPS = [
  {
    stage: 0,
    say: '两条对照线起点相同：diary 都挂着 finalizer final-backup，底下的 Pod 都在跑。点「下一步」同时执行删除。',
  },
  {
    stage: 1,
    say: '收到 kubectl delete：两边都只打上 deletionTimestamp 记号，不会真删，都在等控制器来划掉 finalizer。',
  },
  {
    stage: 2,
    say: '控制器在运行：立刻存出 diary-final 并划掉 finalizer；控制器已停：没人收尾，delete 命令卡到超时（退出码 124）。',
  },
  {
    stage: 3,
    say: '控制器在运行的一边 0.19 秒删完，垃圾回收清掉 Pod，无主的 diary-final 留住；另一边 diary 和 3 个 Pod 一直卡着，直到控制器回来。',
  },
];

export const init = () => ({ mode: 'crash', step: 0 });
export function view(s) {
  const mode = s.mode === 'delete' ? 'delete' : 'crash';
  const list = mode === 'crash' ? CRASH_STEPS : DEL_STEPS;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode, step: idx, total: list.length, done: idx === list.length - 1, item: list[idx] };
}

export default function mount(host, ctx = {}) {
  css('operator', '');
  let s = init();
  const f = frame(host, 'operator', {
    label: 'Operator 缩容半路崩溃重入与 finalizer 删除保护对照',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('场景', [['crash', '缩容半路死掉'], ['delete', '删除与 finalizer']], 'crash', (v) => {
    s = { mode: v, step: 0 };
    f.say(view(s).item.say);
    draw(true);
  });
  const bNext = f.btn('下一步', () => {
    const v = view(s);
    if (!v.done) {
      s.step++;
      f.say(view(s).item.say);
      draw(true);
    }
  });
  const bReset = f.btn('重来', () => {
    s.step = 0;
    f.say(view(s).item.say);
    draw(false);
  });

  function drawCrash(hot, v) {
    const W = f.W;
    const wide = W >= 720;
    const st = v.item;
    const opCol = st.op === 'dead' ? 'var(--bad)' : st.op === 'done' ? 'var(--ok)' : 'var(--route)';
    let o = txt(2, 20, `UTC ${st.t} · ${st.opNote}`, 'h', { f: opCol, z: W < 500 ? 13.5 : 16 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    let ox, oy, ow, oh, x0, y0, w0, h0, x1, y1, w1, h1, sy, sh, bot;
    if (wide) {
      const gap = 20;
      ow = Math.floor((W - gap * 2 - 8) * 0.28);
      w0 = Math.floor((W - gap * 2 - 8) * 0.40);
      w1 = W - 8 - ow - w0 - gap * 2;
      ox = 4; oy = 38; oh = 148;
      x0 = ox + ow + gap; y0 = 38; h0 = 148;
      x1 = x0 + w0 + gap; y1 = 38; h1 = 148;
      sy = 202; sh = 46;
      bot = sy + sh + 12;
    } else {
      const gap = 10;
      ox = 4; oy = 36; ow = W - 8; oh = 56;
      w0 = Math.floor((W - 8 - gap) * 0.56);
      w1 = W - 8 - gap - w0;
      x0 = 4; y0 = oy + oh + 14; h0 = 136;
      x1 = x0 + w0 + gap; y1 = y0; h1 = 136;
      sy = y0 + h0 + 14; sh = 44;
      bot = sy + sh + 12;
    }

    // 1. Operator 盒
    o += `<rect x="${ox}" y="${oy}" width="${ow}" height="${oh}" rx="4" fill="${st.op === 'dead' ? 'var(--sea)' : 'var(--shoal)'}" stroke="${opCol}" stroke-width="1.6"${st.op === 'dead' ? ' stroke-dasharray="5 3"' : ''}/>`;
    const opTitle = st.op === 'dead' ? 'Operator (崩溃)' : st.op === 'check' ? 'Operator (重启)' : 'Operator 控制器';
    if (wide) {
      o += txt(ox + ow / 2, oy + 32, opTitle, 'm', { a: 'middle', f: opCol, w: 600, z: 13 });
      o += txt(ox + ow / 2, oy + 62, '收到 key: demo/diary', 's', { a: 'middle', f: 'var(--ink-2)', z: 11.5 });
      const badge = st.op === 'dead' ? 'CRASH=after-move' : st.op === 'check' ? '不记进度，只查现状' : st.op === 'done' ? 'StatefulSet -> 1' : '先搬走，再缩掉';
      o += `<rect x="${ox + 14}" y="${oy + 84}" width="${ow - 28}" height="36" rx="3" fill="var(--sea)" stroke="${opCol}"/>`;
      o += txt(ox + ow / 2, oy + 107, badge, 's', { a: 'middle', f: opCol, w: 600, z: 11.5 });
    } else {
      o += txt(ox + 12, oy + 23, opTitle, 'm', { f: opCol, w: 600, z: 12.5 });
      o += txt(ox + ow - 12, oy + 23, 'key: demo/diary', 's', { a: 'end', f: 'var(--ink-2)', z: 10.5 });
      const badge = st.op === 'dead' ? '搬完就死，未改份数' : st.op === 'check' ? '重启查记号：跳过搬运' : st.op === 'done' ? '改 StatefulSet 为 1 份' : '要 1 份，现有 2 份';
      o += txt(ox + 12, oy + 44, badge, 's', { f: 'var(--ink)', z: 11 });
    }

    // 2. Pod diary-0 盒（装笔记卡片）
    o += `<rect x="${x0}" y="${y0}" width="${w0}" height="${h0}" rx="4" fill="var(--sea)" stroke="${st.check ? 'var(--ok)' : 'var(--ink-2)'}" stroke-width="${st.check ? 1.8 : 1.2}"/>`;
    o += txt(x0 + 10, y0 + 20, 'Pod diary-0', 'm', { f: 'var(--ink)', w: 600, z: W < 500 ? 11.5 : 13 });
    o += txt(x0 + w0 - 10, y0 + 20, `${st.d0.length} 条`, 's', { a: 'end', f: 'var(--ink-2)', z: 11 });

    st.d0.forEach((line, idx) => {
      const ny = y0 + 32 + idx * 32;
      const isNew = idx === 2;
      const nc = isNew ? (st.check ? 'var(--ok)' : 'var(--route)') : 'var(--rule)';
      o += `<g${isNew ? ' data-note' : ''}>`;
      o += `<rect x="${x0 + 10}" y="${ny}" width="${w0 - 20}" height="26" rx="3" fill="${isNew ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${nc}" stroke-width="${isNew ? 1.6 : 1}"/>`;
      o += txt(x0 + w0 / 2, ny + 17, line, 's', { a: 'middle', f: isNew ? 'var(--ink)' : 'var(--ink-2)', w: isNew ? 600 : 400, z: W < 500 ? 10 : 11.5 });
      o += `</g>`;
    });

    // 3. Pod diary-1 盒
    const d1Col = st.d1State === 'gone' ? 'var(--ink-3)' : 'var(--warn)';
    o += `<rect x="${x1}" y="${y1}" width="${w1}" height="${h1}" rx="4" fill="${st.d1State === 'gone' ? 'none' : 'var(--sea)'}" stroke="${d1Col}" stroke-width="1.3"${st.d1State === 'gone' ? ' stroke-dasharray="4 4"' : ''}/>`;
    o += txt(x1 + 10, y1 + 20, 'Pod diary-1', 'm', { f: d1Col, w: 600, z: W < 500 ? 11.5 : 13 });
    if (st.d1State === 'gone') {
      o += txt(x1 + w1 / 2, y1 + h1 / 2 + 6, '正在退出', 's', { a: 'middle', f: 'var(--ink-3)', z: 12 });
    } else {
      o += `<rect x="${x1 + 10}" y="${y1 + 48}" width="${w1 - 20}" height="32" rx="3" fill="var(--shoal)" stroke="var(--warn)"/>`;
      o += txt(x1 + w1 / 2, y1 + 68, st.d1, 's', { a: 'middle', f: 'var(--ink)', z: W < 500 ? 10 : 11.5 });
      o += txt(x1 + w1 / 2, y1 + 104, '待缩掉', 's', { a: 'middle', f: 'var(--warn)', w: 600, z: 11 });
    }

    // 搬运箭头（第 2 步：diary-1 -> diary-0）
    if (st.moved) {
      o += `<line x1="${x1 - 2}" y1="${y0 + 108}" x2="${x0 + w0 + 2}" y2="${y0 + 108}" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;
    }
    // 核对连线（第 3 步：Operator -> diary-0）
    if (st.check && wide) {
      o += `<line x1="${ox + ow}" y1="${oy + 102}" x2="${x0 - 2}" y2="${y0 + 108}" stroke="var(--ok)" stroke-width="1.8" stroke-dasharray="4 3" marker-end="${f.arrow('ok')}"/>`;
    }

    // 4. 底部 StatefulSet 状态条
    const sCol = st.sts === 1 ? 'var(--ok)' : 'var(--warn)';
    o += `<rect x="4" y="${sy}" width="${W - 8}" height="${sh}" rx="4" fill="var(--sea)" stroke="${sCol}" stroke-width="1.3"/>`;
    o += txt(16, sy + sh / 2 + 5, 'StatefulSet / diary', 'm', { f: 'var(--ink)', w: 600, z: W < 500 ? 11.5 : 13 });
    o += txt(W - 16, sy + sh / 2 + 5, st.sts === 1 ? 'spec.replicas = 1（已缩）' : 'spec.replicas = 2（未改）', 's', { a: 'end', f: sCol, w: 600, z: W < 500 ? 10.5 : 12 });

    f.draw(o, bot);
    if (hot && st.moved) {
      const el = f.svg.querySelector('[data-note]');
      if (el) {
        const maxDx = Math.max(8, W - (x0 + w0 - 10) - 8);
        const dx = Math.min(x1 - x0, maxDx);
        f.anim(el, [{ opacity: 0.3, transform: `translate(${dx}px, -24px)` }, { opacity: 1, transform: 'none' }], { duration: 480 });
      }
    }
    if (hot && st.check) {
      const el = f.svg.querySelector('[data-note]');
      if (el) f.anim(el, [{ opacity: 0.35 }, { opacity: 1 }], { duration: 360 });
    }
  }

  function drawDelete(hot, v) {
    const W = f.W;
    const st = v.item.stage;
    const wide = W >= 780;
    let o = txt(2, 20, '删除 diary：控制器在与不在的对照', 'h', { z: W < 500 ? 14 : 16 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const lanes = [
      {
        alive: true,
        head: '控制器在运行',
        col: st >= 2 ? 'var(--ok)' : 'var(--route)',
        nb: st === 0 ? 'diary + finalizer' : st === 1 ? 'deletionTimestamp' : st === 2 ? '备份后摘 finalizer' : '0.19s 已删除',
        bak: st >= 2 ? 'diary-final (无主保留)' : '尚无最终备份',
        pods: st === 3 ? '垃圾回收清空' : '都在运行',
      },
      {
        alive: false,
        head: '控制器已停 (0/0)',
        col: st >= 2 ? 'var(--bad)' : 'var(--warn)',
        nb: st === 0 ? 'diary + finalizer' : st === 1 ? 'deletionTimestamp' : '卡在 final-backup',
        bak: st >= 2 ? '无人备份 (超时 124)' : '尚无最终备份',
        pods: '3 个 Pod 一直留着',
      },
    ];

    let bot = 0;
    if (wide) {
      const gap = 18, lw = Math.floor((W - 8 - gap) / 2), y0 = 38, lh = 188;
      lanes.forEach((ln, idx) => {
        const x = 4 + idx * (lw + gap);
        o += `<rect x="${x}" y="${y0}" width="${lw}" height="${lh}" rx="4" fill="var(--sea)" stroke="${ln.col}" stroke-width="1.4"/>`;
        o += txt(x + 14, y0 + 24, ln.head, 'h', { f: ln.col, z: 14.5 });
        const rows = [
          ['NoteBook', ln.nb, st >= 2 ? ln.col : 'var(--ink)'],
          ['最终备份', ln.bak, ln.alive && st >= 2 ? 'var(--ok)' : !ln.alive && st >= 2 ? 'var(--bad)' : 'var(--ink-2)'],
          ['名下 Pod', ln.pods, ln.alive && st === 3 ? 'var(--ink-3)' : 'var(--ink-2)'],
        ];
        rows.forEach(([k, val, vc], r) => {
          const ry = y0 + 40 + r * 46;
          o += `<g data-row="${idx}-${r}">`;
          o += `<rect x="${x + 12}" y="${ry}" width="${lw - 24}" height="36" rx="3" fill="var(--shoal)" stroke="${r === 0 && st >= 1 ? ln.col : 'var(--rule)'}"${!ln.alive && st >= 2 && r === 0 ? ' stroke-dasharray="4 3"' : ''}/>`;
          o += txt(x + 22, ry + 23, k, 's', { f: 'var(--ink-2)', z: 12 });
          o += txt(x + lw - 22, ry + 23, val, 's', { a: 'end', f: vc, w: 600, z: 12 });
          o += `</g>`;
        });
      });
      bot = y0 + lh + 12;
    } else {
      const y0 = 36, lh = 132, lg = 12;
      lanes.forEach((ln, idx) => {
        const y = y0 + idx * (lh + lg);
        o += `<rect x="4" y="${y}" width="${W - 8}" height="${lh}" rx="4" fill="var(--sea)" stroke="${ln.col}" stroke-width="1.4"/>`;
        o += txt(14, y + 21, ln.head, 'm', { f: ln.col, w: 600, z: 12.5 });
        const rows = [
          ['NoteBook', ln.nb, st >= 2 ? ln.col : 'var(--ink)'],
          ['最终备份', ln.bak, ln.alive && st >= 2 ? 'var(--ok)' : !ln.alive && st >= 2 ? 'var(--bad)' : 'var(--ink-2)'],
          ['名下 Pod', ln.pods, ln.alive && st === 3 ? 'var(--ink-3)' : 'var(--ink-2)'],
        ];
        rows.forEach(([k, val, vc], r) => {
          const ry = y + 30 + r * 32;
          o += `<g data-row="${idx}-${r}">`;
          o += `<rect x="12" y="${ry}" width="${W - 24}" height="26" rx="3" fill="var(--shoal)" stroke="${r === 0 && st >= 1 ? ln.col : 'var(--rule)'}"${!ln.alive && st >= 2 && r === 0 ? ' stroke-dasharray="4 3"' : ''}/>`;
          o += txt(20, ry + 17, k, 's', { f: 'var(--ink-2)', z: 11 });
          o += txt(W - 20, ry + 17, val, 's', { a: 'end', f: vc, w: 600, z: 11 });
          o += `</g>`;
        });
      });
      bot = y0 + lh * 2 + lg + 12;
    }

    f.draw(o, bot);
    if (hot && st > 0) {
      f.svg.querySelectorAll('[data-row]').forEach((el) => {
        f.anim(el, [{ opacity: 0.4, transform: 'translateX(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 320 });
      });
    }
  }

  function draw(hot) {
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (v.mode === 'crash') drawCrash(hot, v);
    else drawDelete(hot, v);
  }

  draw(false);
  f.say(view(s).item.say);
  return { update() {}, destroy: () => f.destroy() };
}
