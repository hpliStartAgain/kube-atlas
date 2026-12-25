// probes：同一个 ready 文件喂给探针，连续失败到阈值后，Ready 和端点资格依次变化；重启次数不动。
import { frame, T, R, L, act } from './_kit-cluster.js';

export const PERIOD = 10, FAIL = 3;
const NAMES = ['web-a', 'web-b'];
// 计算部分。
export const model = {
  init: () => ({ t: 0, rr: 1, pods: NAMES.map((n) => ({ n, file: true, fails: 0, ready: true, ep: true, restarts: 0, dots: [1, 1, 1, 1, 1, 1] })) }),
  toggle: (s, i) => ({ ...s, pods: s.pods.map((p, j) => (j === i ? { ...p, file: !p.file } : p)) }),
  // 过一个探测周期：先探测并更新 Ready，再由 EndpointSlice 控制器同步端点。
  tick(s) {
    const pods = s.pods.map((p) => {
      const ok = p.file, fails = ok ? 0 : p.fails + 1;
      const ready = ok ? true : fails >= FAIL ? false : p.ready;
      return { ...p, fails, ready, dots: [...p.dots, ok ? 1 : 0].slice(-8) };
    });
    return { ...s, t: s.t + PERIOD, pods };
  },
  sync: (s) => ({ ...s, pods: s.pods.map((p) => ({ ...p, ep: p.ready })) }),
  stable: (s) => s.pods.every((p) => p.ep === p.ready && (p.file ? p.ready : !p.ready)),
  // 经 Service 的一次请求：只在 ready 端点里选。
  request(s) {
    const eps = s.pods.filter((p) => p.ep);
    if (!eps.length) return { rc: 1, body: null };
    return { rc: 0, body: 'atlas-' + eps[s.rr % eps.length].n };
  },
};

export default function mount(host, ctx = {}) {
  let s = model.init(), stage = '';
  const k = frame(host, 'probes', '', draw, ctx);
  const play = () => {
    const steps = [];
    let x = s;
    for (let g = 0; g < 5 && !model.stable(x); g++) {
      const a = model.tick(x), b = model.sync(a);
      steps.push(() => { s = a; stage = 'probe'; draw(); });
      if (b.pods.some((p, j) => p.ep !== a.pods[j].ep)) steps.push(() => { s = b; stage = 'ep'; draw(); });
      x = b;
    }
    if (!steps.length) {
      s = model.sync(model.tick(s));
      steps.push(() => draw());
    }
    k.seq(steps, 560, () => { stage = ''; s = { ...s, rr: s.rr + 1 }; k.say(explain()); draw(); });
  };
  const explain = () => {
    const [a, b] = s.pods, r = model.request(s);
    if (!a.ep && !b.ep) return '两个端点都还在 slice 里，只是都 ready=false。经 Service 的请求 rc=1，可直连两个 Pod 的 8080 都能拿到正文，重启次数还是 0。';
    if (a.ep && b.ep) return `文件回来后，下一次探测成功就够了，端点重新 ready=true。经 Service 拿到 ${r.body}。`;
    const off = a.ep ? b : a;
    return `${off.n} 的探针连着失败 ${FAIL} 次，kubelet 才把 Ready 改成 False，EndpointSlice 控制器随后把它的端点标成 ready=false。进程一直在跑，重启次数还是 0，经 Service 的请求只落到 ${r.body}。`;
  };
  k.on('file', (v) => {
    if (k.busy()) return;
    s = model.toggle(s, +v);
    k.say(s.pods[+v].file ? `touch 了 ${NAMES[v]} 的 ready 文件。` : `删了 ${NAMES[v]} 的 ready 文件。探针每 ${PERIOD} 秒看一次。`);
    play();
  });
  const bTick = k.btn(`再过 ${PERIOD} 秒`, () => { s = { ...model.sync(model.tick(s)), rr: s.rr + 1 }; draw(); });
  const bAll = k.btn('两个文件都恢复', () => {
    if (k.busy()) return;
    s = { ...s, pods: s.pods.map((p) => ({ ...p, file: true })) };
    play();
  });

  function draw() {
    const W = k.W(), n = W < 600, r = model.request(s);
    const rowH = n ? 150 : 96, top = n ? 34 : 52, H = top + 2 * rowH + (n ? 70 : 64);
    const dx = n ? 0 : 190, dw = n ? W - 8 : 330, mx = n ? 0 : 590, mw = n ? (W - 16) / 3 : (W - 590) / 3;
    const MH = ['Pod READY', '端点 ready', '重启次数'], MS = ['kubelet 写', 'EndpointSlice 控制器写', 'kubelet 计数'];
    let o = '';
    if (!n) {
      o += T(0, 22, '探针（示意：每 10 秒一次，连续 3 次失败才算）', 't2');
      MH.forEach((h, j) => (o += T(mx + j * mw, 22, h, 'b') + T(mx + j * mw, 40, MS[j], 't3')));
    } else o += T(0, 16, '探针每 10 秒一次，连续失败 3 次才算（示意）', 't2');
    s.pods.forEach((p, i) => {
      const y = top + i * rowH;
      o += T(0, y + 22, p.n, 'h');
      const fx = n ? 64 : 0, fy = n ? y + 4 : y + 34;
      o += act(`file:${i}`, `${p.file ? '删掉' : '恢复'} ${p.n} 的 /work/ready`,
        R(fx, fy, 136, 30, p.file ? 'var(--sea)' : 'none', p.file ? 'var(--ink-3)' : 'var(--route)', `class="hit" rx="2"${p.file ? '' : ' stroke-dasharray="4 3"'}`) +
        T(fx + 10, fy + 20, '/work/ready', 'm' + (p.file ? '' : ' t3')) + T(fx + 126, fy + 20, p.file ? '删' : '恢复', 'e r'), !p.file);
      // 探测点
      const py = n ? y + 42 : y + 18, step = dw / 8, dr = n ? 11 : 13;
      p.dots.forEach((d, j) => {
        const x = dx + j * step + step / 2, last = j === p.dots.length - 1 && stage === 'probe';
        o += R(x - dr, py, dr * 2, dr * 2, d ? 'none' : 'var(--sea)', d ? 'var(--ok)' : 'var(--bad)', `rx="${dr}"${last ? ' stroke-width="2.5"' : ''}`);
        o += T(x, py + dr + 5, d ? '✓' : '✗', `c ${d ? 'ok' : 'bad'}`);
      });
      o += T(dx, py + (n ? 40 : 46), p.fails ? `连续失败 ${Math.min(p.fails, FAIL)}/${FAIL}` : '探测通过', p.fails >= FAIL ? 'bad' : p.fails ? 'warn' : 't2');
      // 三只表
      const my = n ? y + 98 : y + 2;
      [[p.ready ? '1/1' : '0/1', p.ready], [p.ep ? 'true' : 'false', p.ep], [String(p.restarts), true]].forEach(([v, ok], j) => {
        const x = mx + j * mw, flash = (stage === 'probe' && j === 0) || (stage === 'ep' && j === 1);
        o += R(x, my, mw - (n ? 8 : 24), n ? 40 : 54, 'var(--sea)', flash ? 'var(--route)' : 'var(--rule)', `rx="2"${flash ? ' stroke-width="2"' : ''}`);
        if (n) o += T(x + 8, my + 16, MH[j], 't3');
        o += T(x + (n ? 8 : 14), my + (n ? 33 : 36), v, `m b ${j === 2 ? '' : ok ? 'ok' : 'bad'}`, n ? '' : 'style="font-size:20px"');
      });
    });
    const ry = top + 2 * rowH + (n ? 14 : 18);
    o += L(0, ry - 12, W, ry - 12, 'var(--rule)');
    o += T(0, ry + 12, n ? '经 Service：' : 'client 经 Service 请求：', 't2');
    o += T(n ? 84 : 170, ry + 12, r.rc ? 'rc=1，失败' : r.body, `m ${r.rc ? 'bad' : 'ok'}`);
    o += T(n ? 0 : 420, ry + (n ? 36 : 12), '直连两个 Pod 的 8080：', 't2');
    o += T(n ? 150 : 590, ry + (n ? 36 : 12), 'atlas-web-a · atlas-web-b', 'm ok');
    k.paint(W, H, o, `web-a ${s.pods[0].ready ? '就绪' : '未就绪'}，web-b ${s.pods[1].ready ? '就绪' : '未就绪'}`);
    bTick.disabled = k.busy();
    bAll.disabled = k.busy() || s.pods.every((p) => p.file);
  }
  k.say('两个 Pod 的探针一直通过。点 web-a 的 /work/ready 把它删掉，看三只表谁先动、谁不动。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
