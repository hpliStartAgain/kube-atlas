// image-snapshot：blob 全进了 content store，不等于有了根目录。层要一层层解包成 snapshot，容器再各拿一个可写的 active snapshot。
import { frame, css, txt } from './_kit.js';

export const LAYERS = 3;
export const init = () => ({ arch: 'amd64', pulled: false, full: false, unpacked: 0, err: null, ctrs: [], edited: false });
// 当前平台需要的 blob：index、对应平台的 manifest、config、各层
export const blobs = (arch) => ['index', `manifest ${arch}`, 'config', ...Array.from({ length: LAYERS }, (_, i) => `layer ${i + 1}`)];
export function unpack(s) {
  if (!s.pulled) return 'nothing';
  s.err = null;
  while (s.unpacked < LAYERS) {
    if (s.full && s.unpacked === 1) { s.err = 'no space left on device'; return 'fail'; }
    s.unpacked++;
  }
  return 'ok';
}
export const ready = (s) => s.unpacked === LAYERS;
export function run(s) { if (!ready(s) || s.ctrs.length) return false; s.ctrs = ['A', 'B']; return true; }
export const readDemo = (s, c) => (s.edited && c === 'A' ? 'changed' : 'original');

export default function mount(host, ctx = {}) {
  css('image-snapshot', '');
  let s = init();
  const f = frame(host, 'image-snapshot', { label: 'content store 里的 blob 与 snapshotter 里的层', render: draw, onSay: ctx.onSay });
  f.seg('节点', [['amd64', 'x86_64'], ['arm64', 'arm64']], s.arch, (v) => { s = { ...init(), arch: v }; f.say(`index 里有两个 manifest，节点是 ${v === 'amd64' ? 'x86_64' : 'arm64'}，只取 linux/${v} 那一个。`); draw(); });
  f.seg('磁盘', [[false, '够用'], [true, '快满了']], false, (v) => { s.full = v; f.say(v ? '下次解包到第 2 层时会写满。' : '磁盘空间够用。'); draw(); });
  f.btn('下载', () => { s.pulled = true; f.say('manifest、config、三层 blob 都 complete 了。可右边还一层都没有，现在还没有能用的根目录。'); draw(); });
  f.btn('解包', () => {
    const before = s.unpacked, r = unpack(s), after = s.unpacked;
    s.unpacked = before;
    f.seq(Array.from({ length: after - before }, () => () => { s.unpacked++; draw(); }).concat(() => {
      f.say(r === 'nothing' ? '还没下载，没东西可解。' : r === 'fail' ? '第 2 层应用到一半报 no space left on device。左边 blob 一个不少，右边的链断在半截，准备不了 active snapshot。' : '三层都提交成 committed snapshot，一层压一层。现在可以起容器了。');
      draw();
    }), 420);
  });
  f.btn('起两个容器', () => { f.say(run(s) ? 'A 和 B 共用下面三层，各自在顶上多了一个可写的 active snapshot。' : ready(s) ? '已经起好了。' : '层还没解完，没有根目录可用。'); draw(); });
  f.btn('A 改 /etc/demo', () => { if (!s.ctrs.length) { f.say('先起容器。'); return; } s.edited = true; f.say('改动只写进 A 自己的 active snapshot。B 读到的还是原来的内容，下面三层也没动。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, top = 26, cw = N ? W : W * 0.4;
    let o = txt(0, 16, 'content store', 'h') + txt(N ? W : W * 0.4 - 4, 16, '按摘要存的原始字节', 't', { a: 'end' });
    // blob 架子
    const all = ['index', 'manifest amd64', 'manifest arm64', 'config', 'layer 1', 'layer 2', 'layer 3'], need = blobs(s.arch);
    const cols = N ? 3 : 2, gw = (cw - (cols - 1) * 8) / cols, gh = N ? 38 : 40;
    const cell = (i) => (N ? [i % cols, Math.floor(i / cols)] : i < 4 ? [0, i] : [1, i - 4]);
    all.forEach((b, i) => {
      const [c0, r0] = cell(i), x = c0 * (gw + 8), y = top + 12 + r0 * (gh + 8), want = need.includes(b), have = s.pulled && want;
      o += `<rect x="${x}" y="${y}" width="${gw}" height="${gh}" rx="2" fill="${have ? 'var(--land)' : 'none'}" stroke="${have ? 'var(--land-line)' : 'var(--ink-3)'}"${have ? '' : ' stroke-dasharray="4 4"'} opacity="${want ? 1 : 0.4}"/>`;
      o += txt(x + 8, y + gh / 2 - (N ? 1 : 2), b, 's', { f: have ? 'var(--ink)' : 'var(--ink-3)', z: N ? 11.5 : 12 }) + txt(x + 8, y + gh / 2 + 14, want ? (have ? 'complete' : '没下载') : '不是这个平台', 's', { z: 11.5, f: 'var(--ink-3)' });
    });
    const shelfH = top + 12 + (N ? Math.ceil(all.length / cols) : 4) * (gh + 8);
    // snapshot 叠层
    const sx = N ? 0 : W * 0.48, sw = N ? W : W - sx, lh = N ? 30 : 34, base = N ? shelfH + 40 + 5 * (lh + 6) + 24 : top + 12 + 5 * (lh + 6) + 40;
    o += txt(sx, N ? shelfH + 30 : 16, 'snapshotter', 'h') + (N ? '' : txt(W, 16, '解包后的文件系统层', 't', { a: 'end' }));
    o += `<line x1="${sx}" x2="${sx + sw}" y1="${base}" y2="${base}" stroke="var(--ink-3)"/>`;
    for (let i = 0; i < LAYERS; i++) {
      const y = base - (i + 1) * (lh + 6), done = i < s.unpacked, broke = s.err && i === s.unpacked;
      o += `<rect x="${sx}" y="${y}" width="${sw}" height="${lh}" rx="2" fill="${done ? 'var(--shoal-2)' : broke ? 'none' : 'none'}" stroke="${done ? 'var(--ink-3)' : broke ? 'var(--bad)' : 'var(--rule)'}"${done ? '' : ' stroke-dasharray="4 4"'}/>`;
      o += txt(sx + 10, y + lh / 2 + 5, done ? `committed · layer ${i + 1}` : broke ? `layer ${i + 1} 解包失败：${s.err}` : `layer ${i + 1} 还没解包`, 's', { f: done ? 'var(--ink)' : broke ? 'var(--bad)' : 'var(--ink-3)', z: N ? 11.5 : 12 });
    }
    // 两个容器的 active snapshot
    const ay = base - LAYERS * (lh + 6) - lh - 6, aw = (sw - 10) / 2;
    ['A', 'B'].forEach((c, i) => {
      const on = s.ctrs.includes(c), x = sx + i * (aw + 10), ed = on && readDemo(s, c) === 'changed';
      o += `<rect x="${x}" y="${ay}" width="${aw}" height="${lh}" rx="2" fill="${on ? 'var(--route-wash)' : 'none'}" stroke="${on ? 'var(--route)' : 'var(--rule)'}"${on ? '' : ' stroke-dasharray="4 4"'}/>`;
      o += txt(x + 8, ay + lh / 2 + 5, on ? (N ? `${c}：demo=${readDemo(s, c)}` : `容器 ${c} 的 active · /etc/demo=${readDemo(s, c)}`) : `容器 ${c}`, 's', { f: ed ? 'var(--route)' : on ? 'var(--ink)' : 'var(--ink-3)', z: N ? 11.5 : 12 });
    });
    // blob 到层的解包线
    if (!N && s.pulled) {
      const ly = (k) => top + 12 + k * (gh + 8) + gh / 2;
      for (let k = 0; k < Math.min(LAYERS, s.unpacked + (s.err ? 1 : 0)); k++) {
        const ty = base - (k + 1) * (lh + 6) + lh / 2, bad = s.err && k === s.unpacked;
        o += `<path d="M${gw * 2 + 8} ${ly(k)}C${sx - 40} ${ly(k)} ${sx - 50} ${ty} ${sx - 4} ${ty}" fill="none" stroke="${bad ? 'var(--bad)' : 'var(--route)'}" stroke-width="1.4" stroke-dasharray="5 4" marker-end="${f.arrow(bad ? 'bad' : 'route')}"/>`;
      }
    }
    const fy = Math.max(base, shelfH) + 24;
    o += txt(0, fy, N ? '流程为课程推演，摘要与层数为示意' : '流程按课程推演；层数、名称为示意。blob 摘要算的是压缩字节，config 里的 diff_ids 算的是解压后的字节', 's', { f: 'var(--ink-3)', z: N ? 11.5 : 12 });
    f.draw(o, fy + 8);
  }
  draw();
  f.say('左边是 content store，右边是 snapshotter。先下载，再解包。');
  return { update() {}, destroy: () => f.destroy() };
}
