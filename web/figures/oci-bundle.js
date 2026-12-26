// oci-bundle：左边勾选 config.json 里写哪些要求，右边是进程启动后真实看到的样子。没写的，运行时不会补。
import { frame, css, txt } from './_kit.js';

export const ITEMS = [
  { k: 'uts', t: '新的主机名空间', j: 'hostname: "notes-a"' },
  { k: 'mem', t: '资源上限', j: 'memory.limit: 52428800' },
  { k: 'cap', t: '能力名单', j: 'capabilities: 3 份' },
  { k: 'ro', t: '只读的内核开关', j: 'readonlyPaths: /proc/sys' },
];
// 勾选情况 → 容器里看到的样子
export function view(on) {
  return {
    uts: on.uts ? { v: 'notes-a', ok: 1 } : { v: 'node-1', ok: 0 },
    mem: on.mem ? { v: '52428800', ok: 1 } : { v: '没有上限', ok: 0 },
    cap: on.cap ? { v: '0000000000000421', ok: 1 } : { v: '000001ffffffffff', ok: 0 },
    ro: on.ro ? { v: 'Read-only file system', ok: 1 } : { v: '写得进去', ok: 0 },
  };
}
const ASK = { uts: 'hostname', mem: 'memory.max', cap: 'CapEff', ro: '写 /proc/sys' };
const SAY = {
  uts: ['写上主机名，并要一个新的空间，容器里就叫 notes-a。', '没写主机名，容器里看到的就是宿主机的名字 node-1。'],
  mem: ['上限写进 cgroup，超过 50 MB 就会先回收，再被杀。', '没写上限，容器能用多少内存，只看宿主机还剩多少。'],
  cap: ['只留三份能力，421 就是第 0、5、10 位。', '没写能力名单，41 份全在手里，和宿主机的 root 一样。'],
  ro: ['/proc/sys 重新挂成只读，容器里的 root 也改不动内核开关。', '没写只读名单，容器里的 root 能改到整台机器的内核开关。'],
};

export default function mount(host, ctx = {}) {
  css('oci-bundle', '');
  const on = { uts: 0, mem: 0, cap: 0, ro: 0 };
  let last = null;
  const f = frame(host, 'oci-bundle', { label: 'config.json 写了什么，容器就得到什么', tap, render: draw, onSay: ctx.onSay });
  function tap(k) {
    on[k] = on[k] ? 0 : 1;
    last = k;
    f.say(SAY[k][on[k] ? 0 : 1]);
    draw();
    f.anim(f.svg.querySelector('[data-now]'), [{ opacity: 0.15 }, { opacity: 1 }]);
  }
  const all = f.btn('全部写上', () => { ITEMS.forEach((i) => (on[i.k] = 1)); last = null; f.say('四样都写上，才接近我们手工做的 box。平时替你写这些的，是 containerd 或 Docker。'); draw(); });
  const none = f.btn('全部去掉', () => { ITEMS.forEach((i) => (on[i.k] = 0)); last = null; f.say(START); draw(); });
  const START = '只要了挂载和 PID 两类空间，其余都没写。点左边的项目，把它写进 config.json。';
  function draw() {
    const N = !f.wide, W = f.W, v = view(on), rh = N ? 100 : 62, y0 = N ? 30 : 34;
    const lw = N ? W : W * 0.42, rx = N ? 26 : W * 0.54, rw = W - rx;
    let o = txt(0, 18, N ? '点一下，写进 config.json' : 'config.json 里写了', 'h') + (N ? '' : txt(rx, 18, '进程启动后看到', 'h'));
    ITEMS.forEach((it, i) => {
      const y = y0 + i * rh, sel = on[it.k], h = N ? 48 : 48;
      o += f.hit(it.k, `${it.t}，${sel ? '已写' : '没写'}`, `<rect class="fk-f" x="0" y="${y}" width="${lw}" height="${h}" rx="2" fill="${sel ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${sel ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="${sel ? 1.8 : 1.1}"${sel ? '' : ' stroke-dasharray="5 4"'}/>` +
        txt(12, y + 20, it.t, 't', { f: 'var(--ink)', w: 500, z: 14 }) + txt(12, y + 38, sel ? it.j : '没写', 's', { z: 12.5 }), sel);
      const r = v[it.k], ry = N ? y + h : y, now = last === it.k ? ' data-now="1"' : '';
      if (!N) o += `<path d="M${lw + 10} ${y + 24}H${rx - 12}" stroke="var(--${sel ? 'route' : 'rule'})" stroke-width="1.6" marker-end="${f.arrow(sel ? 'route' : 'ink-3')}"/>`;
      else o += `<path d="M12 ${ry}V${ry + 20}H22" fill="none" stroke="var(--${sel ? 'route' : 'ink-3'})" stroke-width="1.4"/>`;
      o += `<g${now}>` + txt(rx, ry + (N ? 24 : 18), ASK[it.k], 's', { z: 12.5 }) + txt(N ? W : rx, N ? ry + 24 : ry + 38, r.v, 'm', { a: N ? 'end' : 'start', f: r.ok ? 'var(--ink)' : 'var(--bad)', w: 500, z: N ? 13 : 15 }) + '</g>';
    });
    f.draw(o, y0 + ITEMS.length * rh - (N ? 16 : 8));
    const n = ITEMS.filter((i) => on[i.k]).length;
    all.set({ disabled: n === ITEMS.length });
    none.set({ disabled: !n });
  }
  draw();
  f.say(START);
  return { update() {}, destroy: () => f.destroy() };
}
