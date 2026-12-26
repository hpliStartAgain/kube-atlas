// kubelet-sync：containerd 被冻住的三分多钟。上面是谁在和谁说话，下面是四条平行的时间线。时刻都来自实测，单位是冻住以后的秒数。
import { frame, css, txt } from './_kit.js';

export const T0 = -8, T1 = 236;                       // 画出来的时间范围
export const FROZEN = [0, 216], LATE = 1.3, NOTREADY = 129, READY = 227, SANDBOX = 216.5;
export const SEEN = [-7, 128, 219];                    // 读到过的三次续约
// 其余的续约按 10 秒一次推出来，画成空心
export const beats = () => { const o = SEEN.map((t) => [t, true]); for (let t = -7; t < T1; t += 10.2) if (!SEEN.some((s) => Math.abs(s - t) < 6)) o.push([Math.round(t), false]); return o.sort((a, b) => a[0] - b[0]); };
export const state = (t) => ({
  frozen: t >= FROZEN[0] && t < FROZEN[1],
  ready: t < NOTREADY || t >= READY,
  late: t < LATE ? '' : t < SANDBOX ? 'wait' : 'run',
});
export const STEPS = [
  [1, '17:42，containerd 冻住了。这一刻，别的什么都没有变。'],
  [12, '17:43，late 分到这台机器。kubelet 请 containerd 建沙箱，没有回音，只好等着。'],
  [120, '两分钟过去了。节点一直说自己 Ready，notes 一直能访问，只有 late 起不来。'],
  [131, '19:43，请求等满两分钟，超时了。19:50，节点变成 NotReady。这时租约刚刚续过。'],
  [202, '21:04，notes 的进程还在，因为看着它的是 shim。再问 containerd，仍然没有回音。'],
  [217, '21:18，放开 containerd。late 的沙箱马上建好，接着就跑起来了。'],
  [T1, '21:29，节点回到 Ready。notes 从头到尾都能访问，读到的几次心跳也都在 10 秒以内。'],
];
const HELLO = '一切正常。点「往前走」，把它冻住。';

export default function mount(host, ctx = {}) {
  css('kubelet-sync', '');
  let i = -1;
  const f = frame(host, 'kubelet-sync', { label: 'containerd 冻住期间，心跳、节点状态、notes 与新 Pod 的四条时间线', render: () => draw(), onSay: ctx.onSay });
  const now = () => (i < 0 ? T0 + 4 : STEPS[i][0]);
  const bN = f.btn('往前走', () => { if (i >= STEPS.length - 1) return; const from = now(); i++; f.say(STEPS[i][1]); draw(from); });
  const bB = f.btn('退一步', () => { if (i < 0) return; i--; f.say(i < 0 ? HELLO : STEPS[i][1]); draw(); });
  const bR = f.btn('重来', () => { i = -1; f.say(HELLO); draw(); });

  function draw(from) {
    const N = !f.wide, W = f.W, t = now(), s = state(t), h = 40;
    // 上半：几个角色
    const w = N ? 73 : 132, wp = N ? 50 : 132, g = N ? (W - 2 - 3 * w - wp) / 3 : 0;
    const xa = 1, xk = N ? xa + w + g : Math.round(W * .27), xc = N ? xk + w + g : Math.round(W * .53), xp = W - wp - (N ? 5 : 16);
    const yM = 62, box = (x, y, name, c, dash, w0 = w) => `<rect x="${x}" y="${y}" width="${w0}" height="${h}" fill="var(--sea)" stroke="${c}"${dash ? ' stroke-dasharray="5 4"' : ''} stroke-width="1.4"/>` + txt(x + w0 / 2, y + 25, name, 't', { a: 'middle', f: 'var(--ink)', w: 600, z: N ? 12.5 : 14 });
    let o = `<rect x="${xk - (N ? 6 : 16)}" y="22" width="${W - xk + (N ? 6 : 16) - 1}" height="${128}" fill="none" stroke="var(--rule)"/>` + txt(xk, 15, 'node-2', 's');
    const line = (x1, y1, x2, y2, c, d) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-width="1.5"${d ? ' stroke-dasharray="4 4"' : ''}/>`;
    o += line(xk, yM + h / 2, xa + w, yM + h / 2, 'var(--ok)') + line(xk + w, yM + h / 2, xc, yM + h / 2, s.frozen ? 'var(--warn)' : 'var(--ink-3)', s.frozen);
    const yl = 104, yn = 34;
    if (s.late) o += line(xc + w, yM + h / 2, xp, yl + h / 2, s.late === 'run' ? 'var(--ink-3)' : 'var(--warn)', s.late !== 'run');
    o += box(xa, yM, 'API Server', 'var(--ink-3)') + box(xk, yM, 'kubelet', 'var(--ink-3)') + box(xc, yM, 'containerd', s.frozen ? 'var(--warn)' : 'var(--ink-3)', s.frozen);
    o += box(xp, yn, 'notes', 'var(--ok)', false, wp) + (s.late ? box(xp, yl, 'late', s.late === 'run' ? 'var(--ok)' : 'var(--warn)', s.late !== 'run', wp) : '');
    if (s.frozen) o += txt(xc + w / 2, yM + h + 18, '冻住了', 't', { a: 'middle', f: 'var(--warn)', w: 600 });
    o += txt(xa + w / 2, yM + h + 18, s.ready ? 'Ready' : 'NotReady', 's', { a: 'middle', f: s.ready ? 'var(--ok)' : 'var(--bad)', w: 600 }) + txt(xa + w / 2, yM - 10, N ? '租约' : '租约按时更新', 't', { a: 'middle', z: 12.5 });
    if (!N) o += txt(xp - 10, yn + 25, '由 shim 看着', 't', { a: 'end' });
    o += `<circle data-beat cx="${xa + w + 7}" cy="${yM + h / 2}" r="5" fill="var(--ok)"/>`;
    o += `<circle data-req cx="${xc - 7}" cy="${yM + h / 2}" r="5" fill="${s.frozen ? 'var(--warn)' : 'var(--ink-3)'}"/>`;

    // 下半：四条线
    const x0 = N ? 62 : 104, x1 = W - 6, X = (v) => x0 + (x1 - x0) * (v - T0) / (T1 - T0), y0 = 196, lh = 26, st = 38, y = (k) => y0 + k * st, yb = y(3) + lh;
    const seg = (a, b, k, fill, stroke, label, dash) => { if (a >= t) return ''; const xx = X(a), ww = X(Math.min(b, t)) - xx; return `<rect x="${xx}" y="${y(k)}" width="${ww}" height="${lh}" fill="${fill}" stroke="${stroke}"${dash ? ' stroke-dasharray="5 4"' : ''}/>` + (label && ww > label.length * 8 + 12 ? txt(xx + ww / 2, y(k) + 18, label, 't', { a: 'middle', f: 'var(--ink)', z: 12.5 }) : ''); };
    ['心跳', '节点状态', 'notes', 'late'].forEach((n, k) => { o += txt(1, y(k) + 18, n, 't', { f: 'var(--ink)', w: 600 }) + `<line x1="${x0}" x2="${x1}" y1="${y(k) + lh / 2}" y2="${y(k) + lh / 2}" stroke="var(--rule)"/>`; });
    o += '<g data-run>';
    if (t > 0) { const b = Math.min(t, FROZEN[1]); o += `<rect x="${X(0)}" y="${y0 - 8}" width="${X(b) - X(0)}" height="${yb - y0 + 16}" fill="var(--warn)" opacity=".09"/>`; if (X(b) - X(0) > 110) o += txt((X(0) + X(b)) / 2, y0 - 14, 'containerd 冻住', 't', { a: 'middle', f: 'var(--warn)', w: 600 }); }
    for (const [b, seen] of beats()) if (b <= t) o += `<circle cx="${X(b)}" cy="${y(0) + lh / 2}" r="${N ? 3 : 4.5}" fill="${seen ? 'var(--ok)' : 'var(--sea)'}" stroke="var(--ok)" stroke-width="1.4"/>`;
    o += seg(T0, NOTREADY, 1, 'transparent', 'var(--ok)', 'Ready') + seg(NOTREADY, READY, 1, 'transparent', 'var(--bad)', 'NotReady', true) + seg(READY, T1, 1, 'transparent', 'var(--ok)', '');
    o += seg(T0, T1, 2, 'transparent', 'var(--ok)', '每次访问都是 200');
    o += seg(LATE, SANDBOX, 3, 'transparent', 'var(--warn)', '等 containerd 回话', true) + seg(SANDBOX, T1, 3, 'transparent', 'var(--ok)', '');
    o += '</g>';
    for (let m = 0; m <= 3; m++) o += txt(X(m * 60), yb + 24, m ? `${m} 分` : '0', 't', { a: 'middle', z: 12.5 });
    o += txt(x1, yb + 24, N ? '' : '从冻住算起', 't', { a: 'end', f: 'var(--ink-3)', z: 12.5 }) + `<line data-now x1="${X(t)}" x2="${X(t)}" y1="${y0 - 6}" y2="${yb + 6}" stroke="var(--ink)" stroke-width="1.5"/>`;
    o += `<circle cx="${x0 + 5}" cy="${yb + 45}" r="4" fill="var(--ok)"/>` + txt(x0 + 14, yb + 49, '读到的心跳', 't', { z: 12.5 }) + `<circle cx="${x0 + 107}" cy="${yb + 45}" r="4" fill="var(--sea)" stroke="var(--ok)" stroke-width="1.4"/>` + txt(x0 + 116, yb + 49, '按 10 秒一次推的', 't', { z: 12.5 });
    f.draw(o, yb + 58);
    // 心跳从 kubelet 走到 API Server；发给 containerd 的请求冻住时停在门口
    const d = from === undefined ? 0 : Math.max(500, Math.min(2200, 14 * (t - from)));
    if (d) {
      const n = Math.max(1, Math.round(d / 600)), c = f.svg.querySelector('[data-now]'), r = f.svg.querySelector('[data-run]'), px = X(from), H = yb + 20;
      f.anim(c, [{ transform: `translateX(${px - X(t)}px)` }, { transform: 'none' }], { duration: d, easing: 'linear' });
      f.anim(r, [px, X(t) + 6].map((x) => ({ clipPath: `polygon(0 0, ${x}px 0, ${x}px ${H}px, 0 ${H}px)` })), { duration: d, easing: 'linear' });
      f.anim(f.svg.querySelector('[data-beat]'), [{ transform: `translateX(${xk - xa - w - 14}px)` }, { transform: 'none' }], { duration: d / n, iterations: n });
      f.anim(f.svg.querySelector('[data-req]'), [{ transform: `translateX(${-(xc - xk - w - 14)}px)` }, { transform: 'none' }], { duration: Math.min(d, 700), iterations: s.frozen ? 1 : n });
    }
    bN.set({ disabled: i >= STEPS.length - 1 }); bB.set({ disabled: i < 0 }); bR.set({ disabled: i < 0 });
  }
  draw(); f.say(HELLO);
  return { update() {}, destroy: () => f.destroy() };
}
