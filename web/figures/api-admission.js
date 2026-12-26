// api-admission：新建一个 Pod 的请求过准入。Webhook 正常、停掉、卡住，配上 Fail 或 Ignore，结果各不相同。
import { frame, css, txt } from './_kit.js';

export const WAIT = 3; // 秒，对应 timeoutSeconds
// 返回 {label, wait, ok, why}
export function run(state, policy) {
  if (state === 'up') return { label: true, wait: 0, ok: true, why: '问到了，按回答补上标签。' };
  const wait = state === 'hang' ? WAIT : 0;
  return policy === 'Ignore'
    ? { label: false, wait, ok: true, why: '问不到就算了，放行，只是没有标签。' }
    : { label: false, wait, ok: false, why: '问不到，就当作不行。' };
}

export default function mount(host, ctx = {}) {
  css('api-admission', '');
  let state = 'up', policy = 'Fail';
  const f = frame(host, 'api-admission', { label: '新建 Pod 的请求经过准入', render: draw, onSay: ctx.onSay });
  f.seg('Webhook', [['up', '正常'], ['down', '停掉'], ['hang', '卡住']], state, (v) => { state = v; talk(); draw(true); });
  f.seg('failurePolicy', [['Fail', 'Fail'], ['Ignore', 'Ignore']], policy, (v) => { policy = v; talk(); draw(true); });
  function talk() {
    const r = run(state, policy);
    f.say({ up: '变更在前，校验在后。Webhook 答得出来，failurePolicy 选哪个都没有区别。', down: `连不上，立刻就有结果。${r.why}`, hang: `端口还开着，却一直不回答。白等 ${WAIT} 秒以后，${r.why}` }[state]);
  }

  function draw(hot) {
    const N = !f.wide, W = f.W, r = run(state, policy);
    const S = [
      { t: '变更，内置插件', d: ['补上 ServiceAccount、', '凭据卷和容忍'], s: 'ok' },
      { t: '变更，问 Webhook', d: state === 'up' ? ['补上 team=notes', ''] : state === 'down' ? ['没有可用的后端', ''] : [`等了 ${WAIT} 秒，没有回答`, ''], s: state === 'up' ? 'ok' : r.ok ? 'warn' : 'bad' },
      { t: '校验，内置与规则', d: ['看改好以后的样子，', '只说行或不行'], s: r.ok ? 'ok' : 'off' },
      { t: '写进 etcd', d: ['Pod 对象存下来了', ''], s: r.ok ? 'ok' : 'off' },
    ];
    const C = { ok: 'var(--ok)', warn: 'var(--warn)', bad: 'var(--bad)', off: 'var(--rule)' };
    const cols = N ? 1 : 4, gap = N ? 26 : 30, bw = (W - 2 - gap * (cols - 1)) / cols, bh = N ? 66 : 104, y0 = 40;
    let o = txt(1, 18, 'CREATE pods，来自 ReplicaSet 控制器', 'm', { w: 500, z: N ? 12.5 : 13 });
    S.forEach((s, i) => {
      const x = N ? 1 : 1 + i * (bw + gap), y = N ? y0 + i * (bh + gap) : y0, off = s.s === 'off';
      o += `<g data-i="${i}"><rect x="${x}" y="${y}" width="${bw}" height="${bh}" fill="${off ? 'none' : 'var(--shoal-2)'}" stroke="${C[s.s]}" stroke-width="${s.s === 'bad' || s.s === 'warn' ? 2.5 : 1.4}"${off ? ' stroke-dasharray="4 4"' : ''}/>`;
      o += txt(x + 12, y + 27, s.t, 't', { w: 600, f: off ? 'var(--ink-3)' : 'var(--ink)', z: 14 });
      const lines = N ? [s.d.join('')] : s.d;
      lines.forEach((l, k) => { o += txt(x + 12, y + 50 + k * 20, off ? (k ? '' : '没有走到') : l, 't', { f: s.s === 'bad' ? 'var(--bad)' : off ? 'var(--ink-3)' : 'var(--ink-2)' }); });
      o += '</g>';
      if (i < 3) {
        const go = S[i + 1].s !== 'off', col = go ? 'route' : 'ink-3';
        o += N ? `<path d="M${W / 2} ${y + bh + 3}V${y + bh + gap - 4}" stroke="var(--${col})" stroke-width="1.8" marker-end="${f.arrow(col)}"/>` : `<path d="M${x + bw + 3} ${y + bh / 2}H${x + bw + gap - 4}" stroke="var(--${col})" stroke-width="1.8" marker-end="${f.arrow(col)}"/>`;
      }
    });
    const y1 = y0 + (N ? 4 * bh + 3 * gap : bh) + 34;
    const cells = [['结果', r.ok ? '创建成功' : '创建失败', r.ok ? 'var(--ok)' : 'var(--bad)'], ['标签 team', r.label ? 'notes' : r.ok ? '没有' : '', r.label ? 'var(--ink)' : 'var(--warn)'], ['多等', `${r.wait} 秒`, r.wait ? 'var(--warn)' : 'var(--ink)']];
    cells.forEach(([a, b, c], i) => {
      const x = N ? 1 : 1 + i * (W / 3), y = N ? y1 + i * 26 : y1;
      o += txt(x, y, a, 't') + txt(x + 84, y, b || '无从谈起', 'm', { w: 600, f: b ? c : 'var(--ink-3)' });
    });
    f.draw(o, y1 + (N ? 62 : 10));
    if (hot) f.svg.querySelectorAll('[data-i]').forEach((e, i) => f.anim(e, [{ opacity: 0.1 }, { opacity: 1 }], { duration: 350, delay: i * 160 + (i > 1 && state === 'hang' ? 700 : 0), fill: 'backwards' }));
  }
  draw();
  talk();
  return { update() {}, destroy: () => f.destroy() };
}
