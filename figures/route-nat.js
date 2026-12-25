// route-nat：去程 DNAT、SNAT 改写报文头，回程靠 conntrack 反向改回来。没有 SNAT，回包绕过节点，客户端不认。
import { frame, css, txt } from './_kit.js';

export const C = '192.0.2.10:41000', VIP = '198.51.100.80:80', B = '203.0.113.20:8080', S = '203.0.113.1:51000';
// 一次请求与回复逐跳的报文头。at：所在位置；ch：这一跳改写的字段。
export function trace(snat) {
  const t = [
    { at: 0, lane: 'req', src: C, dst: VIP, ch: [], note: '客户端发出，目的是服务地址' },
    { at: 1, lane: 'req', src: C, dst: B, ch: ['dst'], note: 'DNAT：目的换成后端' },
  ];
  if (snat) t.push({ at: 1, lane: 'req', src: S, dst: B, ch: ['src'], note: 'SNAT：源换成节点自己' });
  const last = t[t.length - 1];
  t.push({ at: 2, lane: 'req', src: last.src, dst: B, ch: [], note: '后端收到' });
  t.push({ at: 2, lane: 'rep', src: B, dst: last.src, ch: ['src', 'dst'], note: '后端回复，源目对调' });
  if (snat) {
    t.push({ at: 1, lane: 'rep', src: VIP, dst: C, ch: ['src', 'dst'], note: '节点查 conntrack，两边一起改回去' });
    t.push({ at: 0, lane: 'rep', src: VIP, dst: C, ch: [], note: '客户端收到，和发出去的对得上', ok: true });
  } else {
    t.push({ at: 0, lane: 'rep', src: B, dst: C, ch: [], note: '回包直接走后端自己的路由，没经过节点', ok: false, bypass: true });
  }
  return t;
}
export const conntrack = (snat) => ({
  original: 'src=192.0.2.10 dst=198.51.100.80 sport=41000 dport=80',
  reply: snat ? 'src=203.0.113.20 dst=203.0.113.1 sport=8080 dport=51000' : 'src=203.0.113.20 dst=192.0.2.10 sport=8080 dport=41000',
});

export default function mount(host, ctx = {}) {
  css('route-nat', '');
  let snat = true, i = 0;
  const f = frame(host, 'route-nat', { label: '一次请求的报文头在去程和回程怎样被改写', render: draw, onSay: ctx.onSay });
  const tell = () => {
    const st = trace(snat)[i];
    f.say(st.ok === false ? '客户端等的是 198.51.100.80:80 的回复，收到的却来自 203.0.113.20:8080。它不认这个包，请求一直挂着。' : st.ok ? '客户端收到的回复来自 198.51.100.80:80，和它发出去的那一对正好对上。' : st.note + '。');
  };
  const bN = f.btn('下一跳', () => { i++; draw(); tell(); f.anim(f.svg.querySelector('[data-pkt]'), [{ opacity: 0.2 }, { opacity: 1 }], { duration: 400 }); });
  const bR = f.btn('从头', () => { i = 0; draw(); tell(); });
  f.seg('SNAT', [[true, '开'], [false, '关']], snat, (v) => { snat = v; i = 0; draw(); f.say(v ? '节点会同时改目的和源。点下一跳。' : '节点只改目的，不改源。后端会直接回给客户端，看看会怎样。'); });

  function draw() {
    const N = !f.wide, W = f.W, T = trace(snat), st = T[i], prev = T[i - 1];
    const xs = N ? [32, W / 2, W - 32] : [70, W / 2, W - 70], ry = N ? 52 : 60, py = N ? 236 : 220;
    const names = [['客户端', '192.0.2.10'], ['节点', N ? 'VIP 与 NAT' : '服务地址 198.51.100.80'], ['后端', '203.0.113.20']];
    let o = '';
    names.forEach(([a, b], k) => {
      o += `<rect x="${xs[k] - (N ? 30 : 60)}" y="${ry}" width="${N ? 60 : 120}" height="${py - ry}" rx="2" fill="${k === 1 ? 'var(--land)' : 'var(--sea)'}" stroke="${k === 1 ? 'var(--land-line)' : 'var(--rule)'}" opacity="${k === 1 ? 0.8 : 1}"/>`;
      const an = N ? ['start', 'middle', 'end'][k] : 'middle', ax = N ? [1, xs[1], W - 2][k] : xs[k];
      o += txt(ax, ry - 26, a, 'h', { a: an }) + txt(ax, ry - 8, b, 's', { a: an, z: N ? 11.5 : 12 });
    });
    const reqY = ry + 30, repY = py - 30;
    o += `<path d="M${xs[0] + (N ? 30 : 60)} ${reqY}H${xs[2] - (N ? 30 : 60)}" stroke="var(--ink-3)" stroke-dasharray="4 4" marker-end="${f.arrow('ink-3')}"/>`;
    o += txt(xs[0] + (N ? 36 : 70), reqY - 8, '去程', 't');
    if (snat) o += `<path d="M${xs[2] - (N ? 30 : 60)} ${repY}H${xs[0] + (N ? 30 : 60)}" stroke="var(--ink-3)" stroke-dasharray="4 4" marker-end="${f.arrow('ink-3')}"/>`;
    else o += `<path d="M${xs[2]} ${py}C${xs[2]} ${py + 50} ${xs[0]} ${py + 50} ${xs[0]} ${py}" fill="none" stroke="${st.bypass ? 'var(--bad)' : 'var(--ink-3)'}" stroke-dasharray="4 4" marker-end="${f.arrow(st.bypass ? 'bad' : 'ink-3')}"/>` + txt(W / 2, py + 52, '后端自己的默认路由（示意）', 't', { a: 'middle' });
    o += txt(xs[2] - (N ? 36 : 70), repY + 20, '回程', 't', { a: 'end' });
    // 报文头卡片
    const cw = N ? 168 : 250, ch = 62, cx = Math.max(0, Math.min(W - cw, (st.bypass ? W / 2 : xs[st.at]) - cw / 2)), cy = st.bypass ? py + 64 : (st.lane === 'req' ? reqY + 12 : repY - ch - 12);
    const fld = (k, y) => {
      const on = st.ch.includes(k);
      let g = txt(cx + 10, y, k, 's', { f: 'var(--ink-3)' }) + txt(cx + (N ? 40 : 48), y, st[k], 'm', { f: on ? 'var(--route)' : st.ok === false && k === 'src' ? 'var(--bad)' : 'var(--ink)', z: N ? 11.5 : 13, w: on ? 500 : 400 });
      if (on && prev && prev.lane === st.lane && !N) g += txt(cx + cw + 10, y, `原来 ${prev[k]}`, 's', { f: 'var(--ink-3)' });
      return g;
    };
    o += `<g data-pkt><rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" rx="2" fill="var(--sea)" stroke="${st.ok === false ? 'var(--bad)' : 'var(--route)'}" stroke-width="1.5"/>${fld('src', cy + 24)}${fld('dst', cy + 47)}</g>`;
    // conntrack
    const ct = conntrack(snat), ky = (st.bypass ? py + 156 : py + (snat ? 36 : 80)), seen = i >= 1;
    o += txt(0, ky, '节点上的 conntrack 记录', 'h');
    const lines = N ? [['original', ct.original.replace(' sport', '\nsport')], ['reply', ct.reply.replace(' sport', '\nsport')]] : [['original', ct.original], ['reply', ct.reply]];
    let yy = ky + 26;
    lines.forEach(([k, v]) => {
      v.split('\n').forEach((part, j) => { o += txt(0, yy, j ? '' : k, 's') + txt(N ? 64 : 80, yy, seen ? part : '还没有', 'm', { z: N ? 11.5 : 13, f: seen ? 'var(--ink)' : 'var(--ink-3)' }); yy += 20; });
    });
    o += txt(0, yy + 4, `第 ${i + 1} / ${T.length} 步 · 地址与端口取自课程推演`, 's', { f: 'var(--ink-3)' });
    f.draw(o, yy + 12);
    bN.set({ disabled: i >= T.length - 1 });
    bR.set({ disabled: i === 0 });
  }
  draw();
  f.say('客户端访问服务地址 198.51.100.80:80。点下一跳，看报文头一路被改成什么。');
  return { update() {}, destroy: () => f.destroy() };
}
