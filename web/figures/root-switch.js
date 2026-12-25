// root-switch：新根只换了文件。动态程序还要在新根里找到加载器和库，系统调用仍由宿主内核实现。
import { frame, css, txt } from './_kit.js';

export const KERNEL = '4.9.99-31.el7.x86_64';
export const OS = 'Ubuntu 18.04.5 LTS';
export const init = () => ({ kind: 'dyn', ld: true, libc: true, ran: null });
// execve("/app") 在新根里的结果
export function exec(s) {
  if (s.kind === 'static') return { ok: true, stop: null, out: 'hello' };
  if (!s.ld) return { ok: false, stop: 'ld', out: 'execve: ENOENT (No such file or directory)' };
  if (!s.libc) return { ok: false, stop: 'libc', out: 'error while loading shared libraries: libc.so.6, 退出码 127' };
  return { ok: true, stop: null, out: 'hello' };
}

const FILES = [
  ['app', '/app', '程序本身'],
  ['ld', '/lib64/ld-linux-x86-64.so.2', '动态加载器'],
  ['libc', '/lib/x86_64-linux-gnu/libc.so.6', 'C 库'],
  ['os', '/etc/os-release', OS],
];

export default function mount(host, ctx = {}) {
  css('root-switch', '');
  let s = init();
  const f = frame(host, 'root-switch', { label: '新 rootfs 里的文件与宿主内核', tap, render: draw, onSay: ctx.onSay });
  function tap(k) {
    if (k !== 'ld' && k !== 'libc') return;
    s[k] = !s[k];
    s.ran = null;
    f.say(`${k === 'ld' ? '动态加载器' : 'libc'}${s[k] ? '放回来了' : '从新根里拿掉了'}。再 exec 一次。`);
    draw();
  }
  f.seg('程序', [['dyn', '动态链接'], ['static', '静态']], s.kind, (v) => { s.kind = v; s.ran = null; f.say(v === 'static' ? '静态程序自己带着库，不需要加载器。' : '动态程序的 ELF 头里写着 PT_INTERP，要先找到加载器。'); draw(); });
  f.btn('exec /app', () => {
    s.ran = exec(s);
    const r = s.ran;
    f.say(r.ok ? `跑起来了。它看到的 os-release 是 Ubuntu，uname -r 却是 ${KERNEL}，系统调用一直由宿主内核处理。` : r.stop === 'ld' ? '/app 明明在，execve 却说 ENOENT。内核找不到的是 PT_INTERP 指向的加载器，它也要在新根里找。' : '加载器起来了，可它在新根里找不到 libc.so.6，只能报错退出。');
    draw();
  });

  function draw() {
    const N = !f.wide, W = f.W, x0 = N ? 0 : 0, tw = N ? W - 26 : W * 0.52, top = 32, rh = N ? 48 : 44, r = s.ran;
    let o = txt(0, 16, N ? '新根 /（只看这里面的文件）' : '新根 /，进程只看得见这里面的文件', 'h');
    const rowY = (i) => top + 18 + i * rh;
    FILES.forEach(([k, path, d], i) => {
      const y = rowY(i), present = k === 'ld' || k === 'libc' ? s[k] : true, need = s.kind === 'dyn' || k === 'app' || k === 'os';
      const stopHere = r && r.stop === k;
      let g = `<rect class="fk-f" x="${x0 + 16}" y="${y}" width="${tw - 16}" height="${rh - 8}" rx="2" fill="${present ? 'var(--sea)' : 'none'}" stroke="${stopHere ? 'var(--bad)' : present ? 'var(--ink-3)' : 'var(--ink-3)'}"${present ? '' : ' stroke-dasharray="4 4"'} opacity="${need ? 1 : 0.45}"/>`;
      g += txt(x0 + 28, y + (N ? 17 : 24), path, 'm', { z: N ? 11.5 : 13, f: present ? 'var(--ink)' : 'var(--ink-3)' });
      g += txt(N ? x0 + 28 : tw - 12, y + (N ? 34 : 24), present ? d : '不在新根里', 't', N ? {} : { a: 'end' });
      o += `<path d="M${x0 + 4} ${top + 4}V${y + rh / 2 - 4}H${x0 + 14}" fill="none" stroke="var(--ink-3)"/>`;
      o += k === 'ld' || k === 'libc' ? f.hit(k, `${path}：${present ? '在' : '不在'}新根里，按下切换`, g, present) : g;
    });
    // 内核：在底下，所有进程共用
    const ky = rowY(FILES.length) + 18, kh = 46;
    o += `<rect x="0" y="${ky}" width="${W}" height="${kh}" fill="var(--land)" stroke="var(--land-line)"/>`;
    o += txt(14, ky + 29, `宿主内核 ${KERNEL}`, 'm', { w: 500 }) + (N ? '' : txt(W - 14, ky + 29, '切根不换它', 't', { a: 'end' }));
    // exec 的查找路线
    if (r) {
      const ax = x0 + 8;
      const pts = [rowY(0) + rh / 2 - 4];
      if (s.kind === 'dyn') { pts.push(rowY(1) + rh / 2 - 4); if (r.stop !== 'ld') pts.push(rowY(2) + rh / 2 - 4); }
      const end = r.ok ? ky : pts[pts.length - 1];
      const lx = N ? W - 10 : tw + 26;
      o += `<path d="M${tw} ${pts[0]}H${lx}V${end}" fill="none" stroke="${r.ok ? 'var(--route)' : 'var(--bad)'}" stroke-width="2"${r.ok ? ` marker-end="${f.arrow()}"` : ''}/>`;
      pts.forEach((y) => { o += `<circle cx="${lx}" cy="${y}" r="3.5" fill="${r.ok ? 'var(--route)' : 'var(--bad)'}"/>`; });
      if (!r.ok) o += `<path d="M${lx - 7} ${end - 7}l14 14m0 -14l-14 14" stroke="var(--bad)" stroke-width="2.5"/>`;
      void ax;
    }
    // 两个问题的答案从哪里来
    const qx = N ? 0 : tw + 44, qy = N ? ky + kh + 30 : top + 30;
    const lines = [
      ['$ cat /etc/os-release', 'var(--ink)'], [`PRETTY_NAME="${OS}"`, 'var(--ink-2)'], ['', ''],
      ['$ uname -r', 'var(--ink)'], [KERNEL, 'var(--ink-2)'], ['', ''],
      ['$ /app', 'var(--ink)'], ...((r ? (N ? r.out.replace(' libraries: ', ' libraries:\n') : r.out) : '还没运行').split('\n').map((t) => [t, r ? (r.ok ? 'var(--ok)' : 'var(--bad)') : 'var(--ink-3)'])),
    ];
    lines.forEach(([t, c], i) => { if (t) o += txt(qx, qy + i * 20, t, 's', { f: c, z: N ? 11.5 : 12 }); });
    if (!N) o += txt(qx, qy + lines.length * 20 + 8, '文件里的答案来自新根，uname 的答案来自内核', 't');
    f.draw(o, N ? qy + lines.length * 20 : Math.max(ky + kh + 6, qy + lines.length * 20 + 16));
  }
  draw();
  f.say('/app 是个动态链接的程序。点新根里的加载器或 libc 把它拿掉，再 exec。');
  return { update() {}, destroy: () => f.destroy() };
}
