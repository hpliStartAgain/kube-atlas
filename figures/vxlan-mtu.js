// vxlan-mtu：外面多套 50 字节，包在起点合格，到了半路 1400 的窄段被丢；ICMP 回报又被挡住，发送端只看到超时。
import { frame, css, txt } from './_kit.js';

export const OVER = 50, ICMP = 28, VX = 1450, UNDER = 1500, PATH = 1400;
// ping -M do -s n 的命运
export function send(n) {
  const inner = n + ICMP, outer = inner + OVER;
  if (inner > VX) return { n, inner, outer, stop: 'vtep', result: `本地报错 message too long, mtu=${VX}` };
  if (outer > PATH) return { n, inner, outer, stop: 'mid', result: '超时，没有任何回报' };
  return { n, inner, outer, stop: null, result: '通了' };
}
const SEG = [['外层 IP', 20], ['UDP', 8], ['VXLAN', 8], ['内层以太网', 14], ['内层 IP', 20], ['ICMP', 8]];

export default function mount(host, ctx = {}) {
  css('vxlan-mtu', '');
  let n = 1422;
  const f = frame(host, 'vxlan-mtu', { label: 'VXLAN 封装后的包长与路径上的窄段', render: draw, onSay: ctx.onSay });
  const set = (v) => { n = v; rng.set(v); draw(); talk(); };
  const rng = f.range('ping 负载', { min: 56, max: 1472, step: 1, value: n, fmt: (v) => v + ' B' }, set);
  f.seg('试试', [[1322, '1322'], [1323, '1323'], [1422, '1422']], n, set);
  function talk() {
    const r = send(n);
    f.say(r.stop === 'vtep' ? `内层 IP 包 ${r.inner} 字节，超过 vxlan0 的 ${VX}。设了 DF，本机直接报错，这个反而好查。` : r.stop === 'mid' ? `套上 50 字节后外层是 ${r.outer}，比中途那段的 ${PATH} 大。DF 不让分片，路由器丢包，回报的 ICMP 又被过滤，发送端只看到超时。` : `外层 ${r.outer} 字节，${r.outer === PATH ? '正好卡着' : '没超过'}中途的 ${PATH}，一路过去了。`);
  }

  function draw() {
    const N = !f.wide, W = f.W, r = send(n), max = 1560, sx = (b) => (W * b) / max, top = 30, bh = N ? 30 : 34;
    let o = txt(0, 16, `ping -M do -s ${n}`, 'm', { w: 500 }) + txt(W, 16, `外层 ${r.outer} 字节`, 'm', { a: 'end', f: r.stop ? 'var(--bad)' : 'var(--ok)' });
    // 包的解剖：每段按字节宽
    let x = 0;
    [...SEG, ['负载', n]].forEach(([k, b], i) => {
      const w = sx(b), outer = i < 4;
      o += `<rect x="${x}" y="${top}" width="${w}" height="${bh}" fill="${outer ? 'var(--route-wash)' : i === 6 ? 'var(--land)' : 'var(--shoal-2)'}" stroke="${outer ? 'var(--route)' : 'var(--land-line)'}" stroke-width=".8"/>`;
      if (i === 6 && w > 60) o += txt(x + w / 2, top + bh / 2 + 5, `负载 ${n}`, 's', { a: 'middle', f: 'var(--ink)' });
      x += w;
    });
    o += `<path d="M0 ${top + bh + 6}v6H${sx(OVER)}v-6" fill="none" stroke="var(--route)"/>` + txt(0, top + bh + 28, N ? '多套的 50' : '多套的 50 字节', 't', { f: 'var(--route)' });
    // 刻度：中途 1400 与底层 1500
    [[PATH, '中途链路 1400'], [UNDER, N ? '底层 1500' : '底层 1500 = vxlan0 1450 + 50']].forEach(([b, t], k) => {
      const lx = sx(b);
      o += `<line x1="${lx}" x2="${lx}" y1="${top - 8}" y2="${top + bh + 14}" stroke="${k ? 'var(--ink-2)' : 'var(--warn)'}" stroke-width="1.5" stroke-dasharray="${k ? '0' : '4 3'}"/>`;
      o += txt(lx + (k ? 4 : -4), top + bh + 28 + (k ? 18 : 0), t, 's', { a: 'end', f: k ? 'var(--ink-2)' : 'var(--warn)' });
    });
    // 路径
    const py = top + bh + (N ? 100 : 96), st = N ? ['Pod A', 'VTEP A', '路由器', 'VTEP B', 'Pod B'] : ['Pod A', 'VTEP A 封装', '中途路由器', 'VTEP B 解封装', 'Pod B'];
    const px = (k) => 14 + ((W - 28) * k) / 4, reach = r.stop === 'vtep' ? 1 : r.stop === 'mid' ? 2 : 4;
    // 管道：VTEP 之间是外层，中间一段收窄
    o += `<line x1="${px(0)}" x2="${px(1)}" y1="${py}" y2="${py}" stroke="var(--shoal-2)" stroke-width="10"/><line x1="${px(3)}" x2="${px(4)}" y1="${py}" y2="${py}" stroke="var(--shoal-2)" stroke-width="10"/>`;
    o += `<line x1="${px(1)}" x2="${px(3)}" y1="${py}" y2="${py}" stroke="var(--land)" stroke-width="16"/><line x1="${(px(1) + px(2)) / 2 + 20}" x2="${(px(2) + px(3)) / 2 - 20}" y1="${py}" y2="${py}" stroke="var(--warn)" stroke-width="8" opacity=".7"/>`;
    if (W >= 900) o += txt((px(1) + px(2)) / 2 + 10, py + 32, 'MTU 1400，DF 置位', 's', { a: 'middle', f: 'var(--warn)' });
    st.forEach((t, k) => {
      o += `<circle cx="${px(k)}" cy="${py}" r="9" fill="var(--sea)" stroke="${k <= reach ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="2"/>` + txt(px(k), py + 32, t, 't', { a: k === 0 ? 'start' : k === 4 ? 'end' : 'middle', z: N ? 11.5 : 13 });
    });
    o += `<path d="M${px(0)} ${py - 18}H${px(reach) - (r.stop ? 14 : 0)}" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow()}"/>`;
    if (r.stop) {
      const xx = px(reach);
      o += `<path d="M${xx - 7} ${py - 25}l14 14m0 -14l-14 14" stroke="var(--bad)" stroke-width="2.5"/>`;
      if (r.stop === 'mid') o += `<path d="M${xx} ${py + 46}C${xx} ${py + 70} ${px(0) + 30} ${py + 70} ${px(0) + 30} ${py + 54}" fill="none" stroke="var(--ink-3)" stroke-dasharray="3 4"/>` + txt((px(0) + xx) / 2 + 10, py + 80, 'ICMP「需要分片」被过滤，回不来', 't', { a: 'middle' });
    }
    const ry = py + (r.stop === 'mid' ? 112 : 72);
    o += txt(0, ry, `结果：${r.result}`, 'm', { f: r.stop ? 'var(--bad)' : 'var(--ok)' });
    o += txt(0, ry + 22, N ? '1322 + 28 + 50 = 1400。路径条件为课程设定' : '1322 + 28 + 50 = 1400。中途 1400、DF 置位、ICMP 被过滤是课程设定的条件', 's', { f: 'var(--ink-3)' });
    f.draw(o, ry + 30);
  }
  draw();
  talk();
  return { update() {}, destroy: () => f.destroy() };
}
