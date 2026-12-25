// bridge-fdb：网桥先记下源 MAC 从哪个口进来；目的 MAC 不认识就往所有其他口泛洪。
import { frame, css, txt } from './_kit.js';

export const HOSTS = [['A', 'peer-a', 'host-a'], ['B', 'peer-b', 'host-b'], ['C', 'peer-c', 'host-c'], ['D', 'peer-d', 'host-d']];
export const init = () => ({ fdb: [], from: null, last: null });
// 一帧从 from 发往 to（bcast 为广播）。返回学习与转发结果。
export function send(s, from, to, bcast) {
  const learned = !s.fdb.some((e) => e.mac === from);
  if (learned) s.fdb.push({ mac: from, port: from });
  const known = !bcast && s.fdb.find((e) => e.mac === to);
  const out = known ? [known.port] : HOSTS.map((h) => h[0]).filter((p) => p !== from);
  s.last = { from, to: bcast ? null : to, bcast, learned, flood: !known, out };
  return s.last;
}

export default function mount(host, ctx = {}) {
  css('bridge-fdb', '');
  let s = init(), bcast = false;
  const f = frame(host, 'bridge-fdb', { label: '四口网桥和它的 MAC 表', tap, render: draw, onSay: ctx.onSay });
  function tap(k) {
    if (bcast) { go(k, null); return; }
    if (!s.from || s.from === k) { s.from = s.from === k ? null : k; s.last = null; f.say(s.from ? `从 ${k} 发。再点一个收件人。` : '先点一个发件人。'); draw(); return; }
    go(s.from, k);
  }
  function go(a, b) {
    const r = send(s, a, b, bcast);
    s.from = null;
    const learn = r.learned ? `网桥记下 MAC-${a} 在 host-${a.toLowerCase()} 口。` : '';
    f.say(r.bcast ? `${learn}广播帧总是发往其他所有口，ARP 请求就是这样找人的。` : r.flood ? `${learn}MAC-${b} 还不在表里，只好往其他三个口都发一份。只有 ${b} 收下，别人丢掉。` : `${learn}MAC-${b} 已在表里，只走 host-${b.toLowerCase()} 一个口。`);
    draw();
    f.anim(f.svg.querySelector('[data-out]'), [{ opacity: 0 }, { opacity: 1 }], { duration: 500 });
  }
  f.seg('帧', [[false, '单播'], [true, '广播']], bcast, (v) => { bcast = v; s.from = null; f.say(v ? '广播模式：点一台机器，它发一个 ARP 请求。' : '单播模式：先点发件人，再点收件人。'); draw(); });
  f.btn('清空 MAC 表', () => { s = init(); f.say('表空了，就像表项老化之后。网桥又什么都不认识了。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, r = s.last, bw = N ? W : W * 0.62, cx = bw / 2, by = N ? 130 : 150, top = 22;
    const pos = N ? [[50, top + 24], [bw - 50, top + 24], [50, by + 120], [bw - 50, by + 120]] : [[90, top + 30], [bw - 90, top + 30], [90, by + 130], [bw - 90, by + 130]];
    const portX = (i) => cx + (i % 2 ? 1 : -1) * (N ? 46 : 80), portY = (i) => by + (i < 2 ? 0 : 36);
    let o = `<rect x="${cx - (N ? 80 : 130)}" y="${by}" width="${N ? 160 : 260}" height="36" rx="2" fill="var(--land)" stroke="var(--land-line)"/>` + txt(cx, by + 23, 'br-lab', 'm', { a: 'middle', w: 500 });
    HOSTS.forEach(([k, peer, port], i) => {
      const [x, y] = pos[i], px = portX(i), py = portY(i);
      const isOut = r && r.out.includes(k), isIn = r && r.from === k, mine = r && (r.to === k || r.bcast);
      const c = isIn ? 'var(--route)' : isOut ? (mine ? 'var(--route)' : 'var(--ink-2)') : 'var(--ink-3)';
      o += `<path d="M${x} ${y + (i < 2 ? 22 : -22)}V${(y + py) / 2}H${px}V${py}" fill="none" stroke="${c}" stroke-width="${isIn || isOut ? 2 : 1.2}"${isOut && !mine ? ' stroke-dasharray="5 4"' : ''}${isOut ? ` marker-start="${f.arrow(mine ? 'route' : 'ink-3')}" data-out` : ''}/>`;
      o += txt(px + (i % 2 ? 6 : -6), (y + py) / 2 + (i < 2 ? -6 : 16), port, 's', { a: i % 2 ? 'start' : 'end' });
      const sel = s.from === k;
      const g = `<rect class="fk-f" x="${x - (N ? 44 : 64)}" y="${y - 22}" width="${N ? 88 : 128}" height="44" rx="2" fill="${sel ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${sel || isIn ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="${sel ? 2.5 : 1.2}"/>` + txt(x, y - 2, peer, 'm', { a: 'middle', z: N ? 12 : 13 }) + txt(x, y + 15, `MAC-${k}`, 's', { a: 'middle' });
      o += f.hit(k, `${peer}，MAC-${k}`, g, sel);
      if (r && isOut && !r.bcast) o += txt(x, y + (i < 2 ? -30 : 38), mine ? '收下' : N ? '丢掉' : '不是给我的，丢掉', 't', { a: 'middle', f: mine ? 'var(--route)' : 'var(--ink-3)' });
    });
    // MAC 表
    const tx = N ? 0 : bw + 50, ty = N ? by + 172 : top + 10, tw = N ? W : W - tx;
    o += txt(tx, ty + 6, '动态 MAC 表', 'h');
    o += `<line x1="${tx}" x2="${tx + tw}" y1="${ty + 20}" y2="${ty + 20}" stroke="var(--rule)"/>`;
    o += txt(tx, ty + 40, 'MAC', 's') + txt(tx + tw * 0.5, ty + 40, '口', 's');
    const rows = Math.max(4, s.fdb.length);
    for (let i = 0; i < rows; i++) {
      const e = s.fdb[i], y = ty + 66 + i * 26, fresh = e && r && r.learned && r.from === e.mac;
      if (e) o += txt(tx, y, `MAC-${e.mac}`, 'm', { f: fresh ? 'var(--route)' : 'var(--ink)' }) + txt(tx + tw * 0.5, y, `host-${e.port.toLowerCase()}`, 'm', { f: fresh ? 'var(--route)' : 'var(--ink)' });
      else o += `<line x1="${tx}" x2="${tx + tw - 10}" y1="${y - 4}" y2="${y - 4}" stroke="var(--rule)" stroke-dasharray="2 5"/>`;
    }
    const fy = N ? ty + 66 + rows * 26 : Math.max(pos[2][1] + 72, ty + 66 + rows * 26);
    o += txt(0, fy, N ? '实验只接了 host-a、host-b，另两口为示意' : '实验桥上只接了 host-a 与 host-b，另外两个口为示意，用来看清泛洪', 's', { f: 'var(--ink-3)' });
    f.draw(o, fy + 8);
  }
  draw();
  f.say('MAC 表是空的。先点发件人，再点收件人。');
  return { update() {}, destroy: () => f.destroy() };
}
