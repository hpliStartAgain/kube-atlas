// veth-pair：一次 curl 的前四个帧怎样越过 veth。每一步写明谁在动、帧头里的地址、两张邻居表。
import { frame, css, txt } from './_kit.js';

const H = '02:..:01:0a', C = '02:..:00:0a';
export const STEPS = [
  { at: 'h', dir: 0, t: '宿主机上的 curl 要访问 198.51.100.11。查路由，从 veth-a 直接送。可是对方的 MAC 还不知道。', f: null, h: '没有记录', c: '没有记录' },
  { at: 'w', dir: 1, t: '先广播一句 ARP：谁是 198.51.100.11？veth-a 的发送函数把它交给对端 eth0，算作 eth0 收到。', f: ['ARP 询问', H, 'ff:ff:..:ff:ff', '谁是 .11，请告诉 .1'], h: '正在问', c: '没有记录' },
  { at: 'c', dir: 0, t: 'notes-a 的内核一看，问的正是自己。它顺手记下提问者的 MAC，省得回头再问。', f: null, h: '正在问', c: '.1 是 ' + H },
  { at: 'w', dir: -1, t: '回答只发给提问者一个，目的地址不再是广播。', f: ['ARP 回答', C, H, '.11 在 ' + C], h: '正在问', c: '.1 是 ' + H },
  { at: 'w', dir: 1, t: '宿主机记下答案，一直等着的 SYN 立刻填好目的 MAC，发了出去。', f: ['TCP SYN', H, C, '.1:58008 到 .11:8080'], h: '.11 是 ' + C, c: '.1 是 ' + H },
  { at: 'w', dir: -1, t: '容器里的 TCP 层回一个 SYN+ACK。到这里 notes 进程还没有醒，都是内核在 curl 占用的 CPU 上做的。', f: ['TCP SYN+ACK', C, H, '.11:8080 到 .1:58008'], h: '.11 是 ' + C, c: '.1 是 ' + H },
];

export default function mount(host, ctx = {}) {
  css('veth-pair', '');
  let i = 0;
  const f = frame(host, 'veth-pair', { label: '一个请求怎样越过一对 veth', render: draw, onSay: ctx.onSay });
  const next = f.btn('下一步', () => { i = Math.min(i + 1, STEPS.length - 1); go(); });
  const again = f.btn('重来', () => { i = 0; go(); });
  function side(x, y, w, h, title, ip, mac, nic, neigh, on) {
    const N = !f.wide;
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${on ? 'var(--route-wash)' : 'var(--sea)'}" stroke="var(--${on ? 'route' : 'ink-3'})" stroke-width="${on ? 1.8 : 1.1}"/>` +
      txt(x + 12, y + 24, title, 'h', { z: N ? 14 : 16 }) + txt(x + 12, y + 50, nic, 'm', { w: 600 }) + txt(x + 12, y + 70, ip, 'm', { z: N ? 11 : 13 }) + txt(x + 12, y + 89, mac, 's', { z: N ? 11 : 12 }) +
      txt(x + 12, y + 118, '邻居表', 't') + txt(x + 12, y + 137, neigh, 'm', { z: N ? 11 : 13 });
  }
  function draw() {
    const s = STEPS[i], N = !f.wide, W = f.W, bw = N ? (W - 16) / 2 : 270, h = 152, y = 4;
    let o = side(0, y, bw, h, '宿主机 node-1', '198.51.100.1', H, 'veth-a', s.h, s.at === 'h') + side(W - bw, y, bw, h, '容器 notes-a', '198.51.100.11', C, 'eth0', s.c, s.at === 'c');
    const L = N ? bw / 2 : bw, R = N ? W - bw / 2 : W - bw, wy = N ? y + h + 26 : y + 46, live = s.dir;
    const col = live ? 'route' : 'ink-3';
    if (N) o += `<path d="M${L} ${y + h}V${wy}M${R} ${y + h}V${wy}" stroke="var(--${col})" stroke-width="1.6" fill="none"/>`;
    const a = live < 0 ? R : L, b = live < 0 ? L : R, pad = N ? 0 : 6 * (live < 0 ? -1 : 1);
    o += `<path d="M${a + pad} ${wy}H${b - pad}" stroke="var(--${col})" stroke-width="2"${live ? ` marker-end="${f.arrow('route')}"` : ''}/>`;
    const fy = N ? wy + 14 : wy + 16, fw = N ? W : Math.min(300, W - 2 * bw - 40), fx = N ? 0 : (W - fw) / 2;
    if (s.f) {
      o += `<rect x="${fx}" y="${fy}" width="${fw}" height="92" rx="3" fill="var(--land)" stroke="var(--route)"/>` + txt(fx + 12, fy + 22, s.f[0], 'h', { z: 14 }) +
        txt(fx + 12, fy + 43, '源 MAC   ' + s.f[1], 's') + txt(fx + 12, fy + 61, '目的 MAC ' + s.f[2], 's') + txt(fx + 12, fy + 80, s.f[3], 's');
    } else o += txt(W / 2, fy + 34, '线上没有东西', 't', { a: 'middle' });
    f.draw(o, N ? fy + 98 : y + h + 8);
    next.set({ disabled: i === STEPS.length - 1 }); again.set({ disabled: i === 0 });
  }
  function go() { f.say(STEPS[i].t); draw(); }
  go();
  return { update() {}, destroy: () => f.destroy() };
}
