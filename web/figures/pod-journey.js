// pod-journey：一站一站走完 0.0 ms → 1020.4 ms 的创建全程，并可切换「停掉某个组件」观察精准卡在哪一站。
import { frame, css, txt } from './_kit.js';

export const FAULTS = ['ok', 'cm', 'sched', 'kubelet', 'api'];

export const STATIONS = [
  { id: 'kubectl', t: '0.0 ms', name: '1. kubectl', act: 'POST Deployment → 201', objs: 'Deployment (0/1)', pod: '尚未创建', say: '0.0 ms：kubectl 提交 Deployment，API Server 校验并写入 etcd（rev 18663），152 ms 时终端打印 created。' },
  { id: 'deploy', t: '11.3 ms', name: '2. Deployment 控制器', act: '创建 RS notes-6b4fd7d989', objs: 'Deploy + RS (0/1)', pod: '尚未创建', say: '11.3 ms：Deployment 控制器在黑板上看到新对象，按模板哈希建出 ReplicaSet（rev 18664）；期间写状态还重试了两次 409。' },
  { id: 'rs', t: '45.8 ms', name: '3. ReplicaSet 控制器', act: '创建 Pod njz68', objs: 'Deploy + RS + Pod', pod: 'Pending (nodeName=null)', say: '45.8 ms：ReplicaSet 控制器发现缺 1 份，建出 Pod notes-6b4fd7d989-njz68（rev 18668），此时 nodeName 还是空的。' },
  { id: 'sched', t: '46.2 ms', name: '4. 调度器', act: '写 binding → node-2', objs: 'Deploy + RS + Pod', pod: 'Pending (nodeName=node-2)', say: '46.2 ms：调度器看到未分配 Pod，挑中 node-2 并提交 Binding；API Server 写入 spec.nodeName="node-2"（rev 18669）。' },
  { id: 'kubelet', t: '176.8 ms', name: '5. node-2 kubelet', act: '领活、准备访问凭据卷', objs: 'Deploy + RS + Pod', pod: 'ContainerCreating', say: '176.8 ms：kubelet 订阅到 spec.nodeName=node-2 的 Pod，先挂载默认凭据卷，再准备发 CRI 请求。' },
  { id: 'cni', t: '353.8 ms', name: '6. containerd + CNI', act: '5 个 CNI + /pause (601ms)', objs: '沙箱 30adbe958e03', pod: 'ContainerCreating (IP 已分)', say: '353.8–603.4 ms：RunPodSandbox 依次调 flannel/loopback/bridge/host-local/portmap 接网分 IP，再由 shim+runc 启 /pause。' },
  { id: 'runc', t: '607.6 ms', name: '7. 创建并启动 notes', act: 'runc 启动 /notes (694ms)', objs: '容器 07ddc9c742f8', pod: '节点已运行 (API 尚未更新)', say: '607.6–699.7 ms：CreateContainer + StartContainer，runc 拉起 /notes（PID 67108）。此时进程已在跑，API 状态还晚一小拍。' },
  { id: 'done', t: '1011.6 ms', name: '8. 状态回写完毕', act: 'Pod/RS/Deploy 全 Running', objs: 'Deploy 1/1 · IP .75', pod: 'Running (1/1)', say: '1011.6–1020.4 ms：kubelet 回写 Running（198.51.100.75），RS 与 Deployment 依次更新 status，全程接力完成。' },
];

const BLOCK = {
  ok: { stopAt: 7, msg: null },
  cm: {
    stopAt: 0,
    blockedIdx: 1,
    objs: '仅 Deployment (0/1)，无 RS、无 Pod',
    pod: '没有 Pod，也没有报错事件',
    say: '停掉 controller-manager：kubectl 仍返回 created，但 10 秒后连 ReplicaSet 和 Pod 都没有。恢复后自动接续，无需重跑 apply。',
  },
  sched: {
    stopAt: 2,
    blockedIdx: 3,
    objs: 'Deploy + RS + Pod (wvh8k)',
    pod: 'Pending · nodeName=null · 无事件',
    say: '停掉 scheduler：Deployment、RS、Pod 都建好了，但 Pod 一直 Pending，nodeName 为空，连 FailedScheduling 事件都没有。',
  },
  kubelet: {
    stopAt: 3,
    blockedIdx: 4,
    objs: 'Deploy + RS + Pod (6cwgq)',
    pod: 'Pending · nodeName=node-2 · PodScheduled=True',
    podN: 'Pending · node-2 · PodScheduled=True',
    say: '停掉 node-2 的 kubelet：调度器已完成绑定（nodeName=node-2），但节点没人领活，Pod 同样显示 Pending。排障先看 nodeName。',
  },
  api: {
    stopAt: -1,
    blockedIdx: 0,
    objs: 'kubectl 报错：6443 connection refused',
    objsN: 'kubectl 连不上 :6443 (refused)',
    pod: '已运行的 notes (.78) 仍返回 200 OK',
    say: '停掉 kube-apiserver：控制面冻结，kubectl 全部连不上；但已跑起来的 notes 照常返回 200 OK，证明控制面不在业务流量路径上。',
  },
};

export const init = () => ({ fault: 'ok', step: 0 });
export function view(s) {
  const flt = BLOCK[s.fault] ? s.fault : 'ok';
  const bk = BLOCK[flt];
  if (flt === 'api') {
    return {
      fault: flt, step: 0, maxStep: 0, done: true,
      blockedIdx: 0, objs: bk.objs, objsN: bk.objsN, pod: bk.pod, podN: bk.pod, say: bk.say,
      cur: { t: '控制面停机', name: 'API Server 已停' },
    };
  }
  const maxStep = bk.stopAt;
  const idx = Math.max(0, Math.min(s.step, maxStep));
  const atBlock = flt !== 'ok' && idx === maxStep;
  const st = STATIONS[idx];
  return {
    fault: flt,
    step: idx,
    maxStep,
    done: idx === maxStep,
    atBlock,
    blockedIdx: atBlock ? bk.blockedIdx : -1,
    cur: st,
    objs: atBlock ? bk.objs : st.objs,
    objsN: atBlock ? (bk.objsN || bk.objs) : st.objs,
    pod: atBlock ? bk.pod : st.pod,
    podN: atBlock ? (bk.podN || bk.pod) : st.pod,
    say: atBlock ? bk.say : st.say,
  };
}

export default function mount(host, ctx = {}) {
  css('pod-journey', '.fig-pod-journey.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-pod-journey.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-pod-journey.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'pod-journey', { label: '一次 apply 的十站接力与组件停机卡点演示', render: draw, onSay: ctx.onSay });

  f.seg('故障演练', [
    ['ok', '全部正常'],
    ['cm', '停 controller'],
    ['sched', '停 scheduler'],
    ['kubelet', '停 kubelet'],
    ['api', '停 apiserver'],
  ], 'ok', (flt) => {
    // 切换故障时自动跳到卡住的那一站，读者一眼看到卡点，也可以按重来逐步走
    const bk = BLOCK[flt];
    s = { fault: flt, step: flt === 'ok' ? 0 : Math.max(0, bk.stopAt) };
    f.say(view(s).say);
    draw();
    f.anim(f.svg.querySelector('[data-hot]'), [{ opacity: 0.3 }, { opacity: 1 }], { duration: 380 });
  });

  const bNext = f.btn('下一站', () => {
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

  function stBox(x, y, w, h, st, state) {
    // state: 'done' | 'cur' | 'blocked' | 'refused' | 'idle'
    const isErr = state === 'blocked' || state === 'refused';
    const stroke = isErr ? 'var(--bad)' : (state === 'cur' ? 'var(--route)' : (state === 'done' ? 'var(--ok)' : 'var(--ink-3)'));
    const fill = state === 'cur' ? 'var(--route-wash)' : (isErr ? 'var(--shoal)' : 'var(--sea)');
    const hot = state === 'cur' || isErr;
    const rightTxt = state === 'refused' ? '连不上 :6443' : (state === 'blocked' ? '已停机' : st.t);
    const subTxt = state === 'refused' ? 'POST 失败：connection refused' : (state === 'blocked' ? '接力卡在这里（无组件接棒）' : st.act);
    let m = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="${hot ? 2 : 1}"${isErr ? ' stroke-dasharray="5 4"' : ''}${hot ? ' data-hot' : ''}/>`;
    m += txt(x + 10, y + 20, st.name, 's', { f: isErr ? 'var(--bad)' : 'var(--ink)', w: hot ? 600 : 400 });
    m += txt(x + w - 10, y + 20, rightTxt, 's', { a: 'end', f: isErr ? 'var(--bad)' : 'var(--ink-2)' });
    m += txt(x + 10, y + 40, subTxt, 's', { f: isErr ? 'var(--bad)' : (state === 'cur' ? 'var(--route)' : 'var(--ink-2)') });
    return m;
  }

  function stateOf(i, v) {
    if (v.fault === 'api') return i === 0 ? 'refused' : 'idle';
    if (i === v.blockedIdx) return 'blocked';
    if (i === v.step) return 'cur';
    if (i < v.step) return 'done';
    return 'idle';
  }

  function draw() {
    const N = !f.wide, W = f.W, v = view(s);
    const isBlocked = v.fault === 'api' || v.atBlock;
    let o = '';

    // 顶部公共黑板（API Server + etcd）状态条
    const bH = N ? 84 : 62;
    const bStroke = v.fault === 'api' ? 'var(--bad)' : (isBlocked ? 'var(--warn)' : 'var(--route)');
    o += `<rect x="1" y="6" width="${W - 2}" height="${bH}" fill="var(--shoal)" stroke="${bStroke}" stroke-width="1.6"/>`;
    const bTitle = v.fault === 'api'
      ? (N ? 'API Server 已停机（:6443 拒连）' : '公共黑板：API Server 已停机（:6443 拒绝连接）')
      : (N ? '公共黑板：API Server + etcd（彼此不通话）' : '公共黑板：API Server (:6443) + etcd (:2379) · 组件只连它，彼此不通话');
    o += txt(12, 26, bTitle, 't', { f: v.fault === 'api' ? 'var(--bad)' : 'var(--ink)', w: 600 });
    if (N) {
      o += txt(12, 48, `已有对象：${v.objsN}`, 's', { f: 'var(--ink)', z: 10.5 });
      o += txt(12, 68, `Pod：${v.podN}`, 's', { f: isBlocked ? 'var(--warn)' : 'var(--route)', w: 600, z: 10.5 });
    } else {
      o += txt(12, 48, `已有对象：${v.objs}`, 's', { f: 'var(--ink)' });
      o += txt(W - 12, 48, `Pod 状态：${v.pod}`, 's', { a: 'end', f: isBlocked ? 'var(--warn)' : 'var(--route)', w: 600 });
    }

    if (N) {
      let y = bH + 18;
      STATIONS.forEach((st, i) => {
        o += stBox(1, y, W - 2, 52, st, stateOf(i, v));
        y += 60;
      });
      f.draw(o, y + 4);
    } else {
      // 宽屏：两排四列（上排：控制面 1–4 站；下排：节点侧 5–8 站）
      const gap = 14, cols = 4, cw = (W - gap * (cols - 1)) / cols, ch = 58;
      const r1Y = bH + 34, r2Y = r1Y + ch + 40;

      o += txt(0, r1Y - 10, '控制面接力（node-1，0 → 46.2 ms）', 's', { f: 'var(--ink-2)', w: 600 });
      for (let i = 0; i < 4; i++) {
        const x = i * (cw + gap);
        o += stBox(x, r1Y, cw, ch, STATIONS[i], stateOf(i, v));
        if (i < 3) {
          const ac = i < v.step ? 'ok' : 'ink-3';
          o += `<line x1="${x + cw + 1}" y1="${r1Y + ch / 2}" x2="${x + cw + gap - 2}" y2="${r1Y + ch / 2}" stroke="var(--${ac})" stroke-width="1.3" marker-end="${f.arrow(ac)}"/>`;
        }
      }

      o += txt(0, r2Y - 10, '节点侧执行与回写（node-2，176.8 → 1020.4 ms）', 's', { f: 'var(--ink-2)', w: 600 });
      for (let i = 4; i < 8; i++) {
        const x = (i - 4) * (cw + gap);
        o += stBox(x, r2Y, cw, ch, STATIONS[i], stateOf(i, v));
        if (i < 7) {
          const ac = i < v.step ? 'ok' : 'ink-3';
          o += `<line x1="${x + cw + 1}" y1="${r2Y + ch / 2}" x2="${x + cw + gap - 2}" y2="${r2Y + ch / 2}" stroke="var(--${ac})" stroke-width="1.3" marker-end="${f.arrow(ac)}"/>`;
        }
      }
      f.draw(o, r2Y + ch + 14);
    }

    if (v.fault === 'api') {
      bNext.set({ disabled: true, text: '控制面已停' });
      bReset.set({ disabled: true });
    } else {
      const nextSt = STATIONS[v.step + 1];
      bNext.set({
        disabled: v.done,
        text: v.done ? (v.atBlock ? '已卡在此站' : '全程走完') : `下一站：${nextSt.name}`,
      });
      bReset.set({ disabled: v.step === 0 });
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
