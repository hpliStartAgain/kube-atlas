// management-plane：管理界面、直连 kubectl、业务请求是三条不同的路。断在哪里，就只有经过那里的读数变。
import { frame, T, R, P, act, tip } from './_kit-cluster.js';

export const ROUTES = {
  ui: ['you', 'rancher', 'agent', 'api'],
  direct: ['you', 'api'],
  biz: ['client', 'svc', 'web'],
};
export const BREAKABLE = ['rancher', 'agent', 'api', 'web'];
// 计算部分：每条路是否走通，以及三处读数。
export function readings(broken) {
  const cut = (r) => ROUTES[r].find((x) => broken.includes(x)) || null;
  return {
    ui: broken.includes('rancher') ? '打不开' : cut('ui') ? 'Unavailable' : 'Active',
    direct: cut('direct') ? '连不上' : 'readyz passed',
    biz: cut('biz') ? 'wget 超时' : 'atlas-web',
    cut: { ui: cut('ui'), direct: cut('direct'), biz: cut('biz') },
  };
}
const NAME = { you: '你', rancher: 'Rancher server', agent: 'cattle-cluster-agent', api: '下游 API Server', client: 'client Pod', svc: 'Service atlas-web', web: '后端 Pod' };

export default function mount(host, ctx = {}) {
  let broken = ['agent'];
  const k = frame(host, 'management-plane', '', draw, ctx);
  const tell = () => {
    const r = readings(broken);
    if (!broken.length) return k.say('三条路都通：管理界面 Active，直连 readyz 通过，业务请求有正文。');
    const parts = [];
    if (broken.includes('rancher')) parts.push('Rancher server 挂了，管理界面整个打不开');
    else if (broken.includes('agent')) parts.push('隧道断了，管理界面显示 Unavailable');
    if (broken.includes('api')) parts.push('下游 API Server 停了，管理和直连都读不到');
    if (broken.includes('web')) parts.push('后端 Pod 挂了，业务请求失败');
    let t = parts.join('；') + '。';
    if (r.direct !== '连不上' && r.ui !== 'Active') t += '可直连下游还是通的，看得到真实状态。';
    if (r.biz === 'atlas-web' && (r.ui !== 'Active' || r.direct === '连不上')) t += '业务请求不经过这些，照样拿到正文。';
    if (r.biz !== 'atlas-web' && r.ui === 'Active') t += '管理界面这时可能还显示 Active，它看的是通道，不是每一次业务请求。';
    k.say(t);
  };
  k.on('x', (id) => {
    broken = broken.includes(id) ? broken.filter((b) => b !== id) : [...broken, id];
    tell();
    draw();
  });
  k.btn('全部修好', () => { broken = []; tell(); draw(); });

  function draw() {
    const W = k.W(), n = W < 600, r = readings(broken);
    const bw = n ? 150 : 176, bh = n ? 38 : 44;
    // 节点左上角坐标
    const pos = n
      ? { you: [0, 24], rancher: [W - bw - 2, 24], agent: [W - bw - 12, 120], api: [12, 184], client: [12, 290], svc: [W - bw - 12, 290], web: [12, 350] }
      : { you: [0, 108], rancher: [200, 20], agent: [470, 20], api: [760, 108], client: [470, 226], svc: [660, 226], web: [850, 226] };
    if (!n) pos.web[0] = W - bw - 16, pos.api[0] = W - bw - 16, pos.svc[0] = (pos.client[0] + pos.web[0]) / 2;
    const zy = n ? 92 : 0, zh = n ? 310 : 288, zx = n ? 0 : 440;
    const cen = (id) => [pos[id][0] + bw / 2, pos[id][1] + bh / 2];
    let o = '';
    o += R(zx, zy, W - zx, zh, 'var(--shoal-2)', 'none', 'rx="3" opacity=".55"') + T(n ? zx + 8 : W - 12, zy + (n ? 18 : 22), '下游集群', n ? 'h' : 'h e');
    // 路线
    const line = (route, off) => {
      const ids = ROUTES[route], c = r.cut[route];
      let live = true;
      for (let i = 0; i < ids.length - 1; i++) {
        const [ax, ay] = cen(ids[i]), [bx, by] = cen(ids[i + 1]);
        // 请求走到坏部件前一站为止：碰到坏部件的那段和之后的都画成灰色虚线。
        if (ids[i + 1] === c) live = false;
        const d = n ? `M${ax + off} ${ay}L${bx + off} ${by}` : `M${ax} ${ay + off}L${bx} ${by + off}`;
        o += P(d, live ? 'var(--route)' : 'var(--ink-3)', 'none', `stroke-width="${live ? 2.2 : 1.4}"${live ? '' : ' stroke-dasharray="5 5"'}`);
      }
    };
    line('ui', 0);
    line('direct', n ? 14 : 14);
    line('biz', 0);
    const lb = (x, y, t, cls = 't2') => (o += T(x, y, t, cls));
    if (!n) {
      lb(330, 12, '隧道：agent 主动连出去', 't3');
      lb(150, 196, '直连：kubeconfig 或 ACE', 't3');
      lb(pos.client[0], pos.client[1] - 10, '业务请求只在下游集群里走', 't3');
    }
    Object.keys(pos).forEach((id) => {
      const [x, y] = pos[id], b = broken.includes(id), can = BREAKABLE.includes(id);
      const box = R(x, y, bw, bh, id === 'you' ? 'var(--sea)' : 'var(--land)', b ? 'var(--bad)' : id === 'you' ? 'var(--route)' : 'var(--land-line)', `class="hit" rx="2"${b ? ' stroke-dasharray="5 3" stroke-width="2"' : ''}`) +
        T(x + 12, y + bh / 2 + 5, NAME[id], b ? 'bad' : id === 'you' ? 'r b' : '') + (b ? T(x + bw - 10, y + bh / 2 + 5, '坏', 'e bad b') : '');
      o += can ? act(`x:${id}`, `${b ? '修好' : '弄坏'} ${NAME[id]}`, box, b) : box;
    });
    // 读数
    const ry = n ? zy + zh + 30 : zh + 40, items = [['管理界面', r.ui, r.ui === 'Active'], ['kubectl 直连下游', r.direct, r.direct !== '连不上'], ['业务请求', r.biz, r.biz === 'atlas-web']];
    items.forEach(([a, b, ok], i) => {
      const x = n ? 0 : i * (W / 3), y = n ? ry + i * 24 : ry;
      o += T(x, y, a + '：', 't2') + T(x + (n ? 120 : 130), y, b, `m ${ok ? 'ok' : 'bad'}`);
    });
    const H = n ? ry + 3 * 24 : ry + 14;
    o += n || r.cut.direct ? '' : tip(cen('api')[0] - bw / 2 - 1, cen('api')[1] + 14, 'r', 'var(--route)', 0);
    k.paint(W, H, o, `管理界面 ${r.ui}，直连 ${r.direct}，业务 ${r.biz}`);
  }
  k.say('管理界面显示 Unavailable，可这会儿直连下游 readyz 通过，业务请求也有正文。断的只是隧道。点图上的部件，换个地方弄坏试试。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
