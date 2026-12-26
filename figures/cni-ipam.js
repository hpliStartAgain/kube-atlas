// cni-ipam：上方画两棒插件链（1 flannel 内部委派 bridge 与 host-local，2 portmap）的正向 ADD 与倒序 DEL 走动轨迹，下方画磁盘地址登记格，展示 portmap 缺失时倒序第一步断开、格子没还。
import { frame, css, txt } from './_kit.js';

export const SLOTS = ['.81', '.82', '.83', '.84', '.85', '.86', '.87', '.88'];

export const MODES = {
  leak: {
    label: 'portmap 缺失导致泄漏',
    steps: [
      {
        name: '初始：portmap 被挪走，地址池空闲',
        portmapOk: false,
        addReach: 0, delReach: 0, dropAt: null,
        cells: {},
        live: 0,
        say: '之前的 notes 删掉时已归还 .81。现在把 /opt/cni/bin/portmap 挪走改名，再创建新 Pod。',
      },
      {
        name: '第 1 次正向 ADD：flannel 委派占下 .82，撞断在 portmap',
        short: '第 1 次 ADD：占 .82 撞断在 portmap',
        portmapOk: false,
        addReach: 2, addFail: true, delReach: 0, dropAt: '.82',
        cells: { '.82': 'active' },
        live: 0,
        say: 'ADD 先跑第一棒 flannel，它在内部委派 bridge 与 host-local 在磁盘上占下 .82 这一格；走到第二棒 portmap 时找不到程序报错。',
      },
      {
        name: '倒序 DEL 第一步就断在 portmap，.82 没还',
        portmapOk: false,
        addReach: 0, delReach: 1, delFail: true, dropAt: null,
        cells: { '.82': 'leak' },
        live: 0,
        say: '运行时按规范倒序做 DEL 清理（2 → 1），第一步就撞在缺失的 portmap 上立即返回，没退回第一棒 flannel，.82 变成无主格子留在磁盘上。',
      },
      {
        name: '45 秒重试 4 次：.82 到 .85 连漏 4 格',
        portmapOk: false,
        addReach: 2, addFail: true, delReach: 1, delFail: true, dropAt: '.85',
        cells: { '.82': 'leak', '.83': 'leak', '.84': 'leak', '.85': 'leak' },
        live: 0,
        say: 'kubelet 不断重试建沙箱，每次第一棒占一格、倒序都断在第二棒 portmap。45 秒后活着的沙箱是 0 个，磁盘上已经躺着 4 格无主地址。',
      },
      {
        name: '放回 portmap 拿到 .86，漏掉的 4 格要核对后手工还',
        short: '放回 portmap 占 .86，4 格需手工还',
        portmapOk: true,
        addReach: 2, addFail: false, delReach: 0, dropAt: '.86',
        cells: { '.82': 'leak', '.83': 'leak', '.84': 'leak', '.85': 'leak', '.86': 'ok' },
        live: 1,
        say: '把 portmap 放回去后，新 Pod 顺利拿走 .86 跑起来，但 .82 到 .85 不会自动消失，必须用 crictl inspectp 确认沙箱不存在后再手工删文件归还。',
      },
    ],
  },
  normal: {
    label: '正常 ADD 与 DEL',
    steps: [
      {
        name: '初始：两棒插件齐备，地址池空闲',
        portmapOk: true,
        addReach: 0, delReach: 0, dropAt: null,
        cells: {},
        live: 0,
        say: 'containerd 建好网络空间后，按配置列表依次调用两棒插件。此时磁盘登记目录里没有占用的格子。',
      },
      {
        name: '正向 ADD 第一棒：flannel 委派占下 .81',
        portmapOk: true,
        addReach: 1, addFail: false, delReach: 0, dropAt: '.81',
        cells: { '.81': 'active' },
        live: 0,
        say: '第一棒 flannel 读出本机子网，在内部委派 bridge，bridge 再调用 host-local 用 O_EXCL|O_CREATE 抢建文件，占下 .81 这一格。',
      },
      {
        name: '正向 ADD 穿过第二棒 portmap，Pod 拿到 .81 就绪',
        short: '正向 ADD 过 portmap，.81 就绪',
        portmapOk: true,
        addReach: 2, addFail: false, delReach: 0, dropAt: null,
        cells: { '.81': 'ok' },
        live: 1,
        say: '第二棒 portmap 跑完退出，整条链返回成功，containerd 随后拉起 pause 沙箱，notes 在 .81 上就绪。',
      },
      {
        name: '删除 Pod：倒序 DEL（2 → 1）归还 .81',
        portmapOk: true,
        addReach: 0, delReach: 2, delFail: false, returnAt: '.81',
        cells: {},
        live: 0,
        say: '删除 Pod 时倒序执行 DEL：先过第二棒 portmap，再退回第一棒 flannel，由它调用 bridge 与 host-local 删掉 .81 的文件把格子还回池子。',
      },
    ],
  },
};

export const init = () => ({ mode: 'leak', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'leak';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('cni-ipam', '');
  let s = init();
  const f = frame(host, 'cni-ipam', { label: 'CNI 两棒插件链（flannel 委派 bridge 与 host-local、portmap）正向 ADD 与倒序 DEL 及磁盘地址登记格', render: draw, onSay: ctx.onSay });

  f.seg('过程', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'leak', (m) => {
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
    draw();
  });

  function draw(hot) {
    const N = !f.wide, W = f.W, v = view(s);
    let o = '';

    o += txt(0, 20, N && v.short ? v.short : v.name, 'h', { f: v.delFail || v.addFail ? 'var(--bad)' : 'var(--route)', z: N ? 13 : 16 });
    o += txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // 上半部：两棒插件链（1 flannel 内部委派 bridge + host-local，2 portmap）
    const gap = N ? 16 : 54;
    const w1 = Math.floor((W - gap - 4) * (N ? 0.63 : 0.64));
    const w2 = W - 4 - gap - w1;
    const x1 = 2, x2 = x1 + w1 + gap;
    const cx1 = x1 + w1 / 2, cx2 = x2 + w2 / 2;
    const bh = N ? 84 : 92;
    const yBox = 58;

    // 上方：正向 ADD 走动轨迹（左 -> 右）
    const yAdd = yBox - 16;
    if (v.addReach > 0) {
      const addCol = v.addFail ? 'route' : 'ok';
      if (v.addReach === 1) {
        o += `<path data-flow d="M${x1 + 14} ${yAdd}H${cx1}V${yBox - 4}" fill="none" stroke="var(--${addCol})" stroke-width="2.2" marker-end="${f.arrow(addCol)}"/>`;
        o += txt(cx1, yAdd - 6, '正向 ADD：第 1 棒', 's', { a: 'middle', f: `var(--${addCol})`, w: 600, z: N ? 10.5 : 12 });
      } else {
        const endX = v.addFail ? x2 - 4 : cx2;
        o += `<path data-flow d="M${cx1} ${yBox - 2}V${yAdd}H${endX}V${yBox - 4}" fill="none" stroke="var(--${addCol})" stroke-width="2.2" marker-end="${f.arrow(addCol)}"/>`;
        o += txt((cx1 + endX) / 2, yAdd - 6, v.addFail ? '正向 ADD → 撞断在 portmap' : '正向 ADD：1 → 2', 's', { a: 'middle', f: `var(--${addCol})`, w: 600, z: N ? 10.5 : 12 });
      }
    } else {
      o += `<line x1="${cx1}" y1="${yAdd}" x2="${cx2}" y2="${yAdd}" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
      o += txt((cx1 + cx2) / 2, yAdd - 6, '正向 ADD 顺序：1 → 2', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 10.5 : 11.5 });
    }

    // 第一棒：1 flannel（外框 + 内部委派 bridge / host-local）
    const p1Active = Boolean(v.dropAt || v.returnAt || v.addReach >= 1);
    const p1Stroke = p1Active ? 'var(--route)' : 'var(--ink-3)';
    const p1Fill = p1Active ? 'var(--route-wash)' : 'var(--sea)';
    o += `<rect x="${x1}" y="${yBox}" width="${w1}" height="${bh}" rx="3" fill="${p1Fill}" stroke="${p1Stroke}" stroke-width="${p1Active ? 1.8 : 1.1}"/>`;
    o += txt(x1 + 10, yBox + 20, '1 flannel', 'm', { f: 'var(--ink)', w: 600, z: N ? 11.5 : 13.5 });
    o += txt(x1 + w1 - 10, yBox + 20, N ? '读子网' : '读 subnet.env 并委派', 's', { a: 'end', f: 'var(--ink-2)', z: N ? 10 : 11.5 });

    // flannel 内部委派区域
    let hlCx = cx1;
    if (N) {
      const ix = x1 + 8, iy = yBox + 29, iw = w1 - 16, ih = bh - 37;
      const hi = Boolean(v.dropAt || v.returnAt);
      o += `<rect x="${ix}" y="${iy}" width="${iw}" height="${ih}" rx="3" fill="var(--sea)" stroke="${hi ? 'var(--route)' : 'var(--rule)'}" stroke-width="${hi ? 1.5 : 1}" stroke-dasharray="4 3"/>`;
      o += txt(ix + iw / 2, iy + 18, '委派：bridge → host-local', 's', { a: 'middle', f: hi ? 'var(--route)' : 'var(--ink)', w: 600, z: 10 });
      o += txt(ix + iw / 2, iy + 36, '插网桥 · 读写磁盘格', 's', { a: 'middle', f: 'var(--ink-2)', z: 10 });
    } else {
      const ix = x1 + 12, iy = yBox + 30, iw = w1 - 24, ih = bh - 40;
      const subGap = 24;
      const subW = Math.floor((iw - subGap) / 2);
      const bxB = ix, bxH = ix + subW + subGap;
      const hi = Boolean(v.dropAt || v.returnAt);
      hlCx = bxH + subW / 2;
      o += `<rect x="${bxB}" y="${iy}" width="${subW}" height="${ih}" rx="3" fill="var(--sea)" stroke="var(--rule)" stroke-dasharray="4 3"/>`;
      o += txt(bxB + subW / 2, iy + 20, '委派：bridge', 's', { a: 'middle', f: 'var(--ink)', w: 600, z: 11.5 });
      o += txt(bxB + subW / 2, iy + 39, '建 veth 插网桥', 's', { a: 'middle', f: 'var(--ink-2)', z: 10.5 });

      o += `<line x1="${bxB + subW + 2}" y1="${iy + ih / 2}" x2="${bxH - 4}" y2="${iy + ih / 2}" stroke="var(--${hi ? 'route' : 'ink-3'})" stroke-width="1.5" marker-end="${f.arrow(hi ? 'route' : 'ink-3')}"/>`;

      o += `<rect x="${bxH}" y="${iy}" width="${subW}" height="${ih}" rx="3" fill="${hi ? 'var(--shoal)' : 'var(--sea)'}" stroke="${hi ? 'var(--route)' : 'var(--rule)'}" stroke-width="${hi ? 1.6 : 1}" stroke-dasharray="4 3"/>`;
      o += txt(bxH + subW / 2, iy + 20, 'host-local', 's', { a: 'middle', f: hi ? 'var(--route)' : 'var(--ink)', w: 600, z: 11.5 });
      o += txt(bxH + subW / 2, iy + 39, '抢建 / 删除磁盘格', 's', { a: 'middle', f: 'var(--ink-2)', z: 10.5 });
    }

    // 第二棒：2 portmap
    const p2Bad = !v.portmapOk;
    const p2Active = v.portmapOk && v.addReach === 2;
    const p2Stroke = p2Bad ? 'var(--bad)' : p2Active ? 'var(--route)' : 'var(--ink-3)';
    const p2Fill = p2Bad ? 'var(--shoal)' : p2Active ? 'var(--route-wash)' : 'var(--sea)';
    o += `<rect x="${x2}" y="${yBox}" width="${w2}" height="${bh}" rx="3" fill="${p2Fill}" stroke="${p2Stroke}" stroke-width="${p2Bad || p2Active ? 1.8 : 1.1}"${p2Bad ? ' stroke-dasharray="5 4"' : ''}/>`;
    o += txt(cx2, yBox + (N ? 36 : 40), '2 portmap', 'm', { a: 'middle', f: p2Bad ? 'var(--bad)' : 'var(--ink)', w: 600, z: N ? 11.5 : 13.5 });
    o += txt(cx2, yBox + (N ? 58 : 62), v.portmapOk ? (N ? '端口映射' : '宿主机端口映射') : '文件缺失', 's', { a: 'middle', f: p2Bad ? 'var(--bad)' : 'var(--ink-2)', z: N ? 10 : 11.5 });

    // 下方：倒序 DEL 走动轨迹（右 -> 左：2 -> 1）
    const yDel = yBox + bh + 20;
    if (v.delReach > 0) {
      if (v.delFail) {
        const xBreak = x2 - 8;
        o += `<path data-flow d="M${cx2} ${yBox + bh + 2}V${yDel}H${xBreak}" fill="none" stroke="var(--bad)" stroke-width="2.4"/>`;
        o += `<line x1="${xBreak - 5}" y1="${yDel - 6}" x2="${xBreak + 5}" y2="${yDel + 6}" stroke="var(--bad)" stroke-width="2.4"/>`;
        o += `<line x1="${xBreak + 5}" y1="${yDel - 6}" x2="${xBreak - 5}" y2="${yDel + 6}" stroke="var(--bad)" stroke-width="2.4"/>`;
        o += `<line x1="${cx1}" y1="${yDel}" x2="${xBreak - 10}" y2="${yDel}" stroke="var(--rule)" stroke-dasharray="4 4"/>`;
        o += txt(W - 2, yDel + 16, N ? 'DEL 断在第一步' : '倒序 DEL 第一步即报错返回', 's', { a: 'end', f: 'var(--bad)', w: 600, z: N ? 10.5 : 11.5 });
        o += txt(x1 + 2, yDel + 16, N ? '没退回 flannel' : '没退回 flannel 归还地址', 's', { a: 'start', f: 'var(--ink-3)', z: N ? 10 : 11.5 });
      } else {
        o += `<path data-flow d="M${cx2} ${yBox + bh + 2}V${yDel}H${cx1}V${yBox + bh + 4}" fill="none" stroke="var(--ok)" stroke-width="2.2" marker-end="${f.arrow('ok')}"/>`;
        o += txt(W - 2, yDel + 16, N ? '倒序 DEL：2 → 1（归还）' : '倒序 DEL：2 → 1（委派 host-local 归还）', 's', { a: 'end', f: 'var(--ok)', w: 600, z: N ? 10.5 : 11.5 });
      }
    } else {
      o += `<line x1="${cx1}" y1="${yDel}" x2="${cx2}" y2="${yDel}" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
      o += txt(W - 2, yDel + 16, '倒序 DEL：2 → 1', 's', { a: 'end', f: 'var(--ink-3)', z: N ? 10.5 : 11.5 });
    }

    // 下半部：磁盘地址登记格（/var/lib/cni/networks/cbr0）
    const leakCount = Object.values(v.cells).filter((x) => x === 'leak').length;
    const gY = yDel + 42;
    const cols = N ? 4 : 8;
    const cGap = N ? 8 : 10;
    const cw = Math.floor((W - 4 - (cols - 1) * cGap) / cols);
    const ch = 50;
    const rowGap = 14;
    const cellPos = {};

    SLOTS.forEach((ip, i) => {
      const col = i % cols, row = Math.floor(i / cols);
      const x = 2 + col * (cw + cGap);
      const y = gY + row * (ch + rowGap);
      cellPos[ip] = { cx: x + cw / 2, top: y, row };
      const st = v.cells[ip] || 'free';
      const isHot = ip === v.dropAt || ip === v.returnAt;
      const stroke = st === 'leak' ? 'var(--bad)' : st === 'ok' ? 'var(--ok)' : st === 'active' ? 'var(--route)' : 'var(--rule)';
      const fill = st === 'leak' ? f.hatch : st === 'ok' ? 'var(--route-wash)' : st === 'active' ? 'var(--route-wash)' : 'var(--sea)';
      const lab = st === 'leak' ? '无主' : st === 'ok' ? 'notes' : st === 'active' ? '刚占下' : '空闲';
      const labCol = st === 'leak' ? 'var(--bad)' : st === 'ok' ? 'var(--ok)' : st === 'active' ? 'var(--route)' : 'var(--ink-3)';

      o += `<rect${isHot ? ' data-flow' : ''} x="${x}" y="${y}" width="${cw}" height="${ch}" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="${st === 'free' ? 1.1 : 1.9}"/>`;
      o += txt(x + cw / 2, y + 20, ip, 'm', { a: 'middle', f: st === 'free' ? 'var(--ink-2)' : 'var(--ink)', w: 600, z: N ? 12 : 13 });
      o += txt(x + cw / 2, y + 39, lab, 's', { a: 'middle', f: labCol, w: st === 'free' ? 400 : 600, z: N ? 10.5 : 11.5 });
    });

    // host-local 与目标格子之间的「占格 / 还格」连线（绕开文字与上排格子）
    if (v.dropAt && cellPos[v.dropAt]) {
      const { cx: tx, top: ty, row } = cellPos[v.dropAt];
      const sx2 = hlCx, sy2 = yBox + bh;
      const midY = yDel + 28;
      if (N && row === 1) {
        const midGapX = 2 + 2 * cw + 1.5 * cGap;
        const betweenY = gY + ch + rowGap / 2;
        o += `<path d="M${sx2} ${sy2 + 2}V${midY}H${midGapX}V${betweenY}H${tx}V${ty - 3}" fill="none" stroke="var(--route)" stroke-width="1.6" stroke-dasharray="4 3" marker-end="${f.arrow('route')}"/>`;
      } else {
        o += `<path d="M${sx2} ${sy2 + 2}V${midY}H${tx}V${ty - 3}" fill="none" stroke="var(--route)" stroke-width="1.6" stroke-dasharray="4 3" marker-end="${f.arrow('route')}"/>`;
      }
    }
    if (v.returnAt && cellPos[v.returnAt]) {
      const { cx: tx, top: ty } = cellPos[v.returnAt];
      const sx2 = hlCx, sy2 = yBox + bh;
      const midY = yDel + 28;
      o += `<path d="M${tx} ${ty - 2}V${midY}H${sx2}V${sy2 + 4}" fill="none" stroke="var(--ok)" stroke-width="1.8" stroke-dasharray="4 3" marker-end="${f.arrow('ok')}"/>`;
    }

    const rowsCount = Math.ceil(SLOTS.length / cols);
    const capY = gY + rowsCount * ch + (rowsCount - 1) * rowGap + 20;
    o += txt(2, capY, N ? '磁盘格 (198.51.100.x)' : '磁盘地址登记格：/var/lib/cni/networks/cbr0/（198.51.100.x）', 's', { f: 'var(--ink-2)', w: 600, z: N ? 11 : 12 });
    o += txt(W - 2, capY, `活着沙箱 ${v.live} · 无主 ${leakCount}`, 's', { a: 'end', f: leakCount > 0 ? 'var(--bad)' : 'var(--ink-2)', w: leakCount > 0 ? 600 : 400, z: N ? 11 : 12 });
    f.draw(o, capY + 12);

    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });
    if (hot) {
      f.svg.querySelectorAll('[data-flow]').forEach((el) => f.anim(el, [{ opacity: 0.25 }, { opacity: 1 }], { duration: 380 }));
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
