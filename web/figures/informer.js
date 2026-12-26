// informer：变化先进缓存，再把名字放进队列；同一个名字只排一次，正在做的时候又变了，就等做完再排。
import { frame, css, txt } from './_kit.js';

export const NAMES = ['notes', 'web'];
export const init = () => ({ cache: { notes: 1, web: 1 }, queue: [], dirty: new Set(), doing: null, seen: 0, events: 0, works: 0 });
// 一次变化：先改缓存，再放名字。返回名字去了哪里
export function change(s, name) {
  s.events++; s.cache[name]++;
  if (s.dirty.has(name)) return s.doing === name ? 'noted' : 'merged';
  s.dirty.add(name);
  if (s.doing === name) return 'wait';
  s.queue.push(name); return 'queued';
}
export function get(s) {
  if (s.doing || !s.queue.length) return null;
  s.doing = s.queue.shift(); s.dirty.delete(s.doing); s.seen = s.cache[s.doing]; s.works++;
  return s.doing;
}
export function done(s) {
  const n = s.doing; s.doing = null;
  if (s.dirty.has(n)) { s.queue.push(n); return true; }
  return false;
}

export default function mount(host, ctx = {}) {
  css('informer', '');
  let s = init();
  const HELLO = '缓存里有两个 Deployment，队列是空的，工人闲着。先改一次 notes。';
  const f = frame(host, 'informer', { label: '变化进入缓存，名字进入工作队列，工人取走处理', render: () => draw(), onSay: ctx.onSay });
  const hit = (name) => () => {
    const r = change(s, name), v = s.cache[name];
    f.say(r === 'queued' ? `${name} 变成第 ${v} 版，先进缓存，名字再去排队。` : r === 'merged' ? `缓存里已经是第 ${v} 版。${name} 本来就在等着，不用再排一次。` : r === 'noted' ? `缓存里已经是第 ${v} 版。工人正在做 ${name}，已经记下做完再排，不用重复记。` : `工人正在做 ${name}，他看的是第 ${s.seen} 版。先记下，等他做完再排。`);
    draw({ kind: r, name });
  };
  const bN = f.btn('改 notes', hit('notes')), bW = f.btn('改 web', hit('web'));
  const bG = f.btn('工人取一个', () => {
    if (s.doing) {
      const n = s.doing, again = done(s);
      f.say(again ? `${n} 做完了。做的时候它又变过，所以马上再排进去。` : `${n} 做完了，没有新的变化，不用再排。`); draw({ kind: again ? 'again' : 'done', name: n });
    } else { const n = get(s); f.say(`工人拿到的只有名字 ${n}，去缓存里看，是第 ${s.seen} 版。`); draw({ kind: 'get', name: n }); }
  });
  const b0 = f.btn('重来', () => { s = init(); f.say(HELLO); draw(); });

  function draw(m) {
    const N = !f.wide, W = f.W, g = N ? 10 : 24, cw = (W - 2 - g) / 2, cx = (n) => 1 + NAMES.indexOf(n) * (cw + g);
    const y1 = 32, y2 = 136, y3 = 236, h = 48;
    let o = txt(1, 20, '缓存', 'h') + txt(W - 1, 20, `听到 ${s.events} 次，做了 ${s.works} 次`, 't', { a: 'end', f: 'var(--ink)', w: 600 });
    for (const n of NAMES) o += `<rect x="${cx(n)}" y="${y1}" width="${cw}" height="${h}" fill="var(--sea)" stroke="var(--ink-3)"/>` + txt(cx(n) + 12, y1 + 30, n, 't', { f: 'var(--ink)', w: 600 }) + txt(cx(n) + cw - 12, y1 + 30, `第 ${s.cache[n]} 版`, 't', { a: 'end', f: 'var(--ink)' });
    o += txt(1, y2 - 12, '队列，左边先取', 'h');
    for (let i = 0; i < 2; i++) {
      const x = 1 + i * (cw + g), n = s.queue[i];
      o += `<rect x="${x}" y="${y2}" width="${cw}" height="${h}" fill="transparent" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
      if (n) o += `<g data-q="${n}"><rect x="${x}" y="${y2}" width="${cw}" height="${h}" fill="var(--route-wash)" stroke="var(--route)" stroke-width="1.6"/>` + txt(x + cw / 2, y2 + 30, `demo/${n}`, 'm', { a: 'middle', w: 600 }) + '</g>';
    }
    o += txt(1, y3 - 12, '工人手里', 'h');
    o += `<rect x="1" y="${y3}" width="${W - 2}" height="${h}" fill="${s.doing ? 'var(--sea)' : 'transparent'}" stroke="${s.doing ? 'var(--ok)' : 'var(--rule)'}" stroke-width="${s.doing ? 1.6 : 1}"${s.doing ? '' : ' stroke-dasharray="3 4"'}/>`;
    if (s.doing) {
      const re = s.dirty.has(s.doing);
      o += `<g data-w>` + txt(14, y3 + 30, `demo/${s.doing}`, 'm', { w: 600 }) + txt(N ? 118 : W / 2, y3 + 30, `看到第 ${s.seen} 版`, 't', { f: 'var(--ink)' }) + '</g>';
      if (re) o += `<g data-re>` + txt(W - 14, y3 + 30, N ? '做完再排' : '又变了，做完再排一次', 't', { a: 'end', f: 'var(--warn)', w: 600 }) + '</g>';
    }
    if (m && ['queued', 'merged', 'wait', 'noted'].includes(m.kind)) o += `<circle data-dot cx="${cx(m.name) + cw / 2}" cy="${y1 + h}" r="6" fill="var(--route)" opacity="0"/>`;
    f.draw(o, y3 + h + 14);
    if (m) {
      const q = f.svg.querySelector(`[data-q="${m.name}"]`), dot = f.svg.querySelector('[data-dot]');
      if (dot) {
        const x0 = cx(m.name) + cw / 2, i = s.queue.indexOf(m.name), held = m.kind === 'wait' || m.kind === 'noted', x1 = held ? W - 60 : 1 + i * (cw + g) + cw / 2, dy = (held ? y3 : y2) - y1 - h;
        f.anim(dot, [{ opacity: 1, transform: 'none' }, { opacity: 1, transform: `translate(${x1 - x0}px,${dy}px)` }, { opacity: 0, transform: `translate(${x1 - x0}px,${dy}px)` }], { duration: 520 });
      }
      if (q && m.kind === 'queued') f.anim(q, [{ opacity: 0 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], { duration: 560 });
      if (q && m.kind === 'again') f.anim(q, [{ opacity: 0, transform: `translateY(${y3 - y2}px)` }, { opacity: 1, transform: 'none' }], { duration: 450 });
      const w = f.svg.querySelector('[data-w]');
      if (w && m.kind === 'get') f.anim(w, [{ opacity: 0, transform: `translateY(${y2 - y3}px)` }, { opacity: 1, transform: 'none' }], { duration: 450 });
    }
    bG.set({ text: s.doing ? '工人做完了' : '工人取一个', disabled: !s.doing && !s.queue.length });
    b0.set({ disabled: !s.events });
  }
  void bN; void bW; draw(); f.say(HELLO);
  return { update() {}, destroy: () => f.destroy() };
}
