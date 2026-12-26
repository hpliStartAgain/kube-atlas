// bridge-fdb：三个容器插在一台网桥上。选谁发给谁，看转发表怎样变、帧被送到哪些插口。
import { frame, css, txt } from './_kit.js';

export const WHO = { a: ['notes-a', '0a', 'veth-a'], b: ['notes-b', '0b', 'veth-b'], c: ['client', '0c', 'veth-c'] };
// fdb：已学到的来源集合。返回新表、送到哪些插口、属于哪种情况。
export function send(fdb, src, dst) {
  const learned = !fdb.includes(src), next = learned ? [...fdb, src].sort() : fdb;
  const others = Object.keys(WHO).filter((k) => k !== src);
  if (dst === 'all') return { fdb: next, learned, to: others, how: 'broadcast' };
  return next.includes(dst) ? { fdb: next, learned, to: [dst], how: 'forward' } : { fdb: next, learned, to: others, how: 'flood' };
}
export function tell(src, dst, r) {
  const n = WHO[src][1], h = r.learned ? `网桥先记下：${n} 在 ${WHO[src][2]} 后面。` : `${n} 的位置早就记过了，只刷新一下时间。`;
  if (r.how === 'broadcast') return h + '目的是广播，其余插口各送一份。';
  if (r.how === 'forward') return h + `再查 ${WHO[dst][1]}，表里有，只送 ${WHO[dst][2]} 这一个口。`;
  return h + `再查 ${WHO[dst][1]}，表里没有，只好其余插口各送一份，不相干的人也收到了。`;
}

export default function mount(host, ctx = {}) {
  css('bridge-fdb', '');
  let fdb = [], src = 'a', dst = 'all', last = null;
  const f = frame(host, 'bridge-fdb', { label: '网桥怎样学习、转发和泛洪', render: draw, onSay: ctx.onSay });
  const names = Object.entries(WHO).map(([k, v]) => [k, v[1]]);
  const s1 = f.seg('谁发', names, src, (v) => { src = v; if (dst === v) { dst = 'all'; s2.set(dst); } last = null; ready(); draw(); });
  const s2 = f.seg('发给', [['all', '广播'], ...names], dst, (v) => { if (v === src) { s2.set(dst); f.say('自己发给自己的帧不会经过网桥，换一个目的。'); return; } dst = v; last = null; ready(); draw(); });
  const ready = () => f.say(`${WHO[src][1]} 发给${dst === 'all' ? '所有人' : ' ' + WHO[dst][1]}，按「发一帧」看它去哪里。`);
  f.btn('发一帧', () => { const r = send(fdb, src, dst); fdb = r.fdb; last = { ...r, src, dst }; f.say(tell(src, dst, r)); draw(); });
  f.btn('清空表', () => { fdb = []; last = null; f.say('记录都过期了，网桥又谁也不认识。'); draw(); });
  function draw() {
    const N = !f.wide, W = f.W, gap = N ? 8 : 30, bw = (Math.min(W, N ? W : 660) - 2 * gap) / 3, bh = 60, y2 = 128, brH = 44, brW = bw * 3 + gap * 2;
    let o = '';
    Object.entries(WHO).forEach(([k, [name, mac, port]], i) => {
      const x = i * (bw + gap), cx = x + bw / 2, isSrc = last && last.src === k, isTo = last && last.to.includes(k), wanted = last && (last.dst === k || last.dst === 'all');
      const c = isSrc ? 'route' : isTo ? (wanted ? 'ok' : 'bad') : 'ink-3';
      o += `<rect x="${x}" y="4" width="${bw}" height="${bh}" rx="3" fill="${isSrc ? 'var(--route-wash)' : 'var(--sea)'}" stroke="var(--${c})" stroke-width="${c === 'ink-3' ? 1.1 : 1.8}"/>` + txt(cx, 28, name, 'm', { a: 'middle', w: 600, z: N ? 13 : 15 }) + txt(cx, 49, '...:' + mac, 's', { a: 'middle' });
      const up = isTo, ln = isSrc ? `M${cx} ${4 + bh}V${y2 - 3}` : up ? `M${cx} ${y2}V${4 + bh + 3}` : `M${cx} ${4 + bh}V${y2}`;
      o += `<path d="${ln}" stroke="var(--${c})" stroke-width="${c === 'ink-3' ? 1.3 : 2.2}"${isSrc || up ? ` marker-end="${f.arrow(c)}"` : ''}/>` + txt(cx + 8, 100, port, 's', { z: N ? 11 : 12 });
    });
    o += `<rect x="0" y="${y2}" width="${brW}" height="${brH}" rx="3" fill="var(--land)" stroke="var(--ink-2)" stroke-width="1.4"/>` + txt(brW / 2, y2 + 28, '网桥 br0', 'm', { a: 'middle', w: 600, z: 15 });
    const tx = N ? 0 : brW + 50, ty = N ? y2 + brH + 30 : 22;
    o += txt(tx, ty, '转发表', 'h');
    if (!fdb.length) o += txt(tx, ty + 28, '空的，一个也不认识', 't');
    fdb.forEach((k, i) => { o += txt(tx, ty + 28 + i * 24, `...:${WHO[k][1]}  在 ${WHO[k][2]}`, 'm', { w: last && last.learned && last.src === k ? 600 : 400, f: last && last.learned && last.src === k ? 'var(--route)' : 'var(--ink)' }); });
    f.draw(o, N ? ty + 86 : y2 + brH + 8);
  }
  draw();
  f.say('表是空的。先让 0a 广播一帧，再让 0b 发给 0a，看看第二帧送到了哪里。');
  return { update() {}, destroy: () => f.destroy() };
}
