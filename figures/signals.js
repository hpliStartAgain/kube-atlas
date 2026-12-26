// signals：同一个信号，送到普通进程和容器 PID 1，去向不同。没装 handler 的 PID 1 会把 TERM 直接丢掉。
import { frame, css, txt } from './_kit.js';

// 去向：exit 默认动作结束 / handler 进处理函数 / drop 丢弃。条件取自 kernel/signal.c 的 sig_task_ignored
export function fate({ target, sig, from, handler }) {
  if (sig === 'KILL') return target === 'init' && from === 'same' ? 'drop' : 'exit'; // KILL 不能登记处理函数
  if (handler) return 'handler';
  return target === 'init' ? 'drop' : 'exit';
}
const BINS = [['exit', '默认动作，进程结束'], ['handler', '交给它的处理函数'], ['drop', '内核直接丢掉']];
const WHY = {
  exit: (o) => (o.sig === 'KILL' ? (o.target === 'init' ? '从外层发来的 9 号信号，1 号也挡不住。停容器的最后一招就是它。' : '9 号信号不许干预，进程立刻结束。') : '普通进程没有登记处理函数，按默认动作结束。'),
  handler: () => '它登记过处理函数，信号一定送到，怎么收尾由它自己决定。1 号也一样。',
  drop: (o) => (o.sig === 'KILL' ? '从里面发给自己 1 号的 9 号信号，内核不送，也不报错。' : '它是 1 号，又没有登记处理函数，信号到这里就没了。停容器时那十秒，等的就是它。'),
};

export default function mount(host, ctx = {}) {
  css('signals', '');
  const o = { target: 'init', sig: 'TERM', from: 'ancestor', handler: false };
  const f = frame(host, 'signals', { label: '一个信号的三种去向', render: draw, onSay: ctx.onSay });
  const ch = (k) => (v) => { o[k] = v; send(); };
  f.seg('发给', [['normal', '普通进程'], ['init', '1 号']], o.target, ch('target'));
  f.seg('信号', [['TERM', '15 TERM'], ['KILL', '9 KILL']], o.sig, ch('sig'));
  f.seg('从哪里发', [['ancestor', '宿主机'], ['same', '容器里']], o.from, ch('from'));
  f.seg('处理函数', [[false, '没有'], [true, '登记过']], o.handler, ch('handler'));
  let flying = false;
  function send() {
    flying = true;
    draw();
    f.seq([() => {}, () => { flying = false; draw(); f.say(WHY[fate(o)](o)); }], 650);
    if (flying) f.anim(f.svg.querySelector('[data-env]'), [{ transform: `translate(${-envDx}px,0)` }, { transform: 'none' }], { duration: 600 });
  }
  let envDx = 0;

  function draw() {
    const N = !f.wide, W = f.W, res = fate(o), done = !flying;
    const top = 24, boxX = N ? 74 : W * 0.2, boxY = top + 20, boxW = N ? W - 74 : W * 0.42, boxH = N ? 120 : 200;
    let s = '';
    // PID 空间框
    s += `<rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" fill="var(--shoal-2)" stroke="var(--rule)" opacity=".55"/>` + txt(boxX + 10, boxY + 20, '容器的 PID 空间', 't');
    const tx = boxX + boxW - (N ? 118 : 150), ty = boxY + boxH / 2 + 6;
    const tLabel = `${o.target === 'init' ? '1 号' : '7 号'} ${o.handler ? 'notes' : 'bash'}`;
    const alive = !(done && res === 'exit');
    s += `<rect x="${tx - 8}" y="${ty - 26}" width="${N ? 124 : 156}" height="42" rx="2" fill="var(--sea)" stroke="${alive ? 'var(--ink-2)' : 'var(--bad)'}"${alive ? '' : ' stroke-dasharray="4 3"'}/>`;
    s += txt(tx, ty - 1, tLabel, 'm', { z: N ? 11.5 : 13, f: alive ? 'var(--ink)' : 'var(--ink-3)' }) + txt(tx, ty + 30, alive ? '还在' : '已结束', 't', { f: alive ? 'var(--ok)' : 'var(--bad)' });
    // 发送方
    const sx = o.from === 'same' ? boxX + (N ? 8 : 24) : 0, sy = ty - 5;
    s += `<circle cx="${sx + 8}" cy="${sy}" r="8" fill="var(--sea)" stroke="var(--ink-2)"/>` + txt(sx, sy + 30, o.from === 'same' ? 'kill' : N ? '宿主机' : '宿主机上的 kill', 't');
    // 信封
    envDx = tx - 30 - (sx + 26);
    const ex = tx - 30;
    s += `<path d="M${sx + 18} ${sy}H${tx - 12}" stroke="var(--route)" stroke-width="1.6" stroke-dasharray="6 4" marker-end="${f.arrow()}"/>`;
    s += `<g data-env><rect x="${ex - 26}" y="${sy - 22}" width="${44}" height="20" rx="2" fill="var(--route)"/>${txt(ex - 4, sy - 7, o.sig, 's', { a: 'middle', f: 'var(--sea)', w: 500 })}</g>`;
    // 四个去向
    const bx = N ? 0 : boxX + boxW + 40, bw = N ? (W - 8) / 2 : W - bx, by = N ? boxY + boxH + 24 : boxY, bh = N ? 44 : 46;
    BINS.forEach(([k, t], i) => {
      const x = N ? (i % 2) * (bw + 8) : bx, y = N ? by + Math.floor(i / 2) * (bh + 8) : by + i * (bh + 5), on = done && k === res;
      s += `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="2" fill="${on ? 'var(--route-wash)' : 'none'}" stroke="${on ? 'var(--route)' : 'var(--rule)'}" stroke-width="${on ? 2 : 1}"/>`;
      s += txt(x + 12, y + bh / 2 + 5, t, 't', { f: on ? 'var(--ink)' : 'var(--ink-3)', z: N ? 12.5 : 14 });
      if (on && !N) s += `<path d="M${tx + 146} ${ty - 5}C${bx - 16} ${ty - 5} ${bx - 30} ${y + bh / 2} ${bx - 4} ${y + bh / 2}" fill="none" stroke="var(--route)" stroke-width="1.6" marker-end="${f.arrow()}"/>`;
    });
    const H = N ? by + 2 * (bh + 8) : Math.max(boxY + boxH, by + 3 * (bh + 5)) + 4;
    f.draw(s, H);
  }
  draw();
  f.say(WHY[fate(o)](o));
  return { update() {}, destroy: () => f.destroy() };
}
