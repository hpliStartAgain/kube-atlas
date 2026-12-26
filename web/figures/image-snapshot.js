// image-snapshot：仓库里的层按摘要去重，拉取只取本机没有的；解开后叠成快照，容器各加一个空的上层。
import { frame, css, txt } from './_kit.js';

export const LAYERS = {
  alpine: { d: '710f', size: 3794375, snap: 1, t: 'Alpine' },
  title: { d: '732e', size: 190, snap: 2, t: '标题' },
  old: { d: '786a', size: 2499096, snap: 3, t: 'notes 旧' },
  neu: { d: '7539', size: 2499789, snap: 4, t: 'notes 新' },
};
export const IMAGES = {
  old: { name: '25f9', layers: ['alpine', 'title', 'old'], extra: 1346 + 1671 },
  neu: { name: '2813', layers: ['alpine', 'title', 'neu'], extra: 1346 + 1672 },
};
export const init = () => ({ have: [], pulled: [], boxes: [], files: {}, last: [], bytes: 0 });
// 拉一个镜像：返回真正下载的层与字节数（清单和配置每次都算上，两个版本各不相同）。
export function pull(s, k) {
  if (s.pulled.includes(k)) return { got: [], bytes: 0 };
  const im = IMAGES[k], got = im.layers.filter((l) => !s.have.includes(l));
  const bytes = im.extra + got.reduce((a, l) => a + LAYERS[l].size, 0);
  s.have.push(...got); s.pulled.push(k); s.last = got; s.bytes = bytes;
  return { got, bytes };
}
export function run(s, name) {
  if (!s.pulled.includes('old') || s.boxes.includes(name)) return false;
  s.boxes.push(name); s.last = [];
  return true;
}
export const mb = (n) => (n / 1e6).toFixed(1) + ' MB';
const STEPS = ['old', 'neu', 'a', 'b', 'write'];
export function step(s, i) {
  const k = STEPS[i];
  if (k === 'old' || k === 'neu') return pull(s, k);
  if (k === 'write') { s.files['notes-a'] = 1; s.last = []; return {}; }
  return run(s, 'notes-' + k);
}
const SAY = [
  '本机什么都没有，配置、清单和三个层全要下载，一共 6.3 MB。',
  '再拉改过代码的那份。前两层的摘要本机已经有了，直接跳过，只下载 2.5 MB。',
  '用旧镜像起 notes-a：下层是 3、2、1 三个目录，再给它一个空的上层 5。',
  'notes-b 用同一份镜像，下层还是那三个目录，只多了一个空的上层 6。',
  'notes-a 写了一个文件，落在它自己的 5 里。共用的三层没动，notes-b 看不到。',
];
const BTN = ['拉旧的那份', '拉新的那份', '起 notes-a', '起 notes-b', '在 notes-a 里写文件'];

export default function mount(host, ctx = {}) {
  css('image-snapshot', '');
  let s = init(), n = 0;
  const f = frame(host, 'image-snapshot', { label: '镜像层从仓库到本机快照，再到容器的根目录', render: draw, onSay: ctx.onSay });
  const go = f.btn(BTN[0], () => { step(s, n); f.say(SAY[n]); n++; draw(); f.svg.querySelectorAll('[data-new]').forEach((e) => f.anim(e, [{ opacity: 0.1, transform: 'translateY(-10px)' }, { opacity: 1, transform: 'none' }])); });
  const rs = f.btn('重来', () => { s = init(); n = 0; f.say(START); draw(); });
  const START = '仓库里有 notes 的两个版本，它们共用前两层。先把旧的那份拉到本机。';
  function card(x, y, w, h, t, d, o = {}) {
    return `<g${o.fresh ? ' data-new="1"' : ''}><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="${o.fill || 'var(--sea)'}" stroke="${o.on ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="${o.on ? 2 : 1.1}"${o.dash ? ' stroke-dasharray="4 4"' : ''}/>` +
      txt(x + 9, y + (d ? 19 : h / 2 + 5), t, 't', { f: 'var(--ink)', w: 500, z: f.wide ? 14 : 12.5 }) + (d ? txt(x + 9, y + 36, d, 's', { z: f.wide ? 12.5 : 11 }) : '') + '</g>';
  }
  function draw() {
    const N = !f.wide, W = f.W, h = 46;
    let o = '';
    // 上半：仓库
    const cw = N ? (W - 12) / 2 : Math.min(230, (W * 0.4 - 20) / 2), gap = N ? 12 : 20;
    o += txt(0, 18, '仓库里', 'h');
    [['old', 0], ['neu', cw + gap]].forEach(([k, x]) => {
      const im = IMAGES[k];
      o += txt(x, 42, `清单 ${im.name}`, 'm', { z: N ? 12 : 13 });
      [...im.layers].reverse().forEach((l, i) => {
        const L = LAYERS[l], here = s.have.includes(l);
        o += card(x, 52 + i * (h + 6), cw, h, `${L.t}`, `${L.d}  ${L.size < 1000 ? L.size + ' B' : mb(L.size)}`, { on: s.last.includes(l) && s.pulled.at(-1) === k, fill: here ? 'var(--route-wash)' : 'var(--sea)' });
      });
    });
    // 本机
    const X = N ? 0 : W * 0.46, Y = N ? 246 : 0, full = W - X, bw = (full - gap) * 0.64, nw = full - gap - bw;
    o += txt(X, Y + 18, '本机解开后的目录', 'h');
    if (!N) o += `<path d="M${cw * 2 + gap + 12} 128H${X - 14}" stroke="var(--ink-3)" stroke-width="1.4" marker-end="${f.arrow('ink-3')}"/>`;
    const row = (i) => Y + i * (h + 6) - (N ? 14 : 0);
    const slot = (l, x, y, w) => {
      const L = LAYERS[l], here = s.have.includes(l);
      o += here ? card(x, y, w, h, `${L.snap} 号`, L.t, { fill: 'var(--route-wash)', on: s.last.includes(l), fresh: s.last.includes(l) }) : card(x, y, w, h, '空', '', { dash: 1, fill: 'none' });
    };
    slot('old', X, row(2), bw); slot('neu', X + bw + gap, row(2), nw);
    slot('title', X, row(3), full); slot('alpine', X, row(4), full);
    ['notes-a', 'notes-b'].forEach((b, i) => {
      const w2 = (bw - 8) / 2;
      if (!s.boxes.includes(b)) return;
      o += card(X + i * (w2 + 8), row(1), w2, h, `${i ? 6 : 5} 号 ${b}`, s.files[b] ? '有一个新文件' : '空的上层', { on: 1, fresh: s.boxes.at(-1) === b && !s.files['notes-a'], fill: 'var(--shoal-2)' });
    });
    if (s.boxes.length) o += txt(X + bw + gap, row(1) + 20, 'merged 是从这里', 't', { z: N ? 12 : 13 }) + txt(X + bw + gap, row(1) + 38, '往下看到的样子', 't', { z: N ? 12 : 13 });
    const by = N ? row(4) + h + 26 : row(4) + h - 14;
    o += txt(0, by, s.pulled.length ? `这次下载 ${s.boxes.length ? '0 MB' : mb(s.bytes)}` : '还没有下载', 'm', { w: 500 });
    f.draw(o, N ? by + 8 : row(4) + h + 8);
    go.set({ disabled: n >= STEPS.length, text: BTN[Math.min(n, STEPS.length - 1)] });
    rs.set({ disabled: !n });
  }
  draw();
  f.say(START);
  return { update() {}, destroy: () => f.destroy() };
}
