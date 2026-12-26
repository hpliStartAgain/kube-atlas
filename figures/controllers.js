// controllers：新建的 Pod 要过一会儿才出现在控制器的缓存里。不记一笔会多建，记一笔就会等。
import { frame, css, txt } from './_kit.js';

const WANT = 3;
export const init = (note) => ({ note, step: 0, real: ['a', 'b', 'c'], cache: ['a', 'b', 'c'], owe: 0, n: 0, act: '' });
const create = (s) => { const id = 'de'[s.n++]; s.real.push(id); if (s.note) s.owe++; return id; };
// 控制器看一眼缓存，决定做什么：wait 还在等；add 补一个；del 删一个；ok 齐了
export function look(s) {
  if (s.owe > 0) return (s.act = 'wait');
  const d = s.cache.length - WANT;
  if (d < 0) { create(s); return (s.act = 'add'); }
  if (d > 0) { const x = s.real.pop(); s.cache = s.cache.filter((e) => e !== x); return (s.act = 'del'); }
  return (s.act = 'ok');
}
export function arrive(s) { s.cache = [...s.real]; s.owe = 0; s.act = ''; }
export const LAST = 5;
export function next(s) {
  s.step++;
  if (s.step === 1) { s.real.shift(); s.cache.shift(); s.act = ''; return 'gone'; }
  if (s.step === 4) { arrive(s); return 'arrive'; }
  return look(s);
}

export default function mount(host, ctx = {}) {
  css('controllers', '');
  let s = init(false);
  const HELLO = () => `要 ${WANT} 个，有 ${WANT} 个，缓存也看到 ${WANT} 个。${s.note ? '这一次动手前先记一笔。' : '这一次不记。'}`;
  const f = frame(host, 'controllers', { label: '真实的 Pod、路上的消息与控制器的缓存', render: () => draw(), onSay: ctx.onSay });
  const sg = f.seg('动手前', [['no', '不记'], ['yes', '先记一笔']], 'no', (v) => { s = init(v === 'yes'); f.say(HELLO()); draw(); });
  const bN = f.btn('下一步', () => {
    const r = next(s), k = s.step;
    f.say(r === 'gone' ? '一个 Pod 被删掉了，消息已经到了缓存。'
      : r === 'arrive' ? `新 Pod 的消息送到了，缓存里也有了${s.note ? '，刚才记的那一笔划掉' : `，一共 ${s.cache.length} 个`}。`
      : r === 'wait' ? '又被叫来看。缓存里只有 2 个，可是记着还有 1 个在路上，这一圈不动手。'
      : r === 'add' ? (k === 2 ? `缓存里 2 个，差 1 个，建一个。消息还在路上${s.note ? '，先记着' : ''}。` : '又被叫来看。缓存里还是 2 个，以为没建，再建一个。')
      : r === 'del' ? `看到 ${WANT + 1} 个，多了 1 个，只好再删掉一个。白忙一场。` : `看到 ${WANT} 个，齐了，没有事做。`);
    draw(r);
  });
  const b0 = f.btn('重来', () => { s = init(s.note); f.say(HELLO()); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, g = N ? 6 : 14, w = (W - 2 - g * 3) / 4, y1 = 32, y2 = 164, h = 44;
    const slot = (arr, i) => 1 + i * (w + g);
    const pod = (id, x, y, on, tag) => `<g data-p="${tag}${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${on ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${on ? 'var(--route)' : 'var(--ink-3)'}"/>` + txt(x + w / 2, y + 28, `Pod ${id}`, 't', { a: 'middle', f: 'var(--ink)', w: 600 }) + '</g>';
    let o = txt(1, 20, 'API Server 里的 Pod', 'h') + txt(W - 1, 20, `要 ${WANT} 个，有 ${s.real.length} 个`, 't', { a: 'end', f: s.real.length > WANT ? 'var(--bad)' : 'var(--ink)', w: 600 });
    o += txt(1, y2 - 12, '控制器的缓存', 'h') + txt(W - 1, y2 - 12, `看到 ${s.cache.length} 个`, 't', { a: 'end', f: 'var(--ink)', w: 600 });
    for (let i = 0; i < 4; i++) for (const y of [y1, y2]) o += `<rect x="${slot(0, i)}" y="${y}" width="${w}" height="${h}" fill="transparent" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
    s.real.forEach((id, i) => { o += pod(id, slot(0, i), y1, 'de'.includes(id), 'r'); });
    s.cache.forEach((id, i) => { o += pod(id, slot(0, i), y2, 'de'.includes(id), 'c'); });
    // 还在路上的消息
    s.real.forEach((id, i) => {
      if (s.cache.includes(id)) return;
      const x = slot(0, i) + w / 2;
      o += `<line x1="${x}" y1="${y1 + h}" x2="${x}" y2="${y2 - 34}" stroke="var(--route)" stroke-dasharray="4 4"/><circle data-m="${id}" cx="${x}" cy="${y1 + h + 20}" r="6" fill="var(--route)"/>` + txt(x + (N ? -12 : 12), y1 + h + 25, '在路上', 't', { a: N ? 'end' : 'start', f: 'var(--ink-2)', z: N ? 12 : 13 });
    });
    const y3 = y2 + h + 14;
    o += `<rect x="1" y="${y3}" width="${W - 2}" height="42" fill="var(--sea)" stroke="${s.act === 'wait' ? 'var(--warn)' : 'var(--ink-3)'}"/>` + txt(14, y3 + 27, s.note ? (s.owe ? `记着：建了 ${s.owe} 个，还没看见` : '记着：没有在路上的') : '没有记', 't', { f: s.owe ? 'var(--warn)' : 'var(--ink)', w: 600 });
    const a = { wait: '等', add: '补 1 个', del: '删 1 个', ok: '不用动' }[s.act];
    if (a) o += txt(W - 14, y3 + 27, a, 't', { a: 'end', f: { wait: 'var(--warn)', add: 'var(--route)', del: 'var(--bad)', ok: 'var(--ok)' }[s.act], w: 600 });
    f.draw(o, y3 + 56);
    if (hot === 'add') {
      const id = s.real.at(-1), p = f.svg.querySelector(`[data-p="r${id}"]`), m = f.svg.querySelector(`[data-m="${id}"]`);
      if (p) f.anim(p, [{ opacity: 0, transform: 'translateY(-14px)' }, { opacity: 1, transform: 'none' }], { duration: 350 });
      if (m) f.anim(m, [{ opacity: 0, transform: 'translateY(-20px)' }, { opacity: 0, transform: 'translateY(-20px)', offset: 0.4 }, { opacity: 1, transform: 'none' }], { duration: 700 });
    }
    if (hot === 'arrive') s.cache.filter((id) => 'de'.includes(id)).forEach((id) => { const p = f.svg.querySelector(`[data-p="c${id}"]`); if (p) f.anim(p, [{ opacity: 0.2, transform: `translateY(${y1 + 20 - y2}px)` }, { opacity: 1, transform: 'none' }], { duration: 600 }); });
    bN.set({ disabled: s.step >= LAST }); b0.set({ disabled: !s.step });
  }
  void sg; draw(); f.say(HELLO());
  return { update() {}, destroy: () => f.destroy() };
}
