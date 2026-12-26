// memory-oom：圈地不花钱，写一页记一页。撞线后先回收，匿名页丢不掉，只好杀进程；文件页可以丢。
import { frame, css, txt } from './_kit.js';

export const LIMIT = 50;
export const init = () => ({ anon: 0, file: 0, max: 0, kill: 0, dead: false, freed: 0 });
// 再要 10 MB。kind 为 anon 或 file。返回 ok、reclaim（靠丢文件页腾出来了）、oom、dead
export function take(s, kind) {
  s.freed = 0;
  if (s.dead) return 'dead';
  const over = s.anon + s.file + 10 - LIMIT;
  if (over > 0) {
    s.max++;
    if (s.file < over) { s.kill++; s.dead = true; s.freed = s.anon; s.anon = 0; return 'oom'; }
    s.file -= over; s.freed = over; s[kind] += 10; return 'reclaim';
  }
  s[kind] += 10;
  return 'ok';
}

export default function mount(host, ctx = {}) {
  css('memory-oom', '');
  const HELLO = '圈下 1024 MB 的地址，一页物理内存都还没用。上限是 50 MB。';
  let s = init();
  const f = frame(host, 'memory-oom', { label: '一个上限 50 MB 的组里内存怎样被用掉', render: draw, onSay: ctx.onSay });
  const go = (kind) => {
    const r = take(s, kind);
    if (r === 'ok') f.say(kind === 'anon' ? '每写一页，缺页一次，内核找一页给它，同时在组里记上一笔。' : '读进来的文件内容也占内存，也记在这个组的账上。');
    if (r === 'reclaim') f.say('撞线了。内核丢掉一些文件页，地方腾出来，程序继续走，什么都没发生。');
    if (r === 'oom') f.say('撞线了。可以丢的文件页不够，匿名页又丢不得，内核只好发 9 号信号，把内存整个收回来。');
    draw(r);
  };
  const bA = f.btn('程序再写 10 MB', () => go('anon'));
  const bF = f.btn('再读 10 MB 文件', () => go('file'));
  const bR = f.btn('重来', () => { s = init(); f.say(HELLO); draw(); });

  function draw(r) {
    const N = !f.wide, W = f.W, x0 = 1, x1 = W - (N ? 2 : 40), sx = (v) => x0 + ((x1 - x0) * v) / 58;
    const by = 58, bh = 60;
    let o = txt(0, 16, N ? '这个组的账' : '这个组用掉的物理内存', 'h');
    o += txt(sx(LIMIT) + 6, 44, 'memory.max', 's', { a: 'end' }) ;
    o += `<rect x="${x0}" y="${by}" width="${sx(LIMIT) - x0}" height="${bh}" fill="var(--sea)" stroke="var(--rule)"/>`;
    o += `<rect x="${sx(LIMIT)}" y="${by}" width="${sx(58) - sx(LIMIT)}" height="${bh}" fill="${f.hatch}"/>`;
    const seg = (a, b, fill, st, t, k) => (b > a ? `<g data-s="${k}"><rect x="${sx(a) + 1}" y="${by + 4}" width="${sx(b) - sx(a) - 2}" height="${bh - 8}" fill="${fill}" stroke="${st}"/>` + txt((sx(a) + sx(b)) / 2, by + bh / 2 + 5, b - a >= 20 || !N ? t : String(b - a), 't', { a: 'middle', f: 'var(--ink)' }) + '</g>' : '');
    o += seg(0, s.anon, 'var(--route-wash)', 'var(--route)', `匿名页 ${s.anon} MB`, 'anon');
    o += seg(s.anon, s.anon + s.file, 'var(--shoal-2)', 'var(--ink-3)', `文件页 ${s.file} MB`, 'file');
    if (s.dead) o += txt((sx(0) + sx(LIMIT)) / 2, by + bh / 2 + 5, '进程被杀，内存全部收回', 't', { a: 'middle', f: 'var(--bad)' });
    if (!s.dead && !s.anon && !s.file) o += txt((sx(0) + sx(LIMIT)) / 2, by + bh / 2 + 5, '还空着', 't', { a: 'middle' });
    o += `<line x1="${sx(LIMIT)}" x2="${sx(LIMIT)}" y1="${by - 8}" y2="${by + bh + 8}" stroke="${r === 'oom' ? 'var(--bad)' : 'var(--ink)'}" stroke-width="2.5"/>`;
    const y = by + bh + 34, rows = [['撞线次数', 'max', s.max, ''], ['杀掉的进程', 'oom_kill', s.kill, s.kill ? '退出码 137' : '']];
    rows.forEach(([a, b, v, d], i) => {
      const yy = y + i * 28;
      o += txt(0, yy, a, 't') + txt(N ? 92 : 110, yy, b, 'm') + txt(N ? 178 : 220, yy, String(v), 'm', { w: 600, f: v ? 'var(--route)' : 'var(--ink-3)' });
      if (d) o += txt(N ? 206 : 260, yy, d, 't', { f: 'var(--bad)' });
    });
    if (r === 'reclaim') o += txt(N ? 206 : 260, y, `丢掉了 ${s.freed} MB 文件页`, 't', { f: 'var(--ink)' });
    f.draw(o, y + 42);
    if (r === 'ok' || r === 'reclaim') f.svg.querySelectorAll('[data-s]').forEach((e) => f.anim(e, [{ opacity: 0.35 }, { opacity: 1 }], { duration: 350 }));
    bA.set({ disabled: s.dead }); bF.set({ disabled: s.dead });
    bR.set({ disabled: !s.anon && !s.file && !s.dead });
  }
  draw();
  f.say(HELLO);
  return { update() {}, destroy: () => f.destroy() };
}
