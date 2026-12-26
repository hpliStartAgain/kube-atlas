// etcd-storage：同一个键反复改，看账本、内存索引和数据文件各自怎样变化；压缩与碎片整理各管一半。
import { frame, css, txt } from './_kit.js';

export const COLORS = ['蓝', '红', '绿', '白', '黑', '黄'], CAP = 8;
export const init = () => ({ rev: 1, wal: [], idx: [], pages: [], min: 0 });
const place = (s, c) => { const i = s.pages.indexOf(null); if (i >= 0) s.pages[i] = c; else s.pages.push(c); };
export const full = (s) => s.pages.length >= CAP && !s.pages.includes(null);
export function put(s) { s.rev++; const v = COLORS[(s.rev - 2) % COLORS.length]; s.wal.push(`写 ${v}`); s.idx.push({ r: s.rev, v }); place(s, { r: s.rev, v }); }
export function del(s) { s.rev++; s.wal.push('删除'); s.idx.push({ r: s.rev, v: '删', t: true }); place(s, { r: s.rev, v: '删', t: true }); }
// 压缩：只留最新的一版；最新的一版是墓碑就一起清掉
export function compact(s) {
  const last = s.idx.at(-1), keep = last && !last.t ? last.r : 0;
  s.idx = s.idx.filter((x) => x.r === keep);
  s.pages = s.pages.map((p) => (p && p.r === keep ? p : null)); s.min = s.rev;
}
export function defrag(s) { s.pages = s.pages.filter(Boolean); }
export const used = (s) => s.pages.filter(Boolean).length;

export default function mount(host, ctx = {}) {
  css('etcd-storage', '');
  const HELLO = '空的数据库，序号是 1。先把 notes 改几次。';
  let s = init();
  const f = frame(host, 'etcd-storage', { label: '账本、索引与数据文件', render: draw, onSay: ctx.onSay });
  const bP = f.btn('改一次', () => { put(s); f.say(`序号变成 ${s.rev}。账本添一条，数据文件添一份，旧的一份都没有动。`); draw(true); });
  const bD = f.btn('删掉 notes', () => { del(s); f.say('删除也是添一条，写下的是墓碑。以前的版本仍然读得到。'); draw(true); });
  const bC = f.btn('压缩', () => { compact(s); f.say('旧版本清掉了，再去读会报错。可是文件没有变小，空出来的页留着以后用。'); draw(); });
  const bF = f.btn('碎片整理', () => { defrag(s); f.say('把还在用的抄到新文件里，文件这才变小。'); draw(); });
  const b0 = f.btn('重来', () => { s = init(); f.say(HELLO); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, last = s.idx.at(-1);
    let o = txt(1, 18, '账本，磁盘上', 'h');
    const show = s.wal.slice(N ? -5 : -9), n = N ? 5 : 9, gw = 6, w1 = (W - 2 - gw * (n - 1)) / n;
    for (let i = 0; i < n; i++) {
      const t = show[i], x = 1 + i * (w1 + gw), nw = hot && i === show.length - 1;
      o += t ? `<g${nw ? ' data-new' : ''}><rect x="${x}" y="30" width="${w1}" height="34" fill="var(--sea)" stroke="var(--ink-3)"/>` + txt(x + w1 / 2, 52, t, 't', { a: 'middle', f: 'var(--ink)' }) + '</g>' : `<rect x="${x}" y="30" width="${w1}" height="34" fill="none" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
    }
    const y2 = 98;
    // 只列放得下的最近几个版本：数字约 7.4 px，「（删）」约 37 px
    const idx = s.idx.map((x) => x.r + (x.t ? '（删）' : '')).slice(-14), long = () => idx.join(' ').length * 7.4 + idx.filter((x) => x.endsWith('）')).length * 15;
    while (N && long() > W - 80) idx.shift();
    o += txt(1, y2, '索引，内存里', 'h') + txt(W - 1, y2, `最新序号 ${s.rev}`, 't', { a: 'end', f: 'var(--ink)' });
    o += `<rect x="1" y="${y2 + 12}" width="${W - 2}" height="38" fill="none" stroke="var(--rule)"/>` + txt(12, y2 + 36, 'notes', 'm', { w: 600 });
    o += txt(N ? 68 : 90, y2 + 36, idx.length ? idx.join(N ? ' ' : '  ') : '查不到这个名字', 'm', { f: s.idx.length ? 'var(--route)' : 'var(--ink-3)', z: N ? 12 : 13 });
    const y3 = y2 + 84;
    o += txt(1, y3, '数据文件，磁盘上', 'h') + txt(W - 1, y3, `${s.pages.length} 页，在用 ${used(s)} 页`, 't', { a: 'end', f: 'var(--ink)' });
    const c = N ? 4 : 8, g = N ? 6 : 10, pw = (W - 2 - g * (c - 1)) / c, ph = 56;
    for (let i = 0; i < CAP; i++) {
      const x = 1 + (i % c) * (pw + g), y = y3 + 14 + Math.floor(i / c) * (ph + g);
      if (i >= s.pages.length) { o += `<rect x="${x}" y="${y}" width="${pw}" height="${ph}" fill="none" stroke="var(--rule)" stroke-dasharray="2 5" opacity=".7"/>`; continue; }
      const p = s.pages[i];
      if (!p) { o += `<rect x="${x}" y="${y}" width="${pw}" height="${ph}" fill="${f.hatch}" stroke="var(--ink-3)"/>`; continue; }
      const cur = last && p.r === last.r;
      o += `<g${hot && cur ? ' data-new' : ''}><rect x="${x}" y="${y}" width="${pw}" height="${ph}" fill="${cur ? 'var(--route-wash)' : 'var(--shoal-2)'}" stroke="${cur ? 'var(--route)' : 'var(--ink-2)'}"/>` + txt(x + pw / 2, y + 24, String(p.r), 'm', { a: 'middle', w: 600 }) + txt(x + pw / 2, y + 44, p.t ? '墓碑' : `notes=${p.v}`, 't', { a: 'middle', f: 'var(--ink)', z: N ? 12 : 13 }) + '</g>';
    }
    // 图例：三种格子
    const yl = y3 + 14 + (N ? 2 : 1) * (ph + g) + 18, lg = (x, fill, st, t, d = '') => `<rect x="${x}" y="${yl - 12}" width="22" height="14" fill="${fill}" stroke="${st}"${d}/>` + txt(x + 29, yl, t, 't');
    o += lg(1, 'var(--route-wash)', 'var(--route)', '最新一版') + lg(N ? 106 : 130, 'var(--shoal-2)', 'var(--ink-2)', '旧版本') + lg(N ? 197 : 245, f.hatch, 'var(--ink-3)', N ? '空页，留着再用' : '空页，还占着文件，留着以后用');
    f.draw(o, yl + 8);
    if (hot) f.svg.querySelectorAll('[data-new]').forEach((e) => f.anim(e, [{ opacity: 0, transform: 'translateY(-10px)' }, { opacity: 1, transform: 'none' }], { duration: 400 }));
    bP.set({ disabled: full(s) }); bD.set({ disabled: full(s) || !last || last.t });
    bC.set({ disabled: s.idx.length < 2 && !(last && last.t) }); bF.set({ disabled: !s.pages.includes(null) }); b0.set({ disabled: s.rev === 1 });
  }
  draw();
  f.say(HELLO);
  return { update() {}, destroy: () => f.destroy() };
}
