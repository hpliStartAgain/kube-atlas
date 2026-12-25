// cluster-ops：版本偏差是有方向的窗口。每个组件只能待在由 apiserver 版本决定的范围里，所以升级要有先后。
import { frame, T, R, L, C, act } from './_kit-cluster.js';

export const COMP = [
  ['api1', 'kube-apiserver 1', 'api'], ['api2', 'kube-apiserver 2', 'api'], ['cm', 'controller-manager', 'cp'], ['sch', 'scheduler', 'cp'],
  ['k1', 'kubelet node-1', 'kubelet'], ['k2', 'kubelet node-2', 'kubelet'], ['ctl', 'kubectl', 'ctl'],
];
export const LO = 30, HI = 36, FROM = 33, TO = 34;
// 计算部分：按 apiserver 中最新与最旧的版本给出各组件的允许窗口。
export function windows(v) {
  const a = [v.api1, v.api2], newest = Math.max(...a), oldest = Math.min(...a);
  return {
    api: [newest - 1, oldest + 1],
    cp: [newest - 1, oldest],
    kubelet: [newest - 3, oldest],
    ctl: [newest - 1, oldest + 1],
  };
}
export function check(v) {
  const w = windows(v), bad = [];
  COMP.forEach(([id, name, kind]) => {
    const [lo, hi] = w[kind], x = v[id];
    if (x > hi) bad.push({ id, why: kind === 'api' ? '和另一台 apiserver 差了不止 1 个 minor' : '比 apiserver 新', name });
    else if (x < lo) bad.push({ id, why: kind === 'kubelet' ? '比 apiserver 旧了 3 个以上' : kind === 'api' ? '和另一台 apiserver 差了不止 1 个 minor' : '比 apiserver 旧了不止 1 个', name });
  });
  return bad;
}
export const PLAN = ['api1', 'api2', 'cm', 'sch', 'k1', 'k2', 'ctl'];
const init = () => Object.fromEntries(COMP.map(([id]) => [id, FROM]));

export default function mount(host, ctx = {}) {
  let v = init(), moved = null;
  const k = frame(host, 'cluster-ops', '', draw, ctx);
  const tell = () => {
    const bad = check(v);
    if (bad.length) return k.say(`${bad[0].name} 在 1.${v[bad[0].id]}，${bad[0].why}，出了支持范围。` + (bad.length > 1 ? `一共 ${bad.length} 处越界。` : '') + '先把它挪回窗口里。');
    if (COMP.every(([id]) => v[id] === TO)) return k.say('全部到 1.34。每一步都待在窗口里，这就是先控制面、再节点、一次一个 minor 的原因。');
    k.say('都还在窗口里。注意窗口是跟着 apiserver 走的：apiserver 一升，别人的上限才跟着抬高。');
  };
  k.on('v', (a) => {
    if (k.busy()) return;
    const [id, d] = a.split(':');
    v = { ...v, [id]: Math.max(LO, Math.min(HI, v[id] + +d)) };
    moved = id;
    tell();
    draw();
  });
  k.btn('按顺序升到 1.34', () => {
    v = init();
    k.seq(PLAN.map((id) => () => { v = { ...v, [id]: TO }; moved = id; draw(); }), 520, () => tell());
    draw();
  });
  k.btn('全部回到 1.33', () => { k.stop(); v = init(); moved = null; k.say('回到 1.33。试试先升一个 kubelet。'); draw(); });

  function draw() {
    const W = k.W(), n = W < 600, w = windows(v), bad = new Set(check(v).map((b) => b.id));
    const x0 = n ? 10 : 200, x1 = W - (n ? 86 : 250), rh = n ? 50 : 38, top = n ? 34 : 40, H = top + COMP.length * rh + 14;
    const X = (m) => x0 + ((m - LO) / (HI - LO)) * (x1 - x0);
    let o = '';
    for (let m = LO; m <= HI; m++) {
      o += L(X(m), top - 8, X(m), H - 14, 'var(--rule)');
      o += T(X(m), top - 14, `1.${m}`, 'c m t3');
    }
    COMP.forEach(([id, name, kind], i) => {
      const y = top + i * rh + (n ? 22 : 14), [lo, hi] = w[kind], b = bad.has(id), cur = moved === id;
      if (n) o += T(0, y - 16, name, 't2');
      else o += T(0, y + 5, name, kind === 'api' ? 'b' : 't2');
      o += R(X(Math.max(LO, lo)) - 8, y - 9, X(Math.min(HI, hi)) - X(Math.max(LO, lo)) + 16, 18, 'var(--shoal-2)', 'none', 'rx="9" opacity=".9"');
      o += C(X(v[id]), y, cur ? 9 : 7, b ? 'var(--bad)' : kind === 'api' ? 'var(--land)' : 'var(--ink)', cur ? 'var(--route)' : b ? 'var(--bad)' : 'var(--land-line)', `stroke-width="${cur ? 2.5 : 1.5}"`);
      const cx = W - (n ? 80 : 110);
      if (!n) o += T(x1 + 24, y + 5, b ? '越界' : '在范围内', b ? 'bad' : 'ok');
      const btn = (d, t, x) => act(`v:${id}:${d}`, `${name} ${t}一个 minor`,
        R(x, y - 15, 36, 30, 'var(--sea)', 'var(--ink-3)', 'class="hit" rx="3"') + T(x + 18, y + 5, t, 'c'));
      o += btn(-1, '降', cx) + btn(1, '升', cx + 44);
      if (n && b) o += T(cx - 6, y - 16, '越界', 'e bad');
    });
    k.paint(W, H, o, `版本：${COMP.map(([id, nm]) => nm + ' 1.' + v[id]).join('，')}`);
  }
  k.say('7 个组件都在 1.33（示意），浅色带是每个组件此刻允许待的范围。目标是全部升到 1.34，先试试只升一个 kubelet。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
