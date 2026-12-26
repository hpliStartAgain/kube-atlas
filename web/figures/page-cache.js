// page-cache：一个 80 MB 的文件流过 50 MB 的组。写进内存是脏页，抄到磁盘变干净，撞线时先丢干净的。
import { frame, css, txt } from './_kit.js';

export const CELL = 4, CELLS = 20, LIMIT = 48; // MB；上限按 48 画，便于整格
export const init = () => ({ w: 0, dirty: 0, lo: 0, anon: 0, hit: 0 });
// 文件第 lo..w-1 格还在内存里，最后 dirty 格是脏的
const mem = (s) => (s.w - s.lo) * CELL;
export function squeeze(s) { let n = 0; while (mem(s) + s.anon > LIMIT && s.lo < s.w) { s.lo++; n++; } s.dirty = Math.min(s.dirty, s.w - s.lo); if (n) s.hit++; return n; }
export function write(s) { if (s.w >= CELLS) return -1; s.w += 2; s.dirty = 2; return squeeze(s); }
export function sync(s) { s.dirty = 0; }
export function eat(s) { s.anon = 28; return squeeze(s); }

export default function mount(host, ctx = {}) {
  css('page-cache', '');
  const HELLO = '一个 80 MB 的文件，每格 4 MB。先写几次看看，数据最先到的是上面一行。';
  let s = init();
  const f = frame(host, 'page-cache', { label: '文件内容在内存与磁盘上的位置', render: draw, onSay: ctx.onSay });
  const bW = f.btn('再写 8 MB', () => {
    const n = write(s);
    f.say(n > 0 ? `撞线了。内核丢掉最早写的 ${n * CELL} MB，它们在磁盘上有原件，程序照常往下写。` : '新写的在内存里，还是脏的。先前写的已经由后台抄到了磁盘。');
    draw(true);
  });
  const bS = f.btn('sync', () => { sync(s); f.say('脏页抄到了磁盘，变成干净的。内存里的那一份还留着。'); draw(); });
  const bE = f.btn('程序要 28 MB', () => {
    const n = eat(s);
    f.say(n ? `程序要的是匿名页。内核丢掉 ${n * CELL} MB 干净的文件页，把地方让给它，谁也没有被杀。` : '地方够用，直接给。'); draw(true);
  });
  const bR = f.btn('重来', () => { s = init(); f.say(HELLO); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, x0 = N ? 0 : 96, gap = N ? 2 : 4, cw = (W - x0 - 2 - gap * (CELLS - 1)) / CELLS, ch = 34;
    const X = (i) => x0 + 1 + i * (cw + gap), m = mem(s), used = m + s.anon;
    let o = '';
    // 组的用量条
    const bx = x0 + 1, bw = W - x0 - 2, sx = (v) => bx + (bw * v) / 56, by = N ? 40 : 26;
    o += txt(0, N ? 16 : by + 22, N ? '这个组的内存' : '组的内存', 'h');
    o += txt(sx(LIMIT) + 6, by - 8, '上限', 's', { a: 'end' });
    o += `<rect x="${bx}" y="${by}" width="${sx(LIMIT) - bx}" height="${ch}" fill="var(--sea)" stroke="var(--rule)"/><rect x="${sx(LIMIT)}" y="${by}" width="${sx(56) - sx(LIMIT)}" height="${ch}" fill="${f.hatch}"/>`;
    if (s.anon) o += `<rect x="${bx + 1}" y="${by + 3}" width="${sx(s.anon) - bx - 2}" height="${ch - 6}" fill="var(--route-wash)" stroke="var(--route)"/>` + txt((bx + sx(s.anon)) / 2, by + 22, `匿名页 ${s.anon} MB`, 't', { a: 'middle', f: 'var(--ink)' });
    if (m) o += `<rect x="${sx(s.anon) + 1}" y="${by + 3}" width="${sx(used) - sx(s.anon) - 2}" height="${ch - 6}" fill="var(--shoal-2)" stroke="var(--ink-3)"/>` + (m >= 16 || !N ? txt((sx(s.anon) + sx(used)) / 2, by + 22, `文件页 ${m} MB`, 't', { a: 'middle', f: 'var(--ink)' }) : '');
    o += `<line x1="${sx(LIMIT)}" x2="${sx(LIMIT)}" y1="${by - 4}" y2="${by + ch + 4}" stroke="var(--ink)" stroke-width="2.5"/>`;
    // 文件的两行
    const y1 = by + ch + (N ? 48 : 34), y2 = y1 + ch + (N ? 40 : 18);
    o += N ? txt(0, y1 - 10, '文件，在内存里的', 'h') + txt(0, y2 - 10, '文件，在磁盘上的', 'h') : txt(0, y1 + 22, '在内存里', 'h') + txt(0, y2 + 22, '在磁盘上', 'h');
    for (let i = 0; i < CELLS; i++) {
      const inMem = i < s.w && i >= s.lo, dirty = inMem && i >= s.w - s.dirty, disk = i < s.w && !dirty;
      o += `<rect${hot && dirty ? ' data-new' : ''} x="${X(i)}" y="${y1}" width="${cw}" height="${ch}" fill="${dirty ? 'var(--route)' : inMem ? 'var(--shoal-2)' : 'none'}" stroke="${inMem ? (dirty ? 'var(--route)' : 'var(--ink-3)') : 'var(--rule)'}"/>`;
      o += `<rect x="${X(i)}" y="${y2}" width="${cw}" height="${ch}" fill="${disk ? 'var(--land)' : 'none'}" stroke="${disk ? 'var(--land-line)' : 'var(--rule)'}"/>`;
    }
    // 图例
    const ly = y2 + ch + 26, L = [['var(--route)', '脏页，只在内存'], ['var(--shoal-2)', '干净，可以丢'], ['var(--land)', '磁盘上的原件']];
    L.forEach(([c, t], i) => {
      const x = N ? (i % 2) * 150 : x0 + 1 + i * 170, y = ly + (N ? Math.floor(i / 2) * 22 : 0);
      o += `<rect x="${x}" y="${y - 11}" width="13" height="13" fill="${c}" stroke="var(--ink-3)"/>` + txt(x + 20, y, t, 't');
    });
    f.draw(o, ly + (N ? 30 : 8));
    if (hot) f.svg.querySelectorAll('[data-new]').forEach((e) => f.anim(e, [{ transform: 'translateY(-14px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 400 }));
    bW.set({ disabled: s.w >= CELLS || s.anon > 0, text: s.w >= CELLS ? '写完了' : '再写 8 MB' });
    bS.set({ disabled: !s.dirty }); bE.set({ disabled: !s.w || s.anon > 0 }); bR.set({ disabled: !s.w });
  }
  draw();
  f.say(HELLO);
  return { update() {}, destroy: () => f.destroy() };
}
