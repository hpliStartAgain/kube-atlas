// shim-task：containerd、shim、notes 三者的父子与通话关系。杀 containerd 不影响容器，杀 shim 会让容器被清理。
import { frame, css, txt } from './_kit.js';

export const init = () => ({ cd: 1, shim: 0, app: 0, task: '无', rec: 0 });
// 每个动作返回新状态和说明；条件不满足时返回 null。
export const ACTS = {
  run: (s) => s.cd && !s.shim && { s: { ...s, shim: 1, app: 1, task: 'RUNNING', rec: 1 }, t: 'containerd 请来一个 shim，shim 调用 runc 起了 notes。runc 干完就走，notes 过继给 shim。' },
  killcd: (s) => s.cd && { s: { ...s, cd: 0 }, t: s.app ? 'containerd 没了，shim 和 notes 都还在，请求照常有回应。只是暂时没人能新建和管理容器。' : 'containerd 没了，暂时没人能新建和管理容器。' },
  upcd: (s) => !s.cd && { s: { ...s, cd: 1 }, t: s.shim ? '新的 containerd 按 address 文件找到 shim，重新接上，问清楚 notes 的情况。' : '新的 containerd 起来了，手里只有档案，没有任务。' },
  exit: (s) => s.app && s.cd && { s: { ...s, app: 0, task: 'STOPPED' }, t: 'notes 退出，shim 收下退出码，自己还留着，等人来问结果。' },
  take: (s) => s.shim && !s.app && s.cd && { s: { ...s, shim: 0, task: '无' }, t: '结果取走了，shim 也退出。档案还在，随时可以照着它再起一次。' },
  killshim: (s) => s.app && s.cd && { s: { ...s, shim: 0, app: 0, task: '无' }, t: 'shim 断了联系，containerd 立刻知道了。notes 没人守着，被一起清理掉，只剩档案。' },
};
const NAMES = { run: '起 notes', killcd: '杀 containerd', upcd: '重启 containerd', exit: '让 notes 退出', take: '取走结果', killshim: '杀 shim' };

export default function mount(host, ctx = {}) {
  css('shim-task', '');
  let s = init();
  const START = '现在只有 containerd 在运行。先起一个 notes，再试着杀掉不同的进程。';
  const f = frame(host, 'shim-task', { label: 'containerd、shim 与容器的关系', render: draw, onSay: ctx.onSay });
  const bs = Object.keys(ACTS).map((k) => [k, f.btn(NAMES[k], () => { const r = ACTS[k](s); if (!r) return; s = r.s; f.say(r.t); draw(); })]);
  function box(x, y, w, h, t, d, on, main) {
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${on ? (main ? 'var(--route-wash)' : 'var(--sea)') : 'none'}" stroke="var(--${on ? (main ? 'route' : 'ink-2') : 'ink-3'})" stroke-width="${on ? 1.8 : 1.1}"${on ? '' : ' stroke-dasharray="5 4"'}/>` +
      txt(x + w / 2, y + 25, t, 'm', { a: 'middle', w: 600, z: f.wide ? 15 : 13, f: on ? 'var(--ink)' : 'var(--ink-3)' }) + txt(x + w / 2, y + 45, d, 't', { a: 'middle', z: f.wide ? 13 : 12 });
  }
  function draw() {
    const N = !f.wide, W = f.W, h = 58, bw = N ? 122 : 210, xL = 0, xR = N ? W - bw : W - bw - 130, y1 = 34 + h + 34, y2 = y1 + h + 34;
    let o = txt(xR + bw / 2, 0 + 34 + 16, '1 号', 'm', { a: 'middle', z: 13 }) + `<path d="M${xR + bw / 2} 58V${y1 - 3}" stroke="var(--${s.shim ? 'ink-2' : 'rule'})" stroke-width="1.5" marker-end="${f.arrow('ink-3')}"/>`;
    o += txt(xL, 18, '管理的', 'h') + txt(xR, 18, '守门的一家', 'h');
    o += box(xL, y1, bw, h, 'containerd', s.cd ? '管镜像、快照、档案' : '不在了', s.cd);
    if (N) o = o.replace('管镜像、快照、档案', '管镜像和档案');
    o += box(xR, y1, bw, h, 'shim', s.shim ? (s.app ? '收退出码，接日志' : '保管着退出码') : '没有', s.shim, 1);
    o += box(xR, y2, bw, h, 'notes', s.app ? '正在提供服务' : '没有', s.app, 1);
    o += `<path d="M${xR + bw / 2} ${y1 + h}V${y2 - 3}" stroke="var(--${s.app ? 'route' : 'rule'})" stroke-width="1.8" marker-end="${f.arrow(s.app ? 'route' : 'ink-3')}"/>` + txt(xR + bw / 2 + 10, y1 + h + 22, '父子', 't');
    const live = s.cd && s.shim;
    o += `<path d="M${xL + bw + 6} ${y1 + h / 2}H${xR - 6}" stroke="var(--${live ? 'ok' : 'ink-3'})" stroke-width="1.8" stroke-dasharray="6 5"/>` + txt((xL + bw + xR) / 2, y1 + h / 2 - 9, live ? '套接字' : '断开', 't', { a: 'middle', z: N ? 12 : 13 });
    const kx = N ? 0 : 0, ky = y2 + 20;
    o += txt(kx, ky, 'container 档案', 't') + txt(kx + 100, ky, s.rec ? '有' : '无', 'm', { w: 500 });
    o += txt(kx, ky + 24, 'task 状态', 't') + txt(kx + 100, ky + 24, s.cd ? s.task : '问不到', 'm', { w: 500, f: s.cd ? 'var(--ink)' : 'var(--bad)' });
    f.draw(o, y2 + h + 6);
    bs.forEach(([k, b]) => { const ok = !!ACTS[k](s); b.set({ disabled: !ok }); b.el.hidden = (k === 'upcd' && s.cd) || (k === 'killcd' && !s.cd) || (k === 'take' && (s.app || !s.shim)) || (k === 'exit' && !s.app && !!s.shim); });
  }
  draw();
  f.say(START);
  return { update() {}, destroy: () => f.destroy() };
}
