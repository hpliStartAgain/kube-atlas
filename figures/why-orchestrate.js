// why-orchestrate：对比「命令式脚本」与「Kubernetes 控制循环」在重跑、单进程崩溃、坏版本升级、节点断电四种情形下的表现。
import { frame, css, txt } from './_kit.js';

export const MODES = ['script', 'k8s'];
export const EVENTS = ['init', 'rerun', 'kill', 'upgrade', 'poweroff'];

const STATE = {
  script: {
    init: {
      nodes: [
        { name: 'node-1', ok: true, pods: ['notes-1', 'notes-4', 'notes-7', 'notes-10'], tag: '4 份运行' },
        { name: 'node-2', ok: true, pods: ['notes-2', 'notes-5', 'notes-8'], tag: '3 份运行' },
        { name: 'node-3', ok: true, pods: ['notes-3', 'notes-6', 'notes-9'], tag: '3 份运行' },
      ],
      want: '无（按步骤跑完即退）',
      access: 'endpoints.txt：10 / 10 正常',
      tone: 'ok',
      say: '第一次跑 deploy.sh 一切顺利：三台机器轮流放好 10 份 notes:v2，地址记进 endpoints.txt。',
    },
    rerun: {
      nodes: [
        { name: 'node-1', ok: true, pods: ['notes-1 冲突!', 'notes-4', 'notes-7', 'notes-10'], tag: '第 1 份即报错' },
        { name: 'node-2', ok: true, pods: ['notes-2', 'notes-5', 'notes-8'], tag: '仍在跑' },
        { name: 'node-3', ok: true, pods: ['notes-3', 'notes-6', 'notes-9'], tag: '仍在跑' },
      ],
      want: 'exit=1（notes-1 already exists）',
      access: 'endpoints.txt 被清空：0 行！',
      tone: 'bad',
      say: '再跑一次 deploy.sh：开头清空了 endpoints.txt，紧接着撞上 notes-1 已存在而退出，十份在跑但地址全丢。',
    },
    kill: {
      nodes: [
        { name: 'node-1', ok: true, pods: ['notes-1', 'notes-4', 'notes-7', 'notes-10'], tag: '4 份运行' },
        { name: 'node-2', ok: true, pods: ['notes-2 STOPPED', 'notes-5', 'notes-8'], tag: '缺 1 份无人管' },
        { name: 'node-3', ok: true, pods: ['notes-3', 'notes-6', 'notes-9'], tag: '3 份运行' },
      ],
      want: '脚本早已退出，无人巡检',
      access: 'endpoints.txt：9 / 10 正常（含死地址）',
      tone: 'warn',
      say: '杀掉 node-2 上的 notes-2：一分钟后依然是 9 / 10，没有程序去补，名单里还留着打不开的旧地址。',
    },
    upgrade: {
      nodes: [
        { name: 'node-1', ok: true, pods: ['v3 新IP .16', 'v3 新IP .17', 'v3 新IP .18', 'v3 新IP .19'], tag: '/ready=503' },
        { name: 'node-2', ok: true, pods: ['v3 新IP .76', 'v3 新IP .77', 'v3 新IP .78'], tag: '/ready=503' },
        { name: 'node-3', ok: true, pods: ['v3 新IP .139', 'v3 新IP .140', 'v3 新IP .141'], tag: '/ready=503' },
      ],
      want: '打印「升级完成」，未查 /ready',
      access: 'endpoints.txt 仍是旧 IP：0 / 10 正常',
      tone: 'bad',
      say: '升级到坏版本 v3：每份重建都换了新 IP，脚本没更新名单导致 0 / 10；且它也没检查 v3 的 /ready 一直返 503。',
    },
    poweroff: {
      nodes: [
        { name: 'node-1', ok: true, pods: ['notes-1 (.20)'], tag: '只装了 1 份' },
        { name: 'node-2', ok: true, pods: ['notes-2 (.79)'], tag: '只装了 1 份' },
        { name: 'node-3', ok: false, pods: ['SSH 超时退出'], tag: '已断电' },
      ],
      want: 'exit=1（停在半成品，重跑也失败）',
      access: 'endpoints.txt 只有 2 行：2 / 10',
      tone: 'bad',
      say: '部署到第 3 份时 node-3 断电：SSH 超时退出，留下 2 份半成品，重跑又撞上已存在，只能人工收拾。',
    },
  },
  k8s: {
    init: {
      nodes: [
        { name: 'node-1 (控制面+节点)', ok: true, pods: ['3 份 v2 (1/1)'], tag: 'Ready' },
        { name: 'node-2', ok: true, pods: ['4 份 v2 (1/1)'], tag: 'Ready' },
        { name: 'node-3', ok: true, pods: ['3 份 v2 (1/1)'], tag: 'Ready' },
      ],
      want: '期望 replicas=10，现有 10/10',
      access: 'Service http://notes/：10 后端就绪',
      tone: 'ok',
      say: 'kubectl apply -f notes.yaml：三台节点分好 3、4、3 共 10 份，Service 按标签自动收集全部就绪地址。',
    },
    rerun: {
      nodes: [
        { name: 'node-1 (控制面+节点)', ok: true, pods: ['3 份 v2 (1/1)'], tag: '无变化' },
        { name: 'node-2', ok: true, pods: ['4 份 v2 (1/1)'], tag: '无变化' },
        { name: 'node-3', ok: true, pods: ['3 份 v2 (1/1)'], tag: '无变化' },
      ],
      want: 'unchanged（现状已符合期望）',
      access: 'Service http://notes/：零抖动',
      tone: 'ok',
      say: '再跑一次 kubectl apply：控制面比对发现现状与文件一致，返回 unchanged，不影响任何运行中的副本。',
    },
    kill: {
      nodes: [
        { name: 'node-1 (控制面+节点)', ok: true, pods: ['3 份 v2 (1/1)'], tag: '无变化' },
        { name: 'node-2', ok: true, pods: ['w8b8q 1s 原地重启', '其余 3 份正常'], tag: 'RESTARTS=1' },
        { name: 'node-3', ok: true, pods: ['3 份 v2 (1/1)'], tag: '无变化' },
      ],
      want: 'kubelet 本地拉起，退出码 137',
      access: 'Service http://notes/：Pod 名与 IP 不变',
      tone: 'ok',
      say: '强杀 node-2 上 w8b8q 的进程：本地 kubelet 在 1 秒内原地重启容器，无需调度器介入，Pod 名字不变。',
    },
    upgrade: {
      nodes: [
        { name: 'node-1 (控制面+节点)', ok: true, pods: ['旧 v2 正常运行', '新 v3 (0/1 拦截)'], tag: '保底 8 份旧' },
        { name: 'node-2', ok: true, pods: ['旧 v2 正常运行', '新 v3 (0/1 拦截)'], tag: '新 5 份未就绪' },
        { name: 'node-3', ok: true, pods: ['旧 v2 正常运行', '新 v3 (0/1 拦截)'], tag: '停止继续替换' },
      ],
      want: '旧 8/8 就绪 + 新 0/5 未就绪，暂停发布',
      access: 'curl http://notes/ 50 次：50 / 50 返回 200',
      tone: 'ok',
      say: '升级到坏版本 v3：5 份新副本通不过 /ready 探针，滚动自动停住，留住 8 份旧副本，50 次请求全 200，可一键回滚。',
    },
    poweroff: {
      nodes: [
        { name: 'node-1 (控制面+节点)', ok: true, pods: ['原有 3 份 + 新补 2 份', '共 5 份 (1/1)'], tag: 'Ready' },
        { name: 'node-2', ok: true, pods: ['原有 4 份 + 新补 1 份', '共 5 份 (1/1)'], tag: 'Ready' },
        { name: 'node-3', ok: false, pods: ['旧 3 份 Terminating'], tag: 'NotReady' },
      ],
      want: '48s 判失联 → 5m49s 在别处补齐 3 份',
      access: '可用 7/10 → 恢复 10/10（不是搬家是重建）',
      tone: 'warn',
      say: 'node-3 断电：48 秒判 NotReady（7/10），再等 300 秒默认容忍后，在 node-1/2 新建 3 份回到 10/10；node-3 开机后也不会自动搬回。',
    },
  },
};

export const init = () => ({ mode: 'script', ev: 'init' });
export function view(s) {
  const m = STATE[s.mode] ? s.mode : 'script';
  const e = STATE[m][s.ev] ? s.ev : 'init';
  return { mode: m, ev: e, ...STATE[m][e] };
}

export default function mount(host, ctx = {}) {
  css('why-orchestrate', '.fig-why-orchestrate.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-why-orchestrate.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-why-orchestrate.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}');
  let s = init();
  const f = frame(host, 'why-orchestrate', { label: '命令式脚本与控制循环在四种故障下的对比', render: draw, onSay: ctx.onSay });

  f.seg('方式', [
    ['script', '命令式脚本'],
    ['k8s', '控制循环 (K8s)'],
  ], 'script', (m) => {
    s.mode = m;
    f.say(view(s).say);
    draw();
  });

  f.seg('场景', [
    ['init', '首次部署'],
    ['rerun', '重跑'],
    ['kill', '杀进程'],
    ['upgrade', '坏版本 v3'],
    ['poweroff', 'node-3 断电'],
  ], 'init', (ev) => {
    s.ev = ev;
    f.say(view(s).say);
    draw();
    f.anim(f.svg.querySelector('[data-hot]'), [{ opacity: 0.3 }, { opacity: 1 }], { duration: 380 });
  });

  function toneColor(t) {
    return t === 'bad' ? 'var(--bad)' : (t === 'warn' ? 'var(--warn)' : 'var(--ok)');
  }

  function draw() {
    const N = !f.wide, W = f.W, v = view(s);
    const tc = toneColor(v.tone);
    let o = '';

    // 顶部总览栏
    const headH = N ? 76 : 58;
    o += `<rect x="1" y="6" width="${W - 2}" height="${headH}" fill="var(--shoal)" stroke="${tc}" stroke-width="1.6" data-hot/>`;
    o += txt(12, 26, s.mode === 'script' ? '命令式脚本：按步骤执行一次就退出' : 'Kubernetes 控制循环：持续把现状推向期望', 't', { f: 'var(--ink)', w: 600 });
    if (N) {
      o += txt(12, 48, v.want, 's', { f: tc });
      o += txt(12, 68, v.access, 's', { f: 'var(--ink-2)' });
    } else {
      o += txt(12, 48, v.want, 's', { f: tc });
      o += txt(W - 12, 48, v.access, 's', { a: 'end', f: 'var(--ink)' });
    }

    if (N) {
      let y = headH + 18;
      v.nodes.forEach((nd) => {
        const lineCount = nd.pods.length;
        const h = 42 + lineCount * 20 + 12;
        const stroke = !nd.ok ? 'var(--bad)' : (v.tone === 'bad' ? 'var(--ink-3)' : 'var(--route)');
        o += `<rect x="1" y="${y}" width="${W - 2}" height="${h}" fill="${nd.ok ? 'var(--sea)' : 'var(--shoal)'}" stroke="${stroke}"${nd.ok ? '' : ' stroke-dasharray="5 4"'}/>`;
        o += txt(12, y + 22, nd.name, 't', { f: nd.ok ? 'var(--ink)' : 'var(--bad)', w: 600 });
        o += txt(W - 12, y + 22, nd.tag, 's', { a: 'end', f: nd.ok ? 'var(--ink-2)' : 'var(--bad)' });
        nd.pods.forEach((p, idx) => {
          const isBad = p.includes('STOPPED') || p.includes('冲突') || p.includes('超时') || p.includes('拦截') || p.includes('Terminating');
          o += txt(16, y + 46 + idx * 20, `· ${p}`, 's', { f: isBad ? 'var(--warn)' : 'var(--ink)' });
        });
        y += h + 10;
      });
      f.draw(o, y + 4);
    } else {
      const gap = 18, cw = (W - gap * 2) / 3, ny = headH + 22, nH = 148;
      v.nodes.forEach((nd, i) => {
        const x = i * (cw + gap);
        const stroke = !nd.ok ? 'var(--bad)' : 'var(--ink-3)';
        o += `<rect x="${x + 1}" y="${ny}" width="${cw - 2}" height="${nH}" fill="${nd.ok ? 'var(--sea)' : 'var(--shoal)'}" stroke="${stroke}" stroke-width="${!nd.ok ? 1.8 : 1}"${nd.ok ? '' : ' stroke-dasharray="5 4"'}/>`;
        o += txt(x + 14, ny + 24, nd.name, 't', { f: nd.ok ? 'var(--ink)' : 'var(--bad)', w: 600 });
        o += txt(x + cw - 14, ny + 24, nd.tag, 's', { a: 'end', f: nd.ok ? 'var(--ink-2)' : 'var(--bad)' });
        o += `<line x1="${x + 12}" y1="${ny + 36}" x2="${x + cw - 12}" y2="${ny + 36}" stroke="var(--rule)"/>`;
        nd.pods.forEach((p, idx) => {
          const isBad = p.includes('STOPPED') || p.includes('冲突') || p.includes('超时') || p.includes('拦截') || p.includes('Terminating');
          o += txt(x + 14, ny + 60 + idx * 22, `· ${p}`, 's', { f: isBad ? 'var(--warn)' : 'var(--ink)' });
        });
      });
      f.draw(o, ny + nH + 12);
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
