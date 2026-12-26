// crd：NoteBook 对象逐关通过 CRD 说明书校验，以及普通入口、/status 与 /scale 三扇门怎样分头改写 diary。
// 读数与报错取自 content/course/crd.md。
import { frame, css, txt } from './_kit.js';

export const GATES = ['1 查说明书', '2 对字段', '3 填默认', '4 查类型范围', '5 比旧值', '6 存 etcd'];
export const GATE_SHORT = ['1 查表', '2 对字段', '3 补默认', '4 查范围', '5 比旧值', '6 存库'];

export const GATE_CASES = [
  {
    id: 'nocrd',
    label: '未装 CRD',
    pkt: 'title: diary',
    stop: 0,
    outcome: 'block',
    badge: '404 无此对象',
    say: '还没提交 CRD，请求在第一关查表失败，API Server 返回 NotFound，根本进不了后续流程。',
  },
  {
    id: 'typo',
    label: '拼错字段',
    pkt: 'backupSecond: 60',
    stop: 1,
    outcome: 'block',
    badge: '严格模式拒收',
    say: 'apply 默认开启严格校验，说明书里没有 backupSecond，请求在第二关被直接挡回。',
  },
  {
    id: 'prune',
    label: 'patch 塞 color',
    pkt: 'color: red',
    stop: 5,
    outcome: 'prune',
    markAt: 1,
    markText: '剪掉 color',
    badge: '警告并裁剪',
    say: 'patch 不走严格拒收：第二关发出警告并把 color 剪掉。剪完和原来一模一样，于是返回 no change，存着的内容里没有 color。',
  },
  {
    id: 'badval',
    label: '份数 9 / 空标题',
    pkt: 'replicas: 9',
    stop: 3,
    outcome: 'block',
    badge: '超出上限 5',
    say: '字段名和类型都对，但第四关核对 schema 范围时，replicas=9 超过上限 5，空标题也不合最小长度，被拒。',
  },
  {
    id: 'jump',
    label: '3 缩到 1',
    pkt: 'replicas: 3 -> 1',
    stop: 4,
    outcome: 'block',
    badge: 'CEL 规则拦截',
    say: '第五关执行 CEL 表达式 self.replicas >= oldSelf.replicas - 1，一次缩两份被拦下，改为缩到 2 才放行。',
  },
  {
    id: 'ok',
    label: '正常写入',
    pkt: 'title: diary',
    stop: 5,
    outcome: 'ok',
    markAt: 2,
    markText: '补 replicas=1',
    badge: '已写入 etcd',
    say: '只写 title 时，第三关按说明书自动补上默认 replicas=1，过完五关，以 JSON 存进 etcd。',
  },
];

export const DOOR_STEPS = [
  {
    door: null,
    gen: 3,
    title: 'diary',
    replicas: 2,
    ready: '空',
    sent: [],
    say: '经过前面的扩缩，diary 停在 generation=3、spec.replicas=2，此时 status 还是空的。点「下一步」看三扇门怎样分流。',
  },
  {
    door: 'main',
    gen: 3,
    title: 'diary',
    replicas: 2,
    ready: '空',
    sent: [{ text: 'status.ready: 99', ok: false, reason: '普通入口丢弃 status' }],
    say: '从普通入口 patch status.readyReplicas=99：API Server 把 status 换回旧值，命令无报错但 no change，generation 仍是 3。',
  },
  {
    door: 'status',
    gen: 3,
    title: 'diary',
    replicas: 2,
    ready: '2 (假数)',
    sent: [
      { text: 'status.ready: 2', ok: true, reason: '写入 status' },
      { text: 'spec.title: hacked', ok: false, reason: '/status 丢弃 spec' },
    ],
    say: '换走 /status 入口同时改两边：readyReplicas=2 写进去了，夹带的 spec.title=hacked 被挡在门外，generation 仍是 3。',
  },
  {
    door: 'scale',
    gen: 4,
    title: 'diary',
    replicas: 3,
    ready: '2 (假数)',
    sent: [{ text: 'scale replicas: 3', ok: true, reason: '改 spec，gen + 1' }],
    say: '执行 kubectl scale 改走 /scale 入口：spec.replicas 变为 3，generation 跳到 4；status 里仍是手写的假数 2，还没有真 Pod。',
  },
];

export const init = () => ({ mode: 'gates', step: 0 });
export function view(s) {
  const mode = s.mode === 'doors' ? 'doors' : 'gates';
  const list = mode === 'gates' ? GATE_CASES : DOOR_STEPS;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode, step: idx, total: list.length, done: idx === list.length - 1, item: list[idx] };
}

export default function mount(host, ctx = {}) {
  css('crd', '');
  let s = init();
  const f = frame(host, 'crd', {
    label: 'CRD 说明书校验关卡与子资源分流示意',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('场景', [['gates', '逐关检查'], ['doors', '三个入口']], 'gates', (v) => {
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

  function drawGates(hot, v) {
    const W = f.W;
    const single = W >= 820;
    const c = v.item;
    const col = c.outcome === 'block' ? 'var(--bad)' : c.outcome === 'prune' ? 'var(--warn)' : 'var(--ok)';
    let o = txt(2, 20, `当前请求：${c.label}`, 'h', { f: col, z: W < 500 ? 14 : 16 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const pts = [];
    let bot = 0;

    if (single) {
      const pad = 4, gap = 14, bw = Math.floor((W - pad * 2 - gap * 5) / 6), bh = 54, yG = 42;
      for (let i = 0; i < 6; i++) {
        const x = pad + i * (bw + gap);
        pts.push({ x, y: yG, w: bw, h: bh, cx: x + bw / 2, cy: yG + bh / 2 });
        if (i < 5) {
          const passed = i < c.stop;
          o += `<line x1="${x + bw}" y1="${yG + bh / 2}" x2="${x + bw + gap}" y2="${yG + bh / 2}" stroke="${passed ? 'var(--route)' : 'var(--rule)'}" stroke-width="${passed ? 2 : 1.2}"/>`;
        }
      }
      bot = yG + bh + 98;
    } else {
      const pad = 4, gapX = W < 500 ? 8 : 16, bw = Math.floor((W - pad * 2 - gapX * 2) / 3), bh = 46;
      const y1 = 42, y2 = 184;
      for (let i = 0; i < 6; i++) {
        const row = i < 3 ? 0 : 1;
        const colIdx = row === 0 ? i : i - 3;
        const x = pad + colIdx * (bw + gapX);
        const y = row === 0 ? y1 : y2;
        pts.push({ x, y, w: bw, h: bh, cx: x + bw / 2, cy: y + bh / 2 });
      }
      // 行内连线与折返线
      for (const [a, b] of [[0, 1], [1, 2], [3, 4], [4, 5]]) {
        const passed = a < c.stop;
        o += `<line x1="${pts[a].x + bw}" y1="${pts[a].cy}" x2="${pts[b].x}" y2="${pts[b].cy}" stroke="${passed ? 'var(--route)' : 'var(--rule)'}" stroke-width="${passed ? 2 : 1.2}"/>`;
      }
      const midY = y2 - 14;
      const crossPassed = c.stop >= 3;
      o += `<path d="M${pts[2].cx} ${y1 + bh} V${midY} H${pts[3].cx} V${y2}" fill="none" stroke="${crossPassed ? 'var(--route)' : 'var(--rule)'}" stroke-width="${crossPassed ? 2 : 1.2}" stroke-dasharray="${crossPassed ? '' : '4 3'}"/>`;
      bot = y2 + bh + 86;
    }

    // 绘制六个关卡框
    const labels = W < 500 ? GATE_SHORT : GATES;
    pts.forEach((p, i) => {
      const isStop = i === c.stop;
      const isBefore = i < c.stop;
      const isMark = c.markAt === i;
      const stroke = isStop ? col : isMark ? 'var(--warn)' : isBefore ? 'var(--route)' : 'var(--rule)';
      const fill = isStop && c.outcome === 'ok' ? 'var(--route-wash)' : 'var(--sea)';
      o += `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="${isStop || isMark ? 1.8 : 1.1}"/>`;
      o += txt(p.cx, p.y + (single ? 24 : 21), labels[i], 't', { a: 'middle', f: isStop ? col : isBefore ? 'var(--ink)' : 'var(--ink-2)', w: isStop ? 600 : 400, z: W < 500 ? 11.5 : 13 });
      const sub = isStop ? (c.outcome === 'block' ? '拦截' : c.id === 'prune' ? '无变化' : '落盘') : isMark ? c.markText : isBefore ? '通过' : '';
      if (sub) {
        const sc = isStop ? col : isMark ? 'var(--warn)' : 'var(--ok)';
        o += txt(p.cx, p.y + (single ? 43 : 38), sub, 's', { a: 'middle', f: sc, w: 600, z: W < 500 ? 10 : 11 });
      }
      if (isStop && c.outcome === 'block') {
        o += `<line x1="${p.x + 4}" y1="${p.y - 5}" x2="${p.x + p.w - 4}" y2="${p.y - 5}" stroke="var(--bad)" stroke-width="2.5"/>`;
      }
    });

    // 移动的 NoteBook 请求卡片，停在对应关卡下方
    const target = pts[c.stop];
    const pw = Math.min(single ? 190 : 178, W - 20);
    const ph = 52;
    const px = Math.max(4, Math.min(W - pw - 4, target.cx - pw / 2));
    const py = target.y + target.h + 18;
    const startP = pts[0];
    const sx = Math.max(4, Math.min(W - pw - 4, startP.cx - pw / 2));
    const sy = startP.y + startP.h + 18;

    o += `<line data-pin x1="${target.cx}" y1="${target.y + target.h + 1}" x2="${target.cx}" y2="${py - 2}" stroke="${col}" stroke-width="1.6" stroke-dasharray="3 2"/>`;
    o += `<g data-pkt>`;
    o += `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="4" fill="var(--shoal)" stroke="${col}" stroke-width="1.8"/>`;
    o += txt(px + pw / 2, py + 21, c.pkt, 'm', { a: 'middle', f: 'var(--ink)', w: 600, z: W < 500 ? 11 : 12 });
    o += txt(px + pw / 2, py + 40, c.badge, 's', { a: 'middle', f: col, w: 600, z: W < 500 ? 10.5 : 11.5 });
    o += `</g>`;

    const finalH = Math.max(bot, py + ph + 14);
    f.draw(o, finalH);

    if (hot) {
      const el = f.svg.querySelector('[data-pkt]');
      if (el) {
        const dx = sx - px, dy = sy - py;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
          f.anim(el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 520 });
        } else {
          f.anim(el, [{ transform: 'translateX(-12px)' }, { transform: 'translateX(4px)' }, { transform: 'none' }], { duration: 360 });
        }
      }
    }
  }

  function drawDoors(hot, v) {
    const W = f.W;
    const wide = W >= 680;
    const d = v.item;
    const doors = [
      { id: 'main', name: '普通入口', sub: '只改 spec' },
      { id: 'status', name: '/status', sub: '只改 status' },
      { id: 'scale', name: '/scale', sub: '改份数' },
    ];
    let o = txt(2, 20, 'diary 在 etcd 里的状态与三个入口', 'h', { z: W < 500 ? 14 : 16 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    let bot = 0;
    if (wide) {
      const lx = 4, lw = Math.floor(W * 0.27);
      const rx = Math.floor(W * 0.62), rw = W - rx - 4;
      const y0 = 40, dh = 56, dg = 14;
      const doorY = {};
      doors.forEach((dr, idx) => {
        const y = y0 + idx * (dh + dg);
        doorY[dr.id] = y + dh / 2;
        const active = d.door === dr.id;
        o += `<rect x="${lx}" y="${y}" width="${lw}" height="${dh}" rx="4" fill="${active ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${active ? 'var(--route)' : 'var(--rule)'}" stroke-width="${active ? 1.8 : 1.1}"/>`;
        o += txt(lx + lw / 2, y + 24, dr.name, 'm', { a: 'middle', f: active ? 'var(--ink)' : 'var(--ink-2)', w: 600, z: 13 });
        o += txt(lx + lw / 2, y + 43, dr.sub, 's', { a: 'middle', f: 'var(--ink-2)', z: 11.5 });
      });

      // 中间通道：请求药丸飞向卡片或被盾牌挡下
      const mx1 = lx + lw + 8, mx2 = rx - 8, mw = mx2 - mx1;
      if (d.door && d.sent.length) {
        const cy = doorY[d.door];
        d.sent.forEach((p, idx) => {
          const py = d.sent.length === 1 ? cy - 22 : (idx === 0 ? cy - 36 : cy + 4);
          const col = p.ok ? 'var(--ok)' : 'var(--bad)';
          o += `<g data-req="${idx}">`;
          o += `<rect x="${mx1 + 4}" y="${py}" width="${mw - 18}" height="34" rx="4" fill="var(--shoal)" stroke="${col}" stroke-width="1.5"${p.ok ? '' : ' stroke-dasharray="4 3"'}/>`;
          o += txt(mx1 + 4 + (mw - 18) / 2, py + 15, p.text, 's', { a: 'middle', f: 'var(--ink)', w: 600, z: 11 });
          o += txt(mx1 + 4 + (mw - 18) / 2, py + 29, p.ok ? '放行' : '丢弃', 's', { a: 'middle', f: col, w: 600, z: 10.5 });
          o += `</g>`;
          if (p.ok) {
            o += `<line x1="${mx2 - 14}" y1="${py + 17}" x2="${rx - 2}" y2="${py + 17}" stroke="var(--ok)" stroke-width="2" marker-end="${f.arrow('ok')}"/>`;
          } else {
            const bx = mx2 - 8, by = py + 17;
            o += `<line x1="${bx - 5}" y1="${by - 5}" x2="${bx + 5}" y2="${by + 5}" stroke="var(--bad)" stroke-width="2"/>`;
            o += `<line x1="${bx + 5}" y1="${by - 5}" x2="${bx - 5}" y2="${by + 5}" stroke="var(--bad)" stroke-width="2"/>`;
          }
        });
      } else {
        o += txt((mx1 + mx2) / 2, y0 + dh + dg / 2 + 4, '等待写入请求', 's', { a: 'middle', f: 'var(--ink-3)', z: 12 });
      }

      // 右侧 diary 卡片
      const ch = dh * 3 + dg * 2;
      o += `<rect x="${rx}" y="${y0}" width="${rw}" height="${ch}" rx="4" fill="var(--sea)" stroke="var(--ink-2)" stroke-width="1.4"/>`;
      o += txt(rx + 14, y0 + 26, 'NoteBook / diary', 'h', { z: 15 });
      o += txt(rx + rw - 14, y0 + 26, `gen = ${d.gen}`, 'm', { a: 'end', f: d.gen === 4 ? 'var(--route)' : 'var(--ink)', w: 600, z: 13 });
      o += `<line x1="${rx + 12}" y1="${y0 + 38}" x2="${rx + rw - 12}" y2="${y0 + 38}" stroke="var(--rule)"/>`;

      const rows = [
        ['spec.title', d.title, false],
        ['spec.replicas', String(d.replicas), d.door === 'scale'],
        ['status.ready', d.ready, d.door === 'status'],
      ];
      rows.forEach(([k, val, hi], idx) => {
        const ry = y0 + 52 + idx * 44;
        o += `<rect x="${rx + 12}" y="${ry}" width="${rw - 24}" height="34" rx="3" fill="${hi ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${hi ? 'var(--ok)' : 'var(--rule)'}"/>`;
        o += txt(rx + 22, ry + 22, k, 's', { f: 'var(--ink-2)', z: 12 });
        o += txt(rx + rw - 22, ry + 22, val, 'm', { a: 'end', f: hi ? 'var(--ok)' : 'var(--ink)', w: 600, z: 12.5 });
      });
      bot = y0 + ch + 14;
    } else {
      // 窄屏：上排三扇门，中间请求条，下排 diary 卡片
      const pad = 4, gap = 8, dw = Math.floor((W - pad * 2 - gap * 2) / 3), dh = 46, y0 = 38;
      doors.forEach((dr, idx) => {
        const x = pad + idx * (dw + gap);
        const active = d.door === dr.id;
        o += `<rect x="${x}" y="${y0}" width="${dw}" height="${dh}" rx="4" fill="${active ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${active ? 'var(--route)' : 'var(--rule)'}" stroke-width="${active ? 1.8 : 1.1}"/>`;
        o += txt(x + dw / 2, y0 + 20, dr.name, 'm', { a: 'middle', f: active ? 'var(--ink)' : 'var(--ink-2)', w: 600, z: 11.5 });
        o += txt(x + dw / 2, y0 + 37, dr.sub, 's', { a: 'middle', f: 'var(--ink-2)', z: 10 });
      });

      const yMid = y0 + dh + 14;
      const midH = d.sent.length > 1 ? 66 : 38;
      if (d.door && d.sent.length) {
        d.sent.forEach((p, idx) => {
          const py = yMid + idx * 34;
          const col = p.ok ? 'var(--ok)' : 'var(--bad)';
          o += `<g data-req="${idx}">`;
          o += `<rect x="12" y="${py}" width="${W - 24}" height="28" rx="4" fill="var(--shoal)" stroke="${col}" stroke-width="1.4"${p.ok ? '' : ' stroke-dasharray="4 3"'}/>`;
          o += txt(22, py + 18, p.text, 's', { f: 'var(--ink)', w: 600, z: 11 });
          o += txt(W - 22, py + 18, p.ok ? '放行' : '丢弃', 's', { a: 'end', f: col, w: 600, z: 11 });
          o += `</g>`;
        });
      } else {
        o += txt(W / 2, yMid + 22, '等待写入请求', 's', { a: 'middle', f: 'var(--ink-3)', z: 11.5 });
      }

      const yCard = yMid + midH + 14, ch = 150;
      o += `<rect x="4" y="${yCard}" width="${W - 8}" height="${ch}" rx="4" fill="var(--sea)" stroke="var(--ink-2)" stroke-width="1.4"/>`;
      o += txt(16, yCard + 24, 'NoteBook / diary', 'h', { z: 14 });
      o += txt(W - 16, yCard + 24, `gen = ${d.gen}`, 'm', { a: 'end', f: d.gen === 4 ? 'var(--route)' : 'var(--ink)', w: 600, z: 12.5 });
      const rows = [
        ['spec.title', d.title, false],
        ['spec.replicas', String(d.replicas), d.door === 'scale'],
        ['status.ready', d.ready, d.door === 'status'],
      ];
      rows.forEach(([k, val, hi], idx) => {
        const ry = yCard + 36 + idx * 36;
        o += `<rect x="14" y="${ry}" width="${W - 28}" height="28" rx="3" fill="${hi ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${hi ? 'var(--ok)' : 'var(--rule)'}"/>`;
        o += txt(24, ry + 18, k, 's', { f: 'var(--ink-2)', z: 11.5 });
        o += txt(W - 24, ry + 18, val, 'm', { a: 'end', f: hi ? 'var(--ok)' : 'var(--ink)', w: 600, z: 12 });
      });
      bot = yCard + ch + 14;
    }

    f.draw(o, bot);
    if (hot && d.sent.length) {
      f.svg.querySelectorAll('[data-req]').forEach((el) => {
        f.anim(el, wide
          ? [{ opacity: 0.2, transform: 'translateX(-18px)' }, { opacity: 1, transform: 'none' }]
          : [{ opacity: 0.2, transform: 'translateY(-10px)' }, { opacity: 1, transform: 'none' }],
          { duration: 380 });
      });
    }
  }

  function draw(hot) {
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (v.mode === 'gates') drawGates(hot, v);
    else drawDoors(hot, v);
  }

  draw(false);
  f.say(view(s).item.say);
  return { update() {}, destroy: () => f.destroy() };
}
