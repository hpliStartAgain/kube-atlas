// mount-propagation：挂载表各自一份，新挂载事件仍会沿 peer 关系按方向传播。
import { frame, css, txt } from './_kit.js';

export const MODES = { shared: [1, 1], slave: [1, 0], private: [0, 0] }; // [宿主→容器, 容器→宿主]
export const init = (mode = 'shared') => ({ mode, L: ['data'], R: ['data'], last: null, n: 0 });
// 在一侧新挂一个目录，返回是否出现在另一侧
export function mountOn(s, side) {
  const name = side === 'L' ? `disk${++s.n}` : `tmp${++s.n}`;
  const other = side === 'L' ? 'R' : 'L';
  const go = MODES[s.mode][side === 'L' ? 0 : 1] === 1;
  s[side].push(name);
  if (go) s[other].push(name);
  s.last = { name, side, go };
  return go;
}
export const tag = (mode, side) => (mode === 'shared' ? 'shared:4177' : mode === 'slave' ? (side === 'L' ? 'shared:4177' : 'master:4177') : '—');

export default function mount(host, ctx = {}) {
  css('mount-propagation', '');
  let s = init();
  const f = frame(host, 'mount-propagation', { label: '两张挂载表之间的传播方向', render: draw, onSay: ctx.onSay });
  const why = { shared: '两边在同一个对等组里，挂载和卸载双向传。', slave: '容器只接收宿主机的变化，自己的变化不往外传。', private: '两边之间没有线。' };
  f.seg('传播方式', [['shared', 'shared'], ['slave', 'slave'], ['private', 'private']], s.mode, (m) => {
    s = init(m);
    f.say(`换成 ${m}。${why[m]}原有的 data 两边都在，那是创建空间时复制过来的。`);
    draw();
  });
  const act = (side) => {
    const go = mountOn(s, side);
    const where = side === 'L' ? '宿主机' : '容器';
    f.say(go ? `在${where}挂上 ${s.last.name}，另一边也出现了。表是两张，动作却沿着线传了过去。` : `在${where}挂上 ${s.last.name}，只有这边有。${why[s.mode]}`);
    draw();
    if (go) f.anim(f.svg.querySelector('[data-fly]'), [{ transform: `translateX(${side === 'L' ? -flyDx : flyDx}px)`, opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: 700 });
  };
  const bL = f.btn('在宿主机上挂一个', () => act('L'));
  const bR = f.btn('在容器里挂一个', () => act('R'));
  let flyDx = 0;

  function draw() {
    const N = !f.wide, W = f.W, col = N ? W * 0.36 : W * 0.3, lx = 0, rx = W - col, top = 26;
    const rows = Math.max(s.L.length, s.R.length), rh = N ? 34 : 38, H = top + 112 + rows * rh + 40;
    flyDx = rx - lx;
    const tree = (x, title, list, side) => {
      let o = txt(x, top, title, 'h');
      const ry = top + 34;
      o += txt(x, ry, '/', 'm') + `<path d="M${x + 6} ${ry + 6}V${ry + 26}H${x + 22}" fill="none" stroke="var(--ink-3)"/>` + txt(x + 28, ry + 30, 'mnt', 'm');
      o += txt(x + col - 4, ry + (N ? 8 : 30), tag(s.mode, side), 's', { a: 'end', f: s.mode === 'private' ? 'var(--ink-3)' : 'var(--route)' });
      list.forEach((n, i) => {
        const y = ry + 64 + i * rh, isNew = s.last && s.last.name === n, here = isNew && s.last.side === side;
        const moved = isNew && !here;
        o += `<path d="M${x + 34} ${ry + 36}V${y - 4}H${x + 50}" fill="none" stroke="var(--ink-3)"/>`;
        const g = `<rect x="${x + 54}" y="${y - 20}" width="${col - 58}" height="${rh - 8}" rx="2" fill="${isNew ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${isNew ? 'var(--route)' : 'var(--ink-3)'}"/>` + txt(x + (N ? 60 : 64), y - 1, N ? n : `/mnt/${n}`, 'm');
        o += moved ? `<g data-fly>${g}</g>` : g;
      });
      return o;
    };
    let o = tree(lx, N ? '宿主机' : '宿主机的挂载表', s.L, 'L') + tree(rx, N ? '容器' : '容器的挂载表', s.R, 'R');
    // 中间的传播关系
    const [a, b] = MODES[s.mode], my = top + 60, x1 = col + 12, x2 = rx - 12;
    if (a || b) {
      o += `<line x1="${x1}" x2="${x2}" y1="${my}" y2="${my}" stroke="var(--route)" stroke-width="2"${a ? ` marker-end="${f.arrow()}"` : ''}${b ? ` marker-start="${f.arrow()}"` : ''}/>`;
      o += txt((x1 + x2) / 2, my - 10, s.mode === 'shared' ? (N ? '双向' : '同一个对等组，双向') : (N ? '只进不出' : '只从外往里'), 't', { a: 'middle', f: 'var(--route)' });
    } else {
      o += `<line x1="${x1}" x2="${(x1 + x2) / 2 - 10}" y1="${my}" y2="${my}" stroke="var(--ink-3)" stroke-dasharray="4 4"/><line x1="${(x1 + x2) / 2 + 10}" x2="${x2}" y1="${my}" y2="${my}" stroke="var(--ink-3)" stroke-dasharray="4 4"/>`;
      o += txt((x1 + x2) / 2, my - 10, '不传播', 't', { a: 'middle' });
    }
    o += txt(0, H - 8, N ? 'shared 是所在的组，master 是上级的组' : 'shared:4177 表示属于 4177 这个对等组，master:4177 表示只从这个组单向接收。没有标记就是 private。', 's', { f: 'var(--ink-3)', z: N ? 11.5 : 12 });
    f.draw(o, H);
    bL.set({ disabled: rows >= 6 });
    bR.set({ disabled: rows >= 6 });
  }
  draw();
  f.say('两边各有一张挂载表，中间的线是双向的。分别在两边挂一个新目录，看对面有没有。');
  return { update() {}, destroy: () => f.destroy() };
}
