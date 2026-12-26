// control-plane-ha：两个副本和一张条子，时间往右走。三种出事的方式，看两条线会不会叠在一起。
import { frame, css, txt } from './_kit.js';

export const LEASE = 15, DEADLINE = 10, RETRY = 2, FAIL = 6, FREEZE = 25;
// 某一种情形下，两边各在什么时间段干活。w=干活，z=冻住
export function plan(kind) {
  const takeover = FAIL + LEASE, wake = FAIL + FREEZE;
  const a = kind === 'kill' ? [[0, FAIL, 'w']]
    : kind === 'cut' ? [[0, FAIL + DEADLINE, 'w']]
      : [[0, FAIL, 'w'], [FAIL, wake, 'z'], [wake, wake + DEADLINE, 'w']];
  return { a, b: [[takeover, 46, 'w']], takeover };
}
// 续期的时刻：前三次是 A 的，接手以后是 B 的
export const renews = (kind) => { const t = plan(kind).takeover, r = []; for (let i = 0; i <= FAIL; i += RETRY) r.push([i, 'A']); for (let i = t; i <= 46; i += RETRY) r.push([i, 'B']); return r; };
// 两边同时在干活的时间段
export function overlap(kind) { const p = plan(kind), o = []; for (const [s, e, k] of p.a) if (k === 'w') { const x = Math.max(s, p.takeover); if (x < e) o.push([x, e]); } return o; }

export const STEPS = {
  kill: [[6, 'A 每 2 秒在条子上续一次。第 6 秒，它被杀掉了。'], [16, 'B 看条子一直没有变，从最后一次变化数起，还不到 15 秒，不动。'], [21, '数满 15 秒，B 把条子改成自己的名字，开始干活。'], [46, '中间有 15 秒没有人干活。两条线没有叠在一起。']],
  cut: [[6, '第 6 秒，A 连不上 API Server 了。它还活着，还在干活。'], [16, 'A 连着 10 秒续不上，自己退出。'], [21, '又过了 5 秒，B 数满 15 秒，才上场。'], [46, '先停手，再接手。两条线没有叠在一起。']],
  freeze: [[6, '第 6 秒，A 整个被冻住。它自己并不知道。'], [21, 'B 数满 15 秒，接手。'], [31, 'A 醒了。对它来说，时间像是没有走过。'], [41, 'A 看到条子上是别人，仍要试满 10 秒才退出。这 10 秒，两个都在干活。'], [46, '只剩 B 一个。多建的那些，靠对账删掉。']],
};
const NAMES = [['kill', '杀掉 A'], ['cut', '断开 A'], ['freeze', '冻住 A']];

export default function mount(host, ctx = {}) {
  css('control-plane-ha', '');
  let kind = 'kill', i = -1;
  const HELLO = 'A 是领导者，B 在等。选一种出事的方式，然后一步步往前走。';
  const f = frame(host, 'control-plane-ha', { label: '两个副本轮流拿着 Lease 的时间线', render: () => draw(), onSay: ctx.onSay });
  f.seg('', NAMES, kind, (v) => { kind = v; i = -1; f.say(HELLO); draw(); });
  const bN = f.btn('往前走', () => { const from = i < 0 ? 0 : STEPS[kind][i][0]; i++; f.say(STEPS[kind][i][1]); draw(from); });
  f.btn('重来', () => { i = -1; f.say(HELLO); draw(); });

  function draw(from) {
    const N = !f.wide, W = f.W, x0 = N ? 36 : 74, x1 = W - 8, now = i < 0 ? 0 : STEPS[kind][i][0], X = (t) => x0 + (x1 - x0) * t / 46;
    const ya = 34, yl = 100, yb = 142, h = 40, P = plan(kind);
    const lane = (y, name) => txt(1, y + 25, N ? name : `副本 ${name}`, 't', { f: 'var(--ink)', w: 600 }) + `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${h}" fill="var(--sea)" stroke="var(--rule)"/>`;
    let o = lane(ya, 'A') + lane(yb, 'B') + txt(1, yl + 14, N ? '条子' : 'Lease', 't', { f: 'var(--ink-2)' }) + `<line x1="${x0}" x2="${x1}" y1="${yl + 9}" y2="${yl + 9}" stroke="var(--rule)"/>`;
    const bar = ([s, e, k], y) => { if (s >= now) return ''; const w = X(Math.min(e, now)) - X(s); return `<rect x="${X(s)}" y="${y + 1}" width="${w}" height="${h - 2}" fill="${k === 'z' ? 'transparent' : 'var(--route-wash)'}" stroke="${k === 'z' ? 'var(--ink-3)' : 'var(--route)'}"${k === 'z' ? ' stroke-dasharray="5 4"' : ''}/>` + (w > 44 ? txt(X(s) + w / 2, y + 25, k === 'z' ? '冻住了' : '干活', 't', { a: 'middle', f: k === 'z' ? 'var(--ink-2)' : 'var(--ink)', z: 13 }) : ''); };
    o += '<g data-run>' + P.a.map((b) => bar(b, ya)).join('') + P.b.map((b) => bar(b, yb)).join('');
    for (const [t, w] of renews(kind)) if (t <= now && now > 0) o += `<circle cx="${X(t)}" cy="${yl + 9}" r="${N ? 2.6 : 4}" fill="${w === 'A' ? 'var(--route)' : 'var(--ok)'}"/>`;
    for (const [s, e] of overlap(kind)) if (s < now) o += `<rect x="${X(s)}" y="${ya - 4}" width="${X(Math.min(e, now)) - X(s)}" height="${yb + h - ya + 8}" fill="none" stroke="var(--bad)" stroke-width="2"/>`;
    o += '</g>';
    if (now >= FAIL) o += `<line x1="${X(FAIL)}" x2="${X(FAIL)}" y1="${ya - 8}" y2="${yb + h + 6}" stroke="var(--warn)" stroke-width="1.5" stroke-dasharray="4 3"/>`;
    // 没有人干活的一段，和两个都在干活的一段
    const gap = kind === 'cut' ? [16, 21] : [6, 21];
    const both = overlap(kind)[0];
    if (now >= 21) o += txt(X((gap[0] + gap[1]) / 2), 18, N && kind === 'cut' ? '空 5 秒' : `空着 ${gap[1] - gap[0]} 秒`, 't', { a: 'middle', f: 'var(--warn)', w: 600, z: 13 });
    if (both && now >= both[1]) o += txt(X((both[0] + both[1]) / 2), 18, '两个都在', 't', { a: 'middle', f: 'var(--bad)', w: 600, z: 13 });
    for (let t = 0; t <= 40; t += 10) o += txt(X(t), yb + h + 24, String(t), 'm', { a: t ? 'middle' : 'start' });
    o += txt(x1, yb + h + 24, '秒', 't', { a: 'end', f: 'var(--ink-3)', z: 13 });
    o += `<line data-now x1="${X(now)}" x2="${X(now)}" y1="${ya - 4}" y2="${yb + h + 4}" stroke="var(--ink)" stroke-width="1.5"/>`;
    f.draw(o, yb + h + 36);
    if (from !== undefined && from !== now) {
      const d = 260 + 45 * (now - from), g = f.svg.querySelector('[data-run]'), c = f.svg.querySelector('[data-now]'), H = yb + h + 40;
      f.anim(c, [{ transform: `translateX(${X(from) - X(now)}px)` }, { transform: 'none' }], { duration: d, easing: 'linear' });
      f.anim(g, [{ clipPath: `polygon(0 0, ${X(from) - x0 + 4}px 0, ${X(from) - x0 + 4}px ${H}px, 0 ${H}px)` }, { clipPath: `polygon(0 0, ${X(now) - x0 + 6}px 0, ${X(now) - x0 + 6}px ${H}px, 0 ${H}px)` }], { duration: d, easing: 'linear' });
    }
    bN.set({ disabled: i >= STEPS[kind].length - 1 });
  }
  draw(); f.say(HELLO);
  return { update() {}, destroy: () => f.destroy() };
}
