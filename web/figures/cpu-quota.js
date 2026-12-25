// cpu-quota：配额按 100 ms 周期切开，整组共享；用完后哪怕机器有空闲 CPU，也得空等到下个周期。
import { frame, css, txt } from './_kit.js';

export const PERIOD = 100, CPUS = 4;
// 每个线程每周期能跑多久（ms），以及空等多久。理想模型：线程持续可运行、各占一个 CPU。
export function plan(quota, threads) {
  const run = Math.min(PERIOD, quota / threads);
  const throttled = quota < threads * PERIOD;
  return { run, wait: PERIOD - run, throttled, exhaustAt: throttled ? run : null, cores: quota / PERIOD, cpuMax: `${quota * 1000} ${PERIOD * 1000}` };
}
// 与课程实测一致的两组单线程读数
export const MEASURED = {
  20: { user: '0.426671', periods: 21, throttled: 21, usec: 1632851 },
  100: { user: '2.016603', periods: 21, throttled: 0, usec: 0 },
};

export default function mount(host, ctx = {}) {
  css('cpu-quota', '');
  let quota = 20, threads = 2;
  const f = frame(host, 'cpu-quota', { label: '按 100 ms 周期切开的 CPU 时间带', render: draw, onSay: ctx.onSay });
  f.range('每周期配额', { min: 10, max: 100, step: 10, value: quota, fmt: (v) => v + ' ms' }, (v) => { quota = v; draw(); talk(); });
  f.seg('线程', [[1, '1'], [2, '2'], [4, '4']], threads, (v) => { threads = v; draw(); talk(); });

  function talk() {
    const p = plan(quota, threads);
    if (!p.throttled) f.say(`${threads} 个线程每周期一共要 ${threads * 100} ms，配额 ${quota} ms 够用，一直在跑，没有空等。`);
    else f.say(`${threads} 个线程一起花这 ${quota} ms，${Math.round(p.run * 10) / 10} ms 墙钟就用完了。剩下 ${Math.round(p.wait * 10) / 10} ms 只能干等，旁边的 CPU 闲着也不给用。`);
  }

  function draw() {
    const N = !f.wide, W = f.W, p = plan(quota, threads), x0 = N ? 46 : 110, x1 = W - 4, span = N ? 2 * PERIOD : 3 * PERIOD;
    const sx = (t) => x0 + ((x1 - x0) * t) / span, laneH = N ? 26 : 30, gap = N ? 8 : 10, top = 70;
    let o = txt(0, 14, `cpu.max = ${p.cpuMax}`, 'm', { w: 500 }) + txt(W, 14, `约 ${p.cores} 核`, 't', { a: 'end' });
    // 剩余配额：每周期开头补满，线程一起花，花完贴着 0 走，成锯齿
    const by = 30, bh = 26, yq = (q) => by + bh - (bh * q) / quota;
    let d = '';
    for (let k = 0; k * PERIOD < span; k++) {
      const t0 = k * PERIOD;
      d += `${k ? 'L' : 'M'}${sx(t0)} ${yq(0)}V${yq(quota)}L${sx(t0 + p.run)} ${yq(0)}H${sx(t0 + PERIOD)}`;
    }
    o += `<path d="${d}V${yq(0)}Z" fill="var(--route-wash)"/><path d="${d}" fill="none" stroke="var(--route)" stroke-width="1.6"/>`;
    o += txt(0, by + 34, `${quota} ms`, 's', { f: 'var(--route)' });
    o += txt(0, by + 16, N ? '配额' : '剩余配额', 't');
    for (let c = 0; c < CPUS; c++) {
      const y = top + c * (laneH + gap), busy = c < threads;
      o += txt(0, y + laneH / 2 + 5, N ? `CPU${c}` : `CPU${c}`, 's');
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${laneH}" fill="var(--sea)" stroke="var(--rule)"/>`;
      if (!busy) { o += txt(x0 + 10, y + laneH / 2 + 5, '空闲', 't', { f: 'var(--ink-3)' }); continue; }
      for (let k = 0; k * PERIOD < span; k++) {
        const t0 = k * PERIOD;
        o += `<rect x="${sx(t0)}" y="${y + 3}" width="${sx(t0 + p.run) - sx(t0)}" height="${laneH - 6}" fill="var(--land)" stroke="var(--land-line)"/>`;
        if (p.wait > 0) o += `<rect x="${sx(t0 + p.run)}" y="${y + 3}" width="${sx(t0 + PERIOD) - sx(t0 + p.run)}" height="${laneH - 6}" fill="${f.hatch}" stroke="var(--warn)" stroke-dasharray="3 3"/>`;
      }
      if (c === 0 && p.wait > 0 && sx(PERIOD) - sx(p.run) > 70) o += txt((sx(p.run) + sx(PERIOD)) / 2, y + laneH / 2 + 5, '节流，空等', 't', { a: 'middle', f: 'var(--warn)' });
    }
    const ay = top + CPUS * (laneH + gap) + 4;
    for (let k = 0; k <= span / PERIOD; k++) {
      o += `<line x1="${sx(k * PERIOD)}" x2="${sx(k * PERIOD)}" y1="${by - 4}" y2="${ay}" stroke="var(--ink-3)" stroke-dasharray="2 4"/>`;
      o += txt(sx(k * PERIOD), ay + 16, `${k * PERIOD} ms`, 's', { a: k === 0 ? 'start' : k === span / PERIOD ? 'end' : 'middle' });
    }
    if (p.exhaustAt && sx(p.exhaustAt) - x0 > 40) o += txt(sx(p.exhaustAt), ay + 16, `${Math.round(p.exhaustAt * 10) / 10}`, 's', { a: 'middle', f: 'var(--route)' });
    // 实测
    const m = threads === 1 && MEASURED[quota], my = ay + 44;
    const line = m
      ? `实测（单线程跑 2 秒）：CPU 时间 ${m.user} s，${m.periods} 个周期里 ${m.throttled} 个被节流，throttled_usec ${m.usec}`
      : '理想模型示意：线程一直有活干，各占一个 CPU。实测只有单线程 20 ms 与 100 ms 两组。';
    const parts = N ? (m ? [`实测：CPU 时间 ${m.user} s`, `${m.periods} 个周期里 ${m.throttled} 个被节流`] : ['理想模型示意，实测只有', '单线程 20 ms 与 100 ms 两组']) : [line];
    parts.forEach((t, i) => { o += txt(0, my + i * 20, t, m ? 't' : 's', { f: m ? 'var(--ink)' : 'var(--ink-3)' }); });
    f.draw(o, my + parts.length * 20);
  }
  draw();
  talk();
  return { update() {}, destroy: () => f.destroy() };
}
