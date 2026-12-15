# CPU 用量不高，尾延迟却很高

搜索服务迁到 64 核新机型后，p99 延迟从几十毫秒涨到接近 2 秒，而每个 Pod 只用了 limit 的三分之一。平均使用率给不出答案，需要看调度器在每个周期里做了什么。

值班演练 · 第 4 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/cpu-latency) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 请求 | 比较相同时间窗的尾延迟 |
| 应用线程 | 线程在哪些 CPU 运行 |
| cgroup CPU 配额 | 配额与周期分别是多少 |
| CFS 调度器 | 限流和可运行等待如何区分 |
| 节点内核 | 发行版实际回移哪些补丁 |

## 现场问题

search-api 的 p99 延迟在 1.5 至 2 秒之间波动，p50 约 18 ms；每个 Pod 的 CPU 使用约 0.6 核，limit 为 2 核。同一镜像在旧的 16 核机型上延迟正常。

影响：搜索接口约 1% 的请求超过前端 1 秒超时，用户看到「搜索失败，请重试」。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查询 search-api 的延迟分位数

```bash
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(http_server_request_duration_seconds_bucket{service="search-api"}[5m])))'
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.50, sum by (le) (rate(http_server_request_duration_seconds_bucket{service="search-api"}[5m])))'
```

<details>
<summary>展开故障时观察</summary>

```text
{} => 1.91 @[1797315000]
{} => 0.018 @[1797315000]
```

</details>

### 查看 Pod 的 CPU 使用量

```bash
kubectl top pod -n search -l app=search-api
```

<details>
<summary>展开故障时观察</summary>

```text
NAME                         CPU(cores)   MEMORY(bytes)
search-api-6c8d7f9b5-2kq7x   612m         1480Mi
search-api-6c8d7f9b5-h4w9z   588m         1452Mi
search-api-6c8d7f9b5-x7m2p   634m         1497Mi
```

</details>

### 在节点上读取容器的配额与 60 秒内的限流计数

```bash
C=$(find /sys/fs/cgroup/cpu,cpuacct/kubepods -maxdepth 3 -type d -name "$(crictl ps -q --name search-api | head -1)*"); cat $C/cpu.cfs_quota_us $C/cpu.cfs_period_us; grep -E 'nr_|throttled' $C/cpu.stat; sleep 60; grep -E 'nr_|throttled' $C/cpu.stat
```

<details>
<summary>展开故障时观察</summary>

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

### 查看节点内核与 CPU 数

```bash
uname -r; nproc
```

<details>
<summary>展开故障时观察</summary>

```text
4.18.0-80.el8.x86_64
64
```

</details>

### 查看应用进程的线程数

```bash
ps -o nlwp= -p $(pgrep -f search-api | head -1)
```

<details>
<summary>展开故障时观察</summary>

```text
212
```

</details>

### 查看最近的 GC 停顿

```bash
kubectl exec -n search search-api-6c8d7f9b5-2kq7x -- sh -c "grep 'Pause Young' /var/log/app/gc.log | tail -3"
```

<details>
<summary>展开故障时观察</summary>

```text
[2026-12-15T14:08:51.204+0800][info][gc] GC(4180) Pause Young (Normal) (G1 Evacuation Pause) 611M->187M(1536M) 7.912ms
[2026-12-15T14:09:22.877+0800][info][gc] GC(4181) Pause Young (Normal) (G1 Evacuation Pause) 615M->189M(1536M) 6.405ms
[2026-12-15T14:09:54.013+0800][info][gc] GC(4182) Pause Young (Normal) (G1 Evacuation Pause) 612M->188M(1536M) 8.137ms
```

</details>

## 提出判断与处置

### 判断候选

1. 内核 CFS 带宽控制回归
2. 应用代码或 GC 退化
3. 同节点其他 Pod 抢占 CPU
4. CPU limit 设得偏低

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 把 limit 提高到 4 核

```bash
kubectl -n search set resources deployment search-api --limits=cpu=4
```

2. 逐台升级到含修复的内核

```bash
# 逐台进行（演练模拟），每次一台
kubectl cordon node-c
kubectl drain node-c --ignore-daemonsets --delete-emptydir-data --timeout=10m
# 带外：安装 4.18.0-147.2.1.el8_1 或更新的内核，重启后确认 uname -r
kubectl uncordon node-c
```

3. 去掉该服务的 CPU limit

```bash
kubectl -n search patch deployment search-api --type=json -p '[{"op":"remove","path":"/spec/template/spec/containers/0/resources/limits/cpu"}]'
```

4. 副本数从 3 扩到 6

```bash
kubectl -n search scale deployment search-api --replicas=6
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 内核 CFS 带宽控制回归（成立）：60 秒内近一半的周期被限流，而用量只有 limit 的约 30%；内核早于修复版本。高线程数、多 CPU 会放大每个 CPU 残留配额在周期末过期的问题，因此旧的 16 核机型上较轻。
- 应用代码或 GC 退化（不成立）：推翻依据：GC 停顿只有几毫秒；同一镜像在旧机型上延迟正常；尾延迟与限流计数同步变化。何时再考虑：限流百分比很低，而火焰图或 GC 日志显示长停顿。
- 同节点其他 Pod 抢占 CPU（不成立）：推翻依据：nr\_throttled 来自该容器自己的 cgroup，表示它自己的配额被判定用尽；邻居争用体现为可运行等待，不会增加本 cgroup 的限流计数。何时再考虑：限流计数不高，而节点 CPU 饱和、调度等待时间升高。
- CPU limit 设得偏低（不成立）：推翻依据：实际只用了约 0.6 核，不到 limit 的三分之一；容量不足时用量会贴近 2 核。何时再考虑：限流百分比高且用量接近 limit。

### 处置说明

- 把 limit 提高到 4 核（不采用）：能缓解，但每个 Pod 占用的配额翻倍，命名空间配额和节点容量更快耗尽；配额片过期的机制仍在，线程或核数更多时会再次出现。何时适用：升级内核之前的临时缓解，事后改回。
- 逐台升级到含修复的内核（有效）：修复提交删除了每 CPU 配额片的过期逻辑，消除「低使用率、高限流」的根因。逐台进行，确认上一台的限流百分比和服务延迟正常后再继续。升级期间如需缓解，可以临时提高 limit，事后改回。
- 去掉该服务的 CPU limit（不采用）：search-api 的限流会消失，但 Pod 的 QoS 等级随之变化，突发负载可能挤占同节点上的其他服务；同一内核上的其他服务仍受影响。何时适用：团队已有不设 CPU limit 的资源策略，并有节点级隔离兜住突发负载。
- 副本数从 3 扩到 6（不采用）：限流发生在每个 Pod 自己的 cgroup 里，副本变多不会降低单个 Pod 的限流百分比，尾延迟依旧，还多占一倍资源。何时适用：用量贴近 limit、确实需要更多容量时。

### 证据解释

**查询 search-api 的延迟分位数**：p50 正常而 p99 接近 2 秒，说明大多数请求很快，少数请求被长时间卡住。修复后 p99 回到 42 ms，这是业务层复验。

**查看 Pod 的 CPU 使用量**：每个 Pod 约用 0.6 核，limit 是 2 核。这是采样窗口内的平均值，看不到 100 ms 周期内的配额是否被用完。只凭这一项会排除 CPU 方向，下一步要看限流计数。修复前后使用量几乎相同：修复改变的是配额能否被用上，而不是工作量。

**在节点上读取容器的配额与 60 秒内的限流计数**：配额 200 ms / 周期 100 ms，即 2 核。修复前 60 秒内 600 个周期中有 291 个被限流，限流百分比 291 / 600 ≈ 48.5%；修复后 600 个周期中只有 5 个，约 0.8%（节点重启后计数从零开始）。原作者用 nr\_throttled / nr\_periods 衡量，因为 throttled\_time 随线程数变化太大。这是节点层的状态复验。

**查看节点内核与 CPU 数**：旧内核 4.18.0-80.el8 早于原作者列出的 RHEL 8 修复版本 4.18.0-147.2.1.el8\_1。64 个 CPU 意味着每个周期可能有很多 CPU 各自留有一小段配额。修复后内核已升级到修复边界版本。

**查看应用进程的线程数**：212 个线程大多是「短暂计算后休眠」的异步工作线程，分散在 64 个 CPU 上运行。原作者用同样形态的测试程序稳定复现了「低使用率、高限流」。线程数在修复前后不变，它是触发条件，不是故障本身。

**查看最近的 GC 停顿**：GC 停顿在 6 至 8 ms 之间，远小于 2 秒的尾延迟，不能解释问题。修复后停顿略短，因为 GC 线程也不再被限流打断。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：top、cpu-stat、kernel。处置生效后重新检查：cpu-stat、p99。

### 在节点上读取容器的配额与 60 秒内的限流计数

```bash
C=$(find /sys/fs/cgroup/cpu,cpuacct/kubepods -maxdepth 3 -type d -name "$(crictl ps -q --name search-api | head -1)*"); cat $C/cpu.cfs_quota_us $C/cpu.cfs_period_us; grep -E 'nr_|throttled' $C/cpu.stat; sleep 60; grep -E 'nr_|throttled' $C/cpu.stat
```

<details>
<summary>展开修复后观察</summary>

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

</details>

### 查询 search-api 的延迟分位数

```bash
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(http_server_request_duration_seconds_bucket{service="search-api"}[5m])))'
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.50, sum by (le) (rate(http_server_request_duration_seconds_bucket{service="search-api"}[5m])))'
```

<details>
<summary>展开修复后观察</summary>

```text
{} => 0.042 @[1797327600]
{} => 0.016 @[1797327600]
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看 Pod 的 CPU 使用量

```text
NAME                         CPU(cores)   MEMORY(bytes)
search-api-6c8d7f9b5-8wq4c   603m         1466Mi
search-api-6c8d7f9b5-m2v9d   597m         1471Mi
search-api-6c8d7f9b5-t5k1n   621m         1489Mi
```

### 查看节点内核与 CPU 数

```text
4.18.0-147.2.1.el8_1.x86_64
64
```

### 查看应用进程的线程数

```text
212
```

### 查看最近的 GC 停顿

```text
[2026-12-15T17:38:12.551+0800][info][gc] GC(612) Pause Young (Normal) (G1 Evacuation Pause) 609M->186M(1536M) 5.882ms
[2026-12-15T17:38:44.109+0800][info][gc] GC(613) Pause Young (Normal) (G1 Evacuation Pause) 613M->188M(1536M) 6.017ms
[2026-12-15T17:39:15.640+0800][info][gc] GC(614) Pause Young (Normal) (G1 Evacuation Pause) 610M->187M(1536M) 5.794ms
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：节点内核包含 4.18 引入的 CFS 带宽回归（提交 512ac999d275），但缺少修复（提交 de53fd7aedb1）。search-api 有 212 个线程分散在 64 个 CPU 上，每个 CPU 领取的配额片在周期末残留并过期。容器平均只用 0.6 核，却有近一半的周期被限流，请求在被限流的周期里排队，尾延迟升到秒级。

**机制**：CFS 带宽控制以 period（100 ms）为周期发放 quota（这里 200 ms，即 2 核）。每个 CPU 从全局配额中按片领取（默认 5 ms），线程停止运行时把多余部分还回，但保留 1 ms。回归提交修正了一个此前几乎不生效的过期判断，使这些残留在周期末真正过期；CPU 越多，可能浪费的配额越多。修复提交删除了每 CPU 配额片的过期逻辑。

**预防**：监控限流百分比 nr\_throttled / nr\_periods，不只看 CPU 使用率；把内核修复版本纳入节点基线；迁移到高核数机型前，对高线程数、延迟敏感的服务做限流压测，并评估整数核配额或更高的 limit。

**边界与反例**：限流百分比高不一定是内核回归：使用量贴近 limit 时就是容量不足，应提高 limit 或优化代码。已包含修复的内核不会再出现配额片过期，这时要另找原因。cgroup v2 的字段名不同，cpu.stat 中为 nr\_periods、nr\_throttled 和 throttled\_usec，配额写在 cpu.max 中。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

平均用量低时，哪些条件会放大片过期影响？

cgroup v1，配额 200 ms、周期 100 ms。同量短任务均值低于配额，无邻居争用。只比较历史片过期机制的风险，不预测具体限流比例或尾延迟。

| 组别 | 内核片过期逻辑 | 短任务运行分布 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍有过期逻辑 | 分散到较多 CPU | 低均值仍可能频繁限流 | 较多 CPU 各自保留少量未用配额，历史过期逻辑可能放大损失。这个现象支持排查方向，不能仅凭它确认回归。 | 核对实际内核补丁，并比较同一窗口的配额、用量与限流周期增量。 |
| B | 仍有过期逻辑 | 集中在较少 CPU | 配额过期损失可能较小 | 运行涉及的 CPU 较少，可残留并过期的配额片通常较少。正常突发仍可耗尽周期配额，集中运行不保证无节流。 | 比较任务实际运行的 CPU 集合与限流增量，同时核对周期内突发。 |
| C | 已移除过期逻辑 | 分散到较多 CPU | 该过期机制的损失已消除 | 移除过期逻辑后，未用片可跨周期保留。这只消除该历史机制，不能排除其他配额耗尽或调度等待。 | 从发行版补丁记录确认修复，再按同负载比较限流与应用延迟。 |
| D | 已移除过期逻辑 | 集中在较少 CPU | 无片过期损失，等待仍需核实 | 少 CPU 加已修复内核不构成所有延迟的保证。若仍慢，应分别观察配额限制和可运行等待，不能继续套用旧回归。 | 核对限流周期增量、可运行等待与请求耗时的同窗关系。 |

</details>

## 独立复现与预检

一台专用于实验的 Linux 虚拟机，使用 cgroup v2、systemd 242 及以上版本，有 sudo 权限；不要在业务主机或集群节点上运行。每个实验单元限定 0.5 核、30 秒后自动结束。单元名带本次运行编号，systemd-run 遇到同名单元会失败，此时停止。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
stat -fc %T /sys/fs/cgroup
export U=atlas-cpu-$(date +%Y%m%d%H%M%S) && systemctl list-units --all "$U-*" --no-legend | wc -l
sudo systemd-run --unit="$U-1" -p CPUQuota=50% -p CPUQuotaPeriodSec=100ms timeout 30 sh -c 'while :; do :; done'
sleep 10; cat /sys/fs/cgroup/system.slice/"$U-1".service/cpu.max /sys/fs/cgroup/system.slice/"$U-1".service/cpu.stat
sudo systemd-run --unit="$U-4" -p CPUQuota=50% -p CPUQuotaPeriodSec=100ms timeout 30 sh -c 'for i in 1 2 3 4; do (while :; do :; done) & done; wait'
sleep 10; cat /sys/fs/cgroup/system.slice/"$U-4".service/cpu.stat
```

预期与验证：第一条命令输出 cgroup2fs；第二条输出 0，表示没有同名单元。cpu.max 显示 50000 100000。两个单元的用量都被限制在约 0.5 核，nr\_throttled 随周期增长；四线程版本在每个周期更早耗尽配额，throttled\_usec 增长更快。实验演示配额与限流计数的关系，不复现 4.18 回归；复现回归需要专门安装受影响内核的一次性虚拟机。

## 清理

进程在 30 秒后自动退出。在同一终端确认单元已结束：systemctl list-units --all "$U-\*" --no-legend；仍有运行中的单元时执行 sudo systemctl stop "$U-1.service" "$U-4.service"，再执行 sudo systemctl reset-failed "$U-1.service" "$U-4.service"。只操作带本次编号的两个单元。

## 关联实测

- [2 秒计算中的 CPU 配额与节流](observation-linux-cpu-quota.md)：单线程、每组 2 秒；未验证 cpu.weight 竞争、多线程尾延迟、OOM、PID 耗尽或 cgroup v1。计数不是固定的跨环境期望值。

## 来源

公开复盘：原文事实：Indeed 的 Dave Chiluk 于 2019 年 12 月发表两篇文章，说明 4.18 起出现「CPU 使用率不高却大量限流」，用自写程序复现并以内核二分定位到提交 512ac999d275；修复提交 de53fd7aedb1 进入 5.4 并回移到多个稳定分支和发行版内核，原文列出 RHEL 8 自 4.18.0-147.2.1.el8\_1 起包含修复。原文使用 cgroup v1 的 cpu.stat，以 nr\_throttled / nr\_periods 计算限流百分比。本演练的服务、机型、线程数、计数、GC 日志和延迟数值为教学模拟，内核版本号取自原文列出的修复边界。配额与节流计数的单变量实测见课程仓库 labs/linux（观察项 linux-cpu-quota，Linux 5.14、cgroup v2），它不覆盖 4.18 回归。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

事实日期：2019-12-05、2019-12-18（两篇复盘发布）

适用环境：回归引入于 Linux 4.18，修复进入 5.4 并回移；原文环境为 cgroup v1，未给出 Kubernetes 版本；演练输出为教学模拟

- [Indeed Engineering：Unthrottled: Fixing CPU Limits in the Cloud](<https://engineering.indeedblog.com/blog/2019/12/unthrottled-fixing-cpu-limits-in-the-cloud/>)
- [Indeed Engineering：Unthrottled: How a Valid Fix Becomes a Regression](<https://engineering.indeedblog.com/blog/2019/12/cpu-throttling-regression-fix/>)
- [Linux 提交 512ac999d275：sched/fair: Fix bandwidth timer clock drift condition](<https://github.com/torvalds/linux/commit/512ac999d2755d2b7109e996a76b6fb8b888631d>)
- [Linux 提交 de53fd7aedb1：sched/fair: Fix low cpu usage with high throttling by removing expiration of cpu-local slices](<https://github.com/torvalds/linux/commit/de53fd7aedb100f03e5d2231cfce0e4993282425>)
- [kubernetes/kubernetes#67577：CFS quotas can lead to unnecessary throttling](<https://github.com/kubernetes/kubernetes/issues/67577>)
- [Linux 内核文档：CFS Bandwidth Control](<https://docs.kernel.org/scheduler/sched-bwc.html>)

## 关联课程与演练

- [cpu-quota](cpu-quota.md)
- [observe-slo](observe-slo.md)
- [node-pressure](node-pressure.md)
- [oom-restart](oom-restart.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
