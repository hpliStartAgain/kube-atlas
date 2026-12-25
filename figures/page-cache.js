// page-cache：同一个内存框里，文件页可以回写后丢掉，tmpfs 页没有磁盘可退。
import { frame, css, txt } from './_kit.js';

const MiB = 1048576;
export const LIMIT = 50; // MiB，memory.limit_in_bytes=52428800
// 实测：写 80 MiB 普通文件后 usage=51138560、cache 50720768、inactive_file 50716672
export const MEASURED = { usage: 51138560, cache: 50720768, inactive: 50716672, ws: 421888 };
const CAP = MEASURED.cache / MiB, BASE = (MEASURED.usage - MEASURED.cache) / MiB, DIRTY = 4;

// 写入 mib 后框里各部分（MiB）。mode：file 普通文件 / tmpfs。只有 file 且 80 MiB 时是实测。
export function level(mode, mib) {
  if (mode === 'file') {
    const file = Math.min(mib, CAP), dirty = Math.min(file, DIRTY);
    return { mode, mib, base: BASE, file, dirty, shmem: 0, dropped: mib - file, disk: mib - dirty, usage: BASE + file, ws: BASE, full: false, measured: mib === 80 };
  }
  const room = LIMIT - BASE, shmem = Math.min(mib, room);
  return { mode, mib, base: BASE, file: 0, dirty: 0, shmem, dropped: 0, disk: 0, usage: BASE + shmem, ws: BASE + shmem, full: mib > room, measured: false };
}
const mb = (v) => (v < 10 ? v.toFixed(2) : v.toFixed(1)) + ' MiB';

export default function mount(host, ctx = {}) {
  css('page-cache', `.fig-page-cache-pg{transition:y .25s,height .25s}`);
  let mode = 'file', mib = 80;
  const f = frame(host, 'page-cache', { label: '内存框里的文件页和 tmpfs 页', render: draw, onSay: ctx.onSay });
  f.range('写入量', { min: 0, max: 80, step: 4, value: mib, fmt: (v) => v + ' MiB' }, (v) => { mib = v; draw(); talk(); });
  f.seg('写到', [['file', '普通文件'], ['tmpfs', 'tmpfs']], mode, (v) => { mode = v; draw(); talk(); });

  function talk() {
    const L = level(mode, mib);
    if (mode === 'file') f.say(mib <= CAP ? `还没到上限，写进去的 ${mib} MiB 都留在缓存里，随时能丢。` : `框里只剩约 ${Math.round(L.file)} MiB 文件页。更早写的已经回写到磁盘，页被丢掉，dd 照样以 0 退出。`);
    else f.say(L.full ? 'tmpfs 的页没有磁盘可退，又没有 swap，水位顶到上限就回收不动了，再写组里就要 OOM（示意）。' : `tmpfs 写进去 ${mib} MiB，这部分一页都回收不掉。`);
  }

  function draw() {
    const N = !f.wide, W = f.W, L = level(mode, mib);
    const top = 34, th = N ? 230 : 250, tw = N ? 96 : 170, scale = th / 56, yOf = (v) => top + th - v * scale;
    let o = txt(0, 18, N ? '组内存' : '这个组的内存', 'h');
    o += `<rect x="0" y="${top}" width="${tw}" height="${th}" fill="var(--sea)" stroke="var(--ink-3)"/>`;
    const seg = (from, to, fill, stroke) => to > from ? `<rect class="fig-page-cache-pg" x="1" y="${yOf(to)}" width="${tw - 2}" height="${(to - from) * scale}" fill="${fill}" stroke="${stroke || 'none'}"/>` : '';
    const a = L.base, b = a + L.shmem, d = b + L.file;
    o += seg(0, a, 'var(--land-line)') + seg(a, b, 'var(--land)', 'var(--land-line)') + seg(b, d - L.dirty, 'var(--shoal-2)') + seg(d - L.dirty, d, 'var(--shoal-2)', 'var(--warn)');
    const ly = yOf(LIMIT);
    o += `<line x1="0" x2="${tw + 6}" y1="${ly}" y2="${ly}" stroke="${L.full ? 'var(--bad)' : 'var(--ink)'}" stroke-width="1.5"/>`;
    o += txt(4, ly - 6, '上限 50 MiB', 's', { f: L.full ? 'var(--bad)' : 'var(--ink)' });
    // 右侧：被写的文件，每格 2 MiB
    const sx = tw + (N ? 18 : 90), sw = W - sx - 2, cols = N ? 10 : 40, gap = 3, cw = (sw - gap * (cols - 1)) / cols, ch = N ? 24 : 34, sy = top + (N ? 22 : 30);
    o += txt(sx, 18, mode === 'file' ? (N ? '文件，每格 2 MiB' : '写出去的文件，每格 2 MiB') : 'tmpfs 里的文件，每格 2 MiB', 'h');
    const n = mib / 2, cached = Math.round(L.file / 2), keep = Math.floor((LIMIT - L.base) / 2);
    let wx0 = Infinity, wx1 = 0, wy1 = 0;
    for (let i = 0; i < 40; i++) {
      const x = sx + (i % cols) * (cw + gap), y = sy + Math.floor(i / cols) * (ch + gap);
      let fill = 'none', stroke = 'var(--rule)', extra = '';
      if (i < n) {
        if (mode === 'file') {
          const inMem = i >= n - cached;
          fill = inMem ? 'var(--shoal-2)' : 'var(--land)';
          stroke = inMem ? (i >= n - L.dirty / 2 ? 'var(--warn)' : 'var(--ink-3)') : 'var(--land-line)';
          if (inMem) { wx0 = Math.min(wx0, x); wx1 = Math.max(wx1, x + cw); wy1 = Math.max(wy1, y + ch); }
        } else if (i < keep) { fill = 'var(--land)'; stroke = 'var(--land-line)'; }
        else { fill = f.hatch; stroke = 'var(--bad)'; }
      }
      o += `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" fill="${fill}" stroke="${stroke}"${extra}/>`;
    }
    const rows = Math.ceil(40 / cols), sy1 = sy + rows * (ch + gap);
    // 图例
    const leg = mode === 'file'
      ? [['var(--land)', 'var(--land-line)', '只在磁盘上'], ['var(--shoal-2)', 'var(--ink-3)', '还在内存里，可丢'], ['var(--shoal-2)', 'var(--warn)', '脏页，先回写']]
      : [['var(--land)', 'var(--land-line)', '只能留在内存里'], [f.hatch, 'var(--bad)', '放不下了']];
    let lx = sx;
    leg.forEach(([fl, st, t], i) => {
      const y = sy1 + 14 + (N ? i * 20 : 0);
      o += `<rect x="${lx}" y="${y - 10}" width="12" height="12" fill="${fl}" stroke="${st}"/>` + txt(lx + 18, y + 1, t, 't');
      if (!f.wide) return;
      lx += 40 + t.length * 13;
    });
    if (mode === 'file' && n > 0 && f.wide) {
      const by = sy - 6, mid = (wx0 + wx1) / 2;
      o += `<path d="M${wx0} ${by + 4}V${by}H${wx1}V${by + 4}" fill="none" stroke="var(--route)" stroke-width="1.5"/>`;
      o += `<path d="M${mid} ${by}V${by - 8}H${tw + 44}L${tw + 8} ${Math.max(yOf(d) + 14, by)}" fill="none" stroke="var(--route)" stroke-width="1.5" stroke-dasharray="6 5" marker-end="${f.arrow()}"/>`;
    }
    // 读数
    const rx = sx, ry = sy1 + (N ? 22 + leg.length * 20 : 70);
    const rws = mode === 'file'
      ? [['memory.usage', L.measured ? MEASURED.usage + ' B' : mb(L.usage)], ['inactive_file', L.measured ? MEASURED.inactive + ' B' : mb(L.file)], ['working set', L.measured ? MEASURED.ws + ' B' : mb(L.base)], ['dd 退出码', '0']]
      : [['memory.usage', mb(L.usage)], ['shmem', mb(L.shmem)], ['working set', mb(L.ws)], ['再写', L.full ? '回收不动' : '还能写']];
    const kx = N ? 0 : rx, ky = N ? Math.max(ry, top + th + 30) : ry;
    rws.forEach(([k, v], i) => { o += txt(kx, ky + i * 24, k, 't') + txt(kx + (N ? 120 : 150), ky + i * 24, v, 'm', { f: v === '回收不动' ? 'var(--bad)' : undefined }); });
    const note = L.measured ? ['80 MiB 普通文件为实测，', 'working set = usage − inactive_file'] : ['示意：按 80 MiB 实测比例推算'];
    note.forEach((t, i) => { o += txt(kx, ky + rws.length * 24 + 2 + i * 18, t, 's', { f: 'var(--ink-3)' }); });
    f.draw(o, Math.max(top + th + 12, ky + rws.length * 24 + note.length * 18 + 8));
  }
  draw();
  talk();
  return { update() {}, destroy: () => f.destroy() };
}
