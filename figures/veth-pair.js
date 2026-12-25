// veth-pair：一端的 TX 就是另一端的 RX。一次 ping 在四个接口上各留下 RX、TX 计数；关掉 host-b，计数停在桥前。
import { frame, css, txt } from './_kit.js';

export const IFS = ['peer-a', 'host-a', 'host-b', 'peer-b'];
export const init = () => ({ c: Object.fromEntries(IFS.map((k) => [k, { rx: 0, tx: 0 }])), arp: false, down: false, last: null });
// 一次 ping。首次要先 ARP，每个接口收发各 2 帧（实测）；ARP 已缓存后各 1 帧（示意）。
export function ping(s) {
  const frames = s.arp ? 1 : 2;
  const add = (k, rx, tx) => { s.c[k].rx += rx; s.c[k].tx += tx; };
  if (s.down) {
    // 请求出了左端，进了桥，host-b 关着，出不去
    add('peer-a', 0, 1); add('host-a', 1, 0);
    s.last = { sent: 1, recv: 0, rc: 1, reach: 1 };
  } else {
    IFS.forEach((k) => add(k, frames, frames));
    s.arp = true;
    s.last = { sent: 1, recv: 1, rc: 0, reach: 3 };
  }
  return s.last;
}
export const flags = (s, k) => (k === 'host-b' && s.down ? 'DOWN' : k === 'peer-b' && s.down ? 'UP, NO-CARRIER' : 'UP');

export default function mount(host, ctx = {}) {
  css('veth-pair', '');
  let s = init(), base = init().c, moving = -1;
  const f = frame(host, 'veth-pair', { label: '两对 veth 接在一座桥上，每个接口的收发计数', render: draw, onSay: ctx.onSay });
  f.btn('ping 一次', () => {
    base = JSON.parse(JSON.stringify(s.c));
    const first = !s.arp && !s.down, r = ping(s);
    const end = () => { moving = -1; draw(); f.say(r.rc ? 'peer-a 发出去了，host-a 也收到了，可 host-b 关着，桥送不出去。1 发 0 收。peer-b 自己还是 UP。' : first ? '通了。四个接口各收各发 2 帧：一来一回的 ARP，加一来一回的 ICMP。' : 'ARP 已经缓存，这次每个接口只多 1 收 1 发（示意）。'); };
    f.seq([0, 1, 2, 3].slice(0, r.reach + 1).map((k) => () => { moving = k; draw(); }).concat(end), 300);
  });
  f.seg('host-b', [[false, 'UP'], [true, 'DOWN']], false, (v) => { s.down = v; f.say(v ? 'host-b 关了。peer-b 那头还显示 UP，只是多了 NO-CARRIER。再 ping 一次。' : 'host-b 重新打开，再 ping 一次。'); draw(); });
  f.btn('计数清零', () => { s = init(); base = init().c; f.say('计数清零，ARP 缓存也清掉了。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, top = 26;
    // 三个空间：左端、宿主、右端
    const zones = N ? null : [[0, W * 0.24, '左端空间'], [W * 0.24, W * 0.76, '宿主空间'], [W * 0.76, W, '右端空间']];
    let o = '';
    if (zones) zones.forEach(([a, b, t], i) => { o += `<rect x="${a}" y="${top}" width="${b - a}" height="190" fill="${i === 1 ? 'var(--shoal-2)' : 'var(--sea)'}" opacity="${i === 1 ? 0.5 : 1}" stroke="var(--rule)"/>` + txt(a + 10, top + 20, t, 't'); });
    const X = N ? [0, 1, 2, 3].map((k) => 14 + k * 0) : [W * 0.12, W * 0.34, W * 0.66, W * 0.88];
    if (!N) {
      const y = top + 80;
      o += `<rect x="${W * 0.42}" y="${y - 18}" width="${W * 0.16}" height="36" rx="2" fill="var(--land)" stroke="var(--land-line)"/>` + txt(W / 2, y + 5, 'br-lab', 'm', { a: 'middle', w: 500 });
      // 两根 veth 管道，和接到桥上的线
      [[0, 1], [2, 3]].forEach(([a, b]) => { o += `<line x1="${X[a]}" x2="${X[b]}" y1="${y}" y2="${y}" stroke="var(--ink-3)" stroke-width="8" stroke-linecap="round"/>`; });
      o += `<line x1="${X[1]}" x2="${W * 0.42}" y1="${y}" y2="${y}" stroke="var(--ink-3)" stroke-width="2"/><line x1="${W * 0.58}" x2="${X[2]}" y1="${y}" y2="${y}" stroke="var(--ink-3)" stroke-width="2"/>`;
      o += txt((X[0] + W * 0.24) / 2, y - 14, 'veth 对', 's', { a: 'middle' }) + txt((X[3] + W * 0.76) / 2, y - 14, 'veth 对', 's', { a: 'middle' });
      IFS.forEach((k, i) => {
        const down = flags(s, k) !== 'UP', hot = moving === i;
        o += `<circle cx="${X[i]}" cy="${y}" r="13" fill="${hot ? 'var(--route)' : 'var(--sea)'}" stroke="${down ? 'var(--bad)' : 'var(--ink-2)'}" stroke-width="2"/>`;
        o += txt(X[i], y + 40, k, 'm', { a: 'middle', w: 500 }) + txt(X[i], y + 58, flags(s, k), 's', { a: 'middle', f: down ? 'var(--bad)' : 'var(--ok)' });
        const d = s.c[k], b = base[k];
        o += txt(X[i], y + 86, `RX ${d.rx}`, 'm', { a: 'middle', f: d.rx > b.rx ? 'var(--route)' : 'var(--ink)' }) + txt(X[i], y + 104, `TX ${d.tx}`, 'm', { a: 'middle', f: d.tx > b.tx ? 'var(--route)' : 'var(--ink)' });
      });
    } else {
      // 窄屏竖排：一行一个接口
      IFS.forEach((k, i) => {
        const y = top + 20 + i * 62 + (i >= 2 ? 34 : 0), down = flags(s, k) !== 'UP', hot = moving === i;
        o += `<circle cx="16" cy="${y}" r="11" fill="${hot ? 'var(--route)' : 'var(--sea)'}" stroke="${down ? 'var(--bad)' : 'var(--ink-2)'}" stroke-width="2"/>`;
        o += txt(38, y - 2, k, 'm', { w: 500 }) + txt(38, y + 16, `${['左端空间', '宿主', '宿主', '右端空间'][i]} · ${flags(s, k)}`, 's', { f: down ? 'var(--bad)' : undefined });
        const d = s.c[k], b = base[k];
        o += txt(W - 80, y + 4, `RX ${d.rx}`, 'm', { a: 'end', f: d.rx > b.rx ? 'var(--route)' : 'var(--ink)' }) + txt(W, y + 4, `TX ${d.tx}`, 'm', { a: 'end', f: d.tx > b.tx ? 'var(--route)' : 'var(--ink)' });
        if (i < 3) o += `<line x1="16" x2="16" y1="${y + 12}" y2="${y + (i === 1 ? 84 : 50)}" stroke="var(--ink-3)" stroke-width="${i === 1 ? 2 : 6}"/>`;
      });
      o += `<rect x="40" y="${top + 20 + 62 + 30}" width="120" height="26" rx="2" fill="var(--land)" stroke="var(--land-line)"/>` + txt(50, top + 20 + 62 + 48, 'br-lab', 'm');
    }
    const ry = N ? top + 20 + 3 * 62 + 34 + 44 : top + 220;
    const L = s.last;
    o += txt(0, ry, L ? `ping：${L.sent} 发 ${L.recv} 收，rc=${L.rc}` : 'ping：还没发', 'm', { f: L ? (L.rc ? 'var(--bad)' : 'var(--ok)') : 'var(--ink-3)' });
    o += txt(0, ry + 22, N ? '首次 ping 各 +2 为实测' : '首次 ping 每个接口 RX、TX 各 +2 为实测；ARP 已缓存后的 +1 为示意', 's', { f: 'var(--ink-3)' });
    f.draw(o, ry + 30);
  }
  draw();
  f.say('peer-a 在左端空间，peer-b 在右端空间，中间是宿主上的桥。ping 一次看计数。');
  return { update() {}, destroy: () => f.destroy() };
}
