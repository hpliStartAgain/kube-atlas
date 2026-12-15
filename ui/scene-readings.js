// SPDX-License-Identifier: MIT
// Each rule reads one command's output. Evidence contains the exact source spans.
// Missing or unfamiliar output has a neutral result, never a guessed state.
const unique = (values) => [...new Set(values)];
const fmt = (value) => String(Number(Number(value).toFixed(3)));
const range = (values, suffix = '') => {
  const n = values.map(Number);
  const low = Math.min(...n),
    high = Math.max(...n);
  return `${fmt(low)}${low === high ? '' : `–${fmt(high)}`}${suffix}`;
};
function reader(output) {
  const evidence = [];
  return {
    output,
    evidence,
    take(re, group = 1) {
      const m = re.exec(output);
      if (!m) return null;
      evidence.push(m[0]);
      return m[group] ?? m[0];
    },
    all(re, group = 1) {
      return [...output.matchAll(re)].map((m) => {
        evidence.push(m[0]);
        return m[group] ?? m[0];
      });
    },
    rows(re) {
      return [...output.matchAll(re)].map((m) => {
        evidence.push(m[0]);
        return m;
      });
    },
    json() {
      try {
        const v = JSON.parse(output);
        evidence.push(output);
        return v;
      } catch {}
      const m = output.match(/\{[^\n]*\}/);
      if (!m) return null;
      try {
        const v = JSON.parse(m[0]);
        evidence.push(m[0]);
        return v;
      } catch {
        return null;
      }
    },
    done(chip, lines = [], health = 'unknown') {
      return chip && evidence.length ? { chip, lines, health, evidence: [...evidence], matched: true } : null;
    },
  };
}
function codes(r) {
  const raw = r.take(/^\s*((?:\d{3}\s+)*\d{3})\s*$/);
  if (!raw) return null;
  const values = raw.trim().split(/\s+/),
    ok = values.filter((v) => v === '200').length;
  return r.done(
    `200：${ok}/${values.length}`,
    [`HTTP ${unique(values).join(' / ')}`],
    ok === values.length ? 'pass' : 'fail'
  );
}
function http(r) {
  const m = r.rows(/^(\d{3})(?:\s+([\d.]+))?$/gm).at(-1);
  if (!m) return null;
  return r.done(
    `HTTP ${m[1]}`,
    [m[1] === '000' ? '这次请求未拿到 HTTP 状态码' : `这次响应：${m[1]}`, m[2] ? `耗时 ${m[2]} s` : ''].filter(
      Boolean
    ),
    m[1] === '000' || Number(m[1]) >= 400 ? 'fail' : 'pass'
  );
}
function pods(r, restart = false) {
  if (r.take(/^No resources found[^\n]*$/m, 0)) return r.done('未列出 Pod', ['本次查询没有匹配的 Pod']);
  const ns = /^NAMESPACE\s/m.test(r.output);
  const rows = r.output
    .split('\n')
    .map((line) => ({ line, c: line.trim().split(/\s+/) }))
    .filter(({ c }) => /^\d+\/\d+$/.test(c[ns ? 2 : 1] ?? ''));
  if (!rows.length) return null;
  rows.forEach(({ line }) => r.evidence.push(line));
  const ready = rows.filter(({ c }) => {
    const [a, b] = c[ns ? 2 : 1].split('/');
    return Number(a) === Number(b);
  }).length;
  const states = unique(rows.map(({ c }) => c[ns ? 3 : 2]));
  const counts = rows.map(({ c }) => Number(c[ns ? 4 : 3]));
  const sum = counts.reduce((a, b) => a + b, 0);
  return r.done(
    restart ? `重启 ${sum} 次` : `${ready}/${rows.length} 就绪`,
    [`状态：${states.join(' / ')}`, `重启次数：${counts.join(' / ')}`],
    ready < rows.length ? 'fail' : 'unknown'
  );
}
function resources(r, field, unit, label) {
  const rows = r.rows(/^([^\s]+)\s+(\d+)m\s+(\d+)Mi\s*$/gm);
  if (!rows.length) return null;
  const values = rows.map((m) => m[field]);
  return r.done(`${range(values, unit)}`, [`${label}：${values.map((n) => n + unit).join(' / ')}`]);
}
function metric(r, label, unit = 's') {
  const values = r.all(/^\{\} => ([\d.]+) @\[\d+\]$/gm);
  if (!values.length) return null;
  return r.done(`${label} ${values[0]}${unit}`, [`${label}：${values[0]} ${unit}`]);
}
function scalar(r, label, unit = '') {
  const v = r.take(/^([\d.]+)\s*$/);
  return v === null ? null : r.done(`${label} ${v}${unit}`, [`${label}：${v}${unit ? ' ' + unit : ''}`]);
}
function events(
  r,
  failRe,
  failText,
  successRe = /\bStarted\b[^\n]*Started container[^\n]*/m,
  successText = '容器已启动'
) {
  const ok = r.take(successRe, 0);
  if (ok)
    return r.done(successText, [
      successText,
      r.output.includes('Warning') ? '这份事件记录也保留了较早的 Warning' : '本次事件已读',
    ]);
  const bad = r.take(failRe, 0);
  return bad ? r.done(failText, [failText], 'fail') : null;
}
function versionHttp(r, key, label) {
  const code = r.take(/^(\d{3})$/m),
    version = r.take(new RegExp(`^${key}:\\s*(\\S+)`, 'm'));
  return code && version
    ? r.done(`HTTP ${code}`, [`${label} ${version}`], Number(code) >= 400 ? 'fail' : 'pass')
    : null;
}
function queue(r, key, label, other) {
  const v = r.json();
  if (!v || !Number.isFinite(v[key])) return null;
  return r.done(`${label} ${v[key]}`, [
    `${label}：${v[key]}`,
    ...other.filter(([k]) => Number.isFinite(v[k])).map(([k, n]) => `${n}：${v[k]}`),
  ]);
}
const rules = {
  'api-storm': {
    'svc-errors': codes,
    kubectl: (r) => {
      if (r.take(/TooManyRequests/, 0)) return r.done('请求被拒', ['TooManyRequests'], 'fail');
      const n = r.all(/^node-\d+\s+(Ready)\s/gm);
      return n.length ? r.done(`${n.length} 节点 Ready`, ['节点列表已返回']) : null;
    },
    'api-metrics': (r, index) => {
      const pod = r.take(/resource="pods"[^\n]*=> ([\d.]+)/),
        v = r.all(/^\{\} => ([\d.]+) @\[\d+\]$/gm);
      if (!pod || v.length !== 2) return null;
      return index === 2
        ? r.done(`p99 ${v[1]}s`, [`etcd p99：${v[1]} s`])
        : r.done(
            `LIST ${pod}/s`,
            [`Pod LIST：${pod}/s`, `API 429：${v[0]}/s`, `etcd p99：${v[1]} s`],
            Number(v[0]) > 0 ? 'fail' : 'unknown'
          );
    },
    'audit-ua': (r) => {
      const n = r.take(/^\s*(\d+) node-telemetry\/[^\n]+/m);
      if (n) return r.done(`${n} 次 LIST`, ['客户端：node-telemetry']);
      const names = r.all(/^\s*\d+ (kube-controller-manager|kube-scheduler|kubectl|coredns)\//gm);
      return names.length ? r.done('遥测未进前列', [`本次前列：${unique(names).join('、')}`]) : null;
    },
    dns: (r) => {
      const values = r.all(/^status: (\w+)$/gm);
      if (!values.length) return null;
      const failed = values.filter((v) => v !== 'NOERROR').length;
      return r.done(
        failed ? `SERVFAIL ×${failed}` : `NOERROR ×${values.length}`,
        [unique(values).join(' / ')],
        failed ? 'fail' : 'pass'
      );
    },
    'coredns-log': (r) => {
      if (r.take(/starting server with unsynced Kubernetes API/, 0))
        return r.done('尚未同步', ['日志：unsynced Kubernetes API'], 'fail');
      const run = r.take(/^[^\n]+\sRunning\s+coredns\s[^\n]*$/m, 0);
      return run ? r.done('容器 Running', ['本次输出未列出近期日志']) : null;
    },
    'change-log': (r) => {
      const revert = r.take(/^(\w+)\s+(\d{2}:\d{2})[^\n]*Revert[^\n]*node-telemetry[^\n]*/m, 2);
      if (revert) return r.done(`${revert} 回退`, ['变更：回退 node-telemetry']);
      const enable = r.take(/^\w+\s+(\d{2}:\d{2})[^\n]*enable node-telemetry[^\n]*/m);
      return enable ? r.done(`${enable} 启用`, ['变更：启用 node-telemetry']) : null;
    },
  },
  'missing-rule': {
    nodes: (r) => {
      const states = r.all(/^node-\S+\s+(True|Unknown)\s/gm);
      if (!states.length) return null;
      const n = states.filter((v) => v === 'Unknown').length;
      return r.done(
        n ? `Unknown ×${n}` : `True ×${states.length}`,
        [`就绪条件：${unique(states).join(' / ')}`],
        n ? 'fail' : 'unknown'
      );
    },
    'ip-route': (r) => {
      const via = r.take(/^default via (\S+) dev (\S+)/m),
        dev = r.take(/^default via \S+ dev (\S+)/m);
      return via && dev ? r.done(`默认走 ${dev}`, [`默认网关：${via}`, `路由表：main`]) : null;
    },
    'ip-rule': (r) => {
      const tables = r.all(/^\d+:\s+from[^\n]*lookup (\S+)$/gm);
      if (!tables.length) return null;
      return r.done(
        tables.includes('local') ? '有 local 规则' : '未列出 local',
        [`查表顺序：${tables.join(' → ')}`],
        tables.includes('local') ? 'unknown' : 'fail'
      );
    },
    'route-get': (r) => {
      const dev = r.take(/\bdev (\S+)/),
        table = r.take(/\btable (\S+)/);
      return dev
        ? r.done(
            `发往 ${dev}`,
            [table ? `命中 ${table} 表` : '本次结果未标出 table local'],
            table === 'local' ? 'unknown' : 'fail'
          )
        : null;
    },
    journal: (r) => {
      const t = r.take(/(\d{2}:\d{2}:\d{2})[^\n]*Starting Network Configuration/m);
      return t ? r.done(`${t} 重启`, ['记录：systemd-networkd 启动']) : null;
    },
    'networkd-conf': (r) => {
      const no = r.take(/^ManageForeignRoutingPolicyRules=(no)$/m);
      if (no) return r.done('保留外来规则', ['ManageForeignRoutingPolicyRules=no']);
      const commented = r.take(/^#ManageForeignRoutingPolicyRules=(yes)$/m);
      return commented ? r.done('仅有默认注释', ['#ManageForeignRoutingPolicyRules=yes；本行是注释']) : null;
    },
    business: http,
  },
  'dns-delay': {
    latency: (r) => {
      const v = r.all(/^\d{2}:\d{2}:\d{2} ([\d.]+)$/gm);
      if (!v.length) return null;
      return r.done(`${v.reduce((a, b) => (Number(a) > Number(b) ? a : b))}s`, [
        `这组慢样本：${v.join(' / ')} s`,
      ]);
    },
    coredns: (r) => {
      const v = r.all(/^\{\} => ([\d.]+) @\[\d+\]$/gm);
      return v.length === 2 ? r.done(`p99 ${v[0]}s`, [`CoreDNS p99：${v[0]} s`, `SERVFAIL：${v[1]}/s`]) : null;
    },
    resolv: (r) => {
      const nd = r.take(/options ndots:(\d+)/),
        ns = r.take(/^nameserver (\S+)/m);
      return nd && ns ? r.done(`ndots:${nd}`, [`nameserver：${ns}`]) : null;
    },
    conntrack: (r) => {
      const rows = r.rows(/^insert_failed=([\d ]+(?:insert_failed=[\d ]+)+)$/gm);
      if (rows.length !== 2) return null;
      const sums = rows.map((m) =>
        [...m[0].matchAll(/insert_failed=(\d+)/g)].reduce((n, a) => n + Number(a[1]), 0)
      );
      const delta = sums[1] - sums[0];
      if (delta < 0) return null;
      return r.done(`插入失败 +${delta}`, [`两次节点计数之差：${delta}`], delta > 0 ? 'fail' : 'unknown');
    },
    tcpdump: (r) => {
      const qs = r.rows(/(\d+)\+ (A|AAAA)\?/g),
        answers = r.all(/(\d+)\*-/g);
      if (!qs.length) return null;
      const kinds = unique(answers.map((id) => qs.find((m) => m[1] === id)?.[2]).filter(Boolean));
      return r.done(`${kinds.join('/') || '未见'} 应答`, [
        `发出的查询：${unique(qs.map((m) => m[2])).join(' / ')}`,
        `本次捕获的应答类型：${kinds.join(' / ') || '无'}`,
      ]);
    },
    kernel: (r) => {
      const v = r.take(/^(\d+\.\d+\.\d+-\S+)$/m);
      return v ? r.done(v, [`内核：${v}`]) : null;
    },
  },
  'cpu-latency': {
    p99: (r) => {
      const v = r.all(/^\{\} => ([\d.]+) @\[\d+\]$/gm);
      return v.length === 2 ? r.done(`p99 ${v[0]}s`, [`p99：${v[0]} s`, `p50：${v[1]} s`]) : null;
    },
    top: (r) => resources(r, 2, 'm', '各 Pod CPU'),
    'cpu-stat': (r) => {
      const quota = r.take(/^(\d+)\n\d+\n/),
        period = r.take(/^\d+\n(\d+)\n/),
        p = r.all(/^nr_periods (\d+)$/gm),
        n = r.all(/^nr_throttled (\d+)$/gm);
      if (!quota || !period || p.length !== 2 || n.length !== 2 || Number(n[1]) < Number(n[0])) return null;
      const delta = Number(n[1]) - Number(n[0]);
      return r.done(`限流 +${delta}`, [
        `quota / period：${quota} / ${period} μs`,
        `${Number(p[1]) - Number(p[0])} 个周期，限流增加 ${delta} 次`,
      ]);
    },
    kernel: (r) => {
      const version = r.take(/^(\S+)\n\d+\s*$/),
        cpus = r.take(/^\S+\n(\d+)\s*$/);
      return version && cpus ? r.done(`${cpus} 个 CPU`, [`内核：${version}`]) : null;
    },
    threads: (r) => scalar(r, '线程'),
    gc: (r) => {
      const v = r.all(/Pause Young[^\n]* ([\d.]+)ms$/gm);
      return v.length ? r.done(`GC ≤${fmt(Math.max(...v))}ms`, [`这组暂停：${v.join(' / ')} ms`]) : null;
    },
  },
  'priority-chain': {
    write: codes,
    ingesters: (r) => {
      const ready = r.take(/^ingester\s+(\d+\/\d+)\s/m),
        pending = r.take(/^([\d]+)\s*$/m);
      return ready && pending ? r.done(`${ready} 就绪`, [`Pending：${pending}`]) : null;
    },
    events: (r) => {
      const n = r.all(/^(metrics)\s+\S+\s+Normal\s+Preempted[^\n]+$/gm);
      return n.length ? r.done(`${n.length} 条抢占事件`, ['事件类型：Preempted；时间见记录']) : null;
    },
    prio: (r) => {
      const rows = r.rows(/^(metrics|tenant-b)\s+\S+\s+\S+\s+(\d+)\s+\S+\s+(Running|Pending)$/gm);
      if (!rows.length) return null;
      return r.done(`prio ${unique(rows.map((m) => m[2])).join('/')}`, [
        `命名空间：${unique(rows.map((m) => m[1])).join(' / ')}`,
        `阶段：${unique(rows.map((m) => m[3])).join(' / ')}`,
      ]);
    },
    pc: (r) => {
      const m = r.rows(/^(\S+)\s+(\d+)\s+true\s+\S+\s+(\S+)$/gm)[0];
      return m ? r.done(`默认 ${m[1]}`, [`VALUE ${m[2]}`, `抢占策略：${m[3]}`]) : null;
    },
    capacity: (r) => {
      const v = r.all(/^\s*memory\s+\S+\s+\((\d+)%\)/gm);
      return v.length ? r.done(`请求 ${range(v, '%')}`, [`节点内存请求占比：${v.join(' / ')}%`]) : null;
    },
  },
  'service-selector': {
    pods: (r, index) => {
      if (index !== 3 && index !== 4) {
        const rows = r.rows(/^web-([ab])\s+(\d+\/\d+)\s+(\S+)\s+(\d+)[^\n]*\s(app=[\w.-]+)$/gm);
        return rows.length
          ? r.done(
              unique(rows.map((m) => m[5])).join(' / '),
              rows.map((m) => `web-${m[1]}：${m[5]} · ${m[2]} ${m[3]}`)
            )
          : null;
      }
      const name = index === 4 ? 'web-b' : 'web-a';
      const m = r.rows(
        new RegExp(`^${name}\\s+(\\d+/\\d+)\\s+(\\S+)\\s+(\\d+)[^\\n]*\\s(app=[\\w.-]+)$`, 'gm')
      )[0];
      return m ? r.done(m[4], [`${m[1]} Ready · ${m[2]}`, `重启 ${m[3]} 次`]) : null;
    },
    svc: (r) => {
      const label = r.take(/^Selector:\s*(\S+)$/m),
        port = r.take(/^TargetPort:\s*(\S+)$/m);
      return label ? r.done(label, [port ? `TargetPort ${port}` : '选择条件已读'].filter(Boolean)) : null;
    },
    slice: (r) => {
      const m = r.rows(/^atlas-web-\S+\s+IPv4\s+(\S+)\s+(\S+)\s+\S+$/gm)[0];
      if (!m) return null;
      return r.done(
        m[2] === '<unset>' ? '端点为空' : `${m[2].split(',').length} 个端点`,
        [m[2] === '<unset>' ? 'ENDPOINTS <unset>' : `端口 ${m[1]}；地址 ${m[2]}`],
        m[2] === '<unset>' ? 'fail' : 'unknown'
      );
    },
    direct: (r, index) => {
      const replies = r.all(/^(atlas-web-[ab])$/gm);
      if (!replies.length) return null;
      if (index !== 3 && index !== 4)
        return r.done(
          `${replies.length} 个后端响应`,
          replies.map((reply) => `返回 ${reply}`),
          'pass'
        );
      const target = index === 4 ? 'atlas-web-b' : 'atlas-web-a';
      return replies.includes(target) ? r.done('直连有响应', [`返回 ${target}`], 'pass') : null;
    },
    request: (r) => {
      const code = r.take(/curl: \((\d+)\)/);
      if (code) return r.done(`连接失败 (${code})`, ['本次请求没有建立连接'], 'fail');
      const reply = r.take(/^(atlas-web-[ab])$/m);
      return reply ? r.done('收到响应', [`返回 ${reply}`], 'pass') : null;
    },
  },
  'pending-fit': {
    pods: (r) => pods(r),
    describe: (r) => {
      const ok = r.take(/Normal\s+Scheduled[^\n]*Successfully assigned[^\n]*/m, 0);
      if (ok) return r.done('已分配节点', ['Scheduled']);
      const mem = r.take(/Insufficient memory/, 0),
        taint = r.take(/untolerated taint \{[^}]+\}/, 0);
      return mem && taint ? r.done('内存 / 污点', [mem, taint], 'fail') : null;
    },
    top: (r) => {
      const rows = r.rows(/^(node-\S+)\s+\d+m\s+\d+%\s+\d+Mi\s+(\d+)%$/gm);
      return rows.length
        ? r.done(
            `内存 ${range(
              rows.map((m) => m[2]),
              '%'
            )}`,
            ['通用节点实际内存使用；不是 requests']
          )
        : null;
    },
    alloc: (r) => {
      const m = r.rows(/^\s*memory\s+(\d+Mi)\s+\((\d+)%\)\s+(\d+Mi)\s+\((\d+)%\)/gm)[0];
      return m ? r.done(`已请求 ${m[2]}%`, [`requests ${m[1]}；limits ${m[3]}（${m[4]}%）`]) : null;
    },
    spec: (r) => {
      const v = r.json();
      return typeof v?.requests?.memory === 'string' &&
        /^\d+(?:Mi|Gi)$/.test(v.requests.memory) &&
        typeof v?.limits?.memory === 'string' &&
        /^\d+(?:Mi|Gi)$/.test(v.limits.memory)
        ? r.done(`申请 ${v.requests.memory}`, [
            `内存上限：${v.limits.memory}`,
            `CPU requests：${v.requests.cpu}`,
          ])
        : null;
    },
    usage: (r) => {
      const v = r.take(/^\{\} => (\d+) @\[\d+\]$/m);
      return v ? r.done(`峰值 ${fmt(Number(v) / 1048576)}MiB`, [`7 天窗口峰值：${v} B`]) : null;
    },
    queue: (r) =>
      queue(r, 'pending_jobs', '待处理', [
        ['workers_busy', '忙碌 worker'],
        ['oldest_job_age_s', '最老任务等待秒数'],
      ]),
  },
  'probe-loop': {
    pods: (r) => pods(r, true),
    describe: (r) => {
      const ready = r.take(/^\s*Ready:\s*(True|False)$/m),
        restarts = r.take(/^\s*Restart Count:\s*(\d+)$/m);
      return ready && restarts
        ? r.done(
            `Ready ${ready}`,
            [
              `重启 ${restarts} 次`,
              r.take(/Exit Code:\s*(\d+)/) ? `上次退出码 ${r.take(/Exit Code:\s*(\d+)/)}` : '未列出上次终止',
            ],
            ready === 'False' ? 'fail' : 'unknown'
          )
        : null;
    },
    'logs-prev': (r) => {
      const time = r.take(/price cache ready in ([\d.]+s)/);
      if (time)
        return r.done(`预热 ${time}`, [
          r.take(/http server listening on (:\d+)/)
            ? `监听 ${r.take(/http server listening on (:\d+)/)}`
            : '预热日志已读',
        ]);
      const pc = r.all(/price cache (\d+)%/g),
        signal = r.take(/received (SIGTERM)/);
      return pc.length && signal ? r.done(`到 ${pc.at(-1)}% 被终止`, [`日志收到 ${signal}`], 'fail') : null;
    },
    'probe-spec': (r) => {
      const value = r.take(/^startup=(.*)$/m);
      if (value === null) return null;
      if (!value) return r.done('未设 startup', ['startup 为空；liveness 配置另列']);
      try {
        const v = JSON.parse(value);
        return Number.isFinite(v.failureThreshold) && Number.isFinite(v.periodSeconds)
          ? r.done('已设 startup', [
              `failureThreshold ${v.failureThreshold} × periodSeconds ${v.periodSeconds} s`,
            ])
          : null;
      } catch {
        return null;
      }
    },
    mem: (r) => resources(r, 3, 'Mi', '各 Pod 内存'),
    migrate: (r) => {
      const v = r.take(/^schema version (\d+)$/m),
        t = r.take(/applied \S+ \(([\d.]+s)\)/);
      return v && t ? r.done(`schema ${v}`, [`迁移耗时 ${t}`]) : null;
    },
    business: http,
  },
  'oom-restart': {
    pods: (r) => pods(r, true),
    describe: (r) => {
      const reason = r.take(/^\s*Reason:\s*(\S+)$/m),
        exit = r.take(/^\s*Exit Code:\s*(\d+)$/m);
      if (reason && exit) return r.done(reason, [`上次退出码 ${exit}`], 'fail');
      const none = r.take(/^Last State:\s*(<none>)$/m),
        n = r.take(/^Restart Count:\s*(\d+)$/m);
      return none && n ? r.done(`重启 ${n} 次`, ['Last State <none>']) : null;
    },
    top: (r) => resources(r, 3, 'Mi', '各 Pod 内存'),
    memevents: (r) => {
      const limit = r.take(/^(\d+)\n/),
        kill = r.take(/^oom_kill (\d+)$/m);
      return limit && kill
        ? r.done(`oom_kill ${kill}`, [`memory.max ${limit} B`], Number(kill) > 0 ? 'fail' : 'unknown')
        : null;
    },
    dmesg: (r) => {
      const n = r.take(/^count=(\d+)$/m);
      return n
        ? r.done(`${n} 条 OOM 记录`, ['本次日志查询范围内的计数'], Number(n) > 0 ? 'fail' : 'unknown')
        : null;
    },
    config: (r) => {
      const n = r.take(/^(\d+)\n/),
        peak = r.take(/^\{\} => (\d+) @\[\d+\]$/m);
      return n && peak ? r.done(`并发 ${n}`, [`单任务峰值 ${fmt(Number(peak) / 1048576)} MiB`]) : null;
    },
    stats: (r) =>
      queue(r, 'queue', '排队', [
        ['done_last_hour', '上一小时完成'],
        ['failed_last_hour', '上一小时失败'],
      ]),
  },
  'pull-fail': {
    pods: (r) => pods(r),
    events: (r) => events(r, /no match for platform in manifest/, '镜像不含所需平台'),
    'nodes-arch': (r) => {
      const v = r.all(/^node-\S+\s+Ready\s+\S+\s+\S+\s+\S+\s+(amd64|arm64)\s/gm);
      return v.length ? r.done(unique(v).join(' / '), ['节点架构标签已读']) : null;
    },
    manifest: (r) => {
      const p = r.all(/^\s*Platform:\s*(\S+)$/gm);
      return p.length
        ? r.done(p.filter((v) => v !== 'unknown/unknown').join(' / ') || '未列出运行平台', [
            `清单平台：${unique(p).join(' / ')}`,
          ])
        : null;
    },
    crictl: (r) => {
      const miss = r.take(/no match for platform in manifest/, 0),
        ok = r.take(/Image is up to date/, 0);
      return miss && ok
        ? r.done('业务镜像拉取失败', ['业务镜像：platform 不匹配', '对照镜像：已是最新'], 'fail')
        : null;
    },
    business: http,
  },
  'cni-fail': {
    pods: (r) => pods(r),
    events: (r) => events(r, /no IP addresses available/, '地址池无可用 IP'),
    'ipam-files': (r) => {
      const n = r.take(/^(\d+)$/m),
        subnet = r.take(/"subnet":"([^"]+)"/);
      return n && subnet
        ? r.done(`目录项 ${n}`, [
            `配置子网：${subnet}`,
            '总数含辅助文件。只数以 IP 地址命名的文件，才能得到地址记录数。',
          ])
        : null;
    },
    sandboxes: (r) => {
      const ok = r.take(/^runtime: (ok)$/m),
        ids = r.all(/^([a-f\d]{13})\s+/gm);
      return ok && ids.length
        ? r.done(`${ids.length} 个 Sandbox`, [
            `runtime: ok；状态 ${unique(r.all(/\s(Ready|NotReady)\s/g)).join(' / ')}`,
          ])
        : null;
    },
    'leak-diff': (r) => {
      const absent = r.take(/^\s*(\d+) absent no-api-ip$/m),
        present = r.take(/^\s*(\d+) present api-ip$/m);
      if (absent)
        return r.done(`${absent} 条待复核`, [
          '本次没查到对应沙箱和 Pod IP。间隔一段时间再查，排除正在创建或删除的沙箱。',
        ]);
      return present ? r.done(`已匹配 ${present} 条`, ['运行时查到了沙箱，API 也列出了对应的 Pod IP。']) : null;
    },
    business: (r) => queue(r, 'pending', '积压', [['workers', 'worker 数']]),
  },
  'pvc-pending': {
    pod: (r) => pods(r),
    events: (r) => {
      if (r.take(/No resources found in cache namespace\./, 0))
        return r.done('本次未列出事件', ['cache 命名空间；不据此推定工作负载健康']);
      return r.take(/volume node affinity conflict/, 0)
        ? r.done('卷的节点亲和冲突', ['调度事件：volume node affinity conflict'], 'fail')
        : null;
    },
    pvc: (r) => {
      const m = r.rows(/^report-cache-data\s+(\S+)\s+\S+\s+(\S+)\s+RWO\s+(\S+)/gm)[0];
      return m ? r.done(`${m[1]} ${m[2]}`, [`StorageClass：${m[3]}`]) : null;
    },
    pv: (r) => {
      const v = r.json(),
        terms = v?.nodeSelectorTerms;
      const expressions = terms
        ?.flatMap((t) => t.matchExpressions ?? [])
        .filter((x) => x.key === 'topology.kubernetes.io/zone');
      const zones = expressions?.flatMap((x) => x.values ?? []);
      return zones?.length && zones.every((v) => typeof v === 'string')
        ? r.done(zones.join(' / '), ['PV 要求的可用区'])
        : null;
    },
    sc: (r) => {
      const rows = r.rows(/^(fast-ssd(?:-wffc)?)\s+\S+\s+(Immediate|WaitForFirstConsumer)$/gm);
      return rows.length
        ? r.done(
            `${rows.length} 种绑定模式`,
            rows.map((m) => `${m[1]}：${m[2]}`)
          )
        : null;
    },
    nodes: (r) => {
      const zones = r.all(/^node-\S+\s+Ready\s+\S+\s+\S+\s+\S+\s+(zone-\w+)\s+\S+$/gm);
      return zones.length ? r.done(unique(zones).join(' / '), ['节点可用区标签已读']) : null;
    },
    business: http,
  },
  'disk-pressure': {
    node: (r) => {
      const v = r.take(/^\s*DiskPressure\s+(True|False)\s/m);
      return v ? r.done(`压力 ${v}`, ['节点磁盘压力条件'], v === 'True' ? 'fail' : 'unknown') : null;
    },
    evictions: (r) => {
      if (r.take(/^No resources found in render namespace\./m, 0))
        return r.done('本次未列出驱逐', ['render 命名空间事件已读']);
      const n = r.all(/^\S+\s+Warning\s+(Evicted)\s/gm);
      return n.length
        ? r.done(
            `${n.length} 条驱逐事件`,
            [r.take(/resource: (ephemeral-storage)/) ? '资源字段：ephemeral-storage' : '驱逐事件已读'],
            'fail'
          )
        : null;
    },
    df: (r) => {
      const m = r.rows(/^\/dev\/\S+\s+(\S+)\s+(\S+)\s+(\S+)\s+(\d+)%\s+\/var$/gm)[0];
      return m ? r.done(`/var ${m[4]}%`, [`已用 ${m[2]}；可用 ${m[3]}`]) : null;
    },
    du: (r) => {
      const v = r.take(/^(\S+)\s+\/var\/lib\/containerd\/io.containerd.snapshotter.v1.overlayfs$/m);
      return v ? r.done(`快照层 ${v}`, ['overlayfs 快照目录用量']) : null;
    },
    stats: (r) => {
      const m = r.rows(/^\S+\s+pdf-render\s+\S+\s+\S+\s+(\S+)\s+(\d+)$/gm)[0];
      return m ? r.done(`可写层 ${m[1]}`, [`INODES ${m[2]}`]) : null;
    },
    tmp: (r) => {
      const n = r.take(/^(\d+)\n/),
        size = r.take(/^(\S+)\s+\/tmp$/m);
      return n && size ? r.done(`/tmp ${size}`, [`文件数 ${n}`]) : null;
    },
    business: (r) => scalar(r, '失败率'),
  },
  'rollout-stuck': {
    status: (r) => {
      if (r.take(/successfully rolled out/, 0))
        return r.done('发布已完成', ['rollout status：successfully rolled out']);
      return r.take(/exceeded its progress deadline/, 0)
        ? r.done('发布进度超时', ['rollout status：exceeded its progress deadline'], 'fail')
        : null;
    },
    rs: (r) => {
      const rows = r.rows(/^(web-\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\S+$/gm);
      if (rows.length !== 2) return null;
      const newer = rows.at(-1);
      return r.done(
        `新副本 ${newer[4]}/${newer[3]} 就绪`,
        [`旧集合：${rows[0][4]}/${rows[0][3]} 就绪`, `新集合期望：${newer[2]}`],
        newer[4] !== newer[3] ? 'fail' : 'unknown'
      );
    },
    cond: (r) => {
      const m = r.rows(/^Progressing=(True|False) (\S+)$/gm)[0];
      return m ? r.done(`进度 ${m[1]}`, [m[2]], m[1] === 'False' ? 'fail' : 'unknown') : null;
    },
    newpod: (r) => {
      const code = r.take(/Readiness probe failed:[^\n]*statuscode: (\d+)/);
      return code
        ? r.done(`HTTP ${code}`, ['Readiness probe 的 HTTP 状态码'], 'fail')
        : events(r, /$a/, '', /Normal\s+Started[^\n]*Started container/m, '容器已启动');
    },
    logs: (r) => {
      const count = r.take(/msg="feature flags loaded"[^\n]*count=(\d+)/);
      if (count) return r.done(`已载入 ${count} 个开关`, ['日志：feature flags loaded']);
      return r.take(/open \/etc\/web\/features.yaml: no such file or directory/, 0)
        ? r.done('缺少 features.yaml', ['日志：no such file or directory'], 'fail')
        : null;
    },
    cm: (r) => {
      try {
        const keys = JSON.parse(r.output);
        if (!Array.isArray(keys) || !keys.every((v) => typeof v === 'string')) return null;
        r.evidence.push(r.output);
        return r.done(`${keys.length} 个配置键`, keys);
      } catch {
        return null;
      }
    },
    business: (r) => versionHttp(r, 'x-version', '页面版本'),
  },
  'policy-deny': {
    'app-logs': (r) => {
      if (r.take(/msg="redis connected"/, 0)) return r.done('Redis 已连接', ['应用日志：redis connected']);
      return r.take(/lookup redis\.shop\.svc\.cluster\.local[^\n]*i\/o timeout/, 0)
        ? r.done('解析 Redis 超时', ['应用日志：lookup 超时'], 'fail')
        : null;
    },
    netpol: (r) => {
      const names = r.all(/^(allow-\S+|default-deny-egress)\s+\S+\s+\S+$/gm);
      return names.length ? r.done(`${names.length} 条策略`, names) : null;
    },
    policy: (r) => {
      const port = r.take(/To Port:\s*(\S+)/),
        selector = r.take(/PodSelector:\s*(app=cart)/);
      return port && selector
        ? r.done(`放行 ${port}`, [
            `目标：${r.take(/PodSelector:\s*(app=redis)/) ?? '未读到'}`,
            `作用于 ${selector}`,
          ])
        : null;
    },
    dns: (r) => {
      const timeout = r.take(/connection timed out; no servers could be reached/, 0),
        answers = r.all(/^Name:\s*(redis\.shop\.svc\.cluster\.local)$/gm);
      return timeout
        ? r.done('cart 解析超时', [`另一路读到 ${answers.length} 次应答`], 'fail')
        : answers.length
          ? r.done(`${answers.length} 次解析应答`, [`${answers.length} 次查询列出 redis 名称`], 'pass')
          : null;
    },
    direct: (r) => {
      const port = r.take(/\((?:\d+\.){3}\d+:(\d+)\) open/);
      return port ? r.done(`${port} 端口 open`, ['cart 到这次直连目标的 TCP 端口可达'], 'pass') : null;
    },
    business: http,
  },
  'mount-fail': {
    pods: (r) => pods(r),
    events: (r) =>
      events(
        r,
        /Multi-Attach error[^\n]*Volume is already used by pod/,
        '卷被另一 Pod 使用',
        /SuccessfulAttachVolume[^\n]*Attach succeeded[^\n]*/m,
        '卷已挂接'
      ),
    pvc: (r) => {
      const m = r.rows(/^wiki-data\s+(Bound)\s+\S+\s+(\S+)\s+(RWO)\s+\S+/gm)[0];
      return m ? r.done(`${m[3]} · ${m[2]}`, [`PVC ${m[1]}`]) : null;
    },
    va: (r) => {
      const m = r.rows(/^pvc-\S+\s+(\S+)\s+(true|false)$/gm)[0];
      return m ? r.done(`挂接 ${m[1]}`, [`ATTACHED ${m[2]}`]) : null;
    },
    strategy: (r) => {
      const n = r.take(/^(\d+) \{/),
        type = r.take(/"type":"(RollingUpdate|Recreate)"/);
      return n && type
        ? r.done(type === 'RollingUpdate' ? '滚动更新' : '重建发布', [`副本数 ${n}；策略 ${type}`])
        : null;
    },
    business: (r) => versionHttp(r, 'x-wiki-version', 'Wiki 版本'),
  },
  'cri-timeout': {
    pod: (r) => pods(r),
    events: (r) => {
      if (r.take(/Normal\s+Started[^\n]*Started container/m, 0))
        return r.done('容器已启动', [
          r.take(/Warning\s+Failed[^\n]*/m, 0) ? '同份记录还保留了较早的 Failed 事件' : 'Started 事件已读',
        ]);
      const timeout = r.take(/context deadline exceeded/, 0),
        reserved = r.take(/failed to reserve container name/, 0);
      return timeout
        ? r.done(
            reserved ? '超时 / 名字占用' : '调用超时',
            [timeout, ...(reserved ? ['重试时名字已保留'] : [])],
            'fail'
          )
        : null;
    },
    'containerd-log': (r) => {
      const rows = r.rows(/^.*time="([^"]+)"[^\n]*Attempt:(\d+),[^\n]*$/gm);
      if (!rows.length) return null;
      const attempt = Math.max(...rows.map((m) => Number(m[2]))),
        selected = rows.filter((m) => Number(m[2]) === attempt);
      const start = selected.find((m) => m[0].includes('for container')),
        end = selected.find((m) => m[0].includes('returns container id'));
      if (!start || !end) return null;
      const seconds = (Date.parse(end[1]) - Date.parse(start[1])) / 1000;
      if (seconds < 0 || !Number.isFinite(seconds)) return null;
      return r.done(`约 ${seconds.toFixed(1)}s`, [
        `Attempt ${attempt}`,
        `服务端创建用时约 ${seconds.toFixed(1)} s；慢的原因还不能从这份日志确定`,
      ]);
    },
    crictl: (r) => {
      const rows = r.rows(/^\S+\s+\S+\s+[^\n]*?\s(Created|Running)\s+report-api\s+(\d+)\s+\S+$/gm);
      if (!rows.length) return null;
      const newest = rows.reduce((a, b) => (Number(a[2]) > Number(b[2]) ? a : b));
      return r.done(`Attempt ${newest[2]}`, [`容器状态：${newest[1]}`, `本次共列出 ${rows.length} 个实例`]);
    },
    latency: (r) => {
      const total = r.take(/^kubelet_runtime_operations_duration_seconds_count\{[^\n]+\} (\d+)$/m),
        under = r.take(/^kubelet_runtime_operations_duration_seconds_bucket\{[^\n]*le="10"\} (\d+)$/m),
        errors = r.take(/^kubelet_runtime_operations_errors_total\{[^\n]+\} (\d+)$/m);
      if (!total || !under || !errors) return null;
      const slow = Number(total) - Number(under);
      return slow >= 0
        ? r.done(`超 10s：${slow} 次`, [`累计调用 ${total} 次`, `累计错误 ${errors} 次；不是新增错误数`])
        : null;
    },
    'node-pods': (r) => pods(r),
    iostat: (r) => {
      const m = r.rows(/^nvme0n1\s+(.*)$/gm)[0];
      if (!m) return null;
      const cols = m[1].trim().split(/\s+/);
      if (cols.length !== 15 || cols.some((v) => !Number.isFinite(Number(v)))) return null;
      return r.done(`I/O ${cols[14]}%`, [
        `当前 r_await ${cols[8]} ms；w_await ${cols[9]} ms`,
        '这一刻的采样不能回溯慢调用发生时的磁盘状态',
      ]);
    },
    business: (r) => scalar(r, 'p95', 's'),
  },
};
export const readingCoverage = Object.freeze(
  Object.fromEntries(Object.entries(rules).map(([id, probes]) => [id, Object.freeze(Object.keys(probes))]))
);
export function sceneReading(itemId, probeId, output, index = null) {
  if (typeof output !== 'string' || !output.trim())
    return {
      chip: '已读取',
      lines: ['这份输出没有可提取的读数，请查看原始结果。'],
      health: 'unknown',
      evidence: [],
      matched: false,
    };
  const r = reader(output);
  const rule =
    Object.hasOwn(rules, itemId) && Object.hasOwn(rules[itemId], probeId) ? rules[itemId][probeId] : null;
  const value = rule?.(r, index);
  return (
    value ?? {
      chip: '已读取',
      lines: ['请在原始结果中核对这项检查。'],
      health: 'unknown',
      evidence: [],
      matched: false,
    }
  );
}
