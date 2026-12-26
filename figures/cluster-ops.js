// cluster-ops：同一份快照，两种恢复。横轴是 etcd 的序号；三台机器各自拿着「我听到第几号」。序号取自实测，probe 那件事的位置是约数。
import { frame, css, txt } from './_kit.js';

export const SNAP = 1211, BIG = 1000001221;
// 每个 Pod 三种样子：ok 两边都有，more 只有机器上有，less 只有 API 里有
const P = (s) => s.split(' ').filter(Boolean).map((x) => { const [n, k = 'ok'] = x.split(':'); return { n, k }; });
const S = (btn, now, let3, proxy, pods, say, more = {}) => ({ btn, now, kubelet: let3, proxy, pods: pods.map(P), say, ...more });
export const RUNS = {
  direct: { max: 2230, steps: [
    S('', 2106, [1204, 1291, 2106], [2109, 2109, 2115], ['notes', 'notes notes new', 'notes new'], '快照存在 1211 号，后来走到了 2106 号。停机前又多走了几号，所以菱形还要靠右一点。点按钮，把快照装回去。'),
    S('装回快照', 1233, [1204, 1291, 2106], [2109, 2109, 2115], ['notes', 'notes:more notes:more new:more old:less', 'notes new:more'], '数据库退回 1211 号，接着往后写。三角和菱形一个也没有动，两份名单对不上了。'),
    S('新建三个 probe', 1406, [1204, 1291, 2106], [2109, 2109, 2115], ['notes probe', 'notes:more notes:more new:more old:less probe', 'notes new:more probe:less'], '这件事落在约 1400 号。它在 node-1、node-2 的三角右边，听见了；在 node-3 的三角左边，没有听见。', { event: 1400 }),
    S('再等五分半', 1906, [1760, 1906, 2106], [2109, 2109, 2115], ['notes probe', 'notes:more notes:more new:more old:less probe', 'notes new:more probe:less'], '序号走到 1906，还是没有越过 2106。没有报错，也没有好转。'),
    S('重启 kubelet', 1906, ['now', 'now', 'now'], [2109, 2109, 2115], ['notes probe', 'old probe', 'notes probe'], '手里没有号了，重新要一份清单，Pod 都对上了。菱形没有动，kube-proxy 的规则里还可能留着停掉的地址。'),
    S('重启 kube-proxy', 1906, ['now', 'now', 'now'], ['now', 'now', 'now'], ['notes probe', 'old probe', 'notes probe'], '规则也对上了。每一个在听的都要重启到，漏掉谁，谁就一直听不见。'),
  ] },
  bump: { max: 3300, steps: [
    S('', 3199, [3203, 2364, 3176], [3214, 3214, 3214], ['notes', 'new', 'notes new'], '同一份快照，这次恢复时把序号往前拨十亿，以前的历史都标成已经清理。停机前也多走了几号，有人手里比 3199 还大。'),
    S('装回快照，拨序号', BIG, [3203, 2364, 3176], [3214, 3214, 3214], ['notes', 'new:more old:less', 'notes new:more'], '数据一样退回去了，序号却跳到了所有人的右边。左边打斜线的历史，都已经清理。', { gone: true }),
    S('各自接着听', BIG, [3203, 2364, 3176], [3214, 3214, 3214], ['notes', 'new:more old:less', 'notes new:more'], '每个人还是拿着手里的号来听，这次都得到了回答：太旧了。', { gone: true, old: true }),
    S('重新要清单', BIG, ['now', 'now', 'now'], ['now', 'now', 'now'], ['notes', 'old', 'notes'], '谁也没有重启，都自己换上了新的号。名单和转发规则都对上了。', { gone: true }),
    S('新建三个 probe', BIG, ['now', 'now', 'now'], ['now', 'now', 'now'], ['notes probe', 'old probe', 'notes probe'], '以后的事，三台都听得见。备份以后的修改，还是丢了。', { gone: true, event: BIG }),
  ] },
};
// 一件事能不能被听见：只看它是不是比手里的号大
export const hears = (held, event) => held === 'now' || event > held;

export default function mount(host, ctx = {}) {
  css('cluster-ops', '');
  let kind = 'direct', i = 0;
  const f = frame(host, 'cluster-ops', { label: '恢复快照以后，数据库的序号与各台机器手里的序号', render: () => draw(), onSay: ctx.onSay });
  const steps = () => RUNS[kind].steps;
  const go = (n) => { const from = steps()[i]; i = n; f.say(steps()[i].say); draw(from); };
  f.seg('', [['direct', '直接恢复'], ['bump', '拨过序号']], kind, (v) => { kind = v; i = 0; f.say(steps()[0].say); draw(); });
  const bN = f.btn(steps()[1].btn, () => { if (i < steps().length - 1) go(i + 1); });
  const bB = f.btn('退一步', () => { if (i > 0) { i--; f.say(steps()[i].say); draw(); } });
  const bR = f.btn('重来', () => { i = 0; f.say(steps()[0].say); draw(); });

  function draw(from) {
    const N = !f.wide, W = f.W, s = steps()[i], x0 = N ? 52 : 84, x1 = W - 8, far = kind === 'bump', xb = far ? x0 + (x1 - x0) * .74 : x1;
    const X = (v) => (v === 'now' ? X(s.now) : v >= BIG - 100 ? x0 + (x1 - x0) * .88 : x0 + (xb - x0) * (v - 1140) / (RUNS[kind].max - 1140));
    const ya = 46, y0 = 84, lh = N ? 86 : 90, yEnd = y0 + 3 * lh - 12, xn = X(s.now);
    const lab = (x, y, t, k, o = {}) => { const w = t.length * 8; return txt(Math.max(x0 + w / 2, Math.min(x1 - w / 2, x)), y, t, k, { a: 'middle', ...o }); };
    let o = txt(1, ya + 5, N ? '序号' : 'API Server', 't', { f: 'var(--ink)', w: 600 }) + (far ? [[x0, xb + 6], [xb + 14, x1]] : [[x0, x1]]).map(([a, b]) => `<line x1="${a}" x2="${b}" y1="${ya}" y2="${ya}" stroke="var(--ink-3)" stroke-width="1.5"/>`).join('');
    if (s.gone) o += `<rect x="${x0}" y="${ya - 7}" width="${xb - x0}" height="14" fill="${f.hatch}" opacity=".55"/>`;
    if (far) o += [6, 14].map((d) => `<line x1="${xb + d - 3}" x2="${xb + d + 3}" y1="${ya + 8}" y2="${ya - 8}" stroke="var(--ink-3)" stroke-width="1.5"/>`).join('');
    const xs = X(SNAP);
    o += `<line x1="${xs}" x2="${xs}" y1="${ya - 6}" y2="${ya + 6}" stroke="var(--ink-2)" stroke-width="2"/>` + lab(xs, ya + 22, `快照 ${SNAP}`, 't', { z: 12.5 });
    // 三台机器
    s.kubelet.forEach((held, k) => {
      const y = y0 + k * lh, yt = y + 22, xh = X(held), xp = X(s.proxy[k]);
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh - 12}" fill="var(--sea)" stroke="var(--rule)"/>` + txt(1, yt + 5, `node-${k + 1}`, 't', { f: 'var(--ink)', w: 600, z: N ? 12.5 : 14 });
      if (!s.old) o += `<rect x="${xh}" y="${y + 1}" width="${x1 - xh}" height="${lh - 50}" fill="var(--ok)" opacity=".16"/>`;
      o += `<path data-prox="${k}" d="M${xp} ${yt - 6}l6 6l-6 6l-6 -6z" fill="none" stroke="var(--ink-2)" stroke-width="1.6"/>`;
      o += `<path data-held="${k}" d="M${xh - 7} ${y + 2}h14l-7 12z" fill="${s.old ? 'var(--bad)' : 'var(--route)'}"/>`;
      const t = s.old ? `${held} 太旧了` : held === 'now' ? '' : String(held), w = t.length * (s.old ? 10 : 8);
      if (t) o += txt(xh - 12, y + 14, t, s.old ? 't' : 's', { a: xh - 12 - w > x0 ? 'end' : 'start', f: s.old ? 'var(--bad)' : 'var(--ink)', z: 12.5, x: xh - 12 - w > x0 ? '' : `dx="24"` });
      // Pod
      const g = N ? 5 : 10, cw = N ? Math.min(58, (x1 - x0 - 12 - 4 * g) / 5) : 96, yc = y + lh - 44;
      s.pods[k].forEach((c, j) => {
        const col = c.k === 'ok' ? 'var(--ok)' : c.k === 'more' ? 'var(--warn)' : 'var(--ink-3)', xc = x0 + 6 + j * (cw + g);
        o += `<g data-pod="${k}-${j}"><rect x="${xc}" y="${yc}" width="${cw}" height="26" fill="transparent" stroke="${col}" stroke-width="1.5"${c.k === 'ok' ? '' : ` stroke-dasharray="${c.k === 'more' ? '7 3' : '2 4'}"`}/>` + txt(xc + cw / 2, yc + 18, c.n, 't', { a: 'middle', f: c.k === 'less' ? 'var(--ink-3)' : 'var(--ink)', z: 12.5 }) + '</g>';
      });
      // 新的事情落到这台机器的轨道上
      if (s.event) {
        const xe = X(s.event), ok = hears(held, s.event);
        o += `<line x1="${xe}" x2="${xe}" y1="${k ? y - 12 : ya + 4}" y2="${N ? y : yt - 7}" stroke="${ok ? 'var(--ok)' : 'var(--warn)'}" stroke-dasharray="3 3"/><circle data-ev="${k}" cx="${xe}" cy="${yt}" r="6" fill="${ok ? 'var(--ok)' : 'var(--sea)'}" stroke="${ok ? 'var(--ok)' : 'var(--warn)'}" stroke-width="2"/>`;
        o += txt(xe + (far ? -12 : 12), yt + 5, ok ? '听见了' : '没听见', 't', { a: far ? 'end' : 'start', f: ok ? 'var(--ok)' : 'var(--warn)', w: 600, z: 12.5 });
      }
    });
    o += `<g data-now><path d="M${xn - 7} ${ya - 15}h14l-7 13z" fill="var(--ink)"/></g>` + lab(xn, 22, N && s.now === BIG ? '十亿零 1221' : `现在 ${s.now}`, 'm', { w: 600 });
    // 图例
    const items = [['ok', '两边都有'], ['more', '只有机器上有'], ['less', '只有 API 里有'], ['hear', '听得见的范围']], cw = N ? (W - 2) / 2 : 160;
    items.forEach(([c, t], n) => { const x = 1 + (N ? n % 2 : n) * cw, y = yEnd + 14 + (N ? Math.floor(n / 2) * 24 : 0); o += `<rect x="${x + 1}" y="${y}" width="24" height="14" ${c === 'hear' ? 'fill="var(--ok)" opacity=".25"' : `fill="none" stroke="var(--${{ ok: 'ok', more: 'warn', less: 'ink-3' }[c]})" stroke-width="1.5"${c === 'ok' ? '' : ` stroke-dasharray="${c === 'more' ? '7 3' : '2 4'}"`}`}/>` + txt(x + 32, y + 12, t, 't', { z: 12.5 }); });
    f.draw(o, yEnd + (N ? 66 : 40));
    if (from) {
      const q = (a) => f.svg.querySelector(a), Xo = (v) => (v === 'now' ? X(from.now) : X(v));
      const slide = (el, d, ms = 900) => d && f.anim(el, [{ transform: `translateX(${d}px)` }, { transform: 'none' }], { duration: ms });
      slide(q('[data-now]'), X(from.now) - xn, 1100);
      for (let k = 0; k < 3; k++) {
        slide(q(`[data-held="${k}"]`), Xo(from.kubelet[k]) - X(s.kubelet[k])); slide(q(`[data-prox="${k}"]`), Xo(from.proxy[k]) - X(s.proxy[k]));
        if (s.event) f.anim(q(`[data-ev="${k}"]`), [{ transform: `translateY(${ya - y0 - k * lh - 22}px)` }, { transform: 'none' }], { duration: 700 + 260 * k, easing: 'ease-in' });
        s.pods[k].forEach((c, j) => { const b = from.pods[k][j]; if (!b || b.n !== c.n || b.k !== c.k) f.anim(q(`[data-pod="${k}-${j}"]`), [{ opacity: 0 }, { opacity: 0, offset: .6 }, { opacity: 1 }], { duration: 1100 }); });
      }
    }
    const last = i >= steps().length - 1;
    bN.set({ text: last ? '已是最后一步' : steps()[i + 1].btn, disabled: last }); bB.set({ disabled: !i }); bR.set({ disabled: !i });
  }
  draw(); f.say(steps()[0].say);
  return { update() {}, destroy: () => f.destroy() };
}
