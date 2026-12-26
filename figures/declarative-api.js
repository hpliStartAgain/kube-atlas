// declarative-api：两套模式，分别演示「乐观并发（rv 5678 触发 409）」与「Server-Side Apply 字段归属与冲突解决」。
import { frame, css, txt } from './_kit.js';

export const MODES = ['occ', 'ssa'];

const STEPS = {
  occ: [
    {
      rv: '5678', gen: 5, rep: 3, img: 'notes:v2',
      alice: 'GET 拿到 rv=5678（replicas: 3）',
      bob: 'GET 拿到 rv=5678（image: v2）',
      server: '当前对象：rv=5678，replicas=3，image=v2',
      hot: 'srv', status: 'ok',
      say: 'Alice 和 Bob 同时取走 Deployment notes，两人手里的 resourceVersion 都是 5678。没有人加锁。',
    },
    {
      rv: '5704', gen: 6, rep: 4, img: 'notes:v2',
      alice: 'PUT replicas=4 (带 rv=5678) → 200 OK',
      bob: '正在本地把镜像改成 notes:v1（仍拿着 5678）',
      bobN: '本地改 image=v1（仍拿着 rv=5678）',
      server: '核对 5678 == 5678 通过 → 落盘并推进到 rv=5704',
      serverN: '5678 == 5678 通过 → 推进到 rv=5704',
      hot: 'alice', status: 'ok',
      say: 'Alice 先提交：服务器核对 5678 匹配，接受修改，份数变成 4，resourceVersion 推进到 5704。',
    },
    {
      rv: '5704', gen: 6, rep: 4, img: 'notes:v2',
      alice: '已完成修改（replicas=4 完好无损）',
      bob: 'PUT image=v1 (带旧 rv=5678) → 409 Conflict',
      bobN: 'PUT image=v1 (旧 rv=5678) → 409',
      server: '核对 5678 != 5704 → 拒绝写入，对象保持不变',
      serverN: '5678 != 5704 → 拒绝写入（409）',
      hot: 'bob', status: 'bad',
      say: 'Bob 带着旧版本号 5678 提交，被 API Server 返回 409 Conflict 拦下，Alice 的修改不会被悄悄覆盖。',
    },
    {
      rv: '5718', gen: 7, rep: 4, img: 'notes:v1',
      alice: '修改保留（replicas=4）',
      bob: '重新 GET 5704，加上 image=v1 再交 → 200 OK',
      bobN: '重取 5704 叠加 image=v1 → 200 OK',
      server: '核对 5704 == 5704 通过 → 两人修改同时保留',
      serverN: '5704 == 5704 通过 → 两人修改共存',
      hot: 'srv', status: 'ok',
      say: '409 不是故障，是保护机制：Bob 重新取回 5704 叠加自己的修改再提交，replicas=4 与 image=v1 同时生效。',
    },
  ],
  ssa: [
    {
      rv: '', gen: 1, rep: 3, img: 'notes:v2',
      alice: 'dev 执行 --server-side apply notes.yaml',
      aliceN: 'dev --server-side apply notes.yaml',
      bob: 'ops 准备接管份数（ops.yaml: replicas=5）',
      bobN: 'ops 准备改份数（replicas=5）',
      owners: [
        ['spec.replicas', 'dev', 'ok'],
        ['spec.selector / containers', 'dev', 'ok'],
        ['status', 'controller-manager', 'dim'],
      ],
      hot: 'alice', status: 'ok',
      say: 'dev 用 Server-Side Apply 提交完整清单，服务器在 managedFields 里登记：spec.replicas 与 containers 都归 dev。',
    },
    {
      rv: '', gen: 1, rep: 3, img: 'notes:v2',
      alice: '仍拥有 spec.replicas（值为 3）',
      bob: 'ops 提交 ops.yaml → conflict with "dev": .spec.replicas',
      bobN: 'ops 交 ops.yaml → 冲突：.spec.replicas',
      owners: [
        ['spec.replicas', '冲突：dev vs ops', 'bad'],
        ['spec.selector / containers', 'dev', 'ok'],
        ['status', 'controller-manager', 'dim'],
      ],
      hot: 'bob', status: 'bad',
      say: 'ops 想把 replicas 改成 5，API Server 查 managedFields 发现该字段归 dev，当场拒绝并精确指出冲突字段。',
    },
    {
      rv: '6194', gen: 2, rep: 5, img: 'notes:v2',
      alice: 'spec.replicas 归属被移走，其余字段仍归 dev',
      aliceN: 'replicas 已移交，其余字段仍归 dev',
      bob: 'ops 加 --force-conflicts → 成功，接管 spec.replicas',
      bobN: '加 --force-conflicts → 接管 replicas',
      owners: [
        ['spec.replicas (=5)', 'ops（已接管）', 'route'],
        ['spec.selector / containers', 'dev', 'ok'],
        ['status', 'controller-manager', 'dim'],
      ],
      hot: 'bob', status: 'ok',
      say: 'ops 加上 --force-conflicts 明确接管 spec.replicas，份数升到 5，且只转移这一个字段的归属。',
    },
    {
      rv: '6208', gen: 2, rep: 5, img: 'notes:v2',
      alice: 'dev 从文件删掉 replicas 再提交 → 200 OK',
      aliceN: 'dev 删掉 replicas 再交 → 200 OK',
      bob: 'ops 继续独立管理 spec.replicas (=5)',
      bobN: 'ops 独立管理 spec.replicas (=5)',
      owners: [
        ['spec.replicas (=5)', 'ops', 'route'],
        ['spec.selector / containers', 'dev', 'ok'],
        ['status', 'controller-manager', 'dim'],
      ],
      hot: 'srv', status: 'ok',
      say: 'dev 从自己清单移除 replicas 后再提交顺利通过，份数稳稳保持 5。研发管镜像、运维管份数，各改各的不再打架。',
    },
  ],
};

const NEXT_LABEL = {
  occ: ['1. Alice 先提交 (5678→5704)', '2. Bob 用旧 5678 提交', '3. Bob 重取 5704 重试'],
  ssa: ['1. ops 尝试改 replicas=5', '2. ops 加 --force-conflicts', '3. dev 移除 replicas 共存'],
};

export const init = () => ({ mode: 'occ', step: 0 });
export function view(s) {
  const m = STEPS[s.mode] ? s.mode : 'occ';
  const list = STEPS[m];
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('declarative-api', '');
  let s = init();
  const f = frame(host, 'declarative-api', { label: '乐观并发 409 冲突与 Server-Side Apply 字段归属演示', render: draw, onSay: ctx.onSay });

  f.seg('机制', [
    ['occ', '乐观并发 (409)'],
    ['ssa', '字段归属 (SSA)'],
  ], 'occ', (m) => {
    s = { mode: m, step: 0 };
    f.say(view(s).say);
    draw();
  });

  const bNext = f.btn(NEXT_LABEL.occ[0], () => {
    const v = view(s);
    if (!v.done) {
      s.step++;
      f.say(view(s).say);
      draw();
      f.anim(f.svg.querySelector('[data-hot]'), [{ opacity: 0.3 }, { opacity: 1 }], { duration: 380 });
    }
  });

  const bReset = f.btn('重来', () => {
    s.step = 0;
    f.say(view(s).say);
    draw();
  });

  function card(x, y, w, h, title, body, active, bad, z = 12) {
    const stroke = active ? (bad ? 'var(--bad)' : 'var(--route)') : 'var(--ink-3)';
    const fill = active ? (bad ? 'var(--shoal)' : 'var(--route-wash)') : 'var(--sea)';
    let m = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="${active ? 2 : 1}"${active ? ' data-hot' : ''}/>`;
    m += txt(x + 12, y + 22, title, 't', { f: active && bad ? 'var(--bad)' : 'var(--ink)', w: 600 });
    m += txt(x + 12, y + 46, body, 's', { f: active && bad ? 'var(--bad)' : 'var(--ink)', z });
    return m;
  }

  function draw() {
    const N = !f.wide, W = f.W, M = W < 880, v = view(s);
    const isOcc = v.mode === 'occ';
    const bad = v.status === 'bad';
    const metaN = `${v.rv ? `rv=${v.rv}  ` : ''}gen=${v.gen}  replicas=${v.rep}  img=${v.img}`;
    const metaW = `${v.rv ? `resourceVersion="${v.rv}"  ` : ''}generation=${v.gen}  replicas=${v.rep}  image=${v.img}`;
    const aTxt = (N || M) && v.aliceN ? v.aliceN : v.alice;
    const bTxt = (N || M) && v.bobN ? v.bobN : v.bob;
    const sTxt = N && v.serverN ? v.serverN : v.server;
    let o = '';

    o += txt(0, 20, N ? (isOcc ? '乐观并发：resourceVersion 防覆盖' : 'SSA：managedFields 字段归属') : (isOcc ? '乐观并发：用 resourceVersion 防覆盖' : 'Server-Side Apply：managedFields 记录字段归属'), 'h', { z: N ? 14 : 16 });
    o += txt(W, 20, `步骤 ${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    if (N) {
      let y = 32;
      const srvH = isOcc ? 82 : 126;
      o += `<rect x="1" y="${y}" width="${W - 2}" height="${srvH}" fill="var(--shoal)" stroke="${v.hot === 'srv' ? 'var(--route)' : 'var(--ink-3)'}" stroke-width="${v.hot === 'srv' ? 1.8 : 1}"${v.hot === 'srv' ? ' data-hot' : ''}/>`;
      o += txt(12, y + 22, `API Server：Deployment/notes`, 't', { f: 'var(--ink)', w: 600 });
      o += txt(12, y + 44, metaN, 's', { f: 'var(--route)', w: 600, z: 11 });
      if (isOcc) {
        o += txt(12, y + 66, sTxt, 's', { f: bad ? 'var(--bad)' : 'var(--ink-2)', z: 11 });
      } else {
        v.owners.forEach(([fld, who, tone], i) => {
          const fc = tone === 'bad' ? 'var(--bad)' : (tone === 'route' ? 'var(--route)' : (tone === 'dim' ? 'var(--ink-3)' : 'var(--ink)'));
          o += txt(12, y + 68 + i * 20, `${fld}  →  ${who}`, 's', { f: fc, z: 11 });
        });
      }
      y += srvH + 14;

      o += card(1, y, W - 2, 62, isOcc ? '写者 Alice' : '管理者 dev', aTxt, v.hot === 'alice', false, 11);
      y += 72;
      o += card(1, y, W - 2, 62, isOcc ? '写者 Bob' : '管理者 ops', bTxt, v.hot === 'bob', bad, 11);
      f.draw(o, y + 72);
    } else {
      const gap = 20, cw = (W - gap) / 2;
      const topY = 34, topH = 68;
      o += card(1, topY, cw - 2, topH, isOcc ? '写者 Alice' : '管理者 dev（应用团队）', aTxt, v.hot === 'alice', false, M ? 11 : 12);
      o += card(cw + gap + 1, topY, cw - 2, topH, isOcc ? '写者 Bob' : '管理者 ops（运维团队）', bTxt, v.hot === 'bob', bad, M ? 11 : 12);

      // 向下连线到 API Server
      const srvY = topY + topH + 34, srvH = isOcc ? 92 : 136;
      const aCol = v.hot === 'alice' ? 'route' : 'ink-3';
      const bCol = v.hot === 'bob' ? (bad ? 'bad' : 'route') : 'ink-3';
      o += `<line x1="${cw / 2}" y1="${topY + topH}" x2="${cw / 2}" y2="${srvY - 4}" stroke="var(--${aCol})" stroke-width="${v.hot === 'alice' ? 2 : 1.2}" marker-end="${f.arrow(aCol)}"/>`;
      o += `<line x1="${cw + gap + cw / 2}" y1="${topY + topH}" x2="${cw + gap + cw / 2}" y2="${srvY - 4}" stroke="var(--${bCol})" stroke-width="${v.hot === 'bob' ? 2 : 1.2}" marker-end="${f.arrow(bCol)}"/>`;

      o += `<rect x="1" y="${srvY}" width="${W - 2}" height="${srvH}" fill="var(--shoal)" stroke="${bad ? 'var(--bad)' : (v.hot === 'srv' ? 'var(--route)' : 'var(--ink-3)')}" stroke-width="${v.hot === 'srv' || bad ? 1.8 : 1}"${v.hot === 'srv' ? ' data-hot' : ''}/>`;
      o += txt(16, srvY + 26, M ? 'API Server：notes' : 'API Server：Deployment/notes 对象状态', 't', { f: 'var(--ink)', w: 600 });
      o += txt(W - 16, srvY + 26, M ? metaN : metaW, 's', { a: 'end', f: 'var(--route)', w: 600, z: M ? 11 : 12 });
      if (isOcc) {
        o += txt(16, srvY + 62, v.server, 'm', { f: bad ? 'var(--bad)' : 'var(--ink)' });
      } else {
        o += txt(16, srvY + 52, 'metadata.managedFields（字段归属表）：', 's', { f: 'var(--ink-2)' });
        v.owners.forEach(([fld, who, tone], i) => {
          const fc = tone === 'bad' ? 'var(--bad)' : (tone === 'route' ? 'var(--route)' : (tone === 'dim' ? 'var(--ink-3)' : 'var(--ink)'));
          o += txt(24, srvY + 76 + i * 22, `${fld.padEnd(28, ' ')} →  ${who}`, 's', { f: fc });
        });
      }
      f.draw(o, srvY + srvH + 12);
    }

    const labels = NEXT_LABEL[v.mode];
    bNext.set({ disabled: v.done, text: v.done ? '已完成本组' : labels[v.step] });
    bReset.set({ disabled: v.step === 0 });
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
