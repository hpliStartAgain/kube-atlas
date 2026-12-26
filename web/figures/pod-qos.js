// pod-qos：三个 Pod 抢 2 个 CPU。先在 burstable 与 besteffort 两个分组之间按权重分，再在组里分。申请可以改，跑不跑也可以改。
import { frame, css, txt } from './_kit.js';

export const CPUS = 2, SYS = 200;                     // 机器有 2 个 CPU；两个系统 Pod 一共申请 200m，几乎不用 CPU
export const LEVELS = [0, 100, 200, 400, 600, 1000, 1600];
export const weight = (m) => 1 + Math.floor((Math.max(2, Math.floor(m * 1024 / 1000)) - 2) * 9999 / 262142);
export function share(pods) {
  const run = pods.filter((p) => p.on), sum = (a, k) => a.reduce((x, p) => x + p[k], 0);
  const top = weight(SYS + pods.reduce((x, p) => x + p.req, 0)), low = 1;
  const bu = run.filter((p) => p.req > 0).map((p) => ({ n: p.n, w: weight(p.req) })), be = run.filter((p) => !p.req).map((p) => ({ n: p.n, w: 1 }));
  const all = (bu.length ? top : 0) + (be.length ? low : 0), out = { top, low, bu: 0, be: 0, pod: {} };
  if (all) { out.bu = bu.length ? CPUS * top / all : 0; out.be = be.length ? CPUS * low / all : 0; }
  for (const p of pods) out.pod[p.n] = 0;
  for (const p of bu) out.pod[p.n] = out.bu * p.w / sum(bu, 'w');
  for (const p of be) out.pod[p.n] = out.be / be.length;
  return out;
}
const START = (on) => [{ n: 'A', req: 200, on: true }, { n: 'B', req: 600, on }, { n: 'C', req: 0, on }];
const COL = { A: 'var(--route)', B: 'var(--ok)', C: 'var(--warn)' };
const two = (v) => v.toFixed(2);

export default function mount(host, ctx = {}) {
  css('pod-qos', '');
  let pods = START(false), at = {};
  const f = frame(host, 'pod-qos', { label: '三个 Pod 按两层权重分 2 个 CPU', render: () => draw(), onSay: ctx.onSay, tap: (k) => act(k) });
  const say = () => {
    const s = share(pods), run = pods.filter((p) => p.on), idle = pods.filter((p) => !p.on);
    if (!run.length) return f.say('都停下了，2 个 CPU 都空着。申请还在，座位还占着，只是没有人用。');
    if (run.length === 1) return f.say(`只有 ${run[0].n} 在跑，没有人和它抢。${run[0].req ? `申请 ${run[0].req}m` : '一点没有申请'}，也能用满 2 个。`);
    const z = run.filter((p) => !p.req), nz = run.filter((p) => p.req);
    if (z.length && nz.length) return f.say(`先分两组，${s.top} 比 1，没写申请的那组只得 ${two(s.be)} 个。${nz.length > 1 ? `剩下的，${nz.map((p) => p.n).join(' 和 ')} 按 ${nz.map((p) => weight(p.req)).join(' 比 ')} 分。` : `剩下的都归 ${nz[0].n}。`}`);
    if (!nz.length) return f.say(`在跑的都没有写申请，谁也不比谁重，平分。`);
    f.say(`在跑的都写了申请，按 ${nz.map((p) => weight(p.req)).join(' 比 ')} 分。${idle.length ? `${idle.map((p) => p.n).join('、')} 不跑，它那份让出来了。` : ''}`);
  };
  const go = (next) => { const old = share(pods); pods = next; draw(old); say(); };
  const act = (k) => { const [w, n] = k.split(':'); go(pods.map((p) => { if (p.n !== n) return p; if (w === 'run') return { ...p, on: !p.on }; const i = LEVELS.indexOf(p.req) + (w === 'up' ? 1 : -1); return { ...p, req: LEVELS[Math.max(0, Math.min(LEVELS.length - 1, i))] }; })); };
  f.btn('只有 A 跑', () => go(pods.map((p) => ({ ...p, on: p.n === 'A' }))));
  f.btn('A、B、C 都跑', () => go(pods.map((p) => ({ ...p, on: true }))));
  f.btn('重来', () => go(START(false)));

  function draw(old) {
    const W = f.W, N = W < 780, s = share(pods), x0 = N ? 1 : 118, L = W - x0 - 2, X = (v) => v / CPUS * L;
    let o = '';
    const lab = (y, t) => (N ? '' : txt(1, y + 25, t, 't', { f: 'var(--ink)', w: 600 })), h = 38;
    const y1 = N ? 26 : 8, y2 = y1 + (N ? 66 : 54), y3 = y2 + (N ? 66 : 54);
    const cell = (k, x, w, y, c, t, dash) => (w <= 0 ? '' : `<rect data-c="${k}" x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}" fill-opacity=".16" stroke="${c}" stroke-width="1.4"${dash ? ' stroke-dasharray="5 4"' : ''}/>` + (t && w > t.length * 7.6 + 10 ? txt(x + w / 2, y + 24, t, 't', { a: 'middle', f: 'var(--ink)', w: 600 }) : ''));
    if (N) o += txt(1, y1 - 8, '整台机器（按 2 个 CPU 全分掉推算）', 't') + txt(1, y2 - 8, '第一次分：两个分组', 't') + txt(1, y3 - 8, '第二次分：组里的 Pod', 't');
    o += lab(y1, '整台机器') + lab(y2, '先分两个组') + lab(y3, '再分给 Pod');
    o += cell('all', x0, L, y1, 'var(--ink-3)', N ? '2 个 CPU' : '2 个 CPU，按全部分掉推算');
    const any = s.bu + s.be > 0;
    if (!any) o += cell('idle', x0, L, y2, 'var(--ink-3)', '空着', true) + cell('idle', x0, L, y3, 'var(--ink-3)', '空着', true);
    o += cell('bu', x0, X(s.bu), y2, 'var(--ink-2)', N ? `burstable ${two(s.bu)}` : `burstable 组，权重 ${s.top}，得 ${two(s.bu)}`) + cell('be', x0 + X(s.bu), X(s.be), y2, 'var(--warn)', N ? `besteffort ${two(s.be)}` : `besteffort 组，权重 1，得 ${two(s.be)}`);
    const was = at; at = {}; let x = x0;
    for (const p of [...pods].sort((a, b) => !a.req - !b.req)) { const w = X(s.pod[p.n]); at[p.n] = x; o += cell('p' + p.n, x, w, y3, COL[p.n], w > 74 ? `${p.n}  ${two(s.pod[p.n])}` : p.n); x += w; }
    // 下面是三个 Pod 的旋钮
    const yr = y3 + h + (N ? 44 : 50), rh = N ? 52 : 50, cx = N ? { name: 1, minus: 24, val: 98, plus: 136, w: 186, use: 246, run: W - 62 } : { name: x0, minus: x0 + 60, val: x0 + 148, plus: x0 + 194, w: x0 + 300, use: x0 + 440, run: W - 102 };
    o += txt(cx.val, yr - 12, '申请', 't', { a: 'middle' }) + txt(cx.w + (N ? 12 : 0), yr - 12, '权重', 't', { a: N ? 'middle' : 'start' }) + txt(cx.use, yr - 12, N ? '用到' : '用到几个 CPU', 't', { a: N ? 'middle' : 'start' });
    const key = (k, label, x, y, w, t, off) => (off ? `<g opacity=".35"><rect x="${x}" y="${y}" width="${w}" height="36" rx="3" fill="var(--sea)" stroke="var(--rule)"/>${txt(x + w / 2, y + 24, t, 't', { a: 'middle', f: 'var(--ink)', z: 15 })}</g>` : f.hit(k, label, `<rect class="fk-f" x="${x}" y="${y}" width="${w}" height="36" rx="3" fill="var(--sea)" stroke="var(--ink-3)"/>${txt(x + w / 2, y + 24, t, 't', { a: 'middle', f: 'var(--ink)', z: 15 })}`));
    pods.forEach((p, i) => {
      const y = yr + i * rh, v = s.pod[p.n];
      o += txt(cx.name, y + 24, p.n, 'h', { f: COL[p.n] }) + key('down:' + p.n, `${p.n} 的申请减少`, cx.minus, y, 36, '−', !p.req) + txt(cx.val, y + 24, p.req ? `${p.req}m` : '没写', p.req ? 'm' : 't', { a: 'middle', f: 'var(--ink)' }) + key('up:' + p.n, `${p.n} 的申请增加`, cx.plus, y, 36, '+', p.req === LEVELS[LEVELS.length - 1]);
      o += txt(cx.w + (N ? 12 : 0), y + 24, String(weight(p.req)), 'm', { a: N ? 'middle' : 'start' }) + txt(cx.use, y + 24, p.on ? two(v) : '停着', p.on ? 'm' : 't', { a: N ? 'middle' : 'start', w: p.on ? 600 : 400 });
      o += key('run:' + p.n, `${p.on ? '停下' : '开始跑'} ${p.n}`, cx.run, y, N ? 60 : 100, p.on ? '停下' : N ? '跑' : '开始跑');
      if (!N && cx.run - cx.use > 210) { const bx = cx.use + 70, bw = cx.run - bx - 24; o += `<line x1="${bx}" x2="${bx + bw}" y1="${y + 19}" y2="${y + 19}" stroke="var(--rule)"/><rect data-b="${p.n}" x="${bx}" y="${y + 13}" width="${bw * v / CPUS}" height="12" fill="${COL[p.n]}" fill-opacity=".75"/>`; }
    });
    f.draw(o, yr + 3 * rh);
    if (!old) return;
    // 各块从原来的宽度滑到新的宽度
    const slide = (sel, a, b, xa, xb) => { const el = f.svg.querySelector(sel); if (!el || b <= 0) return; f.anim(el, [{ transformBox: 'fill-box', transformOrigin: '0 0', transform: `translateX(${xa - xb}px) scaleX(${a / b})` }, { transformBox: 'fill-box', transformOrigin: '0 0', transform: 'none' }], { duration: 700 }); };
    slide('[data-c=bu]', X(old.bu), X(s.bu), x0, x0); slide('[data-c=be]', X(old.be), X(s.be), x0 + X(old.bu), x0 + X(s.bu));
    for (const p of pods) { slide(`[data-c=p${p.n}]`, X(old.pod[p.n]), X(s.pod[p.n]), was[p.n] ?? x0, at[p.n]); slide(`[data-b=${p.n}]`, old.pod[p.n], s.pod[p.n], 0, 0); }
  }
  draw(); say();
  return { update() {}, destroy: () => f.destroy() };
}
