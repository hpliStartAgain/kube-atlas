// volume-mount：同一个容器里写的三个文件，寿命分别跟着容器实例、Pod UID 和 PVC 走。
import { frame, css, txt } from './_kit.js';

export const FILES = [['c', '/tmp/root-marker', '容器可写层'], ['p', '/data/volume-marker', 'emptyDir'], ['v', '/pvc/pvc-marker', 'PVC']];
export const init = () => ({ t: 0, c: [{ id: 1, from: 0 }], p: [{ id: 1, from: 0 }], files: [], events: [] });
const cur = (lane) => lane[lane.length - 1].id;
export function write(s) { s.files = FILES.map(([o]) => ({ o, id: o === 'c' ? cur(s.c) : o === 'p' ? cur(s.p) : 1, at: s.t })); s.t++; s.events.push(['写', s.t - 1]); }
// 容器重启：Pod UID 不变，容器实例换了
export function restart(s) { s.t++; s.c.push({ id: cur(s.c) + 1, from: s.t }); s.events.push(['容器重启', s.t]); }
// Pod 重建：新 UID，新容器，新的 emptyDir；PVC 还是同一个
export function replace(s) { s.t++; s.c.push({ id: cur(s.c) + 1, from: s.t }); s.p.push({ id: cur(s.p) + 1, from: s.t }); s.events.push(['Pod 重建', s.t]); }
export const alive = (s, f) => (f.o === 'c' ? f.id === cur(s.c) : f.o === 'p' ? f.id === cur(s.p) : true);

export default function mount(host, ctx = {}) {
  css('volume-mount', '');
  let s = init();
  const f = frame(host, 'volume-mount', { label: '三类存储的寿命带', render: draw, onSay: ctx.onSay });
  const tell = () => {
    if (!s.files.length) return;
    const [a, b, c] = s.files.map((x) => alive(s, x));
    f.say(a ? '三个文件都在。' : b ? '容器换了一个实例，根层那份 marker 没了。Pod UID 没变，emptyDir 还是那个，volume-marker 还在。' : c ? 'Pod 换了 UID，新的 emptyDir 是空的。只有 PVC 上的文件还在，前提是卷仍绑定、挂载成功。' : '');
  };
  const bW = f.btn('在三个地方各写一个文件', () => { write(s); f.say('根层、emptyDir、PVC 里各写了一个 marker。路径看着差不多，主人不一样。'); draw(); });
  const bC = f.btn('容器重启', () => { restart(s); draw(); tell(); });
  const bP = f.btn('Pod 重建', () => { replace(s); draw(); tell(); });
  f.btn('重来', () => { s = init(); f.say('Pod 里一个容器。镜像原本有 /data/default.txt，可 emptyDir 挂在 /data 上，把它盖住了。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, lx = N ? 0 : 130, top = N ? 30 : 22, lh = N ? 64 : 58, span = 6, tx = (t) => lx + ((W - lx - 4) * Math.min(t, span)) / span;
    const lanes = [['c', '容器实例', s.c, 'c'], ['p', 'Pod 与 emptyDir', s.p, 'p'], ['v', 'PVC', [{ id: 1, from: 0 }], 'v']];
    let o = '';
    lanes.forEach(([k, name, segs], i) => {
      const y = top + i * lh + (N ? 18 : 0);
      o += N ? txt(0, y - 6, name, 't', { f: 'var(--ink)' }) : txt(0, y + 24, name, 't', { f: 'var(--ink)' });
      segs.forEach((g, j) => {
        const a = tx(g.from), b = j < segs.length - 1 ? tx(segs[j + 1].from) - 4 : tx(span);
        const live = j === segs.length - 1;
        o += `<rect x="${a}" y="${y}" width="${Math.max(0, b - a)}" height="36" rx="2" fill="${k === 'v' ? 'var(--land)' : live ? 'var(--shoal-2)' : 'none'}" stroke="${k === 'v' ? 'var(--land-line)' : 'var(--ink-3)'}"${live || k === 'v' ? '' : ' stroke-dasharray="4 4"'}/>`;
        if (b - a > 60) o += txt(a + 8, y + 14, k === 'c' ? `容器 #${g.id}` : k === 'p' ? `UID u${g.id}` : 'claim data', 's', { f: live ? 'var(--ink)' : 'var(--ink-3)' });
      });
      // 文件钉在主人身上
      const fl = s.files.find((x) => x.o === k);
      if (fl) {
        const ok = alive(s, fl), seg = segs.find((g) => g.id === fl.id), endX = ok ? tx(span) : tx(segs[segs.findIndex((g) => g.id === fl.id) + 1].from) - 4, fx = tx(fl.at) + 14;
        o += `<line x1="${fx}" x2="${endX - 10}" y1="${y + 27}" y2="${y + 27}" stroke="${ok ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="2"/>`;
        o += `<circle cx="${fx}" cy="${y + 27}" r="5" fill="var(--route)"/>`;
        if (!ok) o += `<path d="M${endX - 14} ${y + 22}l10 10m0 -10l-10 10" stroke="var(--bad)" stroke-width="2"/>`;
        void seg;
      }
    });
    // 事件竖线
    s.events.forEach(([t, at]) => {
      if (t === '写') return;
      const x = tx(at) - 2;
      o += `<line x1="${x}" x2="${x}" y1="${top - 6}" y2="${top + 3 * lh + (N ? 6 : -14)}" stroke="var(--ink-2)" stroke-dasharray="2 3"/>`;
    });
    // 现在能读到的
    const ry = top + 3 * lh + (N ? 30 : 16);
    o += txt(0, ry, '新容器里 ls 一下', 'h');
    FILES.forEach(([k, path, owner], i) => {
      const fl = s.files.find((x) => x.o === k), ok = fl && alive(s, fl), y = ry + 26 + i * 22;
      o += txt(0, y, path, 'm', { z: N ? 12 : 13 }) + txt(N ? W : 300, y, !fl ? '还没写' : ok ? '还在' : '没了', 't', { a: N ? 'end' : 'start', f: !fl ? 'var(--ink-3)' : ok ? 'var(--ok)' : 'var(--bad)' }) + (N ? '' : txt(380, y, `跟着 ${owner} 走`, 't'));
    });
    o += txt(0, ry + 26 + 3 * 22 + 4, N ? '按课程推演；路径与次数为示意' : '按课程推演。emptyDir 在容器崩溃后保留，Pod 结束后不保证保留；PVC 还受回收策略与后端影响', 's', { f: 'var(--ink-3)', z: N ? 11.5 : 12 });
    f.draw(o, ry + 26 + 3 * 22 + 12);
    const full = s.t >= span;
    bW.set({ disabled: full });
    bC.set({ disabled: full });
    bP.set({ disabled: full });
  }
  draw();
  f.say('Pod 里一个容器。镜像原本有 /data/default.txt，可 emptyDir 挂在 /data 上，把它盖住了。先写三个文件。');
  return { update() {}, destroy: () => f.destroy() };
}
