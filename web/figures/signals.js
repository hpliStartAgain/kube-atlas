// signals：同一个信号，送到普通进程和容器 PID 1，去向不同。没装 handler 的 PID 1 会把 TERM 直接丢掉。
import { frame, css, txt } from './_kit.js';

// 去向：exit 默认动作结束 / handler 进处理函数 / pending 被屏蔽而挂起 / drop 丢弃
export function fate({ target, sig, from, handler, blocked }) {
  if (sig === 'KILL') return target === 'init' && from === 'same' ? 'drop' : 'exit'; // KILL 不能捕获、不能屏蔽
  if (blocked) return 'pending';
  if (handler) return 'handler';
  return target === 'init' ? 'drop' : 'exit';
}
const BINS = [['exit', '默认动作：进程结束'], ['handler', '进处理函数'], ['pending', '屏蔽中，先挂着'], ['drop', '直接丢掉']];
const WHY = {
  exit: (o) => (o.sig === 'KILL' ? (o.target === 'init' ? '从祖先空间发来的 KILL，PID 1 也挡不住。' : 'KILL 没法捕获也没法屏蔽，进程结束。') : 'TERM 的默认动作就是结束进程。'),
  handler: () => '进程装了 TERM 的处理函数，由它决定怎么收尾。PID 1 也一样。',
  pending: () => '信号被屏蔽，挂在 pending 里。等解除屏蔽才处理；如果那时它仍是没有 handler 的 PID 1，还是会被丢掉。',
  drop: (o) => (o.sig === 'KILL' ? '同一空间里发给自己 init 的 KILL，内核不送。' : '它是这个空间的 1 号，又没装 TERM 的 handler，内核直接丢掉，sleep 300 照样在睡。'),
};

export default function mount(host, ctx = {}) {
  css('signals', '');
  const o = { target: 'init', sig: 'TERM', from: 'same', handler: false, blocked: false };
  const f = frame(host, 'signals', { label: '一个信号的四种去向', render: draw, onSay: ctx.onSay });
  const ch = (k) => (v) => { o[k] = v; send(); };
  f.seg('发给', [['normal', '普通进程'], ['init', 'PID 1']], o.target, ch('target'));
  f.seg('信号', [['TERM', 'TERM'], ['KILL', 'KILL']], o.sig, ch('sig'));
  f.seg('从哪发', [['same', '同一空间'], ['ancestor', '宿主']], o.from, ch('from'));
  f.seg('handler', [[false, '没装'], [true, '装了']], o.handler, ch('handler'));
  f.seg('屏蔽 TERM', [[false, '否'], [true, '是']], o.blocked, ch('blocked'));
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
    const tLabel = `PID ${o.target === 'init' ? 1 : 7} sleep 300`;
    const alive = !(done && res === 'exit');
    s += `<rect x="${tx - 8}" y="${ty - 26}" width="${N ? 124 : 156}" height="42" rx="2" fill="var(--sea)" stroke="${alive ? 'var(--ink-2)' : 'var(--bad)'}"${alive ? '' : ' stroke-dasharray="4 3"'}/>`;
    s += txt(tx, ty - 1, tLabel, 'm', { z: N ? 11.5 : 13, f: alive ? 'var(--ink)' : 'var(--ink-3)' }) + txt(tx, ty + 30, alive ? '还在' : '已结束', 't', { f: alive ? 'var(--ok)' : 'var(--bad)' });
    // 发送方
    const sx = o.from === 'same' ? boxX + (N ? 8 : 24) : 0, sy = ty - 5;
    s += `<circle cx="${sx + 8}" cy="${sy}" r="8" fill="var(--sea)" stroke="var(--ink-2)"/>` + txt(sx, sy + 30, o.from === 'same' ? 'kill' : N ? '宿主' : '宿主上的 kill', 't');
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
    const H = N ? by + 2 * (bh + 8) : Math.max(boxY + boxH, by + 4 * (bh + 5)) + 4;
    f.draw(s, H);
  }
  draw();
  f.say(WHY[fate(o)](o));
  return { update() {}, destroy: () => f.destroy() };
}
