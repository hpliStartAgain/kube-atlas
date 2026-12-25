<a id="cpu-用量不高尾延迟却很高"></a>

# CPU 只用了三成，p99 为什么快到 2 秒？

## 现场问题

search-api 迁到 64 核的新机型后，p99 在 1.5 至 2 秒之间来回晃，p50 约 18 ms。每个 Pod 的 CPU 用量约 0.6 核，limit 是 2 核。同一个镜像在旧的 16 核机型上延迟正常。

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

两个数是 5 分钟窗口的 p99 和 p50，单位秒。看两者差多远：典型请求没事、尾巴很长，慢的就只是一小部分请求。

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

CPU(cores) 里的 m 是千分之一核，拿去跟 2 核的 limit 比。这是一段时间的平均，某个 100 ms 周期里有没有一下子用光，它看不出来。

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

前两行是配额和周期，单位微秒，相除就是能用几个核。两组 cpu.stat 隔了 60 秒，nr\_throttled 的增量除以 nr\_periods 的增量，就是被限流的周期占比。throttled\_time 单位是纳秒，换算不成某条请求等了多久。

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

第一行是内核构建版本，第二行是可用的 CPU 数。光看版本号新旧，看不出有没有修复，要看发行版的补丁记录。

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

这是进程的线程总数，跑着的和睡着的都算。线程多不等于它们同时在占 CPU。pgrep 只取第一个匹配，看清选中的是应用进程。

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

每行末尾的 ms 是一次 Young GC 的停顿，拿它跟秒级的 p99 比一比量级。这里只取了最近 3 条。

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

- 内核 CFS 带宽控制回归（成立）：60 秒的 600 个周期里有 291 个被限流，平均用量却很低，又是较旧的内核，几样凑在一起，最像历史上的 CFS 回归。本案给定线程在较多 CPU 上短跑即睡，采用原作者已经定位的配额片过期机制。
- 应用代码或 GC 退化（不成立）：延迟抖成这样，第一个被怀疑的常常是 GC。可这三次 Young GC 停顿只有 6 到 8 ms，没有一次长到能解释秒级的尾延迟；同一个镜像换了机型才变慢，问题更像出在运行环境上。
- 同节点其他 Pod 抢占 CPU（不成立）：新机型上邻居多，抢 CPU 似乎说得通。可 nr\_throttled 记的是这个 cgroup 自己撞上带宽限流的次数，不是被邻居挤着排队的计数，邻居争用解释不了这个读数。
- CPU limit 设得偏低（不成立）：被限流了，那是不是 limit 给少了？约 0.6 核是采样平均，某个 100 ms 周期里一下子用光 2 核也有可能。可同一个镜像在旧的 16 核机型上延迟正常，换到 64 核才出事，先查内核和机型更对路。

### 处置说明

- 把 limit 提高到 4 核（不采用）：限流多就把 limit 调大，是最快能做的一件事。调到 4 核也许能少挨几次限流，可它抬高了突发上限、多占命名空间配额，配额片过期的逻辑原封不动，换到更多核的机器上还会再犯。
- 逐台升级到含修复的内核（有效）：节点内核缺的正是删掉配额片过期逻辑的那个修复，升到带补丁的内核，是冲着病根去的。动手前先查发行版的补丁记录，一次只迁一台，在相近的请求负载下比较限流周期增量和业务延迟。
- 去掉 search-api 的 CPU limit（不采用）：没有 limit 就没有限流，听着干脆。可祖先 cgroup 仍可能有限制，QoS 也可能跟着变，突发用量还会殃及同节点的服务，拿这么大的面去换一个内核补丁不划算。
- 副本数从 3 扩到 6（不采用）：副本多了，每个 Pod 分到的请求少，也许能少挨点限流。可新副本照样跑在缺补丁的内核上，配额片照样过期，还多了一份基础资源开销。

### 证据解释

**查 search-api 的延迟分位数**：两个数是 5 分钟窗口的 p99 和 p50，单位秒。看两者差多远：典型请求没事、尾巴很长，慢的就只是一小部分请求。

**看 Pod 的 CPU 用量**：CPU(cores) 里的 m 是千分之一核，拿去跟 2 核的 limit 比。这是一段时间的平均，某个 100 ms 周期里有没有一下子用光，它看不出来。

**读容器配额和 60 秒内的限流计数**：前两行是配额和周期，单位微秒，相除就是能用几个核。两组 cpu.stat 隔了 60 秒，nr\_throttled 的增量除以 nr\_periods 的增量，就是被限流的周期占比。throttled\_time 单位是纳秒，换算不成某条请求等了多久。

**看节点内核和 CPU 数**：第一行是内核构建版本，第二行是可用的 CPU 数。光看版本号新旧，看不出有没有修复，要看发行版的补丁记录。

**看应用进程的线程数**：这是进程的线程总数，跑着的和睡着的都算。线程多不等于它们同时在占 CPU。pgrep 只取第一个匹配，看清选中的是应用进程。

**看最近几次 GC 停顿**：每行末尾的 ms 是一次 Young GC 的停顿，拿它跟秒级的 p99 比一比量级。这里只取了最近 3 条。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：search-api 换到 64 核的新机型后，节点内核 4.18.0-80.el8 缺少修复提交 de53fd7aedb1（演练给定）。这是 Linux 4.18 引入、由提交 512ac999d275 定位的 CFS 带宽回归：线程分散在很多 CPU 上短跑即睡，每个 CPU 手里残留的配额片在周期末作废，配额白白浪费。平均只用了约 0.6 核，2 核的 limit 却有 48.5% 的周期被限流，请求尾延迟跟着拉到秒级。

**机制**：CFS 带宽控制按 period 为周期发放 quota。本案配额 200 ms、周期 100 ms，相当于 2 核。每个 CPU 不直接花全局配额，而是一片一片地领，原文用的是默认 5 ms 一片。线程休眠时把多余的还回去，但每个 CPU 可以留下 1 ms，历史上的过期逻辑会让这部分残留在周期末作废。CPU 越多、线程越是短跑即睡，作废的零头可能就越多。原文定位的修复删掉了每 CPU 配额片的过期逻辑。

这正好撞上了 search-api 的形态。它有 212 个线程，以短暂计算后休眠为主，换到新机型后分散在 64 个 CPU 上（本案给定的负载设定）。每个 CPU 都领了配额片，每个都可能剩一点在周期末作废，全局配额就这样被零头吃掉，周期还没过完就被限流了。60 秒经过 600 个周期，其中 291 个被限流，约 48.5%。kubectl top 的每 Pod 约 0.6 核是均值，周期内的突发和作废的零头都藏在里面，所以看着 CPU 很宽裕，延迟却很难看。

处置是逐台升到带修复的内核。给定的修复后样本来自 4.18.0-147.2.1.el8\_1：60 秒的 600 个周期里只有 5 个被限流，约 0.8%，p99 从 1.91 秒降到 42 ms，平均 CPU 用量和线程数都和之前相近。

要留意的一点是，版本号不等于补丁。原作者靠专门的程序加内核二分才定位到这个回归，现场要查发行版实际带了哪些补丁，再做同负载对照，不能只凭 4.18 这个数字套用。

**预防**：用同一窗口的 nr\_throttled、nr\_periods 增量看限流比例，同时看请求延迟和周期内突发，别只看 CPU 均值。节点基线里登记实际打了哪些补丁。迁到高核数机型之前，先用有代表性的线程负载比较调度分布和限流。

**边界与反例**：高限流也可能来自正常的突发或配额偏紧；反过来，低平均用量看不出周期内的峰值。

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

前两行是配额和周期，单位微秒，相除就是能用几个核。两组 cpu.stat 隔了 60 秒，nr\_throttled 的增量除以 nr\_periods 的增量，就是被限流的周期占比。throttled\_time 单位是纳秒，换算不成某条请求等了多久。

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

两个数是 5 分钟窗口的 p99 和 p50，单位秒。看两者差多远：典型请求没事、尾巴很长，慢的就只是一小部分请求。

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

CPU(cores) 里的 m 是千分之一核，拿去跟 2 核的 limit 比。这是一段时间的平均，某个 100 ms 周期里有没有一下子用光，它看不出来。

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

第一行是内核构建版本，第二行是可用的 CPU 数。光看版本号新旧，看不出有没有修复，要看发行版的补丁记录。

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

这是进程的线程总数，跑着的和睡着的都算。线程多不等于它们同时在占 CPU。pgrep 只取第一个匹配，看清选中的是应用进程。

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

每行末尾的 ms 是一次 Young GC 的停顿，拿它跟秒级的 p99 比一比量级。这里只取了最近 3 条。

</details>

</details>

<details>
<summary>补充说明</summary>

光看线程计数和 nproc，看不出线程实际是怎么分布的。线程分散在 64 个 CPU 上，是本案的负载设定。新 cgroup 的累计计数不能和旧 cgroup 相减，只能各自在 60 秒内求增量。平均 CPU 和线程数相近，不说明请求量、任务组合和所在节点完全一样。除了最近三条 Young GC 日志，还可能有没展示的 GC 或别的应用等待。前后停顿略有变化，也别算到限流减少头上。要把慢请求、GC、限流和可运行等待关联起来，得用同一进程、同一窗口的数据。邻居争用和带宽限流可以并存，判断邻居影响要有同一窗口的节点负载和可运行等待。查明 limit 合不合理，要补上周期内用量和同负载对照。提高 limit 可以当作升级前评估过容量的临时缓解，想好什么时候调回来。团队本来就不设 CPU limit、又有资源隔离和监控时，去掉 limit 才值得评估。扩副本能不能缓解，要用负载分配和前后指标验证。查明补丁已经包含修复后，还要接着看突发负载、祖先 cgroup 限制和调度等待。cgroup v2 的配额在 cpu.max，cpu.stat 用 nr\_periods、nr\_throttled 和 throttled\_usec，单位和本案的 v1 字段不能混用。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

平均用量低时，什么条件会放大配额片过期？

cgroup v1，配额 200 ms，周期 100 ms。等量短任务，平均用量低于配额，没有邻居争用。只比较历史上片过期机制的风险，不预测具体限流比例或尾延迟。

| 组别 | 内核片过期逻辑 | 短任务运行分布 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍有过期逻辑 | 分散到较多 CPU | 均值低，仍可能频繁限流 | 较多 CPU 各自留着少量没用完的配额，历史上的过期逻辑可能放大这部分损失。看到这个现象，值得往这里查。但单凭它，还定不了就是那个回归。 | 核对实际的内核补丁，比较同一窗口里的配额、用量和限流周期增量。 |
| B | 仍有过期逻辑 | 集中在较少 CPU | 过期造成的损失可能较小 | 运行涉及的 CPU 少，能残留并过期的配额片通常也少。正常的突发照样能耗尽周期配额，所以集中运行也可能被限流。 | 比较任务实际运行的 CPU 集合和限流增量，同时核对周期内的突发。 |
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

进程在 30 秒后自动退出。在同一终端检查单元是否已结束：systemctl list-units --all "$U-\*" --no-legend；仍有运行中的单元时执行 sudo systemctl stop "$U-1.service" "$U-4.service"，再执行 sudo systemctl reset-failed "$U-1.service" "$U-4.service"。只操作带本次编号的两个单元。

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

- [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)
- [告警面板上的预算和 p99，自己算一遍](observe-slo.md)
- [Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md)
- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

</details>

上一篇：[偶尔有请求正好多等 5 秒](dns-delay.md) · 下一篇：[新租户刚上线，生产写入就开始大面积 503](priority-chain.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
