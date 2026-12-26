// secure-runtime：一次 cat /etc/debian_version 与十万次 getpid 走普通、gVisor、Kata 三条路时宿主机内核看到谁，以及 RuntimeClass 名字怎样找到对应 shim。
// 读数与报错取自 content/course/secure-runtime.md。
import { frame, css, txt } from './_kit.js';

export const CALL_STEPS = [
  {
    stage: 0,
    say: '三个 Pod 里运行完全相同的程序。点「下一步」看十万次 getpid 和一次 cat /etc/debian_version 分别落在哪里。',
  },
  {
    stage: 1,
    say: '连问十万次 getpid：plain 十万次全部打到宿主机内核；gVisor 由 Sentry、Kata 由虚拟机内 Linux 6.18 直接答完，宿主机内核完全看不到。',
  },
  {
    stage: 2,
    say: '读 /etc/debian_version：宿主机内核只看到 plain 的 cat、gVisor 的 runsc-sandbox（受 Seccomp 限制）、Kata 的 virtiofsd 线程，看不到容器里的 cat。',
  },
];

export const LOOKUP_STEPS = [
  {
    id: 'kata',
    label: 'kata（正常）',
    stop: 4,
    ok: true,
    say: 'runtimeClassName=kata：API Server 填上 overhead(100m/160Mi) 和 node-3 -> 调度器计账 -> kubelet 查 handler=kata -> containerd 拉起 kata shim。',
  },
  {
    id: 'typo',
    label: 'gviser（拼错）',
    stop: 0,
    ok: false,
    say: 'runtimeClassName=gviser：集群里没有这个 RuntimeClass，第一步就被 API Server 准入拒绝（Forbidden），根本不会建出 Pod。',
  },
  {
    id: 'nowhere',
    label: 'nowhere（节点未装）',
    stop: 3,
    ok: false,
    say: 'runtimeClassName=nowhere：对象存在所以通过准入和调度，到了节点 containerd 查不到 handler，卡在 ContainerCreating（no runtime configured）。',
  },
];

export const init = () => ({ mode: 'call', step: 0 });
export function view(s) {
  const mode = s.mode === 'lookup' ? 'lookup' : 'call';
  const list = mode === 'call' ? CALL_STEPS : LOOKUP_STEPS;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode, step: idx, total: list.length, done: idx === list.length - 1, item: list[idx] };
}

export default function mount(host, ctx = {}) {
  css('secure-runtime', '');
  let s = init();
  const f = frame(host, 'secure-runtime', {
    label: '普通容器、gVisor 与 Kata 的系统调用路径与 RuntimeClass 查找链',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('场景', [['call', '三条调用路'], ['lookup', '找到对应 shim']], 'call', (v) => {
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

  function drawCall(hot, v) {
    const W = f.W;
    const st = v.item.stage;
    const wide = W >= 680;
    const head = st === 0 ? '三条路径起点：容器内应用发起系统调用' : st === 1 ? '10 万次 getpid：只有 plain 打到宿主机内核' : 'cat 读文件：宿主机内核看到三个不同的调用者';
    let o = txt(2, 20, head, 'h', { f: st === 0 ? 'var(--ink)' : 'var(--route)', z: W < 500 ? 13 : 15.5 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const lanes = [
      {
        name: 'plain (runc)',
        ver: '5.14 宿主机内核',
        mid: null,
        mid2: null,
        col: 'var(--warn)',
        pidHit: '100013 次直达',
        openHit: '看到：cat',
      },
      {
        name: 'gVisor (runsc)',
        ver: '4.19-gvisor 伪装',
        mid: 'runsc-sandbox',
        mid2: 'Seccomp: 2 受限',
        col: 'var(--route)',
        pidHit: '沙箱内答完 (0)',
        openHit: '看到：runsc-sandbox',
      },
      {
        name: 'Kata (VM)',
        ver: '6.18 独立内核',
        mid: 'Linux 6.18 虚机',
        mid2: 'virtiofsd 递文件',
        col: 'var(--ok)',
        pidHit: '虚机内答完 (0)',
        openHit: '看到：virtiofsd',
      },
    ];

    let bot = 0;
    if (wide) {
      const gap = 16, cw = Math.floor((W - 8 - gap * 2) / 3);
      const yApp = 40, hApp = 46;
      const yMid = 108, hMid = 58;
      const yHost = 194, hHost = 54;

      // 底部共享宿主机内核条
      o += `<rect x="4" y="${yHost}" width="${W - 8}" height="${hHost}" rx="5" fill="var(--sea)" stroke="var(--ink-2)" stroke-width="1.5"/>`;
      o += txt(14, yHost + 20, '宿主机 Linux 5.14 内核（node-3）', 'm', { w: 600, z: 12.5 });

      lanes.forEach((ln, idx) => {
        const x = 4 + idx * (cw + gap), cx = x + cw / 2;
        // 顶：容器应用
        o += `<rect x="${x}" y="${yApp}" width="${cw}" height="${hApp}" rx="4" fill="var(--shoal)" stroke="${ln.col}" stroke-width="1.4"/>`;
        o += txt(cx, yApp + 20, ln.name, 'm', { a: 'middle', f: 'var(--ink)', w: 600, z: 12.5 });
        o += txt(cx, yApp + 37, ln.ver, 's', { a: 'middle', f: 'var(--ink-2)', z: 11 });

        if (ln.mid) {
          // 中间拦截/虚拟机墙
          const midActive = st >= 1;
          o += `<rect x="${x}" y="${yMid}" width="${cw}" height="${hMid}" rx="4" fill="${midActive ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${ln.col}" stroke-width="${midActive ? 1.8 : 1.2}"/>`;
          o += txt(cx, yMid + 24, ln.mid, 'm', { a: 'middle', f: ln.col, w: 600, z: 12.5 });
          o += txt(cx, yMid + 44, ln.mid2, 's', { a: 'middle', f: 'var(--ink-2)', z: 11 });
          // 上连线
          o += `<line x1="${cx}" y1="${yApp + hApp}" x2="${cx}" y2="${yMid - 2}" stroke="${ln.col}" stroke-width="1.8" marker-end="${f.arrow(idx === 2 ? 'ok' : 'route')}"/>`;
          // 下连线：第 2 步 (getpid) 不穿透；第 3 步 (cat) 才经帮手穿透
          if (st === 2) {
            o += `<line x1="${cx}" y1="${yMid + hMid}" x2="${cx}" y2="${yHost - 2}" stroke="${ln.col}" stroke-width="1.8" stroke-dasharray="4 3" marker-end="${f.arrow(idx === 2 ? 'ok' : 'route')}"/>`;
          } else if (st === 1) {
            o += txt(cx, yMid + hMid + 18, '未触及宿主机内核', 's', { a: 'middle', f: 'var(--ok)', w: 600, z: 11 });
          }
        } else {
          // plain 直通宿主机内核
          o += `<line x1="${cx}" y1="${yApp + hApp}" x2="${cx}" y2="${yHost - 2}" stroke="${st >= 1 ? 'var(--warn)' : 'var(--ink-3)'}" stroke-width="${st >= 1 ? 2.4 : 1.5}" marker-end="${f.arrow('route')}"/>`;
          if (st >= 1) {
            o += txt(cx + 8, yMid + 30, '直接系统调用', 's', { f: 'var(--warn)', w: 600, z: 11 });
          }
        }

        // 宿主机内核底栏里每列看到的
        if (st >= 1) {
          const seenTxt = st === 1 ? ln.pidHit : ln.openHit;
          const sc = st === 1 && idx === 0 ? 'var(--warn)' : st === 1 ? 'var(--ok)' : ln.col;
          o += `<g data-hit="${idx}">`;
          o += txt(cx, yHost + 42, seenTxt, 's', { a: 'middle', f: sc, w: 600, z: 12 });
          o += `</g>`;
        }
      });

      // 移动的调用圆点（落在连线上，不遮挡框内文字）
      if (st >= 1) {
        lanes.forEach((ln, idx) => {
          const cx = 4 + idx * (cw + gap) + cw / 2;
          const dy = idx === 0 || st === 2 ? yHost - 10 : yMid - 10;
          o += `<circle data-dot="${idx}" cx="${cx}" cy="${dy}" r="5.5" fill="${ln.col}"/>`;
        });
      }
      bot = yHost + hHost + 14;
    } else {
      // 窄/中屏：三行卡片，每行左到右展示「应用 -> 中间墙 -> 宿主机看到」
      const y0 = 38, rh = 66, rg = 10;
      lanes.forEach((ln, idx) => {
        const y = y0 + idx * (rh + rg);
        o += `<rect x="4" y="${y}" width="${W - 8}" height="${rh}" rx="4" fill="var(--sea)" stroke="${ln.col}" stroke-width="1.3"/>`;
        o += txt(12, y + 20, ln.name, 'm', { f: 'var(--ink)', w: 600, z: 12 });
        o += txt(W - 12, y + 20, ln.ver, 's', { a: 'end', f: 'var(--ink-2)', z: 10.5 });

        const midTxt = ln.mid ? `${ln.mid} · ${ln.mid2}` : '无中间墙，直达宿主机 Linux 5.14';
        o += txt(12, y + 39, midTxt, 's', { f: 'var(--ink-2)', z: 10.5 });

        if (st >= 1) {
          const seenTxt = st === 1 ? `getpid: ${ln.pidHit}` : `openat: ${ln.openHit}`;
          const sc = st === 1 && idx === 0 ? 'var(--warn)' : st === 1 ? 'var(--ok)' : ln.col;
          o += `<g data-hit="${idx}">`;
          o += txt(12, y + 57, seenTxt, 's', { f: sc, w: 600, z: 11 });
          o += `</g>`;
        }
      });
      bot = y0 + lanes.length * (rh + rg) + 6;
    }

    f.draw(o, bot);
    if (hot && st >= 1) {
      f.svg.querySelectorAll('[data-dot]').forEach((el) => {
        f.anim(el, [{ opacity: 0.2, transform: 'translateY(-40px)' }, { opacity: 1, transform: 'none' }], { duration: 460 });
      });
      f.svg.querySelectorAll('[data-hit]').forEach((el) => {
        f.anim(el, [{ opacity: 0.2 }, { opacity: 1 }], { duration: 360 });
      });
    }
  }

  function drawLookup(hot, v) {
    const W = f.W;
    const st = v.item;
    const col = st.ok ? 'var(--ok)' : 'var(--bad)';
    let o = txt(2, 20, `查找链路：${st.label}`, 'h', { f: col, z: W < 500 ? 13.5 : 16 })
      + txt(W - 2, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    const boxes = [
      { t: '1 API Server', s: '查 RuntimeClass' },
      { t: '2 调度器', s: '算 overhead' },
      { t: '3 kubelet', s: '查 handler' },
      { t: '4 containerd', s: '找 shim 路径' },
      { t: '5 shim v2', s: '拉起沙箱' },
    ];
    const shortBoxes = [
      { t: '1 API', s: '查对象' },
      { t: '2 调度', s: '算开销' },
      { t: '3 kubelet', s: '查名' },
      { t: '4 ctrd', s: '找 shim' },
      { t: '5 shim', s: '拉沙箱' },
    ];

    const single = W >= 780;
    const list = W < 500 ? shortBoxes : boxes;
    const pts = [];
    let bot = 0;

    if (single) {
      const gap = 14, bw = Math.floor((W - 8 - gap * 4) / 5), bh = 58, y0 = 46;
      list.forEach((b, i) => {
        const x = 4 + i * (bw + gap);
        pts.push({ x, y: y0, w: bw, h: bh, cx: x + bw / 2, cy: y0 + bh / 2 });
        if (i < 4) {
          o += `<line x1="${x + bw}" y1="${y0 + bh / 2}" x2="${x + bw + gap - 2}" y2="${y0 + bh / 2}" stroke="${i < st.stop ? 'var(--route)' : 'var(--rule)'}" stroke-width="1.8" marker-end="${f.arrow(i < st.stop ? 'route' : 'ink-3')}"/>`;
        }
      });
      bot = y0 + bh + 66;
    } else {
      const gapX = 10, bw = Math.floor((W - 8 - gapX * 2) / 3), bh = 48, y1 = 42, y2 = 112;
      list.forEach((b, i) => {
        const row = i < 3 ? 0 : 1, c = row === 0 ? i : i - 3;
        const x = 4 + c * (bw + gapX), y = row === 0 ? y1 : y2;
        pts.push({ x, y, w: bw, h: bh, cx: x + bw / 2, cy: y + bh / 2 });
      });
      bot = y2 + bh + 64;
    }

    list.forEach((b, i) => {
      const p = pts[i];
      const isStop = i === st.stop;
      const isBefore = i < st.stop;
      const stroke = isStop ? col : isBefore ? 'var(--route)' : 'var(--rule)';
      o += `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="4" fill="${isStop ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${stroke}" stroke-width="${isStop ? 1.8 : 1.1}"/>`;
      o += txt(p.cx, p.y + (single ? 24 : 20), b.t, 'm', { a: 'middle', f: isStop ? col : 'var(--ink)', w: 600, z: W < 500 ? 11 : 12.5 });
      o += txt(p.cx, p.y + (single ? 44 : 38), b.s, 's', { a: 'middle', f: 'var(--ink-2)', z: W < 500 ? 10 : 11 });
    });

    // 底部结果条
    const ry = bot - 48;
    const resTxt = st.id === 'kata' ? '成功：启动 cloud-hypervisor 虚拟机' : st.id === 'typo' ? 'Forbidden：RuntimeClass gviser 不存在' : 'ContainerCreating：节点无 nowhere 配置';
    o += `<g data-res>`;
    o += `<rect x="4" y="${ry}" width="${W - 8}" height="36" rx="4" fill="var(--shoal)" stroke="${col}" stroke-width="1.5"/>`;
    o += txt(W / 2, ry + 23, resTxt, 's', { a: 'middle', f: col, w: 600, z: W < 500 ? 11 : 12.5 });
    o += `</g>`;

    f.draw(o, bot);
    if (hot) {
      const el = f.svg.querySelector('[data-res]');
      if (el) f.anim(el, [{ opacity: 0.25, transform: 'translateX(-12px)' }, { opacity: 1, transform: 'none' }], { duration: 360 });
    }
  }

  function draw(hot) {
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (v.mode === 'call') drawCall(hot, v);
    else drawLookup(hot, v);
  }

  draw(false);
  f.say(view(s).item.say);
  return { update() {}, destroy: () => f.destroy() };
}
