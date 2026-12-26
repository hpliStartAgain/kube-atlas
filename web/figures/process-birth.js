// process-birth：fork 多出一个进程，exec 换掉其中的程序，exit 留下退出码，wait 取走它。
import { frame, css, txt } from './_kit.js';

export const PARENT = 3351912, CHILD = 3351913;
export const STAGES = ['start', 'fork', 'exec', 'exit', 'wait'];
export const init = () => ({ stage: 0 });
export function view({ stage }) {
  return {
    child: stage >= 1 && stage <= 3,
    program: stage === 1 ? '/usr/bin/bash' : '/bin/true',
    childState: stage === 3 ? '僵尸，只剩编号和退出码' : '正在运行',
    parentState: stage === 0 || stage === 4 ? '正在运行' : '等孩子结束',
    memory: stage === 1 ? 'shared' : stage === 2 ? 'own' : 'none',
  };
}
const SAY = [
  '现在只有一个进程，它在运行 bash。',
  'bash 复制了自己。两边运行同一份代码，指向同一批内存，编号不同。',
  '还是 3351913，里面的程序换成了 true，内存也换成了新的一份。',
  'true 运行完了。内存已经归还，登记表里还留着编号和退出码 0。',
  'bash 取走退出码，3351913 这一项彻底消失。',
];
const NEXT = ['fork：复制自己', 'exec：换成 true', 'exit：运行结束', 'wait：取走退出码'];

export default function mount(host, ctx = {}) {
  css('process-birth', '');
  let s = init();
  const f = frame(host, 'process-birth', { label: '一条命令从 fork 到 wait', render: draw, onSay: ctx.onSay });
  const next = f.btn(NEXT[0], () => { s.stage++; f.say(SAY[s.stage]); draw(); const shift = f.wide ? 'translateX(-24px)' : 'translateY(-12px)'; f.anim(f.svg.querySelector('[data-new]'), [{ opacity: 0, transform: shift }, { opacity: 1, transform: 'none' }], { duration: 520 }); });
  const again = f.btn('重来', () => { s = init(); f.say(SAY[0]); draw(); });

  function card(x, y, w, o) {
    const line = o.hot ? 'var(--route)' : 'var(--ink-3)', dash = o.ghost ? ' stroke-dasharray="5 5"' : '';
    let m = `<rect x="${x}" y="${y}" width="${w}" height="132" fill="var(--sea)" stroke="${line}" stroke-width="${o.hot ? 2 : 1}"${dash}/>`;
    m += txt(x + 16, y + 30, `进程 ${o.pid}`, 'h');
    m += txt(x + 16, y + 58, '程序', 't') + txt(x + 62, y + 58, o.program, 'm', { f: o.hotProgram ? 'var(--route)' : undefined });
    m += txt(x + 16, y + 84, '父亲', 't') + txt(x + 62, y + 84, o.ppid, 'm');
    m += txt(x + 16, y + 110, '状态', 't') + txt(x + 62, y + 110, o.state, 't', { f: o.ghost ? 'var(--warn)' : 'var(--ink)' });
    return m;
  }
  const mem = (x, y, w, label, color) => `<rect x="${x}" y="${y}" width="${w}" height="40" fill="${color}" stroke="var(--rule)"/>` + txt(x + w / 2, y + 25, label, 't', { a: 'middle', f: 'var(--ink)' });

  function draw() {
    const N = !f.wide, W = f.W, v = view(s), w = N ? W : 330, cx = N ? 0 : W - w, cy = N ? 236 : 8;
    let o = card(0, 8, w, { pid: PARENT, program: '/usr/bin/bash', ppid: '你的 shell', state: v.parentState });
    const my = N ? 164 : 196;
    o += mem(0, my, w, v.memory === 'shared' ? 'bash 的内存（暂时共用，标成只读）' : 'bash 的内存', 'var(--shoal-2)');
    if (v.child) {
      o += `<g data-new>${card(cx, cy, w, { pid: CHILD, program: v.program, ppid: String(PARENT), state: v.childState, hot: s.stage !== 3, ghost: s.stage === 3, hotProgram: s.stage === 2 })}</g>`;
      if (!N) {
        o += `<line x1="${w + 8}" y1="74" x2="${cx - 10}" y2="74" stroke="var(--${s.stage === 3 ? 'ink-3' : 'route'})" stroke-width="1.5" marker-end="${f.arrow(s.stage === 3 ? 'ink-3' : 'route')}"/>` + txt((w + cx) / 2, 62, ['', 'fork 返回两次', '同一个编号', '等着被 wait'][s.stage], 't', { a: 'middle' });
        if (s.stage === 1) o += `<line x1="${cx}" y1="${my + 20}" x2="${w + 10}" y2="${my + 20}" stroke="var(--ink-3)" stroke-dasharray="4 4" marker-end="${f.arrow('ink-3')}"/>` + txt((w + cx) / 2, my + 10, '指向同一批内存', 't', { a: 'middle' });
      }
      if (s.stage === 2) o += mem(cx, N ? 392 : my, w, 'true 自己的内存', 'var(--route-wash)');
    }
    f.draw(o, N ? 440 : 246);
    next.set({ disabled: s.stage === 4, text: NEXT[Math.min(s.stage, 3)] });
    again.set({ disabled: s.stage === 0 });
  }
  draw();
  f.say(SAY[0]);
  return { update() {}, destroy: () => f.destroy() };
}
