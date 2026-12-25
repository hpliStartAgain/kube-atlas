// oci-bundle：config.json 的每一项，create 之后落在不同的内核对象上，可以一项项读回来。
import { frame, css, txt } from './_kit.js';

// [行文本, 字段键, 缩进]
const LINES = [
  ['{', null, 0], ['"ociVersion": "1.2.0",', null, 1],
  ['"root": { "path": "rootfs",', 'root', 1], ['          "readonly": true },', 'ro', 1],
  ['"process": {', null, 1], ['"args": ["/lab-init"],', 'args', 2], ['"user": { "uid": 65534, "gid": 65534 },', 'user', 2], ['"cwd": "/" },', null, 2],
  ['"linux": {', null, 1], ['"namespaces": [pid, mount, uts, ipc, network, cgroup],', 'ns', 2],
  ['"resources": { "memory": { "limit": 134217728 },', 'mem', 2], ['               "pids": { "limit": 32 } } } }', 'pids', 2],
];
// 字段落到哪里、怎么读回。实测值来自课程「创建后读回状态和限额」「启动、等退出」两步。
export const TARGET = {
  root: ['挂载', '进程的 /', 'ls / → lab-init proc dev', 'rootfs 被切成进程的根'],
  ro: ['挂载', '/ 的挂载选项', 'mountinfo: / ro', '根挂载为只读'],
  args: ['进程', '/proc/1/cmdline', 'pid=1 ppid=0', '/lab-init 成了空间里的 1 号'],
  user: ['进程', '/proc/1/status', 'Uid: 65534 … Gid: 65534 …', '以 nobody 身份运行'],
  ns: ['进程', '/proc/1/ns/*', '6 类与宿主不同', '每类一个新的 Namespace'],
  mem: ['cgroup', 'memory.max', '134217728', '128 MiB 上限'],
  pids: ['cgroup', 'pids.max', '32', '最多 32 个任务'],
};
export const GROUPS = ['挂载', '进程', 'cgroup'];
export const init = () => ({ created: false, pick: null });

export default function mount(host, ctx = {}) {
  css('oci-bundle', '');
  let s = init();
  const f = frame(host, 'oci-bundle', { label: 'config.json 各字段在内核里落到哪里', tap, render: draw, onSay: ctx.onSay });
  function tap(k) {
    s.pick = k;
    const t = TARGET[k];
    f.say(s.created ? `${t[3]}。去 ${t[1]} 读，得到 ${t[2]}。` : '这一行还只是 JSON 里的字。先 runc create，它才会落到内核里。');
    draw();
  }
  const bC = f.btn('runc create', () => { s.created = true; f.say('status=created。配置已经变成挂载、Namespace 和 cgroup 文件了。点左边任意一行，看它落在哪。'); draw(); });
  const bD = f.btn('runc delete', () => { s = init(); f.say('删掉之后 runc list 是空的，这些读数也跟着没了。bundle 目录本身还在。'); draw(); });

  function draw() {
    const N = f.W < 900, W = f.W, lh = N ? 21 : 24, top = 30, jw = N ? W : W * 0.52;
    let o = txt(0, 16, 'bundle/config.json', 'm', { w: 500 }) + (N ? '' : txt(jw + 60, 16, s.created ? '内核里读回来的' : '还没 create，内核里什么都没有', 't', { f: s.created ? 'var(--ink-2)' : 'var(--ink-3)' }));
    o += `<rect x="0" y="${top - 6}" width="${jw}" height="${LINES.length * lh + 14}" fill="var(--sea)" stroke="var(--rule)"/>`;
    const lineY = {};
    LINES.forEach(([t, k, ind], i) => {
      const y = top + 14 + i * lh;
      const show = N ? t.replace('[pid, mount, uts, ipc, network, cgroup]', '[…6 类]').replace('{ "memory": { "limit": 134217728 },', '{ "memory": 134217728,').replace('"pids": { "limit": 32 } } } }', '"pids": 32 } } }').replace('{ "uid": 65534, "gid": 65534 }', '65534:65534').replace('               ', '            ') : t;
      const tx = txt(10 + ind * (N ? 10 : 16), y, show, 's', { f: k ? 'var(--ink)' : 'var(--ink-3)', z: N ? 11.5 : 12.5 });
      if (k) {
        lineY[k] = y - 4;
        const sel = s.pick === k;
        o += f.hit(k, `${t}`, `<rect class="fk-f" x="3" y="${y - lh + 7}" width="${jw - 6}" height="${lh}" fill="${sel ? 'var(--route-wash)' : 'transparent'}" stroke="${sel ? 'var(--route)' : 'transparent'}"/>${tx}`, sel);
      } else o += tx;
    });
    const jh = top + LINES.length * lh + 14;
    // 右侧三处落点
    const rx = N ? 0 : jw + 60, rw = N ? W : W - rx;
    let y = N ? jh + 30 : top;
    if (N) o += txt(0, y - 8, s.created ? '内核里读回来的' : '还没 create，内核里什么都没有', 't', { f: s.created ? 'var(--ink-2)' : 'var(--ink-3)' });
    const at = {};
    GROUPS.forEach((g) => {
      const keys = Object.keys(TARGET).filter((k) => TARGET[k][0] === g), gh = 34 + keys.length * (N ? 38 : 40);
      o += `<rect x="${rx}" y="${y}" width="${rw}" height="${gh}" fill="${g === 'cgroup' ? 'var(--land)' : 'var(--shoal-2)'}" opacity="${s.created ? 1 : 0.35}" stroke="var(--rule)"/>` + txt(rx + 10, y + 19, g, 't', { f: 'var(--ink)' });
      keys.forEach((k, i) => {
        const yy = y + 44 + i * (N ? 38 : 40), sel = s.pick === k;
        at[k] = yy - 4;
        o += txt(rx + 10, yy, TARGET[k][1], 's', { f: sel ? 'var(--route)' : undefined }) + txt(rx + 10, yy + 17, s.created ? TARGET[k][2] : '—', 'm', { z: N ? 12 : 13, f: sel && s.created ? 'var(--route)' : s.created ? 'var(--ink)' : 'var(--ink-3)' });
      });
      y += gh + 10;
    });
    if (s.pick && s.created && !N) {
      const a = lineY[s.pick], b = at[s.pick];
      o += `<path d="M${jw} ${a}C${jw + 40} ${a} ${rx - 40} ${b} ${rx - 4} ${b}" fill="none" stroke="var(--route)" stroke-width="1.8" marker-end="${f.arrow()}"/>`;
    }
    const fy = Math.max(jh, y) + 14;
    o += txt(0, fy, N ? 'memory.max、pids.max、pid=1 为实测，其余为推演' : 'memory.max、pids.max、pid=1 ppid=0 为实测读回，其余字段的落点按课程推演', 's', { f: 'var(--ink-3)' });
    f.draw(o, fy + 8);
    bC.set({ disabled: s.created });
    bD.set({ disabled: !s.created });
  }
  draw();
  f.say('左边是 bundle 里的 config.json。先点一行看看，再 runc create。');
  return { update() {}, destroy: () => f.destroy() };
}
