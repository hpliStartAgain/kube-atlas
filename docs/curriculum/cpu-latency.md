<a id="cpu-用量不高尾延迟却很高"></a>

# CPU 只用了三成，p99 为什么快到 2 秒？

## 现场问题

search-api 迁到 64 核的新机型后，p99 延迟在 1.5 至 2 秒之间来回波动，p50 约 18 ms。每个 Pod 的 CPU 用量约 0.6 核，limit 是 2 核。同一个镜像在旧的 16 核机型上延迟正常。

影响：搜索接口约 1% 的请求超过前端 1 秒的超时，用户看到「搜索失败，请重试」。

<details>
<summary>看案情提要</summary>

search-api 迁到 64 核新机型后，p99 涨到近 2 秒，每个 Pod 的 CPU 却只用了 limit 的三成。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/cpu-latency) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

<a id="查询-search-api-的延迟分位数"></a>

### 查 search-api 的延迟分位数

```bash
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(http_server_request_duration_seconds_bucket{service="search-api"}[5m])))'
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.50, sum by (le) (rate(http_server_request_duration_seconds_bucket{service="search-api"}[5m])))'
```

<details>
<summary>看检查线索</summary>

两段结果分别是 5 分钟窗口内的 p99 和 p50，单位为秒，@ 后是采样时刻。比较两者的差距以及前后窗口的变化，可分清较慢请求与典型请求是否一起变慢。分位数没有标出具体请求，等待发生在哪一段还需请求追踪或同期运行指标。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
{} => 1.91 @[1797315000]
{} => 0.018 @[1797315000]
```

</details>

<a id="查看-pod-的-cpu-使用量"></a>

### 看 Pod 的 CPU 用量

```bash
kubectl top pod -n search -l app=search-api
```

<details>
<summary>看检查线索</summary>

CPU(cores) 里的 m 是千分之一核，可换算后与场景给定的 CPU limit 比较。这里是采样窗口的用量，不能看出每个配额周期内有没有突发耗尽，核查限流需要另读 cpu.stat。前后若出现不同 Pod 名，也要分开记录，不能把它们当作同一容器的连续采样。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME                         CPU(cores)   MEMORY(bytes)
search-api-6c8d7f9b5-2kq7x   612m         1480Mi
search-api-6c8d7f9b5-h4w9z   588m         1452Mi
search-api-6c8d7f9b5-x7m2p   634m         1497Mi
```

</details>

<a id="在节点上读取容器的配额与-60-秒内的限流计数"></a>

### 读容器配额和 60 秒内的限流计数

```bash
C=$(find /sys/fs/cgroup/cpu,cpuacct/kubepods -maxdepth 3 -type d -name "$(crictl ps -q --name search-api | head -1)*"); cat $C/cpu.cfs_quota_us $C/cpu.cfs_period_us; grep -E 'nr_|throttled' $C/cpu.stat; sleep 60; grep -E 'nr_|throttled' $C/cpu.stat
```

<details>
<summary>看检查线索</summary>

前两行分别是配额和周期，单位都是微秒，相除得到可用核数。每次执行内部的两组 cpu.stat 相隔 60 秒，用 nr\_throttled 增量除以 nr\_periods 增量，得到发生限流的周期占比。throttled\_time 的单位是纳秒，不能直接当成某条请求的等待时长，跨重启或更换 cgroup 的计数也不能相减。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
200000
100000
nr_periods 4821106
nr_throttled 2209433
throttled_time 418226551730912
nr_periods 4821706
nr_throttled 2209724
throttled_time 418231892117004
```

</details>

<a id="查看节点内核与-cpu-数"></a>

### 看节点内核和 CPU 数

```bash
uname -r; nproc
```

<details>
<summary>看检查线索</summary>

第一行是内核构建版本，第二行是当前执行环境可用的 CPU 数。判断是否包含相关修复，要另核对发行版补丁和构建记录，不能只按版本号新旧排序。两组读数之间若更换过节点，还需确认比较的是同类环境。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
4.18.0-80.el8.x86_64
64
```

</details>

<a id="查看应用进程的线程数"></a>

### 看应用进程的线程数

```bash
ps -o nlwp= -p $(pgrep -f search-api | head -1)
```

<details>
<summary>看检查线索</summary>

这个数是所选进程的线程总数，包含正在运行和休眠的线程。线程多不等于它们同时占用 CPU，也看不出实际分布在哪些核上，核查负载形态还需线程状态与调度记录。pgrep 只取第一个匹配进程，比较前先确认选中的是应用进程。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
212
```

</details>

<a id="查看最近的-gc-停顿"></a>

### 看最近几次 GC 停顿

```bash
kubectl exec -n search search-api-6c8d7f9b5-2kq7x -- sh -c "grep 'Pause Young' /var/log/app/gc.log | tail -3"
```

<details>
<summary>看检查线索</summary>

每行末尾的 ms 是一次 Young GC 停顿时长，先按日志时间定位，再换成与请求耗时相同的单位比较。这里只取最近 3 条 Young GC 记录，短停顿不能排除窗口之外的 GC 或其他应用等待。要判断某次慢请求是否受它影响，还需同一进程、同一时段的完整记录。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
[2026-12-15T14:08:51.204+0800][info][gc] GC(4180) Pause Young (Normal) (G1 Evacuation Pause) 611M->187M(1536M) 7.912ms
[2026-12-15T14:09:22.877+0800][info][gc] GC(4181) Pause Young (Normal) (G1 Evacuation Pause) 615M->189M(1536M) 6.405ms
[2026-12-15T14:09:54.013+0800][info][gc] GC(4182) Pause Young (Normal) (G1 Evacuation Pause) 612M->188M(1536M) 8.137ms
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 内核 CFS 带宽控制回归
2. 应用代码或 GC 退化
3. 同节点其他 Pod 抢占 CPU
4. CPU limit 设得偏低

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 把 limit 提高到 4 核

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl -n search set resources deployment search-api --limits=cpu=4
```

</details>

2. 逐台升级到含修复的内核

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
# 逐台进行（演练模拟），每次一台
kubectl cordon node-c
kubectl drain node-c --ignore-daemonsets --delete-emptydir-data --timeout=10m
# 带外：安装 4.18.0-147.2.1.el8_1 或更新的内核，重启后确认 uname -r
kubectl uncordon node-c
```

</details>

3. 去掉 search-api 的 CPU limit

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
kubectl -n search patch deployment search-api --type=json -p '[{"op":"remove","path":"/spec/template/spec/containers/0/resources/limits/cpu"}]'
```

</details>

4. 副本数从 3 扩到 6

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
kubectl -n search scale deployment search-api --replicas=6
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 内核 CFS 带宽控制回归（成立）：60 秒内 600 个周期中有 291 个限流，低平均用量与较旧内核的组合，使历史 CFS 回归值得优先核查。本案给定线程在较多 CPU 上短暂运行后休眠，采用原作者已定位的配额片过期机制。现场还需核对实际补丁、线程调度与周期内突发，仅凭线程数和版本号不能完成归因。
- 应用代码或 GC 退化（不成立）：给出的三次 Young GC 停顿约 6 至 8 ms，没有展示能直接解释秒级尾延迟的长停顿。同一镜像换机型后变慢，也支持查运行环境。但少量 GC 日志排除不了其他 GC、代码等待或不同负载，仍需对上慢请求时段的完整记录。
- 同节点其他 Pod 抢占 CPU（不成立）：nr\_throttled 表示本 cgroup 的带宽限流，不是邻居抢占造成的可运行等待计数，因此单靠邻居争用解释不了这个读数。两种等待可以并存，节点竞争也可能改变负载时序。若要判断邻居影响，需同窗口的节点负载、可运行等待和本 cgroup 配额记录。
- CPU limit 设得偏低（不成立）：约 0.6 核是采样均值，不能排除某个 100 ms 周期里突发耗尽 2 核配额。把低均值当成容量足够的证明并不成立。本案选择历史内核回归，依据的是给定工作负载与修复机制，现场应补周期内用量和同负载对照，再判断 limit 是否合理。

### 处置说明

- 把 limit 提高到 4 核（不采用）：提高到 4 核可能缓解周期内的配额不足，也会提高允许的突发上限，并可能占用更多命名空间配额。它不会移除本案采用的历史过期逻辑，实际效果要在同负载下比较限流和请求延迟。作为升级前的临时措施时，应评估容量与回调条件。
- 逐台升级到含修复的内核（有效）：本案给定内核缺少移除配额片过期逻辑的修复，因此升级到包含该补丁的内核是针对机制的处置。实际先核对发行版补丁记录，一次一台迁移，并在相近请求负载下比较限流周期增量与业务延迟。提高 limit 可作为经过容量评估的临时缓解，不能代替升级效果验证。
- 去掉 search-api 的 CPU limit（不采用）：移除容器自身的 CPU limit 可避开这一层配额限制，但祖先 cgroup 仍可能有限制，节点争用也不会消失。QoS 是否变化取决于其他资源设置，突发用量还可能影响同节点服务。团队采用无 CPU limit 的策略且有资源隔离与监控时，再评估这个选项。
- 副本数从 3 扩到 6（不采用）：更多副本可能分摊请求，降低单 Pod 的周期内突发，从而改善限流，效果不能预先断言。但新增副本不会移除节点的历史配额片过期逻辑，也会增加基础资源开销。本案要处理给定的内核机制，扩容可否缓解需要用负载分配和前后指标另行验证。

### 证据解释

**查 search-api 的延迟分位数**：两段结果分别是 5 分钟窗口内的 p99 和 p50，单位为秒，@ 后是采样时刻。比较两者的差距以及前后窗口的变化，可分清较慢请求与典型请求是否一起变慢。分位数没有标出具体请求，等待发生在哪一段还需请求追踪或同期运行指标。

**看 Pod 的 CPU 用量**：CPU(cores) 里的 m 是千分之一核，可换算后与场景给定的 CPU limit 比较。这里是采样窗口的用量，不能看出每个配额周期内有没有突发耗尽，核查限流需要另读 cpu.stat。前后若出现不同 Pod 名，也要分开记录，不能把它们当作同一容器的连续采样。

**读容器配额和 60 秒内的限流计数**：前两行分别是配额和周期，单位都是微秒，相除得到可用核数。每次执行内部的两组 cpu.stat 相隔 60 秒，用 nr\_throttled 增量除以 nr\_periods 增量，得到发生限流的周期占比。throttled\_time 的单位是纳秒，不能直接当成某条请求的等待时长，跨重启或更换 cgroup 的计数也不能相减。

**看节点内核和 CPU 数**：第一行是内核构建版本，第二行是当前执行环境可用的 CPU 数。判断是否包含相关修复，要另核对发行版补丁和构建记录，不能只按版本号新旧排序。两组读数之间若更换过节点，还需确认比较的是同类环境。

**看应用进程的线程数**：这个数是所选进程的线程总数，包含正在运行和休眠的线程。线程多不等于它们同时占用 CPU，也看不出实际分布在哪些核上，核查负载形态还需线程状态与调度记录。pgrep 只取第一个匹配进程，比较前先确认选中的是应用进程。

**看最近几次 GC 停顿**：每行末尾的 ms 是一次 Young GC 停顿时长，先按日志时间定位，再换成与请求耗时相同的单位比较。这里只取最近 3 条 Young GC 记录，短停顿不能排除窗口之外的 GC 或其他应用等待。要判断某次慢请求是否受它影响，还需同一进程、同一时段的完整记录。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：本案采用 Linux 4.18 引入、由提交 512ac999d275 定位的 CFS 带宽回归，并给定节点缺少修复提交 de53fd7aedb1。短任务分散到较多 CPU 时，残留配额片在周期末过期，可能使可用配额被浪费。低均值、高限流与这个机制相符，但这些现象本身不能排除正常突发或其他等待。

**机制**：CFS 带宽控制以 period 为周期发放 quota。本案配额 200 ms、周期 100 ms，相当于 2 核。CPU 从全局配额按片领取，原文使用默认 5 ms 的配额片。线程休眠时返还多余部分，但可保留 1 ms，历史过期逻辑会使这部分残留在周期末失效。原文定位的修复删除了每 CPU 配额片的过期逻辑。

读数中，60 秒经过 600 个周期，其中 291 个限流，比例约为 48.5%。kubectl top 的每 Pod 约 0.6 核只是均值，仍可能藏着周期内突发。内核为 4.18.0-80.el8，线程数为 212，可用 CPU 数为 64。线程主要短暂计算后休眠、分散到这些 CPU，是本案采用的负载设定，线程计数和 nproc 不能证明调度分布。原作者用专门程序和内核二分定位了回归，现场要核对补丁并做同负载对照，不能只据版本号套用。

给定的修复后样本来自 4.18.0-147.2.1.el8\_1，60 秒的 600 个周期中有 5 个限流，约 0.8%，p99 从 1.91 秒降到 42 ms。新 cgroup 的累计计数不能与旧 cgroup 相减，只能各自在 60 秒内求增量。平均 CPU 用量和线程数接近，并不能证明请求量、任务组合、所在节点完全相同，升级效果仍需在这些条件可比时判断。

最近三条 Young GC 日志各为毫秒级，不能直接对应秒级的尾延迟，也不能排除未展示的 GC 或其他应用等待。前后停顿略有变化，不足以证明是限流减少造成的。应按同一进程、同一窗口，把慢请求、GC、限流和可运行等待关联起来。

**预防**：用同窗口的 nr\_throttled、nr\_periods 增量观察限流比例，同时看请求延迟和周期内突发，避免只看 CPU 均值。节点基线应登记实际补丁。迁到高核数机型之前，用代表性线程负载比较调度分布与限流，再评估 limit、线程并发或容量。

**边界与反例**：高限流不等于内核回归，低平均用量也不能排除配额偏紧。确认补丁已包含修复后，应继续核对突发负载、祖先 cgroup 限制和调度等待。扩副本或提高 limit 可能缓解，效果取决于实际负载。cgroup v2 的配额在 cpu.max，cpu.stat 使用 nr\_periods、nr\_throttled 和 throttled\_usec，单位与本案 v1 字段不能混用。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 请求 | 同一时间窗的尾延迟 |
| 应用线程 | 线程跑在哪些 CPU 上 |
| cgroup CPU 配额 | 配额和周期各是多少 |
| CFS 调度器 | 限流和可运行等待怎么分 |
| 节点内核 | 发行版回移了哪些补丁 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：看 Pod 的 CPU 用量、读容器配额和 60 秒内的限流计数、看节点内核和 CPU 数。处置生效后重新检查：读容器配额和 60 秒内的限流计数、查 search-api 的延迟分位数。

<a id="在节点上读取容器的配额与-60-秒内的限流计数-1"></a>

### 读容器配额和 60 秒内的限流计数

```bash
C=$(find /sys/fs/cgroup/cpu,cpuacct/kubepods -maxdepth 3 -type d -name "$(crictl ps -q --name search-api | head -1)*"); cat $C/cpu.cfs_quota_us $C/cpu.cfs_period_us; grep -E 'nr_|throttled' $C/cpu.stat; sleep 60; grep -E 'nr_|throttled' $C/cpu.stat
```

<details>
<summary>看修复后输出与读法</summary>

```text
200000
100000
nr_periods 18350
nr_throttled 141
throttled_time 2513004981
nr_periods 18950
nr_throttled 146
throttled_time 2598117650
```

前两行分别是配额和周期，单位都是微秒，相除得到可用核数。每次执行内部的两组 cpu.stat 相隔 60 秒，用 nr\_throttled 增量除以 nr\_periods 增量，得到发生限流的周期占比。throttled\_time 的单位是纳秒，不能直接当成某条请求的等待时长，跨重启或更换 cgroup 的计数也不能相减。

</details>

<a id="查询-search-api-的延迟分位数-1"></a>

### 查 search-api 的延迟分位数

```bash
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(http_server_request_duration_seconds_bucket{service="search-api"}[5m])))'
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.50, sum by (le) (rate(http_server_request_duration_seconds_bucket{service="search-api"}[5m])))'
```

<details>
<summary>看修复后输出与读法</summary>

```text
{} => 0.042 @[1797327600]
{} => 0.016 @[1797327600]
```

两段结果分别是 5 分钟窗口内的 p99 和 p50，单位为秒，@ 后是采样时刻。比较两者的差距以及前后窗口的变化，可分清较慢请求与典型请求是否一起变慢。分位数没有标出具体请求，等待发生在哪一段还需请求追踪或同期运行指标。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

<a id="查看-pod-的-cpu-使用量-1"></a>

### 看 Pod 的 CPU 用量

```bash
kubectl top pod -n search -l app=search-api
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                         CPU(cores)   MEMORY(bytes)
search-api-6c8d7f9b5-8wq4c   603m         1466Mi
search-api-6c8d7f9b5-m2v9d   597m         1471Mi
search-api-6c8d7f9b5-t5k1n   621m         1489Mi
```

CPU(cores) 里的 m 是千分之一核，可换算后与场景给定的 CPU limit 比较。这里是采样窗口的用量，不能看出每个配额周期内有没有突发耗尽，核查限流需要另读 cpu.stat。前后若出现不同 Pod 名，也要分开记录，不能把它们当作同一容器的连续采样。

</details>

<a id="查看节点内核与-cpu-数-1"></a>

### 看节点内核和 CPU 数

```bash
uname -r; nproc
```

<details>
<summary>看修复后输出与读法</summary>

```text
4.18.0-147.2.1.el8_1.x86_64
64
```

第一行是内核构建版本，第二行是当前执行环境可用的 CPU 数。判断是否包含相关修复，要另核对发行版补丁和构建记录，不能只按版本号新旧排序。两组读数之间若更换过节点，还需确认比较的是同类环境。

</details>

<a id="查看应用进程的线程数-1"></a>

### 看应用进程的线程数

```bash
ps -o nlwp= -p $(pgrep -f search-api | head -1)
```

<details>
<summary>看修复后输出与读法</summary>

```text
212
```

这个数是所选进程的线程总数，包含正在运行和休眠的线程。线程多不等于它们同时占用 CPU，也看不出实际分布在哪些核上，核查负载形态还需线程状态与调度记录。pgrep 只取第一个匹配进程，比较前先确认选中的是应用进程。

</details>

<a id="查看最近的-gc-停顿-1"></a>

### 看最近几次 GC 停顿

故障时查询：

```bash
kubectl exec -n search search-api-6c8d7f9b5-2kq7x -- sh -c "grep 'Pause Young' /var/log/app/gc.log | tail -3"
```

处置后查询：

```bash
kubectl exec -n search search-api-6c8d7f9b5-8wq4c -- sh -c "grep 'Pause Young' /var/log/app/gc.log | tail -3"
```

<details>
<summary>看修复后输出与读法</summary>

```text
[2026-12-15T17:38:12.551+0800][info][gc] GC(612) Pause Young (Normal) (G1 Evacuation Pause) 609M->186M(1536M) 5.882ms
[2026-12-15T17:38:44.109+0800][info][gc] GC(613) Pause Young (Normal) (G1 Evacuation Pause) 613M->188M(1536M) 6.017ms
[2026-12-15T17:39:15.640+0800][info][gc] GC(614) Pause Young (Normal) (G1 Evacuation Pause) 610M->187M(1536M) 5.794ms
```

每行末尾的 ms 是一次 Young GC 停顿时长，先按日志时间定位，再换成与请求耗时相同的单位比较。这里只取最近 3 条 Young GC 记录，短停顿不能排除窗口之外的 GC 或其他应用等待。要判断某次慢请求是否受它影响，还需同一进程、同一时段的完整记录。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

平均用量低时，什么条件会放大配额片过期？

cgroup v1，配额 200 ms，周期 100 ms。等量短任务，平均用量低于配额，没有邻居争用。只比较历史上片过期机制的风险，不预测具体限流比例或尾延迟。

| 组别 | 内核片过期逻辑 | 短任务运行分布 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍有过期逻辑 | 分散到较多 CPU | 均值低，仍可能频繁限流 | 较多 CPU 各自留着少量没用完的配额，历史上的过期逻辑可能放大这部分损失。这个现象支持往这里查，单凭它确认不了回归。 | 核对实际的内核补丁，比较同一窗口里的配额、用量和限流周期增量。 |
| B | 仍有过期逻辑 | 集中在较少 CPU | 过期造成的损失可能较小 | 运行涉及的 CPU 少，能残留并过期的配额片通常也少。正常的突发照样能耗尽周期配额，集中运行不保证不被限流。 | 比较任务实际运行的 CPU 集合和限流增量，同时核对周期内的突发。 |
| C | 已移除过期逻辑 | 分散到较多 CPU | 这一过期机制的损失已消除 | 移除过期逻辑后，没用完的片可以跨周期保留。这只消除了这一个历史机制，其他原因的配额耗尽和调度等待还要另外排除。 | 从发行版补丁记录确认修复，再在同样负载下比较限流和应用延迟。 |
| D | 已移除过期逻辑 | 集中在较少 CPU | 没有片过期损失，等待仍待核实 | CPU 少加上内核已修复，并不保证所有延迟都正常。还慢的话，分开观察配额限制和可运行等待，不能继续套用旧回归。 | 核对限流周期增量、可运行等待和请求耗时是否落在同一时间窗。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

一台专门用于实验的 Linux 虚拟机，使用 cgroup v2、systemd 242 或更高版本，有 sudo 权限。不要在业务主机或集群节点上运行。每个实验单元限定 0.5 核，30 秒后自动结束。单元名带本次运行编号，systemd-run 遇到同名单元会失败，这时停止实验。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
stat -fc %T /sys/fs/cgroup
export U=atlas-cpu-$(date +%Y%m%d%H%M%S) && systemctl list-units --all "$U-*" --no-legend | wc -l
sudo systemd-run --unit="$U-1" -p CPUQuota=50% -p CPUQuotaPeriodSec=100ms timeout 30 sh -c 'while :; do :; done'
sleep 10; cat /sys/fs/cgroup/system.slice/"$U-1".service/cpu.max /sys/fs/cgroup/system.slice/"$U-1".service/cpu.stat
sudo systemd-run --unit="$U-4" -p CPUQuota=50% -p CPUQuotaPeriodSec=100ms timeout 30 sh -c 'for i in 1 2 3 4; do (while :; do :; done) & done; wait'
sleep 10; cat /sys/fs/cgroup/system.slice/"$U-4".service/cpu.stat
```

预期与验证：第一条命令输出 cgroup2fs，第二条输出 0，表示没有同名单元。cpu.max 显示 50000 100000。两个单元的用量都被限制在约 0.5 核，nr\_throttled 随周期增长。四线程版本在每个周期里更早耗尽配额，throttled\_usec 涨得更快。这个实验演示配额和限流计数的关系，不复现 4.18 回归。要复现回归，需要专门装了受影响内核的一次性虚拟机。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

进程在 30 秒后自动退出。在同一终端确认单元已结束：systemctl list-units --all "$U-\*" --no-legend；仍有运行中的单元时执行 sudo systemctl stop "$U-1.service" "$U-4.service"，再执行 sudo systemctl reset-failed "$U-1.service" "$U-4.service"。只操作带本次编号的两个单元。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

- [同样计算 2 秒，CPU 时间去了哪里](observation-linux-cpu-quota.md)：这是单线程、每组 2 秒的有界对照，计数会随环境变化。未验证 cpu.weight 竞争、多线程尾延迟、OOM、PID 耗尽或 cgroup v1，不能用本组数字推算业务性能。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

公开复盘：原复盘写明的事实：Indeed 的 Dave Chiluk 在 2019 年 12 月发表两篇文章，说明从 4.18 起出现低 CPU 使用率却大量限流的现象。他用专门程序复现，通过内核二分定位提交 512ac999d275。修复提交 de53fd7aedb1 进入 5.4，并回移到多个稳定分支和发行版，原文列出 RHEL 8 从 4.18.0-147.2.1.el8\_1 起包含修复。原文用 cgroup v1 的 nr\_throttled / nr\_periods 计算限流比例。

本演练的服务、机型、线程数、计数、GC 日志与延迟均为教学模拟。线程分散运行、节点缺少修复补丁是机制设定，没有提供线程调度或补丁清单的现场观察。内核版本取自原文修复边界，各组读数也不是控制其他变量后得到的实际对照。

课程仓库 labs/linux 的 linux-cpu-quota 观察基于 Linux 5.14、cgroup v2，只覆盖配额与限流，不覆盖 4.18 回归。本页实验命令未经课程作者在主机或集群上执行，属于未实测步骤，结果以读者隔离环境为准。

本案修后 GC 日志的教学采样对象约定为 search-api-6c8d7f9b5-8wq4c，名称取自修后 top 列表。节点上的 cpu.stat 与线程数保留各自采样范围；真实采集需用 Pod UID、容器和进程信息核对节点、PID 与 cgroup 的对应关系。

内容修订：1。

事实日期：2019-12-05、2019-12-18（两篇复盘发布）

适用环境：回归引入于 Linux 4.18，修复进入 5.4 并回移；原文环境为 cgroup v1，未给出 Kubernetes 版本；演练输出为教学模拟

- [Indeed Engineering：Unthrottled: Fixing CPU Limits in the Cloud](<https://engineering.indeedblog.com/blog/2019/12/unthrottled-fixing-cpu-limits-in-the-cloud/>)
- [Indeed Engineering：Unthrottled: How a Valid Fix Becomes a Regression](<https://engineering.indeedblog.com/blog/2019/12/cpu-throttling-regression-fix/>)
- [Linux 提交 512ac999d275：sched/fair: Fix bandwidth timer clock drift condition](<https://github.com/torvalds/linux/commit/512ac999d2755d2b7109e996a76b6fb8b888631d>)
- [Linux 提交 de53fd7aedb1：sched/fair: Fix low cpu usage with high throttling by removing expiration of cpu-local slices](<https://github.com/torvalds/linux/commit/de53fd7aedb100f03e5d2231cfce0e4993282425>)
- [kubernetes/kubernetes#67577：CFS quotas can lead to unnecessary throttling](<https://github.com/kubernetes/kubernetes/issues/67577>)
- [Linux 内核文档：CFS Bandwidth Control](<https://docs.kernel.org/scheduler/sched-bwc.html>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [机器有空闲 CPU，任务却在等配额](cpu-quota.md)
- [把错误预算和尾延迟算一遍](observe-slo.md)
- [节点有压力，先读条件和时间](node-pressure.md)
- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

</details>

上一篇：[偶尔有请求正好多等 5 秒](dns-delay.md) · 下一篇：[新租户刚上线，生产写入就开始大面积 503](priority-chain.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
