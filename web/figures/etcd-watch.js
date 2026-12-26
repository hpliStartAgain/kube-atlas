// etcd-watch：API Server 只记得最近几次 Pod 变化，一台 kubelet 断线后能不能从手里的序号续上；书签解决长期没有自己消息的情形。
import { frame, css, txt } from './_kit.js';

export const CAP = 6, START = 100;
export const init = (mark = false) => ({ head: START, win: [], dropped: false, rv: START, on: true, gone: false, mark, relist: 0 });
// 能从哪个序号续起：没有忘掉过，就从开头；忘掉过，就是最早那条的前一个
export const floor = (s) => (s.dropped ? s.win[0].r - 1 : START);
export function change(s, mine) {
  s.head++; s.win.push({ r: s.head, mine, got: s.on && mine });
  if (s.win.length > CAP) { s.win.shift(); s.dropped = true; }
  if (s.on && (mine || s.mark)) s.rv = s.head;
}
export const cut = (s) => { s.on = false; };
export function resume(s) {
  if (s.rv < floor(s)) { s.gone = true; return -1; }
  const miss = s.win.filter((e) => e.r > s.rv && e.mine);
  miss.forEach((e) => { e.got = true; }); s.on = true;
  if (miss.length) s.rv = miss.at(-1).r;
  if (s.mark) s.rv = s.head;
  return miss.length;
}
export function relist(s) { s.gone = false; s.on = true; s.rv = s.head; s.relist = s.head; }

export default function mount(host, ctx = {}) {
  css('etcd-watch', '');
  let s = init();
  const hello = () => `kubelet 刚做完 List，记下序号 ${START}，从这里开始听。它只关心 node-1 上的 Pod。`;
  const f = frame(host, 'etcd-watch', { label: 'API Server 记着的最近变化与一台 kubelet', render: draw, onSay: ctx.onSay });
  const sg = f.seg('书签', [['no', '不要'], ['yes', '要']], 'no', (v) => { s = init(v === 'yes'); f.say(v === 'yes' ? '现在 API Server 会定时告诉它看到哪里了。从头再来一遍。' : hello()); draw(); });
  const bM = f.btn('改 node-1 的 Pod', () => { change(s, true); f.say(s.on ? `和它有关，${s.head} 马上送到了，它记下 ${s.rv}。` : `它断着，${s.head} 没有送到。`); draw(true); });
  const bO = f.btn('改别处的 Pod', () => {
    change(s, false);
    f.say(!s.on ? `又过去一次变化，序号到了 ${s.head}。它断着，手里仍是 ${s.rv}。` : s.mark ? `和它无关，不送事件。过一会儿来了书签，它记下 ${s.rv}。` : `和它无关，什么都不送。它手里仍是 ${s.rv}，已经落后 ${s.head - s.rv}。`);
    draw(true);
  });
  const bC = f.btn('断开', () => {
    if (s.gone) { relist(s); f.say(`重新 List，拿到现在的样子和序号 ${s.rv}。中间经过了什么，不得而知。`); }
    else if (s.on) { cut(s); f.say(`连接断了。它记得自己看到了 ${s.rv}。`); }
    else { const from = s.rv, n = resume(s); f.say(n < 0 ? `它说从 ${from} 接着听。可是最早只能从 ${floor(s)} 续起，回答是 410。` : n ? `从 ${from} 接着听，漏掉的 ${n} 次按次序补上了。` : `从 ${from} 接着听，没有漏掉和它有关的。`); }
    draw();
  });
  const b0 = f.btn('重来', () => { s = init(s.mark); f.say(hello()); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, g = N ? 5 : 10, w = (W - 2 - g * (CAP - 1)) / CAP;
    let o = txt(1, 18, 'API Server 记着的 Pod 变化', 'h') + txt(W - 1, 18, N ? `到 ${s.head}` : `现在的序号 ${s.head}`, 'm', { a: 'end', w: 600 });
    for (let i = 0; i < CAP; i++) {
      const e = s.win[i], x = 1 + i * (w + g), y = 34;
      if (!e) { o += `<rect x="${x}" y="${y}" width="${w}" height="58" fill="none" stroke="var(--rule)" stroke-dasharray="3 4"/>`; continue; }
      const nw = hot && i === s.win.length - 1;
      o += `<g${nw ? ' data-new' : ''}><rect x="${x}" y="${y}" width="${w}" height="58" fill="${e.mine ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${e.mine ? 'var(--route)' : 'var(--ink-3)'}"/>` + txt(x + w / 2, y + 24, String(e.r), 'm', { a: 'middle', w: 600 }) + txt(x + w / 2, y + 44, e.mine ? 'node-1' : '别处', 't', { a: 'middle', f: 'var(--ink)', z: N ? 12 : 13 }) + '</g>';
      const st = !e.mine ? '' : e.got ? '送到' : e.r <= s.relist ? '错过' : '没送到';
      if (st) o += txt(x + w / 2, y + 78, st, 't', { a: 'middle', f: st === '送到' ? 'var(--ok)' : 'var(--bad)', w: 600, z: N ? 12 : 13 });
    }
    o += txt(1, 142, `最早能从 ${floor(s)} 续起${s.dropped ? '，再早的已经忘了' : ''}`, 't', { f: s.rv < floor(s) ? 'var(--bad)' : 'var(--ink-2)' });
    const y2 = 160, bad = s.gone;
    o += `<rect x="1" y="${y2}" width="${W - 2}" height="52" fill="var(--sea)" stroke="${bad ? 'var(--bad)' : s.on ? 'var(--ok)' : 'var(--ink-3)'}" stroke-width="1.6"${s.on ? '' : ' stroke-dasharray="6 4"'}/>`;
    o += txt(14, y2 + 32, 'node-1 的 kubelet', 't', { f: 'var(--ink)', w: 600 }) + txt(N ? 140 : W / 2, y2 + 32, bad ? '410' : s.on ? '在听' : '断开', 't', { f: bad ? 'var(--bad)' : s.on ? 'var(--ok)' : 'var(--ink-2)', w: 600 }) + txt(W - 14, y2 + 32, `手里的序号 ${s.rv}`, 't', { a: 'end', f: 'var(--ink)' });
    f.draw(o, y2 + 60);
    if (hot) f.svg.querySelectorAll('[data-new]').forEach((e) => f.anim(e, [{ opacity: 0, transform: 'translateX(14px)' }, { opacity: 1, transform: 'none' }], { duration: 350 }));
    bM.set({ disabled: s.gone }); bO.set({ disabled: s.gone });
    bC.set({ text: s.gone ? '重新 List' : s.on ? '断开' : '重新连上' }); b0.set({ disabled: s.head === START && s.on });
  }
  void sg; draw();
  f.say(hello());
  return { update() {}, destroy: () => f.destroy() };
}
