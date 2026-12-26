// socket-path：报文从到达网卡、硬中断、NAPI 软中断、IP/TCP 逐层拆包、入队唤醒到 notes 调用 read 的 7 步全程。
import { frame, css, txt } from './_kit.js';

export const STAGES = [
  {
    t: '出发前', cpu: 'CPU2 空闲', who: 'swapper/2', active: 'nic',
    layers: ['Eth 14B', 'IP 20B', 'TCP 32B', 'HTTP 16B'],
    queue: '空', notesState: '睡在 epoll_pwait',
    say: '连接已建好，notes 睡在 epoll_pwait 上等待。一帧装着 16 字节 GET 请求的报文刚飞到 node-1 的网卡。',
  },
  {
    t: '0.0 us', cpu: 'CPU2 硬中断', who: '网卡中断', active: 'irq',
    layers: ['Eth 14B', 'IP 20B', 'TCP 32B', 'HTTP 16B'],
    queue: '空', notesState: '睡在 epoll_pwait',
    say: '0.0 us：网卡发出硬件中断。处理函数极短，只关掉队列中断、登记 NAPI 并标记 NET_RX 软中断，不拆包。',
  },
  {
    t: '7.1 us', cpu: 'CPU2 软中断', who: '软中断取包', active: 'napi',
    layers: ['IP 20B', 'TCP 32B', 'HTTP 16B'],
    queue: '空', notesState: '睡在 epoll_pwait',
    say: '7.1 us：硬中断退出前触发 NET_RX 软中断。内核轮询网卡取出包，核对目的 MAC 并剥掉 14 字节以太网头。',
  },
  {
    t: '20.2 us', cpu: 'CPU2 软中断', who: 'IP 层', active: 'ip',
    layers: ['TCP 32B', 'HTTP 16B'],
    queue: '空', notesState: '睡在 epoll_pwait',
    say: '20.2 us：进入 IP 层。确认目的 IP 192.0.2.14 属于本机，按协议号 6 决定交给 TCP，剥掉 20 字节 IP 头。',
  },
  {
    t: '39.6 us', cpu: 'CPU2 软中断', who: 'TCP 层', active: 'tcp',
    layers: ['HTTP 16B'],
    queue: '空', notesState: '睡在 epoll_pwait',
    say: '39.6 us：进入 TCP 层。按四元组查已建连接哈希表命中 notes 的连接，校验序号并剥掉 32 字节 TCP 头。',
  },
  {
    t: '54.1 us', cpu: 'CPU2 软中断', who: '入队并通知', active: 'queue',
    layers: ['HTTP 16B'],
    queue: '16 B 待读', notesState: '准备唤醒 (98.5 us)',
    say: '54.1 us：数据放进接收队列，sock_def_readable 通知 epoll；98.5 us 时将 notes（线程 9383）标成可运行。',
  },
  {
    t: '126.6 us', cpu: 'CPU1 调度', who: '切到 notes', active: 'wake',
    layers: ['HTTP 16B'],
    queue: '16 B 待读', notesState: 'epoll_pwait 返回 1',
    say: '126.6 us：CPU1 的调度器切到 notes（9383）；138.3 us 时 epoll_pwait 返回 1，通知这个连接可读。',
  },
  {
    t: '180.8 us', cpu: 'CPU1 用户态', who: 'notes: read()', active: 'read',
    layers: ['HTTP 16B'],
    queue: '已取走 (0 B)', notesState: '拿到 16 字节',
    say: '180.8 us：notes 发起 read() 系统调用，把 16 字节从内核接收队列拷进用户内存。全程接力完成。',
  },
];

const NEXT_TEXT = [
  '1. 网卡硬中断 (0.0 us)',
  '2. 软中断取包剥 Eth (7.1 us)',
  '3. IP 层拆包 (20.2 us)',
  '4. TCP 查四元组 (39.6 us)',
  '5. 入队并通知 epoll (54.1 us)',
  '6. 调度器切上 CPU1 (126.6 us)',
  '7. notes 调用 read (180.8 us)',
];

export const init = () => ({ step: 0 });
export function view(s) {
  const idx = Math.max(0, Math.min(s.step, STAGES.length - 1));
  return { ...STAGES[idx], step: idx, total: STAGES.length, done: idx === STAGES.length - 1 };
}

export default function mount(host, ctx = {}) {
  css('socket-path', '');
  let s = init();
  const f = frame(host, 'socket-path', { label: '报文从网卡到达 notes 进程 read 的全程', render: draw, onSay: ctx.onSay });

  const bNext = f.btn(NEXT_TEXT[0], () => {
    const v = view(s);
    if (!v.done) {
      s.step++;
      f.say(view(s).say);
      draw();
      f.anim(f.svg.querySelector('[data-hot]'), [{ opacity: 0.25 }, { opacity: 1 }], { duration: 420 });
    }
  });
  const bReset = f.btn('重来', () => {
    s = init();
    f.say(view(s).say);
    draw();
  });

  function drawPacket(x, y, w, layers) {
    // 画出仍在报文外层的协议头与最里面的 HTTP 数据
    const n = layers.length;
    const gap = 4;
    const pw = (w - gap * (n - 1)) / n;
    let m = '';
    layers.forEach((lab, i) => {
      const isData = i === n - 1;
      const lx = x + i * (pw + gap);
      m += `<rect x="${lx}" y="${y}" width="${pw}" height="28" fill="${isData ? 'var(--route-wash)' : 'var(--shoal)'}" stroke="${isData ? 'var(--route)' : 'var(--ink-3)'}"/>`;
      m += txt(lx + pw / 2, y + 18, lab, 's', { a: 'middle', f: isData ? 'var(--ink)' : 'var(--ink-2)', w: isData ? 600 : 400 });
    });
    return m;
  }

  function stageBox(x, y, w, h, title, sub, active, passed, z = 12) {
    const stroke = active ? 'var(--route)' : (passed ? 'var(--ok)' : 'var(--ink-3)');
    const fill = active ? 'var(--route-wash)' : 'var(--sea)';
    let m = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="${active ? 2 : 1}"${active ? ' data-hot' : ''}/>`;
    m += txt(x + 8, y + 19, title, 's', { f: 'var(--ink)', w: active ? 600 : 400, z });
    m += txt(x + 8, y + 37, sub, 's', { f: active ? 'var(--ink)' : 'var(--ink-2)', z: Math.max(9.5, z - 0.5) });
    return m;
  }

  function draw() {
    const N = !f.wide, W = f.W, v = view(s);
    const st = v.step;
    let o = '';

    // 顶部状态栏
    o += txt(0, 20, `${v.t}  ${v.cpu}`, 'h', { f: st === 0 ? 'var(--ink)' : 'var(--route)', z: N ? 14 : 16 });
    o += txt(W, 20, `第 ${st} / ${STAGES.length - 1} 步`, 's', { a: 'end' });

    // 报文拆包条
    const pktY = 32;
    o += txt(0, pktY + 12, '此刻报文还剩哪些层：', 's', { f: 'var(--ink-2)' });
    o += drawPacket(N ? 0 : 148, N ? pktY + 20 : pktY - 4, N ? W : W - 148, v.layers);

    if (N) {
      // 窄屏（390px）：纵向两区（CPU2 内核收包路径 → CPU1 notes 进程）
      let y = pktY + 62;
      o += `<rect x="1" y="${y}" width="${W - 2}" height="292" fill="${f.hatch}" opacity=".14"/><rect x="1" y="${y}" width="${W - 2}" height="292" fill="none" stroke="${st >= 1 && st <= 5 ? 'var(--route)' : 'var(--rule)'}"/>`;
      o += txt(10, y + 18, '内核收包路径（CPU2，借用 swapper/2）', 's', { f: 'var(--ink)', w: 600 });

      const bw = W - 20;
      o += stageBox(10, y + 26, bw, 50, '1. 网卡硬中断', '0.0 us · 关中断、登记 NAPI', st === 1, st > 1);
      o += stageBox(10, y + 82, bw, 50, '2. 软中断取包', '7.1 us · 剥 14B 以太网头', st === 2, st > 2);
      o += stageBox(10, y + 138, bw, 50, '3. IP 层 → TCP 层查四元组', '20.2–39.6 us · 剥 IP/TCP 头', st === 3 || st === 4, st > 4);
      o += stageBox(10, y + 194, bw, 50, `4. 接收队列：${v.queue}`, '54.1 us · 通知 epoll 等待者', st === 5, st > 5);
      o += txt(10, y + 272, st >= 5 ? '98.5 us：已把 notes 线程 9383 标成可运行' : '前 5 步没有 notes 参与', 's', { f: st >= 5 ? 'var(--route)' : 'var(--ink-2)' });

      y += 306;
      o += `<rect x="1" y="${y}" width="${W - 2}" height="106" fill="var(--sea)" stroke="${st >= 6 ? 'var(--route)' : 'var(--rule)'}" stroke-width="${st >= 6 ? 1.8 : 1}"/>`;
      o += txt(10, y + 20, '用户进程 notes（CPU1，线程 9383）', 's', { f: 'var(--ink)', w: 600 });
      o += stageBox(10, y + 30, bw, 64, `状态：${v.notesState}`, st === 7 ? '180.8 us · read() 拷走 16 字节' : (st === 6 ? '126.6 us 切上 CPU1 → 138.3 us epoll 返回' : '等待 epoll_pwait 唤醒'), st >= 6, false);

      f.draw(o, y + 116);
    } else {
      // 宽屏（≥640px）：上排内核流水线（5 步），下排接收队列 + 唤醒交接 + CPU1 notes
      const M = W < 880;
      const kY = pktY + 40, kH = 114;
      o += `<rect x="1" y="${kY}" width="${W - 2}" height="${kH}" fill="${f.hatch}" opacity=".14"/><rect x="1" y="${kY}" width="${W - 2}" height="${kH}" fill="none" stroke="${st >= 1 && st <= 5 ? 'var(--route)' : 'var(--rule)'}" stroke-width="${st >= 1 && st <= 5 ? 1.5 : 1}"/>`;
      o += txt(14, kY + 22, '内核收包路径（CPU2，借用 swapper/2 的时间，尚无 notes 参与）', 't', { f: 'var(--ink)', w: 600, z: M ? 12 : 13 });

      const gap = M ? 10 : 16, cols = 5, cw = (W - 28 - gap * (cols - 1)) / cols;
      const items = [
        [M ? '1. 网卡硬中断' : '1. 网卡硬中断', M ? '0.0 us · NAPI' : '0.0 us · 记 NAPI', st === 1, st > 1],
        [M ? '2. 软中断取包' : '2. 软中断取包', '7.1 us · 剥 Eth', st === 2, st > 2],
        [M ? '3. IP 层' : '3. IP 层处理', '20.2 us · 剥 IP', st === 3, st > 3],
        [M ? '4. TCP 查表' : '4. TCP 查四元组', '39.6 us · 剥 TCP', st === 4, st > 4],
        [M ? '5. 入队通知' : '5. 入队通知', '54.1 us · 唤醒', st === 5, st > 5],
      ];
      items.forEach(([t, sub, act, pas], i) => {
        const bx = 14 + i * (cw + gap), by = kY + 36;
        o += stageBox(bx, by, cw, 58, t, sub, act, pas, M ? 10.5 : 12);
        if (i < cols - 1) {
          o += `<line x1="${bx + cw + 2}" y1="${by + 29}" x2="${bx + cw + gap - 3}" y2="${by + 29}" stroke="var(--ink-3)" stroke-width="1.4" marker-end="${f.arrow('ink-3')}"/>`;
        }
      });

      // 下排：左侧 socket 接收队列，中间交棒箭头，右侧 CPU1 notes 进程
      const bY = kY + kH + 26, bH = 116;
      const qW = Math.round(W * (M ? 0.34 : 0.34)), nW = Math.round(W * (M ? 0.50 : 0.48)), nX = W - nW;

      // 接收队列卡片
      const qHot = st === 5;
      o += `<rect x="1" y="${bY}" width="${qW - 2}" height="${bH}" fill="${qHot ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${qHot ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="${qHot ? 2 : 1}"${qHot ? ' data-hot' : ''}/>`;
      o += txt(12, bY + 24, 'socket 接收队列', 't', { f: 'var(--ink)', w: 600, z: M ? 12 : 13 });
      o += txt(12, bY + 52, `队列内容：${v.queue}`, 'm', { f: st === 5 || st === 6 ? 'var(--route)' : (st === 7 ? 'var(--ok)' : 'var(--ink-2)'), z: M ? 12 : 14 });
      o += txt(12, bY + 78, M ? '连接：.12 → .14:8080' : '所属连接：192.0.2.12 → 192.0.2.14:8080', 's', { f: 'var(--ink-2)', z: M ? 10.5 : 12 });
      o += txt(12, bY + 100, st >= 5 ? '已通知 epoll 有数据可读' : '等待 TCP 层送入数据', 's', { f: st >= 5 ? 'var(--ink)' : 'var(--ink-3)', z: M ? 10.5 : 12 });

      // 队列到 notes 的交棒线
      const arrowC = st >= 6 ? 'route' : 'ink-3';
      o += `<line x1="${qW + 4}" y1="${bY + 58}" x2="${nX - 8}" y2="${bY + 58}" stroke="var(--${arrowC})" stroke-width="${st >= 6 ? 2 : 1.3}" stroke-dasharray="${st >= 6 ? '' : '5 4'}" marker-end="${f.arrow(arrowC)}"/>`;
      o += txt((qW + nX) / 2, bY + 44, st >= 7 ? 'read() 拷贝' : (st >= 5 ? (M ? '98.5us 唤醒' : '98.5 us 唤醒') : 'epoll 监听'), 's', { a: 'middle', f: st >= 5 ? 'var(--route)' : 'var(--ink-2)', z: M ? 10.5 : 12 });

      // 右侧 CPU1 notes 卡片
      const nHot = st >= 6;
      const line3 = st === 7
        ? (M ? '180.8 us：read() 得 16 字节 "GET / HTTP/1.0\\r\\n"' : '180.8 us：read() 返回 16 字节 "GET / HTTP/1.0\\r\\n"')
        : (st === 6
          ? (M ? '126.6 us 切上 CPU1 → 138.3 us epoll 返回 1' : '126.6 us 调度器切上 CPU1 → 138.3 us epoll_pwait 返回 1')
          : '切出 CPU 睡眠，不占算力');
      const line4 = M ? '下一步：处理请求并 write 200 OK' : '下一步：处理请求并 write(fd, "HTTP/1.0 200 OK...")';
      o += `<rect x="${nX}" y="${bY}" width="${nW - 1}" height="${bH}" fill="${nHot ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${nHot ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="${nHot ? 2 : 1}"${nHot ? ' data-hot' : ''}/>`;
      o += txt(nX + 12, bY + 24, '用户进程 notes（CPU1，线程 9383）', 't', { f: 'var(--ink)', w: 600, z: M ? 12 : 13 });
      o += txt(nX + 12, bY + 54, `状态：${v.notesState}`, 'm', { f: st === 7 ? 'var(--ok)' : (st === 6 ? 'var(--route)' : 'var(--ink)'), z: M ? 12 : 14 });
      o += txt(nX + 12, bY + 80, line3, 's', { f: 'var(--ink-2)', z: M ? 10 : 12 });
      o += txt(nX + 12, bY + 102, line4, 's', { f: st === 7 ? 'var(--ok)' : 'var(--ink-3)', z: M ? 10.5 : 12 });

      f.draw(o, bY + bH + 12);
    }

    bNext.set({ disabled: v.done, text: v.done ? '已完成全程' : NEXT_TEXT[st] });
    bReset.set({ disabled: st === 0 });
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
