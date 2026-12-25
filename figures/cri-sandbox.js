// cri-sandbox：Pod 的网络挂在 sandbox 上。业务容器重启只换容器 ID；sandbox 重建，sandbox ID 和 IP 一起换。
import { frame, css, txt } from './_kit.js';

export const init = () => ({ uid: '7c1e…', sb: 1, ctr: 1, ip: 10, restarts: 0, cniFail: false, failed: false, changed: [], calls: ['RunPodSandbox', 'CNI ADD', 'CreateContainer', 'StartContainer'] });
export const ids = (s) => ({ 'Pod UID': s.uid, 'sandbox ID': s.failed ? '—' : `sb-${s.sb}`, '业务容器 ID': s.failed ? '—' : `ctr-${s.ctr}`, 'Pod IP': s.failed ? '—' : `192.0.2.${s.ip}` });
export function restartApp(s) { if (s.failed) return false; s.ctr++; s.restarts++; s.changed = ['业务容器 ID']; s.calls = ['CreateContainer', 'StartContainer']; return true; }
export function recreateSandbox(s) {
  s.sb++;
  if (s.cniFail) { s.failed = true; s.changed = ['sandbox ID', '业务容器 ID', 'Pod IP']; s.calls = ['RunPodSandbox', 'CNI ADD ✗']; return 'FailedCreatePodSandBox'; }
  s.failed = false; s.ctr++; s.ip++; s.changed = ['sandbox ID', '业务容器 ID', 'Pod IP']; s.calls = ['RunPodSandbox', 'CNI ADD', 'CreateContainer', 'StartContainer'];
  return 'ok';
}

export default function mount(host, ctx = {}) {
  css('cri-sandbox', '');
  let s = init();
  const f = frame(host, 'cri-sandbox', { label: 'sandbox 撑起 Pod 的网络，业务容器接在上面', render: draw, onSay: ctx.onSay });
  f.btn('业务容器重启', () => { f.say(restartApp(s) ? '只有业务容器 ID 变了。sandbox 没动，网络还在它手里，Pod IP 不变。' : 'sandbox 都没起来，业务容器根本没被创建。'); draw(); });
  f.btn('sandbox 重建', () => {
    const r = recreateSandbox(s);
    f.say(r === 'ok' ? '新 sandbox、新网络、新 IP，业务容器也得重新创建。Pod UID 还是原来那个。' : 'RunPodSandbox 走到 CNI ADD 失败，事件是 FailedCreatePodSandBox。没有 sandbox，就没有业务容器，更没有 Task。');
    draw();
  });
  f.seg('下次 CNI ADD', [[false, '成功'], [true, '失败']], false, (v) => { s.cniFail = v; f.say(v ? '下次建 sandbox 时，CNI ADD 会失败。' : '下次 CNI ADD 会成功。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, top = 24, cx = N ? W / 2 : W * 0.24, cy = top + (N ? 96 : 110), R = N ? 84 : 96;
    let o = '';
    // netns 圈：sandbox 撑着
    o += `<circle cx="${cx}" cy="${cy}" r="${R}" fill="${s.failed ? 'none' : 'var(--shoal-2)'}" stroke="${s.failed ? 'var(--bad)' : 'var(--ink-3)'}" stroke-dasharray="${s.failed ? '5 4' : '0'}"/>`;
    o += txt(cx, cy - R + 22, s.failed ? '没有网络' : 'Pod 的 netns', 't', { a: 'middle' });
    if (!s.failed) {
      o += `<rect x="${cx - 60}" y="${cy - 24}" width="120" height="40" rx="2" fill="var(--land)" stroke="var(--land-line)"/>` + txt(cx, cy - 6, 'sandbox', 'm', { a: 'middle', w: 500 }) + txt(cx, cy + 10, `sb-${s.sb}`, 's', { a: 'middle' });
      o += txt(cx, cy + 34, `eth0 192.0.2.${s.ip}`, 's', { a: 'middle', f: s.changed.includes('Pod IP') ? 'var(--route)' : 'var(--ink)' });
      // 业务容器插在圈边上
      const ax = cx + R * (N ? 0.8 : 0.72), ay = cy + R * (N ? 0.74 : 0.62), hot = s.changed.includes('业务容器 ID');
      o += `<rect x="${ax - 50}" y="${ay - 18}" width="100" height="36" rx="2" fill="var(--sea)" stroke="${hot ? 'var(--route)' : 'var(--ink-2)'}" stroke-width="${hot ? 2 : 1.2}"/>` + txt(ax, ay - 2, '业务容器', 't', { a: 'middle', f: 'var(--ink)' }) + txt(ax, ay + 13, `ctr-${s.ctr}`, 's', { a: 'middle' });
      if (s.restarts && !N) o += txt(ax + 60, ay + 5, `重启 ${s.restarts} 次`, 's');
    }
    // 四个身份
    const kx = N ? 0 : W * 0.5, ky = N ? cy + R + 30 : top + 20, I = ids(s);
    o += txt(kx, ky, '四个身份', 'h');
    Object.entries(I).forEach(([k, v], i) => {
      const y = ky + 30 + i * 28, hot = s.changed.includes(k);
      o += txt(kx, y, k, 't') + txt(kx + (N ? 120 : 130), y, v, 'm', { f: v === '—' ? 'var(--bad)' : hot ? 'var(--route)' : 'var(--ink)' }) + (hot && !N ? txt(kx + 260, y, '变了', 't', { f: 'var(--route)' }) : '');
    });
    // CRI 调用顺序
    const cy2 = ky + 30 + 4 * 28 + 18;
    o += txt(kx, cy2, '这次的调用', 'h');
    let x = kx, y = cy2 + 26;
    s.calls.forEach((c, i) => {
      const bad = c.endsWith('✗'), t = bad ? c.replace(' ✗', ' 失败') : c, w = t.length * 7.6 + 18;
      if (i && x + 18 + w > W) { x = kx; y += 34; } else if (i) { o += `<path d="M${x + 2} ${y - 4}h12" stroke="var(--ink-3)" marker-end="${f.arrow('ink-3')}"/>`; x += 18; }
      o += `<rect x="${x}" y="${y - 16}" width="${w}" height="24" rx="2" fill="none" stroke="${bad ? 'var(--bad)' : 'var(--rule)'}"/>` + txt(x + 9, y + 1, t, 's', { f: bad ? 'var(--bad)' : 'var(--ink)' });
      x += w;
    });
    const fy = Math.max(N ? 0 : cy + R + 10, y + 30);
    o += txt(0, fy, N ? 'ID 与 IP 为示意' : 'ID 与 IP 为示意。实测里业务容器 ID 与 sandbox ID 不同，Pod UID 与容器标签、sandbox 元数据一致', 's', { f: 'var(--ink-3)', z: N ? 11.5 : 12 });
    f.draw(o, fy + 8);
  }
  draw();
  f.say('kubelet 先建 sandbox，由它持有网络，再把业务容器建在它上面。试试两种重启。');
  return { update() {}, destroy: () => f.destroy() };
}
