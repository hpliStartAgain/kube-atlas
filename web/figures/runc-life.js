// runc-life：create 返回 0 时，runc init 还卡在 exec.fifo 前；start 打开 fifo，/lab-init 才真正执行。
import { frame, css, txt } from './_kit.js';

export const STATES = ['none', 'created', 'running', 'stopped', 'deleted'];
// 对当前状态执行一个操作：返回新状态、命令输出和返回码。报错文本照 runc 的说法。
export function op(state, cmd) {
  const ok = (to, out = '') => ({ to, rc: 0, out });
  const err = (out) => ({ to: state, rc: 1, out });
  switch (cmd) {
    case 'create': return state === 'none' || state === 'deleted' ? ok('created') : err('container with id exists: lab');
    case 'start': return state === 'created' ? ok('running', 'phase=started pid=1 ppid=0') : state === 'stopped' ? err('cannot start a container that has stopped') : state === 'running' ? err('cannot start an already running container') : err('container does not exist');
    case 'exit': return state === 'running' ? ok('stopped', 'phase=exiting exitCode=0') : err('');
    case 'delete': return state === 'stopped' || state === 'created' ? ok('deleted') : state === 'running' ? err('cannot delete container lab that is not stopped: running') : err('container does not exist');
    case 'state': return state === 'none' || state === 'deleted' ? err('container does not exist') : ok(state, `"status": "${state}"`);
  }
  return err('');
}
// 每个状态下还在的东西
export const objects = (st) => ({
  'state.json': st === 'created' || st === 'running' || st === 'stopped',
  cgroup: st === 'created' || st === 'running' || st === 'stopped',
  'runc init（等 fifo）': st === 'created',
  '/lab-init': st === 'running',
});

export default function mount(host, ctx = {}) {
  css('runc-life', '');
  let st = 'none', log = [];
  const f = frame(host, 'runc-life', { label: 'runc 容器的状态与各状态下还在的对象', render: draw, onSay: ctx.onSay });
  const TELL = {
    create: { ok: 'create 返回 0，status=created。可 /lab-init 一行都还没跑，空间里的 1 号是 runc init，卡在 exec.fifo 前等着。', bad: '同名容器已经在了。' },
    start: { ok: 'start 打开了 fifo，runc init 原地 exec 成 /lab-init。日志里这才有 phase=started。', bad: '这个状态下不能 start。' },
    exit: { ok: '程序自己退出了。status=stopped，state.json 和 cgroup 还留着，等你 delete。', bad: '' },
    delete: { ok: 'delete 之后 state 目录和 cgroup 都清掉了，runc state 返回 1。', bad: '还在跑的容器不让删，要么等它退出，要么加 -f。' },
    state: { ok: 'runc state 只是读状态，不改任何东西。', bad: 'runc state 返回 1：查无此容器。' },
  };
  const run = (cmd) => {
    const r = op(st, cmd);
    log.push([cmd === 'exit' ? '（程序退出）' : `$ runc ${cmd} lab`, r.rc, r.out]);
    if (log.length > 6) log = log.slice(-6);
    const was = st;
    st = r.to;
    f.say(r.rc ? TELL[cmd].bad || '这一步现在做不了。' : TELL[cmd].ok);
    draw();
    if (was === 'created' && st === 'running') f.anim(f.svg.querySelector('[data-proc]'), [{ opacity: 0.2, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 600 });
  };
  ['create', 'start', 'state', 'delete'].forEach((c) => f.btn(`runc ${c}`, () => run(c)));
  const bX = f.btn('等它退出', () => run('exit'));
  f.btn('重来', () => { st = 'none'; log = []; f.say('bundle 已经准备好，还没有容器。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, top = 20;
    // 状态轨
    const sts = ['created', 'running', 'stopped', 'deleted'], sx = (i) => 30 + ((W - 60) * i) / 3, ty = top + 24;
    let o = `<line x1="${sx(0)}" x2="${sx(3)}" y1="${ty}" y2="${ty}" stroke="var(--rule)" stroke-width="2"/>`;
    sts.forEach((s, i) => {
      const on = st === s;
      o += `<circle cx="${sx(i)}" cy="${ty}" r="${on ? 10 : 7}" fill="${on ? 'var(--route)' : 'var(--sea)'}" stroke="${on ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="2"/>` + txt(sx(i), ty + 30, s === 'deleted' ? '已删除' : s, 'm', { a: 'middle', f: on ? 'var(--ink)' : 'var(--ink-3)' });
    });
    // 容器内部
    const by = ty + 56, bh = N ? 118 : 120, bw = N ? W : W * 0.5;
    o += `<rect x="0" y="${by}" width="${bw}" height="${bh}" fill="${st === 'none' || st === 'deleted' ? 'none' : 'var(--shoal-2)'}" stroke="var(--rule)"${st === 'none' || st === 'deleted' ? ' stroke-dasharray="4 4"' : ''}/>` + txt(10, by + 20, '容器的 Namespace 与 cgroup', 't');
    const px = 16, py = by + 46;
    if (st === 'created') {
      o += `<g data-proc><rect x="${px}" y="${py}" width="${N ? 150 : 180}" height="46" rx="2" fill="var(--sea)" stroke="var(--ink-2)"/>${txt(px + 10, py + 20, 'runc init', 'm')}${txt(px + 10, py + 38, 'pid 1，阻塞中', 's')}</g>`;
      const gx = px + (N ? 166 : 206);
      o += `<line x1="${px + (N ? 150 : 180)}" x2="${gx}" y1="${py + 23}" y2="${py + 23}" stroke="var(--ink-3)" stroke-dasharray="3 3"/><rect x="${gx}" y="${py + 4}" width="10" height="38" fill="var(--warn)"/>` + txt(gx + 16, py + 20, 'exec.fifo', 's', { f: 'var(--warn)' }) + txt(gx + 16, py + 38, '没人打开', 's', { f: 'var(--warn)' });
    } else if (st === 'running') {
      o += `<g data-proc><rect x="${px}" y="${py}" width="${N ? 150 : 180}" height="46" rx="2" fill="var(--sea)" stroke="var(--route)" stroke-width="1.6"/>${txt(px + 10, py + 20, '/lab-init', 'm')}${txt(px + 10, py + 38, 'pid 1，ppid 0', 's')}</g>`;
    } else if (st === 'stopped') {
      o += `<rect x="${px}" y="${py}" width="${N ? 150 : 180}" height="46" rx="2" fill="none" stroke="var(--ink-3)" stroke-dasharray="4 3"/>` + txt(px + 10, py + 28, '进程已退出', 't');
    } else o += txt(px, py + 26, st === 'deleted' ? '什么都没了' : '还没有容器', 't', { f: 'var(--ink-3)' });
    // 还在的对象
    const ox = N ? 0 : bw + 40, oy = N ? by + bh + 30 : by + 4, ob = objects(st);
    o += txt(ox, oy + 12, '还在的东西', 'h');
    Object.entries(ob).forEach(([k, v], i) => {
      const y = oy + 40 + i * 24;
      o += `<rect x="${ox}" y="${y - 11}" width="12" height="12" rx="2" fill="${v ? 'var(--ok)' : 'none'}" stroke="${v ? 'var(--ok)' : 'var(--ink-3)'}"/>` + txt(ox + 20, y, k, 'm', { f: v ? 'var(--ink)' : 'var(--ink-3)' });
    });
    // 终端
    const ly = (N ? oy + 40 + 4 * 24 : by + bh) + 22, lh = 19;
    o += `<rect x="0" y="${ly}" width="${W}" height="${Math.max(2, log.length * 2) * lh + 14}" fill="var(--sea)" stroke="var(--rule)"/>`;
    let yy = ly + 22;
    if (!log.length) { o += txt(10, yy, '$ 还没有命令', 's', { f: 'var(--ink-3)' }); yy += lh; }
    log.forEach(([c, rc, out]) => {
      o += txt(10, yy, c, 's', { f: 'var(--ink)' }) + txt(W - 10, yy, `rc=${rc}`, 's', { a: 'end', f: rc ? 'var(--bad)' : 'var(--ok)' });
      yy += lh;
      if (out) { o += txt(10, yy, N && out.length > 44 ? out.slice(0, 43) + '…' : out, 's', { f: rc ? 'var(--bad)' : 'var(--ink-2)' }); yy += lh; }
    });
    f.draw(o, Math.max(ly + Math.max(2, log.length * 2) * lh + 14, yy) + 4);
    bX.set({ disabled: st !== 'running' });
  }
  draw();
  f.say('bundle 已经准备好，还没有容器。按顺序试，也可以故意按错。');
  return { update() {}, destroy: () => f.destroy() };
}
