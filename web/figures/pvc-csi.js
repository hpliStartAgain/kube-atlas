// pvc-csi：画一块盘（2a68e055）在存储后端、node-2、node-3 与 Pod /data 之间的真实移动，以及 API Server 里 PVC、PV 与 StorageClass 的状态变化。
// 实测时刻与状态取自课文 content/course/pvc-csi.md（UTC 18:36:57.864 至 18:39:45.880）。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  ok: {
    label: '装盘与拆盘',
    steps: [
      {
        stage: 0,
        name: '提交 PVC 与 Pod：准备在 node-2 造盘',
        short: '1. PVC 等待首个 Pod',
        say: '提交 1Gi 的 PVC notes（WaitForFirstConsumer），直到第一个 Pod notes 出现、调度器挑中 node-2 后才启动造盘。',
      },
      {
        stage: 1,
        name: '供给造盘（18:36:57.864）：存储后端造出盘，API 登记 PV',
        short: '2. 存储后端造出盘 + PV',
        say: 'csi-provisioner 调用 CreateVolume 在存储后端造出盘 2a68e055，并在 API Server 里登记出对应的 PV pvc-107aa6d0。',
      },
      {
        stage: 2,
        name: '绑定（18:36:58）：PVC 与 PV 绑成一对，Pod 落到 node-2',
        short: '3. PVC ↔ PV 绑定为 Bound',
        say: '控制面卷控制器把 PVC 和 PV 绑定成 Bound，调度器随即把 notes Pod 正式分配到 node-2。',
      },
      {
        stage: 3,
        name: '附着（18:36:58.931）：盘从存储后端插到 node-2',
        short: '4. 盘附着到 node-2',
        say: 'attachdetach-controller 建出 VolumeAttachment，csi-attacher 调用 ControllerPublishVolume 把盘接到 node-2。',
      },
      {
        stage: 4,
        name: '挂载（18:37:03.440 / .456）：盘接进容器 /data，Pod 启动',
        short: '5. 盘挂进 Pod /data',
        say: 'node-2 的 kubelet 依次调用 NodeStageVolume 和 NodePublishVolume，把盘挂进容器 /data，notes 启动并写入「周三开会」。',
      },
      {
        stage: 5,
        name: '删 Pod 倒序退回（18:37:14 -> 23）：盘退回后端，绑定不变',
        short: '6. 删 Pod，盘退回后端',
        say: '删掉 notes 后依次执行 NodeUnpublish、NodeUnstage 与 ControllerUnpublish，盘退回存储后端，PVC 与 PV 保持绑定、数据还在。',
      },
    ],
  },
  pending: {
    label: '两种 Pending',
    steps: [
      {
        stage: 20,
        name: '没有 StorageClass：找不到 lab-disk，一直 Pending',
        short: '1. 缺 SC：找不到 lab-disk',
        say: '集群里没有名为 lab-disk 的 StorageClass，卷控制器找不到供货目录，事件报 storageclass "lab-disk" not found。',
      },
      {
        stage: 21,
        name: '有 StorageClass 但还没建 Pod：WaitForFirstConsumer 正常等待',
        short: '2. 有 SC 无 Pod：正常等待',
        say: '补上带 WaitForFirstConsumer 的 lab-disk 后，PVC 依然 Pending，但事件改为等待第一个 Pod 到来，属于正常状态。',
      },
    ],
  },
  multi: {
    label: '跨节点抢盘',
    steps: [
      {
        stage: 30,
        name: '盘已附着并挂在 node-2 的 notes 上（ReadWriteOnce）',
        short: '1. 盘已被 node-2 占用',
        say: 'PV pvc-107aa6d0 正附着在 node-2 上供 notes 使用，ReadWriteOnce 规定同一时刻只能附着在一台节点。',
      },
      {
        stage: 31,
        name: 'wrong-node 指定落到 node-3：盘过不来，报 Multi-Attach error',
        short: '2. node-3 抢盘被拦',
        say: 'wrong-node 通过 nodeName 直接指定落到 node-3。盘留在 node-2 上无法跨机附着，Pod 停在 ContainerCreating 并报 Multi-Attach error。',
      },
    ],
  },
  del: {
    label: '删 PVC 保护',
    steps: [
      {
        stage: 40,
        name: 'Pod 在用时删 PVC：pvc-protection 锁住，停在 Terminating',
        short: '1. Pod 在用：PVC 锁在 Terminating',
        say: '执行 kubectl delete pvc notes 时，因 notes Pod 还在挂载它，finalizer pvc-protection 拦住删除，盘和数据依然完好。',
      },
      {
        stage: 41,
        name: '删掉 Pod：盘倒序卸回后端，PVC 消失',
        short: '2. 删 Pod 后卸盘，PVC 消失',
        say: '删除 notes 后，18:39:39.442 与 .544 卸下挂载，18:39:45.880 拔离 node-2，PVC 对象被移除，PV 转为 Released。',
      },
      {
        stage: 42,
        name: '结局 A（Delete，默认）：后端盘与 PV 一起删除',
        short: '3. Delete：盘与数据清空',
        say: '回收策略为 Delete 时，驱动清掉存储后端里的目录（数量归 0），PV 随之删除，数据无法恢复。',
      },
      {
        stage: 43,
        name: '结局 B（Retain）：后端盘留住，PV 停在 Released',
        short: '4. Retain：留盘不自动重绑',
        say: '回收策略改为 Retain 时，盘和数据留在后端，PV 停在 Released；同名新 PVC 会拿到新盘，旧盘需手工清 claimRef 才能复挂。',
      },
    ],
  },
};

export const init = () => ({ mode: 'ok', step: 0 });
export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'ok';
  const list = MODES[m].steps;
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { mode: m, step: idx, total: list.length, done: idx === list.length - 1, ...list[idx] };
}

export default function mount(host, ctx = {}) {
  css('pvc-csi', '.fig-pvc-csi.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-pvc-csi.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-pvc-csi.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  let prevDisk = null;
  const f = frame(host, 'pvc-csi', {
    label: '持久卷 2a68e055 在存储后端、node-2、node-3 与 Pod /data 之间的移动过程',
    render: () => draw(false),
    onSay: ctx.onSay,
  });

  f.seg('情形', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'ok', (m) => {
    s.mode = m;
    s.step = 0;
    prevDisk = null;
    f.say(view(s).say);
    draw(true);
  });
  const bNext = f.btn('下一步', () => {
    const v = view(s);
    if (!v.done) {
      s.step++;
      f.say(view(s).say);
      draw(true);
    }
  });
  const bReset = f.btn('重来', () => {
    s.step = 0;
    prevDisk = null;
    f.say(view(s).say);
    draw(false);
  });

  function draw(hot) {
    const N = !f.wide;
    const W = f.W;
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });

    const st = v.stage;
    // 判断当前各实体的状态
    const hasSC = st !== 20;
    const scBad = st === 20;
    const hasPVC = st !== 41 && st !== 42 && st !== 43;
    const pvcState = st === 20 || st === 21 || st === 0 || st === 1 ? 'Pending' : st === 40 ? 'Terminating' : 'Bound';
    const pvcLocked = st === 40;
    const hasPV = st === 1 || st === 2 || st === 3 || st === 4 || st === 5 || st === 30 || st === 31 || st === 40 || st === 41 || st === 43;
    const bound = st === 2 || st === 3 || st === 4 || st === 5 || st === 30 || st === 31 || st === 40;
    const pvReleased = st === 41 || st === 43;

    // 盘的物理位置：null | 'backend' | 'node2' | 'pod2'
    let diskPos = null;
    if (st === 1 || st === 2 || st === 5 || st === 41 || st === 43) diskPos = 'backend';
    else if (st === 3) diskPos = 'node2';
    else if (st === 4 || st === 30 || st === 31 || st === 40) diskPos = 'pod2';

    const hasPod2 = st === 2 || st === 3 || st === 4 || st === 30 || st === 31 || st === 40;
    const hasPod3 = st === 31;

    const headCol = st === 20 || st === 31 || st === 42 ? 'var(--bad)' : st === 4 || st === 43 ? 'var(--ok)' : 'var(--route)';
    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: headCol, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // === 顶部区：API Server（SC、PVC、绑定线、PV）===
    const yApi = 34, hApi = N ? 76 : 68;
    o += `<rect x="1" y="${yApi}" width="${W - 2}" height="${hApi}" rx="4" fill="var(--sea)" stroke="var(--rule)"/>`;
    o += txt(10, yApi + 16, 'API Server 对象', 's', { f: 'var(--ink-2)', w: 600, z: N ? 10 : 11 });

    const pad = N ? 8 : 14;
    const gapA = N ? 12 : 34;
    const wBox = Math.floor((W - pad * 2 - gapA * 2) / 3);
    const xSC = pad;
    const xPVC = xSC + wBox + gapA;
    const xPV = xPVC + wBox + gapA;
    const yObj = yApi + 24, hObj = N ? 42 : 34;

    // StorageClass 盒
    o += `<rect x="${xSC}" y="${yObj}" width="${wBox}" height="${hObj}" rx="3" fill="${scBad ? 'var(--shoal)' : 'var(--shoal)'}" stroke="${scBad ? 'var(--bad)' : 'var(--ink-2)'}"${scBad ? ' stroke-dasharray="4 3"' : ''}/>`;
    o += txt(xSC + wBox / 2, yObj + 16, N ? 'SC lab-disk' : 'StorageClass lab-disk', 's', { a: 'middle', f: scBad ? 'var(--bad)' : 'var(--ink)', w: 600, z: N ? 9.5 : 11 });
    o += txt(xSC + wBox / 2, yObj + (N ? 32 : 29), scBad ? '不存在' : (N ? '延迟绑定' : 'WaitForFirstConsumer'), 's', { a: 'middle', f: scBad ? 'var(--bad)' : 'var(--ink-2)', z: N ? 8.5 : 10 });

    // PVC 盒
    if (hasPVC) {
      const cPvc = pvcState === 'Bound' ? 'ok' : pvcState === 'Terminating' ? 'bad' : scBad ? 'bad' : 'warn';
      o += `<rect x="${xPVC}" y="${yObj}" width="${wBox}" height="${hObj}" rx="3" fill="var(--shoal)" stroke="var(--${cPvc})" stroke-width="1.5"${pvcLocked ? ' stroke-dasharray="4 3"' : ''}/>`;
      o += txt(xPVC + wBox / 2, yObj + 16, 'PVC notes', 's', { a: 'middle', f: 'var(--ink)', w: 600, z: N ? 9.5 : 11 });
      o += txt(xPVC + wBox / 2, yObj + (N ? 32 : 29), pvcLocked ? 'Terminating (锁)' : pvcState, 's', { a: 'middle', f: `var(--${cPvc})`, w: 600, z: N ? 8.5 : 10 });
    } else {
      o += `<rect x="${xPVC}" y="${yObj}" width="${wBox}" height="${hObj}" rx="3" fill="none" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
      o += txt(xPVC + wBox / 2, yObj + hObj / 2 + 4, 'PVC 已删', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 9 : 10.5 });
    }

    // PVC <-> PV 绑定线
    if (bound) {
      o += `<line data-bind x1="${xPVC + wBox + 1}" y1="${yObj + hObj / 2}" x2="${xPV - 2}" y2="${yObj + hObj / 2}" stroke="var(--ok)" stroke-width="2.2"/>`;
      if (!N) o += txt(xPVC + wBox + gapA / 2, yObj + hObj / 2 - 5, '绑定', 's', { a: 'middle', f: 'var(--ok)', w: 600, z: N ? 8.5 : 10 });
    } else if (hasPVC && hasPV) {
      o += `<line x1="${xPVC + wBox + 1}" y1="${yObj + hObj / 2}" x2="${xPV - 2}" y2="${yObj + hObj / 2}" stroke="var(--ink-3)" stroke-width="1.4" stroke-dasharray="3 3"/>`;
    }

    // PV 盒
    if (hasPV) {
      const cPv = pvReleased ? 'warn' : bound ? 'ok' : 'route';
      o += `<rect data-pv x="${xPV}" y="${yObj}" width="${wBox}" height="${hObj}" rx="3" fill="var(--shoal)" stroke="var(--${cPv})" stroke-width="1.5"/>`;
      o += txt(xPV + wBox / 2, yObj + 16, N ? 'PV pvc-107a' : 'PV pvc-107aa6d0', 's', { a: 'middle', f: 'var(--ink)', w: 600, z: N ? 9.5 : 11 });
      o += txt(xPV + wBox / 2, yObj + (N ? 32 : 29), pvReleased ? (st === 43 ? 'Released (Retain)' : 'Released') : bound ? 'Bound' : 'Available', 's', { a: 'middle', f: `var(--${cPv})`, w: 600, z: N ? 8.5 : 10 });
    } else {
      o += `<rect x="${xPV}" y="${yObj}" width="${wBox}" height="${hObj}" rx="3" fill="none" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
      o += txt(xPV + wBox / 2, yObj + hObj / 2 + 4, st === 42 ? 'PV 已删' : '尚无 PV', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 9 : 10.5 });
    }

    // === 下方空间舞台：存储后端 | node-2（含 Pod /data）| node-3（含 wrong-node）===
    const yStage = yApi + hApi + 14;
    let bx, bw, by, bh, n2x, n2w, n2y, n2h, n3x, n3w, n3y, n3h, bot;
    if (N) {
      // 窄屏：上行 存储后端（整宽），下行 node-2（左 55%）| node-3（右 45%）
      bx = 1; bw = W - 2; by = yStage; bh = 66;
      const yRow2 = by + bh + 12;
      n2x = 1; n2w = Math.round((W - 10) * 0.56); n2y = yRow2; n2h = 138;
      n3x = n2x + n2w + 8; n3w = W - n3x - 1; n3y = yRow2; n3h = 138;
      bot = yRow2 + n2h + 10;
    } else {
      const g = 18;
      bw = Math.floor((W - g * 2) * 0.28);
      n2w = Math.floor((W - g * 2) * 0.42);
      n3w = W - bw - n2w - g * 2;
      bx = 0; by = yStage; bh = 186;
      n2x = bw + g; n2y = yStage; n2h = 186;
      n3x = n2x + n2w + g; n3y = yStage; n3h = 186;
      bot = yStage + bh + 12;
    }

    // 1. 存储后端区
    o += `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="4" fill="var(--sea)" stroke="${st === 42 ? 'var(--bad)' : st === 43 ? 'var(--ok)' : 'var(--rule)'}"/>`;
    o += txt(bx + 10, by + 18, N ? '存储后端 (CSI)' : '存储后端（CSI 驱动）', 'm', { w: 600, z: N ? 11 : 12.5 });
    if (st === 42) {
      o += `<rect x="${bx + 12}" y="${by + (N ? 28 : 66)}" width="${bw - 24}" height="${N ? 28 : 48}" rx="3" fill="none" stroke="var(--bad)" stroke-dasharray="4 3"/>`;
      o += txt(bx + bw / 2, by + (N ? 46 : 94), '盘已删除（目录数 0）', 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 10 : 11.5 });
    } else if (!diskPos) {
      o += txt(bx + bw / 2, by + (N ? 46 : 96), scBad ? '未收到造盘请求' : '空（尚未造盘）', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 10 : 11 });
    }

    // 2. node-2 区（内含 Pod notes + /data 槽 + 节点附着槽）
    o += `<rect x="${n2x}" y="${n2y}" width="${n2w}" height="${n2h}" rx="4" fill="var(--sea)" stroke="${st === 3 || st === 4 ? 'var(--route)' : 'var(--ink-2)'}"/>`;
    o += txt(n2x + 10, n2y + 18, 'node-2', 'm', { w: 600, z: N ? 11 : 12.5 });

    const p2x = n2x + 10, p2w = n2w - 20;
    const p2y = n2y + 26, p2h = N ? 62 : 84;
    if (hasPod2) {
      o += `<rect data-pod2 x="${p2x}" y="${p2y}" width="${p2w}" height="${p2h}" rx="3" fill="var(--shoal)" stroke="var(--ok)"/>`;
      o += txt(p2x + 8, p2y + 16, 'Pod notes', 's', { f: 'var(--ok)', w: 600, z: N ? 10 : 11 });
      o += txt(p2x + p2w - 8, p2y + 16, '/data', 's', { a: 'end', f: 'var(--ink-2)', z: N ? 9.5 : 10.5 });
    } else {
      o += `<rect x="${p2x}" y="${p2y}" width="${p2w}" height="${p2h}" rx="3" fill="none" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
      o += txt(p2x + p2w / 2, p2y + p2h / 2 + 4, st === 5 || st >= 41 ? 'Pod 已删' : '无 Pod', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 9.5 : 11 });
    }
    // node-2 底部附着槽
    const a2y = p2y + p2h + 8, a2h = n2y + n2h - a2y - 8;
    o += `<rect x="${p2x}" y="${a2y}" width="${p2w}" height="${a2h}" rx="3" fill="none" stroke="var(--rule)" stroke-dasharray="3 3"/>`;
    if (diskPos !== 'node2') {
      o += txt(p2x + p2w / 2, a2y + a2h / 2 + 4, diskPos === 'pod2' ? '已附着 -> 挂入 /data' : '节点附着位', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 9 : 10.5 });
    }

    // 3. node-3 区
    o += `<rect x="${n3x}" y="${n3y}" width="${n3w}" height="${n3h}" rx="4" fill="var(--sea)" stroke="${hasPod3 ? 'var(--bad)' : 'var(--rule)'}"/>`;
    o += txt(n3x + 10, n3y + 18, 'node-3', 'm', { f: hasPod3 ? 'var(--bad)' : 'var(--ink-2)', w: 600, z: N ? 11 : 12.5 });
    if (hasPod3) {
      const p3x = n3x + 8, p3w = n3w - 16, p3y = n3y + 26, p3h = N ? 72 : 84;
      o += `<rect data-pod3 x="${p3x}" y="${p3y}" width="${p3w}" height="${p3h}" rx="3" fill="var(--shoal)" stroke="var(--bad)" stroke-dasharray="4 3"/>`;
      o += txt(p3x + p3w / 2, p3y + 18, 'wrong-node', 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 9.5 : 11 });
      o += txt(p3x + p3w / 2, p3y + 36, 'nodeName 指定', 's', { a: 'middle', f: 'var(--ink-2)', z: N ? 8.5 : 10 });
      o += txt(p3x + p3w / 2, p3y + 54, N ? 'ContainerCreating' : 'ContainerCreating', 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 8.5 : 10 });
    } else {
      o += txt(n3x + n3w / 2, n3y + n3h / 2 + 4, '空闲', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 10 : 11 });
    }

    // === 主角：实体盘 2a68e055 ===
    let dRect = null;
    if (diskPos === 'backend') {
      const dw = N ? Math.min(180, bw - 32) : bw - 28;
      const dh = N ? 30 : 46;
      dRect = { x: bx + (bw - dw) / 2, y: by + (N ? 28 : 74), w: dw, h: dh };
    } else if (diskPos === 'node2') {
      dRect = { x: p2x + 6, y: a2y + 4, w: p2w - 12, h: Math.max(28, a2h - 8) };
    } else if (diskPos === 'pod2') {
      dRect = { x: p2x + 8, y: p2y + 22, w: p2w - 16, h: p2h - 28 };
    }

    if (dRect) {
      const dCol = st === 43 ? 'var(--warn)' : st === 4 || st === 30 ? 'var(--ok)' : 'var(--route)';
      const dTag = st === 4 ? '盘 2a68 · /data' : st === 43 ? '盘 2a68 (保留)' : '盘 2a68e055';
      o += `<g data-disk>`;
      o += `<rect x="${dRect.x}" y="${dRect.y}" width="${dRect.w}" height="${dRect.h}" rx="4" fill="var(--route-wash)" stroke="${dCol}" stroke-width="2"/>`;
      o += txt(dRect.x + dRect.w / 2, dRect.y + dRect.h / 2 + 4, dTag, 's', { a: 'middle', f: dCol, w: 600, z: N ? 9.5 : 11.5 });
      o += `</g>`;
    }

    // 跨节点抢盘的拦截线（从 node-2 的盘指向 node-3 的 wrong-node，中间红叉）
    if (hasPod3 && dRect) {
      const lx1 = dRect.x + dRect.w + 2;
      const ly1 = dRect.y + dRect.h / 2;
      const lx2 = n3x + 6;
      const ly2 = n3y + 62;
      const mx = (lx1 + lx2) / 2, my = (ly1 + ly2) / 2;
      o += `<line data-block x1="${lx1}" y1="${ly1}" x2="${lx2}" y2="${ly2}" stroke="var(--bad)" stroke-width="2" stroke-dasharray="4 3"/>`;
      o += `<circle cx="${mx}" cy="${my}" r="8" fill="var(--sea)" stroke="var(--bad)" stroke-width="1.8"/>`;
      o += `<line x1="${mx - 4}" y1="${my - 4}" x2="${mx + 4}" y2="${my + 4}" stroke="var(--bad)" stroke-width="2"/>`;
      o += `<line x1="${mx + 4}" y1="${my - 4}" x2="${mx - 4}" y2="${my + 4}" stroke="var(--bad)" stroke-width="2"/>`;
      o += txt(n3x + n3w / 2, n3y + n3h - 16, 'Multi-Attach error', 's', { a: 'middle', f: 'var(--bad)', w: 600, z: N ? 9 : 11 });
    }

    f.draw(o, bot);

    // 真实的位移动画：让盘从上一步位置滑到这一步位置
    if (hot && dRect) {
      const el = f.svg.querySelector('[data-disk]');
      if (el) {
        if (prevDisk) {
          const dx = prevDisk.x - dRect.x;
          const dy = prevDisk.y - dRect.y;
          if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
            f.anim(el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 480 });
          } else {
            f.anim(el, [{ opacity: 0.35 }, { opacity: 1 }], { duration: 300 });
          }
        } else {
          f.anim(el, [{ opacity: 0, transform: 'translateY(-12px)' }, { opacity: 1, transform: 'none' }], { duration: 380 });
        }
      }
    }
    if (hot && !dRect) {
      const b = f.svg.querySelector('[data-bind],[data-pv],[data-pod3]');
      if (b) f.anim(b, [{ opacity: 0.25 }, { opacity: 1 }], { duration: 340 });
    }
    prevDisk = dRect;
  }

  draw(false);
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
