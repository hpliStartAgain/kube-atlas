// 单容器探针教学模型；探测采样、终止与重启分别推进。
import { h, oneOf, opsOf, legend } from './core.js';
import { lessonDiagram, lessonFrameOf, lessonLegend } from './journey.js';
const ACCEPT = (op) => ['pass', 'fail', 'gate:pass', 'gate:fail', 'restart'].includes(op);
const DEFAULT = { probe: 'readiness', failure: 3, success: 1, startup: false, policy: 'Always', ops: [] };

export function probesModel(input = {}) {
  const p = { ...DEFAULT, ...input };
  let running = true,
    ready = p.probe === 'liveness' && !p.startup;
  let started = !p.startup && p.probe !== 'startup';
  let failures = 0,
    successes = 0,
    gateFailures = 0,
    restarts = 0,
    bad = -1;
  let last = '选一次成功或失败，看看这次探测怎样改变状态';
  const history = [];
  const reject = (i) => {
    if (bad < 0) bad = i;
  };
  p.ops.forEach((op, i) => {
    if (bad >= 0) return;
    if (!ACCEPT(op)) {
      reject(i);
      return;
    }
    const gated = p.startup && p.probe !== 'startup' && !started;
    if (op === 'restart') {
      if (running || p.policy !== 'Always') {
        reject(i);
        return;
      }
      running = true;
      started = !p.startup && p.probe !== 'startup';
      ready = p.probe === 'liveness' && started;
      failures = 0;
      successes = 0;
      gateFailures = 0;
      restarts += 1;
      last = '重启等待已结束，新容器开始运行，探针计数清零';
    } else if (op.startsWith('gate:')) {
      if (!running || !gated) {
        reject(i);
        return;
      }
      if (op === 'gate:pass') {
        started = true;
        gateFailures = 0;
        ready = p.probe === 'liveness';
        last = 'startup 已成功，后续探针可以开始运行';
      } else {
        gateFailures += 1;
        last = `startup 连续失败 ${gateFailures}/${p.failure}`;
        if (gateFailures >= p.failure) {
          running = false;
          ready = false;
          last += '：终止容器';
        }
      }
    } else {
      if (!running || gated || (p.probe === 'startup' && started)) {
        reject(i);
        return;
      }
      if (op === 'pass') {
        failures = 0;
        successes += 1;
        if (p.probe === 'readiness' && successes >= p.success) ready = true;
        if (p.probe === 'startup') {
          started = true;
          ready = true;
        }
        last = `${p.probe} 连续成功 ${successes} 次${p.probe === 'startup' ? '：启动完成，停止此探针' : ''}`;
      } else {
        successes = 0;
        failures += 1;
        last = `${p.probe} 连续失败 ${failures}/${p.failure}`;
        if (failures >= p.failure) {
          ready = false;
          if (p.probe !== 'readiness') {
            running = false;
            last += '：终止容器';
          } else last += '：Ready=False，进程继续运行';
        }
      }
    }
    history.push({ op, running, ready, started, failures, successes, restarts });
  });
  const gated = p.startup && p.probe !== 'startup' && !started;
  return {
    running,
    ready,
    started,
    failures,
    successes,
    gateFailures,
    restarts,
    gated,
    bad,
    last,
    history,
    endpoint: running && ready,
    direct: running,
    restartPending: !running && p.policy === 'Always',
  };
}

export function probesLessonFrame(index, item) {
  const r = (k, label, value, tone = 'blue') => ({ k, label, value, tone });
  const counts = [2, 1, 0, 2];
  const frames = counts.map((ready, i) => ({
    values: { probe: 'readiness', ops: i === 1 || i === 2 ? ['pass', 'fail', 'fail', 'fail'] : ['pass'] },
    caption: `这一步实测查到，两个后端就绪数为 ${ready}/2。可调模型只看 web-a，合成采样次数不代表现场探针次数。图中显示的是这一步的 EndpointSlice 和请求采样。`,
    readouts: [
      r('pods', '两个容器', 'web-a / web-b：Running；restarts 0', 'green'),
      r('ready', 'EndpointSlice 就绪数', `${ready} / 2`, ready ? 'green' : 'amber'),
      r('request', '经 Service 请求', ready ? 'atlas-web-b' : 'rc=1（失败）', ready ? 'green' : 'red'),
      ...(i === 1
        ? [r('direct', '直连 web-a:8080', 'atlas-web-a', 'green')]
        : i === 2
          ? [r('direct', '两个 Pod 的直连', 'atlas-web-a / atlas-web-b', 'green')]
          : []),
    ],
  }));
  frames.push({
    values: { probe: 'liveness', failure: 1, policy: 'Always', ops: ['fail'] },
    caption:
      '本步命令让 crash-demo 自行 exit 1，未配置 liveness 探针。图中采用退出后进入重启退避的教学分支，控件用 liveness 触发终止来对照机制，这并非本步命令中的退出原因。',
    readouts: [
      r('cause', '本步退出原因', 'sleep 5 后 exit 1（自行退出）'),
      r('restart', 'restartPolicy / 重启次数', 'Always；restartCount 随时间递增', 'amber'),
      r('phase', '本步状态范围', 'running 与 waiting(CrashLoopBackOff) 交替', 'amber'),
      r('delay', '教学退避序列', '约 10s、20s、40s……上限 300s'),
    ],
  });
  return lessonFrameOf(index, item, 'probes', frames);
}

function draw(R, variant) {
  if (R.projected && R.frame?.schematic) return lessonDiagram(R, variant);
  const m = R.state,
    p = R.params,
    g = R.kit(variant),
    wide = variant === 'w';
  const kids = [];
  const gate = wide ? [12, 70, 200, 84] : [15, 12, 280, 62];
  const probe = wide ? [270, 70, 220, 84] : [15, 108, 280, 84];
  const process = wide ? [600, 15, 248, 84] : [15, 244, 130, 76];
  const service = wide ? [600, 145, 248, 84] : [165, 244, 130, 76];
  kids.push(
    g.box(...gate, {
      title: '启动门控',
      sub: m.started ? '已解除' : '等待 startup',
      tone: m.started ? 'green' : 'amber',
    })
  );
  kids.push(
    g.box(...probe, {
      title: p.probe,
      sub: [
        m.gated ? '暂停采样' : `失败 ${m.failures} / ${p.failure}`,
        p.probe === 'readiness' ? '结果改变 Ready' : '失败达阈值则终止',
      ],
      tone: m.gated ? 'gray' : 'blue',
    })
  );
  kids.push(
    g.box(...process, {
      title: '容器进程',
      sub: m.running ? 'Running' : 'Terminated',
      tone: m.running ? 'green' : 'red',
    })
  );
  kids.push(
    g.box(...service, {
      title: 'Service 后端',
      sub: m.endpoint ? 'Ready · 可选' : '未 Ready · 不选',
      tone: m.endpoint ? 'green' : 'amber',
    })
  );
  kids.push(g.arrow(wide ? 'M212 112H266' : 'M155 74v30', 'control'));
  kids.push(
    g.arrow(wide ? 'M490 112H544V57H596' : 'M155 192V218H80V240', p.probe === 'readiness' ? 'view' : 'control')
  );
  kids.push(
    g.arrow(
      wide ? 'M490 112H544V187H596' : 'M155 192V218H230V240',
      p.probe === 'readiness' ? 'control' : 'view'
    )
  );
  kids.push(
    g.text(
      wide ? 14 : 15,
      wide ? 244 : 350,
      `直连：${m.direct ? '可响应' : '进程已退出'} · 重启 ${m.restarts} 次`,
      { cls: 'ka-model-t-sub' }
    )
  );
  return g.root(
    wide ? 860 : 310,
    wide ? 264 : 374,
    `${m.last}；直连${m.direct ? '可响应' : '失败'}；Service 后端${m.endpoint ? '可选' : '不可选'}`,
    kids
  );
}

export default {
  lessonFrame: probesLessonFrame,
  kind: 'probes',
  ids: ['probes'],
  title: '探针怎样影响进程和请求',
  defaults: () => ({ ...DEFAULT, ops: [] }),
  schema: () => ({
    probe: oneOf('readiness', 'liveness', 'startup'),
    failure: oneOf(1, 3, 5),
    success: oneOf(1, 2, 3),
    startup: oneOf(false, true),
    policy: oneOf('Always', 'Never'),
    ops: opsOf(ACCEPT, 24),
  }),
  check(item, values) {
    const p = { ...DEFAULT, ...values };
    return (
      (p.probe === 'readiness' || p.success === 1) &&
      !(p.probe === 'startup' && p.startup) &&
      probesModel(p).bad < 0
    );
  },
  adjust(p) {
    return {
      ...p,
      success: p.probe === 'readiness' ? p.success : 1,
      startup: p.probe === 'startup' ? false : p.startup,
      ops: [],
    };
  },
  compute: probesModel,
  op(op, p, m) {
    if (op === 'pop')
      return p.ops.length
        ? { params: { ...p, ops: p.ops.slice(0, -1) }, text: '已回退到上一次采样' }
        : { error: '还没有采样可回退' };
    if (!ACCEPT(op)) return null;
    if (p.ops.length >= 24) return { error: '已记满 24 步，先回退或还原再试' };
    const next = { ...p, ops: [...p.ops, op] },
      n = probesModel(next);
    return n.bad < 0
      ? { params: next, text: n.last }
      : {
          error: !m.running
            ? '容器已终止。如果设为 Always，可以继续推进重启等待'
            : m.gated
              ? 'startup 还没成功，先运行启动探针'
              : '这一步还不能执行这个操作',
        };
  },
  render(R) {
    const p = R.params,
      m = R.state;
    return {
      wide: draw(R, 'w'),
      narrow: draw(R, 'n'),
      legend: R.projected
        ? lessonLegend()
        : legend([
            { line: 'control', text: '探针控制' },
            { line: 'view', text: '独立状态读数' },
            { tone: 'green', text: '成立' },
            { tone: 'amber', text: '等待或未就绪' },
          ]),
      controls: [
        h(
          'div',
          { class: 'ka-model-acts' },
          R.act(m.gated ? 'gate:pass' : 'pass', m.gated ? 'startup 成功一次' : '探测成功一次', {
            primary: true,
          }),
          R.act(m.gated ? 'gate:fail' : 'fail', m.gated ? 'startup 失败一次' : '探测失败一次'),
          R.act('restart', '推进重启等待', { disabled: !m.restartPending }),
          R.act('pop', '回退一步', { disabled: !p.ops.length })
        ),
        R.seg(
          'probe',
          '探针类别（更改会清空本轮已记录步骤）',
          ['readiness', 'liveness', 'startup'].map((v) => ({ v, t: v }))
        ),
        R.seg(
          'failure',
          '连续失败阈值',
          [1, 3, 5].map((v) => ({ v, t: `${v} 次` }))
        ),
        R.seg(
          'success',
          'readiness 连续成功阈值',
          [1, 2, 3].map((v) => ({ v, t: `${v} 次` })),
          { disabled: p.probe !== 'readiness' }
        ),
        R.seg(
          'startup',
          '先等 startup 成功',
          [
            { v: false, t: '关闭' },
            { v: true, t: '开启' },
          ],
          { disabled: p.probe === 'startup' }
        ),
        R.seg('policy', 'restartPolicy', [
          { v: 'Always', t: 'Always' },
          { v: 'Never', t: 'Never' },
        ]),
      ],
      readouts: [
        { k: 'last', label: '最近一步', value: m.last, tone: 'blue' },
        {
          k: 'process',
          label: '进程 / restartCount',
          value: `${m.running ? 'Running' : 'Terminated'} / ${m.restarts}`,
          tone: m.running ? 'green' : 'red',
        },
        {
          k: 'access',
          label: '直连 / Service 后端资格',
          value: `${m.direct ? '可响应' : '失败'} / ${m.endpoint ? 'Ready' : '未 Ready'}`,
          tone: m.endpoint ? 'green' : 'amber',
        },
        {
          k: 'streak',
          label: '当前连续成功 / 失败',
          value: `${m.successes} / ${m.failures}；startup 失败 ${m.gateFailures}`,
        },
      ],
      boundary:
        '这里只设一个容器和一种被测探针，没有配置 readiness 时，启动完成就视为 Ready。每步代表一次已完成的采样，省略 initialDelay、周期、宽限期与端点传播延迟。Always 需要手动推进到退避结束，Never 则保持终止。模型假设进程运行时始终响应直连，Service 按默认条件筛选就绪后端。',
    };
  },
};
