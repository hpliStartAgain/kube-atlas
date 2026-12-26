// netfilter-conntrack：选一条路，看包依次经过哪些关口；点关口，看上面按什么次序登记了哪些处理。
import { frame, css, txt } from './_kit.js';

export const HOOKS = {
  pre: ['PREROUTING', ['raw', '连接跟踪', 'mangle', 'nat 改目的']],
  in: ['INPUT', ['mangle', 'filter', 'nat 改源', '记录入表']],
  fwd: ['FORWARD', ['mangle', 'filter']],
  out: ['OUTPUT', ['raw', '连接跟踪', 'mangle', 'nat 改目的', 'filter']],
  post: ['POSTROUTING', ['mangle', 'nat 改源', '记录入表']],
};
export const PATHS = {
  local: ['进本机', ['pre', 'in'], 'node-2 找 node-1 自己：先过 PREROUTING，查路由发现是给本机的，再过 INPUT，交给进程。'],
  pass: ['路过', ['pre', 'fwd', 'post'], 'node-2 找 notes-a：对宿主机来说只是路过，走 FORWARD，不经过 INPUT。'],
  self: ['发出', ['out', 'post'], 'node-1 自己发出去的包，从 OUTPUT 开始，最后过 POSTROUTING。'],
  bridge: ['同网桥', [], 'notes-a 找 notes-b：网桥按 MAC 直接转走，五个关口一个也没经过。'],
};
export const count = (p) => Object.keys(HOOKS).map((h) => (PATHS[p][1].includes(h) ? 1 : 0));

export default function mount(host, ctx = {}) {
  css('netfilter-conntrack', '');
  let path = 'pass', pick = 'pre';
  const f = frame(host, 'netfilter-conntrack', { label: '包穿过内核的三条路与五个关口', render: draw, onSay: ctx.onSay, tap: (k) => { pick = k; f.say(`${HOOKS[k][0]} 上的处理从上到下依次执行。${PATHS[path][1].includes(k) ? '这条路会经过它。' : '这条路不经过它。'}`); draw(); } });
  f.seg('路线', Object.entries(PATHS).map(([k, v]) => [k, v[0]]), path, (v) => { path = v; if (PATHS[v][1].length) pick = PATHS[v][1][0]; f.say(PATHS[v][2]); draw(); });
  function draw() {
    const N = !f.wide, W = f.W, gw = N ? W : 700, bw = N ? 98 : 150, bh = 46, cx = [bw / 2 + 1, gw / 2, gw - bw / 2 - 1], y1 = 26, y2 = y1 + bh + 56, yp = y2 + bh + 30;
    const at = { pre: [cx[0], y1], fwd: [cx[1], y1], post: [cx[2], y1], in: [cx[0] + (N ? 0 : 60), y2], out: [cx[2] - (N ? 0 : 60), y2] };
    const on = PATHS[path][1], c = (b) => (b ? 'route' : 'ink-3');
    const seg = (d, b, end = 1) => `<path d="${d}" fill="none" stroke="var(--${c(b)})" stroke-width="${b ? 2.4 : 1.2}"${end ? ` marker-end="${f.arrow(c(b))}"` : ''}/>`;
    let o = txt(0, 16, '从网卡进来', 't', { z: N ? 12 : 13 }) + txt(gw, 16, '从网卡出去', 't', { a: 'end', z: N ? 12 : 13 });
    const L = path === 'local', P = path === 'pass', S = path === 'self', mid = y1 + bh / 2;
    o += seg(`M${cx[0] + bw / 2} ${mid}H${cx[1] - bw / 2 - 3}`, P) + seg(`M${cx[1] + bw / 2} ${mid}H${cx[2] - bw / 2 - 3}`, P);
    o += seg(`M${at.in[0]} ${y1 + bh}V${y2 - 3}`, L) + seg(`M${at.out[0]} ${y2}V${y1 + bh + 3}`, S);
    o += seg(`M${at.in[0]} ${y2 + bh}V${yp - 3}`, L) + seg(`M${at.out[0]} ${yp}V${y2 + bh + 3}`, S);
    o += txt(cx[1], y1 + bh + 24, '查路由之后分岔', 't', { a: 'middle', z: N ? 12 : 13 });
    Object.entries(at).forEach(([k, [x, y]]) => {
      const b = on.includes(k), sel = pick === k;
      o += f.hit(k, `${HOOKS[k][0]}，这条路经过 ${b ? 1 : 0} 次`, `<rect class="fk-f" x="${x - bw / 2}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="${b ? 'var(--route-wash)' : 'var(--sea)'}" stroke="var(--${b ? 'route' : 'ink-3'})" stroke-width="${sel ? 2.6 : 1.2}"/>` + txt(x, y + 20, HOOKS[k][0], 'm', { a: 'middle', w: 600, z: N ? 12 : 14 }) + txt(x, y + 37, '数到 ' + (b ? 1 : 0), 's', { a: 'middle' }), sel);
    });
    o += `<rect x="1" y="${yp}" width="${gw - 2}" height="36" rx="3" fill="var(--${L || S ? 'route-wash' : 'land'})" stroke="var(--ink-2)"/>` + txt(gw / 2, yp + 23, '宿主机上的进程', 'm', { a: 'middle' });
    const tx = N ? 0 : gw + 60, ty = N ? yp + 66 : 22, list = HOOKS[pick][1];
    o += txt(tx, ty, HOOKS[pick][0] + ' 上的次序', 'h', { z: N ? 14 : 16 });
    list.forEach((t, i) => { const col = N && i > 2 ? 1 : 0, row = N ? i % 3 : i; o += txt(tx + col * 160, ty + 28 + row * 24, `${i + 1}  ${t}`, 'm'); });
    f.draw(o, N ? ty + 88 : yp + 44);
  }
  draw();
  f.say(PATHS.pass[2] + '点一个关口，看上面登记了什么。');
  return { update() {}, destroy: () => f.destroy() };
}
