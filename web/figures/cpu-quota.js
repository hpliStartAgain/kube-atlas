// cpu-quota：每 100 ms 发一次额度，全组共用。线程越多花得越快，花光以后一起停到下个周期。
import { frame, css, txt } from './_kit.js';

export const PERIOD = 100, CPUS = 8;
// 理想模型：线程一直有活干，各占一个 CPU
export function plan(quota, threads) {
  const run = Math.min(PERIOD, quota / threads);
  return { run, wait: PERIOD - run, cpuMax: `${quota * 1000} ${PERIOD * 1000}` };
}

export default function mount(host, ctx = {}) {
  css('cpu-quota', '');
  let quota = 100, threads = 1;
  const f = frame(host, 'cpu-quota', { label: '按 100 毫秒周期画出的线程运行与停顿', render: draw, onSay: ctx.onSay });
  f.seg('线程', [[1, '1'], [2, '2'], [4, '4'], [8, '8']], threads, (v) => { threads = v; draw(true); talk(); });
  f.range('每周期额度', { min: 20, max: 400, step: 20, value: quota, fmt: (v) => v + ' ms' }, (v) => { quota = v; draw(); talk(); });

  const r1 = (n) => Math.round(n * 10) / 10;
  function talk() {
    const p = plan(quota, threads);
    f.say(p.wait > 0
      ? `${threads} 条线程一起花 ${quota} ms，${r1(p.run)} ms 就花光了，剩下 ${r1(p.wait)} ms 全体停着，旁边空闲的 CPU 也不给用。`
      : `${threads} 条线程一个周期最多用 ${threads * PERIOD} ms，额度 ${quota} ms 够用，一刻不停。`);
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, p = plan(quota, threads), x0 = N ? 48 : 92, x1 = W - 2, n = N ? 2 : 3, span = n * PERIOD;
    const sx = (t) => x0 + ((x1 - x0) * t) / span, lh = 22, gap = 6, by = 34, bh = 34, top = 92;
    const yq = (q) => by + bh - (bh * q) / quota;
    let o = txt(0, 15, `cpu.max = ${p.cpuMax}`, 'm', { w: 500 }), d = '';
    for (let k = 0; k < n; k++) {
      const t = k * PERIOD, left = Math.max(0, quota - threads * PERIOD);
      d += `${k ? 'L' : 'M'}${sx(t)} ${k ? yq(left) : yq(0)}V${yq(quota)}L${sx(t + p.run)} ${yq(left)}H${sx(t + PERIOD)}`;
    }
    o += `<path d="${d}V${yq(0)}Z" fill="var(--route-wash)"/><path d="${d}" fill="none" stroke="var(--route)" stroke-width="1.6"/>`;
    o += txt(0, by + 22, N ? '额度' : '剩余额度', 't');
    for (let c = 0; c < CPUS; c++) {
      const y = top + c * (lh + gap), busy = c < threads;
      o += txt(0, y + 16, N ? `CPU${c}` : `CPU ${c}`, 's');
      o += `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${lh}" fill="var(--sea)" stroke="var(--rule)"/>`;
      if (!busy) { o += txt(x0 + 10, y + 16, '空闲', 's'); continue; }
      for (let k = 0; k < n; k++) {
        const t = k * PERIOD;
        o += `<rect data-run x="${sx(t)}" y="${y + 2}" width="${sx(t + p.run) - sx(t)}" height="${lh - 4}" fill="var(--route)"/>`;
        if (p.wait > 0) o += `<rect x="${sx(t + p.run)}" y="${y + 2}" width="${sx(t + PERIOD) - sx(t + p.run)}" height="${lh - 4}" fill="${f.hatch}"/>`;
      }
    }
    const ay = top + CPUS * (lh + gap);
    for (let k = 0; k <= n; k++) {
      const x = sx(k * PERIOD);
      o += `<line x1="${x}" x2="${x}" y1="${by - 6}" y2="${ay}" stroke="var(--ink-3)" stroke-dasharray="2 4"/>`;
      o += txt(x, ay + 18, `${k * PERIOD} ms`, 's', { a: k === 0 ? 'start' : k === n ? 'end' : 'middle' });
    }
    const ly = ay + 34;
    o += `<rect x="${x0}" y="${ly}" width="18" height="12" fill="var(--route)"/>` + txt(x0 + 26, ly + 11, '在跑', 't');
    o += `<rect x="${x0 + 84}" y="${ly}" width="18" height="12" fill="${f.hatch}" stroke="var(--rule)"/>` + txt(x0 + 110, ly + 11, '被节流', 't');
    f.draw(o, ly + 18);
    if (hot) f.svg.querySelectorAll('[data-run]').forEach((e) => { e.style.transformBox = 'fill-box'; e.style.transformOrigin = 'left'; f.anim(e, [{ transform: 'scaleX(0)' }, { transform: 'none' }], { duration: 450 }); });
  }
  draw();
  talk();
  return { update() {}, destroy: () => f.destroy() };
}
