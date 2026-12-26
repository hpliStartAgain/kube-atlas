// scheduler：一个 Pod 先过滤、再打分、记到自己账上、再写回去。数字按 CPU 申请量计算，只算剩余多少这一项。
import { frame, css, txt } from './_kit.js';

export const CPU = 4;
export const NODES = () => [{ n: 'fake-1', use: [2] }, { n: 'fake-2', use: [0.5] }, { n: 'fake-3', use: [] }, { n: 'fake-4', use: [], off: true }];
export const sum = (a) => a.reduce((x, y) => x + y, 0);
export const why = (nd, want) => (nd.off ? '不再接收' : sum(nd.use) + want > CPU ? 'CPU 不够' : '');
export const score = (nd, want) => Math.floor(((CPU - sum(nd.use) - want) / CPU) * 100);
export function pick(nodes, want) {
  let best = null;
  for (const nd of nodes) if (!why(nd, want) && (!best || score(nd, want) > score(best, want))) best = nd;
  return best;
}
const STEP = ['过滤', '打分', '选定', '写回去'];

export default function mount(host, ctx = {}) {
  css('scheduler', '');
  let want = 1, nodes = NODES(), step = 0, hit = null, no = 1;
  const HELLO = () => `Pod ${no} 要 ${want} 核，还没有去处。`;
  const f = frame(host, 'scheduler', { label: '一个 Pod 经过过滤、打分、选定、写回去', render: () => draw(), onSay: ctx.onSay });
  const fresh = () => { step = 0; hit = null; f.say(HELLO()); };
  const sg = f.seg('要几核', [['1', '1'], ['2', '2'], ['4', '4']], '1', (v) => { if (step === 4) no++; want = +v; fresh(); draw(); });
  const bN = f.btn(STEP[0], () => {
    if (step === 4 || (step === 1 && !nodes.some((x) => !why(x, want)))) { if (step === 4) no++; fresh(); draw(); return; }
    step++;
    if (step === 1) { const ok = nodes.filter((x) => !why(x, want)).length; f.say(ok ? `划掉 ${nodes.length - ok} 台，剩 ${ok} 台可以放。` : `0/${nodes.length}，一台都不行。Pod ${no} 留在一旁等。`); }
    if (step === 2) { const b = pick(nodes, want); f.say(`放上它以后，剩得越多分越高。${b.n} 最高，${score(b, want)} 分。`); }
    if (step === 3) { hit = pick(nodes, want); f.say(`在自己账上先占住 ${hit.n} 的 ${want} 核。这时 API Server 还不知道。`); }
    if (step === 4) { hit.use.push(want); hit.last = no; f.say(`写成功了，Pod ${no} 的 nodeName 是 ${hit.n}。`); }
    draw(step);
  });
  const b0 = f.btn('重来', () => { nodes = NODES(); no = 1; fresh(); draw(); });

  function draw(hot) {
    const N = !f.wide, W = f.W, top = 62, rh = N ? 54 : 50, x0 = N ? 62 : 80, xr = N ? 86 : 130, bw = W - x0 - xr, u = bw / CPU;
    const none = step === 1 && !nodes.some((x) => !why(x, want));
    let o = '';
    // 等着的 Pod
    const home = step < 3;
    o += home ? `<g data-pod><rect x="${x0}" y="8" width="${want * u}" height="28" fill="var(--route-wash)" stroke="var(--route)" stroke-width="1.6"/>` + txt(x0 + (want * u) / 2, 27, `Pod ${no}`, 't', { a: 'middle', f: 'var(--ink)', w: 600 }) + '</g>' : '';
    o += txt(1, 27, home ? '等着' : '', 't', { f: 'var(--ink-2)' });
    o += txt(W - 1, 27, `每台 ${CPU} 核`, 't', { a: 'end', f: 'var(--ink-2)' });
    const best = step >= 2 && !none ? (hit || pick(nodes, want)) : null;
    nodes.forEach((nd, i) => {
      const y = top + i * rh, bad = step >= 1 && step < 4 ? why(nd, want) : '', h = 32, dim = bad && nd !== hit;
      o += txt(1, y + 21, nd.n, 't', { f: dim ? 'var(--ink-3)' : 'var(--ink)', w: 600, z: N ? 13 : 14 });
      o += `<rect x="${x0}" y="${y}" width="${bw}" height="${h}" fill="${dim ? 'transparent' : 'var(--sea)'}" stroke="${nd === best ? 'var(--ok)' : 'var(--ink-3)'}" stroke-width="${nd === best ? 1.8 : 1}"${dim ? ' stroke-dasharray="4 4"' : ''}/>`;
      let x = x0;
      nd.use.forEach((c, k) => { const mine = nd.last === no && step === 4 && k === nd.use.length - 1; o += `<rect${mine ? ' data-in' : ''} x="${x + 1}" y="${y + 1}" width="${c * u - 2}" height="${h - 2}" fill="${mine ? 'var(--route)' : 'var(--shoal-2)'}" opacity="${dim ? 0.45 : 1}"/>`; x += c * u; });
      if (step === 3 && nd === hit) o += `<g data-in><rect x="${x + 1}" y="${y + 1}" width="${want * u - 2}" height="${h - 2}" fill="var(--route-wash)" stroke="var(--route)" stroke-dasharray="5 4" stroke-width="1.6"/>` + txt(x + (want * u) / 2, y + 21, N ? '先占' : '先占住', 't', { a: 'middle', f: 'var(--ink)', z: N ? 12 : 13 }) + '</g>';
      const rt = bad && nd !== hit ? [bad, 'var(--bad)'] : (step === 2 || step === 3) && !why(nd, want) ? [`${score(nd, want)} 分`, nd === best ? 'var(--ok)' : 'var(--ink)'] : step === 4 && nd === hit ? ['已写回', 'var(--ok)'] : [`已申请 ${sum(nd.use)}`, 'var(--ink-2)'];
      o += txt(W - 1, y + 21, rt[0], 't', { a: 'end', f: rt[1], w: 600, z: N ? 13 : 14 });
    });
    f.draw(o, top + nodes.length * rh + 2);
    if (hot === 3) { const e = f.svg.querySelector('[data-in]'), i = nodes.indexOf(hit); if (e) f.anim(e, [{ transform: `translate(${-sum(hit.use) * u}px,${8 - top - i * rh}px)`, opacity: 0.6 }, { transform: 'none', opacity: 1 }], { duration: 650 }); }
    if (hot === 4) { const e = f.svg.querySelector('[data-in]'); if (e) f.anim(e, [{ opacity: 0.3 }, { opacity: 1 }], { duration: 450 }); }
    bN.set({ text: none ? '先放着' : step === 4 ? '再来一个 Pod' : STEP[step] });
    b0.set({ disabled: !step && no === 1 });
  }
  void sg; draw(); f.say(HELLO());
  return { update() {}, destroy: () => f.destroy() };
}
