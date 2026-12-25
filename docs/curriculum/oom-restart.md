<a id="图片任务每隔几十分钟中断一次"></a>

# 内存没到上限，图片 worker 却隔一阵就重启

## 现场问题

从 12 月 13 日晚开始，media 命名空间的 imgworker 每个副本每两小时重启 3 到 5 次。kubectl top 显示内存在 380 Mi 上下，limit 是 512Mi。每次重启都有几十个任务失败，重新排队。按应用的容量说明，worker 进程空载时本身约占 80 MiB。

影响：图片处理失败率约 15%，队列积压超过 5,000 个任务，商品图上新要晚好几个小时。

<details>
<summary>看案情提要</summary>

12 月 13 日晚起，图片 worker 隔 20 到 45 分钟就重启一次，监控里的内存却一直低于 limit。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/oom-restart) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看 imgworker 的 Pod

```bash
kubectl get pods -n media -l app=imgworker
```

<details>
<summary>看检查线索</summary>

看每个副本的 RESTARTS、括号里上次重启距今多久，以及 AGE。累计次数除以年龄，只是个粗略的长期频率。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME                        READY   STATUS    RESTARTS        AGE
imgworker-7c4b9d8f5-2vq8k   1/1     Running   71 (14m ago)    9d
imgworker-7c4b9d8f5-hn4x7   1/1     Running   74 (3m ago)     9d
imgworker-7c4b9d8f5-t6w2c   1/1     Running   69 (27m ago)    9d
```

</details>

<a id="查看上一次终止原因"></a>

### 查看容器状态与内存上限

```bash
kubectl describe pod imgworker-7c4b9d8f5-hn4x7 -n media | sed -n '/Last State:/,/Restart Count:/p;/Limits:/,/Requests:/p'
```

<details>
<summary>看检查线索</summary>

先看 Last State 有没有终止记录，有就看 Reason、Exit Code 和 Started、Finished，算出这一次跑了多久。Limits 是容器的内存上限。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Last State:     Terminated
  Reason:       OOMKilled
  Exit Code:    137
  Started:      Tue, 15 Dec 2026 09:24:51 +0800
  Finished:     Tue, 15 Dec 2026 10:01:58 +0800
Ready:          True
Restart Count:  74
Limits:
  memory:  512Mi
Requests:
```

</details>

### 查看 Pod 的内存使用

```bash
kubectl top pod -n media -l app=imgworker
```

<details>
<summary>看检查线索</summary>

kubectl top 给的是周期采样的工作集。内存几秒内冲高又被杀掉时，采样点可能落在冲高之前或重启之后，读数低于 limit，中间照样可能冲高过。这一列适合看常态水位。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME                        CPU(cores)   MEMORY(bytes)
imgworker-7c4b9d8f5-2vq8k   1630m        384Mi
imgworker-7c4b9d8f5-hn4x7   1588m        371Mi
imgworker-7c4b9d8f5-t6w2c   1702m        392Mi
```

</details>

### 在节点上读取 Pod cgroup 的上限与内存事件

```bash
U=$(crictl pods --name imgworker -o json | jq -r '.items[0].metadata.uid' | tr - _); P=/sys/fs/cgroup/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod$U.slice; cat $P/memory.max $P/memory.events
```

<details>
<summary>看检查线索</summary>

第一行是 Pod 这一层 cgroup 的 memory.max，单位字节。memory.events 里 max 是撞上上限的次数，oom 是进入 OOM 的次数，oom\_kill 是被 OOM killer 杀掉的进程数。先看清 crictl 选中的是哪个 Pod。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
536870912
low 0
high 0
max 10417
oom 74
oom_kill 74
oom_group_kill 0
```

</details>

### 查看内核的 cgroup OOM 记录

```bash
journalctl -k --since '-2h' | grep 'Memory cgroup out of memory' | tail -2; echo "count=$(journalctl -k --since '-2h' | grep -c 'Memory cgroup out of memory')"
```

<details>
<summary>看检查线索</summary>

按时间、PID 和进程名读每条记录，anon-rss 和 file-rss 是两类驻留内存，单位 kB。这几行没有 Pod UID 或 cgroup 路径，count 也是整台节点两小时的总数。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Dec 15 09:24:50 node-d kernel: Memory cgroup out of memory: Killed process 48211 (python3) total-vm:1489320kB, anon-rss:512004kB, file-rss:10240kB, shmem-rss:0kB, UID:10001 pgtables:1180kB oom_score_adj:985
Dec 15 10:01:58 node-d kernel: Memory cgroup out of memory: Killed process 51877 (python3) total-vm:1492116kB, anon-rss:511876kB, file-rss:10312kB, shmem-rss:0kB, UID:10001 pgtables:1176kB oom_score_adj:985
count=4
```

</details>

### 查看并发配置的变更与单任务内存峰值

```bash
kubectl get configmap imgworker-config -n media -o jsonpath='{.data.WORKER_CONCURRENCY}{"\n"}'
git -C ~/deploy-config log -2 --date=format:'%m-%d %H:%M' --format='%h %ad %s' -- media/imgworker
promtool query instant http://prometheus.ops.example:9090 'quantile_over_time(0.99, imgworker_task_peak_rss_bytes[1d])'
```

<details>
<summary>看检查线索</summary>

三段依次是当前并发值、最近两次配置提交、单任务内存峰值在一天里的 p99（字节）。拿基础占用加并发数乘单任务读数，可以粗估一下需求，p99 不是最大值。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
8
e91b2d4 12-13 18:20 imgworker: raise WORKER_CONCURRENCY 2 -> 8 for holiday backlog
6c0a3f7 11-02 10:05 imgworker: bump base image
{} => 60817408 @[1797300300]
```

</details>

### 查看 worker 的任务统计

```bash
curl -s http://imgworker.media.svc.cluster.local:9090/stats
```

<details>
<summary>看检查线索</summary>

queue 是当前积压，done\_last\_hour 和 failed\_last\_hour 是最近一小时的完成数和失败数。这是滚动窗口，不是两次采样之间的增量。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
{"queue":5230,"done_last_hour":1180,"failed_last_hour":212}
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 内存泄漏，随运行时间增长
2. 节点内存不足，Pod 被驱逐
3. 采样值低于 limit，是内核误杀
4. 并发调高后峰值超过 limit

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 并发降到 4，副本扩到 6

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl -n media patch configmap imgworker-config --type=merge -p '{"data":{"WORKER_CONCURRENCY":"4"}}'
kubectl -n media scale deployment imgworker --replicas=6
kubectl -n media rollout restart deployment imgworker
```

</details>

2. 把 memory limit 提到 4Gi

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl -n media set resources deployment imgworker --limits=memory=4Gi
```

</details>

3. 只提高 memory requests

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
kubectl -n media set resources deployment imgworker --requests=memory=512Mi
```

</details>

4. 每 30 分钟定时重启 worker

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
# 演练模拟：新增 CronJob，每 30 分钟执行 kubectl rollout restart deployment imgworker
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 内存泄漏，随运行时间增长（不成立）：隔一阵就死、重启后又能撑一会儿，像极了内存泄漏。可重启是从并发调到 8 之后才开始的，两件事挨得很近，先查并发更对路。至于是不是同时也在漏，要看同一进程从启动到被杀的内存曲线。
- 节点内存不足，Pod 被驱逐（不成立）：内存出事，有人会先想到节点不够、Pod 被驱逐。可上次终止记录写的是 OOMKilled，不是 Evicted，74 次重启都记在同一个容器上，是容器在原地被杀、又被拉起来。
- 采样值低于 limit，是内核误杀（不成立）：监控一直离 512Mi 还差一百多兆，被杀得莫名其妙，于是怀疑内核误杀。可 kubectl top 是隔一阵采一次的工作集，短暂的冲高很容易落在两次采样之间，采样偏低和 OOMKilled 并不矛盾。Pod 父 cgroup 的 memory.events 里也实打实记着 oom\_kill。
- 并发调高后峰值超过 limit（成立）：并发从 2 调到 8 的时间，和重启开始的时间挨得很近。80 MiB 的底子加上 8 × 58 MiB，粗估约 544 MiB，比 512 MiB 的上限多出一截，几张大图赶到一起就会撞线。

### 处置说明

- 并发降到 4，副本扩到 6（有效）：每个 Pod 的并发降到 4，按原来的读数粗估需求约 80 + 4 × 58 ≈ 312 MiB，离 512 MiB 有了富余。副本从 3 扩到 6，3 × 8 和 6 × 4 都是 24，总并发没少，吞吐以完成数和失败数为准。改完同步配置仓库，再看新 Pod 有没有 OOM 事件和重启、队列有没有消下去。
- 把 memory limit 提到 4Gi（不采用）：OOM 了就加内存，最省事。可上限一下放大 8 倍，节点扛不扛得住、requests 要不要跟着调，都得重新评估；要是另有泄漏或祖先 cgroup 的限制，加了也只是死得晚一点。先把并发和预算这笔账算清，再决定要不要动 limit。
- 只提高 memory requests（不采用）：有人觉得 requests 给高一点，内存就更有保障。可 requests 管的是调度和资源紧张时的处理顺序，512Mi 的容器上限一点没动，任务一冲高照样撞线。
- 每 30 分钟定时重启 worker（不采用）：反正隔一阵就死，干脆每 30 分钟重启一次，赶在撞墙前重来。可并发还是 8，单任务也没变小，刚重启的进程一样会撞线，定时重启还会主动打断正在处理的任务。真查实是缓慢泄漏又一时修不了，才拿它临时顶一顶。

### 证据解释

**查看 imgworker 的 Pod**：看每个副本的 RESTARTS、括号里上次重启距今多久，以及 AGE。累计次数除以年龄，只是个粗略的长期频率。

**查看容器状态与内存上限**：先看 Last State 有没有终止记录，有就看 Reason、Exit Code 和 Started、Finished，算出这一次跑了多久。Limits 是容器的内存上限。

**查看 Pod 的内存使用**：kubectl top 给的是周期采样的工作集。内存几秒内冲高又被杀掉时，采样点可能落在冲高之前或重启之后，读数低于 limit，中间照样可能冲高过。这一列适合看常态水位。

**在节点上读取 Pod cgroup 的上限与内存事件**：第一行是 Pod 这一层 cgroup 的 memory.max，单位字节。memory.events 里 max 是撞上上限的次数，oom 是进入 OOM 的次数，oom\_kill 是被 OOM killer 杀掉的进程数。先看清 crictl 选中的是哪个 Pod。

**查看内核的 cgroup OOM 记录**：按时间、PID 和进程名读每条记录，anon-rss 和 file-rss 是两类驻留内存，单位 kB。这几行没有 Pod UID 或 cgroup 路径，count 也是整台节点两小时的总数。

**查看并发配置的变更与单任务内存峰值**：三段依次是当前并发值、最近两次配置提交、单任务内存峰值在一天里的 p99（字节）。拿基础占用加并发数乘单任务读数，可以粗估一下需求，p99 不是最大值。

**查看 worker 的任务统计**：queue 是当前积压，done\_last\_hour 和 failed\_last\_hour 是最近一小时的完成数和失败数。这是滚动窗口，不是两次采样之间的增量。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：12 月 13 日 18:20，imgworker 的并发从 2 调到 8，一个 worker 同时扛的任务从 2 个变成 8 个，内存跟着涨。底子约 80 MiB，单任务 p99 约 58 MiB，8 个一起跑粗估要 544 MiB，超过了 512 MiB 的上限。冲高时撞上 cgroup 的内存上限，内核回收不出来，就把进程杀了，Last State 记成 OOMKilled。

**机制**：容器的内存上限落在 cgroup v2 的 memory.max 上。用量一碰到上限，内核先回收，memory.events 里的 max 加一；回收不出来、分配又必须满足，就触发 OOM，挑进程杀掉。主进程被杀，容器以 137 退出，kubelet 记一笔 OOMKilled，再把它拉起来。

这个 worker 的上限是 512 MiB，Pod 父 cgroup 的 memory.max 读出来是 536870912 字节，正好 512 MiB。并发是 2 时，80 MiB 底子加两个任务，离上限很远。并发调到 8 以后，按单任务 p99 算（一天窗口里是 60817408 字节，约 58 MiB），8 个一起跑要 544 MiB 左右，比上限多出 32 MiB。不用每个任务都到峰值，几张大图赶到一起就够撞线了。现场的样子也对得上：Last State 是 OOMKilled、退出码 137，这一轮只跑了约 37 分钟；父 cgroup 的 memory.events 里 max 记了 10,417 次，oom\_kill 记了 74 次；内核两小时里记了 4 次 OOM，被杀进程的 anon-rss 约 500 MiB、file-rss 约 10 MiB。

让人迷糊的是 kubectl top，它一直显示 371 到 392 Mi，离上限还有一百多兆。它是隔一段时间采一次的工作集，冲高时间很短，正好落在两次采样之间。监控看着有余量、容器照样被 OOM 杀，这两件事并不矛盾。要留个心眼的是 544 MiB 这个数：它是按 p99 线性相加的估算，不是实测峰值，只说明预算偏紧，哪一次具体怎么撞上的，要看那一刻有几个任务在跑。

处置把每个 Pod 的并发降到 4、副本扩到 6，总并发还是 24。单个 worker 粗估需求降到约 312 MiB，离上限留出两百来兆。复验时六个副本跑了 2 小时 10 分钟没有重启，每个约 260 Mi；近一小时失败 0、完成 2,950、积压 40，改之前每小时要失败 212 个。复验时单任务 p99 略有变化，312 MiB 是按原读数算的预算参考。

**预防**：定并发时把底子、同时跑的任务数和单任务内存分布一起算，p99 拿来初筛，再给高峰和超大输入留余量。监控里写明看的是容器层还是 Pod 父层的内存事件，终止记录按 UID 关联。应用侧可以按图片尺寸限并发，再用完成数、失败率和尾延迟验证容量。

**边界与反例**：OOMKilled、节点驱逐和全局 OOM 是三种不同的死法，要分开查。进程 RSS、工作集和 cgroup 的总记账量也不是同一个口径。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 任务队列 | 任务会同时到峰值吗 |
| worker 进程 | 进程和任务用量分开看 |
| Pod cgroup memory.max | 读数属于哪一层记账 |
| 内核 OOM killer | 终止记录对应哪个时刻 |
| kubelet | 本次运行还是上次运行 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查看容器状态与内存上限、在节点上读取 Pod cgroup 的上限与内存事件、查看并发配置的变更与单任务内存峰值。处置生效后重新检查：在节点上读取 Pod cgroup 的上限与内存事件、查看 imgworker 的 Pod、查看 worker 的任务统计。

### 在节点上读取 Pod cgroup 的上限与内存事件

```bash
U=$(crictl pods --name imgworker -o json | jq -r '.items[0].metadata.uid' | tr - _); P=/sys/fs/cgroup/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod$U.slice; cat $P/memory.max $P/memory.events
```

<details>
<summary>看修复后输出与读法</summary>

```text
536870912
low 0
high 0
max 0
oom 0
oom_kill 0
oom_group_kill 0
```

第一行是 Pod 这一层 cgroup 的 memory.max，单位字节。memory.events 里 max 是撞上上限的次数，oom 是进入 OOM 的次数，oom\_kill 是被 OOM killer 杀掉的进程数。先看清 crictl 选中的是哪个 Pod。

</details>

### 查看 imgworker 的 Pod

```bash
kubectl get pods -n media -l app=imgworker
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                        READY   STATUS    RESTARTS   AGE
imgworker-58d6f9c7b-4kx9p   1/1     Running   0          2h10m
imgworker-58d6f9c7b-8mq3z   1/1     Running   0          2h10m
imgworker-58d6f9c7b-c7v1n   1/1     Running   0          2h10m
imgworker-58d6f9c7b-d2r8w   1/1     Running   0          2h10m
imgworker-58d6f9c7b-p5t6j   1/1     Running   0          2h10m
imgworker-58d6f9c7b-w9h4s   1/1     Running   0          2h10m
```

看每个副本的 RESTARTS、括号里上次重启距今多久，以及 AGE。累计次数除以年龄，只是个粗略的长期频率。

</details>

### 查看 worker 的任务统计

```bash
curl -s http://imgworker.media.svc.cluster.local:9090/stats
```

<details>
<summary>看修复后输出与读法</summary>

```text
{"queue":40,"done_last_hour":2950,"failed_last_hour":0}
```

queue 是当前积压，done\_last\_hour 和 failed\_last\_hour 是最近一小时的完成数和失败数。这是滚动窗口，不是两次采样之间的增量。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

<a id="查看上一次终止原因-1"></a>

### 查看容器状态与内存上限

故障时查询：

```bash
kubectl describe pod imgworker-7c4b9d8f5-hn4x7 -n media | sed -n '/Last State:/,/Restart Count:/p;/Limits:/,/Requests:/p'
```

处置后查询：

```bash
kubectl describe pod imgworker-58d6f9c7b-4kx9p -n media | sed -n '/Last State:/,/Restart Count:/p;/Limits:/,/Requests:/p'
```

<details>
<summary>看修复后输出与读法</summary>

```text
Last State:     <none>
Ready:          True
Restart Count:  0
Limits:
  memory:  512Mi
Requests:
```

先看 Last State 有没有终止记录，有就看 Reason、Exit Code 和 Started、Finished，算出这一次跑了多久。Limits 是容器的内存上限。

</details>

### 查看 Pod 的内存使用

```bash
kubectl top pod -n media -l app=imgworker
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                        CPU(cores)   MEMORY(bytes)
imgworker-58d6f9c7b-4kx9p   840m         262Mi
imgworker-58d6f9c7b-8mq3z   812m         255Mi
imgworker-58d6f9c7b-c7v1n   866m         270Mi
imgworker-58d6f9c7b-d2r8w   798m         249Mi
imgworker-58d6f9c7b-p5t6j   851m         266Mi
imgworker-58d6f9c7b-w9h4s   829m         258Mi
```

kubectl top 给的是周期采样的工作集。内存几秒内冲高又被杀掉时，采样点可能落在冲高之前或重启之后，读数低于 limit，中间照样可能冲高过。这一列适合看常态水位。

</details>

### 查看内核的 cgroup OOM 记录

```bash
journalctl -k --since '-2h' | grep 'Memory cgroup out of memory' | tail -2; echo "count=$(journalctl -k --since '-2h' | grep -c 'Memory cgroup out of memory')"
```

<details>
<summary>看修复后输出与读法</summary>

```text
count=0
```

按时间、PID 和进程名读每条记录，anon-rss 和 file-rss 是两类驻留内存，单位 kB。这几行没有 Pod UID 或 cgroup 路径，count 也是整台节点两小时的总数。

</details>

### 查看并发配置的变更与单任务内存峰值

```bash
kubectl get configmap imgworker-config -n media -o jsonpath='{.data.WORKER_CONCURRENCY}{"\n"}'
git -C ~/deploy-config log -2 --date=format:'%m-%d %H:%M' --format='%h %ad %s' -- media/imgworker
promtool query instant http://prometheus.ops.example:9090 'quantile_over_time(0.99, imgworker_task_peak_rss_bytes[1d])'
```

<details>
<summary>看修复后输出与读法</summary>

```text
4
b37e5a1 12-15 10:31 imgworker: WORKER_CONCURRENCY 4 per pod, replicas 3 -> 6
e91b2d4 12-13 18:20 imgworker: raise WORKER_CONCURRENCY 2 -> 8 for holiday backlog
{} => 59244544 @[1797308400]
```

三段依次是当前并发值、最近两次配置提交、单任务内存峰值在一天里的 p99（字节）。拿基础占用加并发数乘单任务读数，可以粗估一下需求，p99 不是最大值。

</details>

</details>

<details>
<summary>补充说明</summary>

memevents 这条命令只取本节点第一个匹配的 Pod，本案给定它选中的是 hn4x7，现场要用 crictl 的 UID 和 Kubernetes 对象对一下。它读的是 Pod 父 cgroup，容器的 Limits 来自容器层；父层 512 MiB 是这个教学样本的读数，别的环境要实际读。max 和 oom\_kill 只算所读 cgroup 的事件，和容器的 74 次重启不是一一对应。内核 OOM 日志没有 Pod UID 和 cgroup 路径，4 次不一定都是 imgworker，进程 RSS 加起来也不等于 cgroup 用量。配置提交写的是 18:20，实际生效时间和活动任务数要看进程记录。每小时 212 个失败没有逐任务原因，不全是 OOM。新 Pod 的事件计数从 0 开始，不要和旧 Pod 的累计值相减。复验样本好转了，能不能持续要在可比负载下多看几个窗口。Evicted 也可能是临时存储引起的。cgroup 范围的 OOM 可能来自祖先层的限制。页缓存不一定随时能回收，匿名内存受交换配置影响。泄漏、任务峰值和节点压力可以同时存在，要用同一对象、同一窗口的记录区分。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

并发翻一倍，就一定会触发 OOM 吗？

cgroup v2，上限 512 MiB，基础匿名用量 80 MiB，没有交换，也没有其他占用。所有任务同时持有各自的匿名内存，需求按线性相加估算。

| 组别 | 同时处理任务数 | 每任务模型用量 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 4 个 | 20 MiB | 模型总用量 160 MiB | 80 加 4 乘 20 得 160，低于上限。这组任务不会因此触发 OOM，现场还要核对同一 cgroup 里其他被记账的内存。 | 对照活动任务数、同一 cgroup 的内存分类和上限，不能只看采样的工作集。 |
| B | 4 个 | 58 MiB | 模型总用量 312 MiB | 80 加 4 乘 58 得 312，仍在上限以下。单个任务变大不一定导致终止，关键看同时记账的总量。 | 把任务并发的时间段和匿名内存变化对起来，再查同一时段 OOM 事件的增量。 |
| C | 8 个 | 20 MiB | 模型总用量 240 MiB | 80 加 8 乘 20 得 240，任务数翻倍后仍有余量。只看并发数，看不出内存会不会超限。 | 比较并发配置和实际活动的任务数，再核对内存事件和终止时间。 |
| D | 8 个 | 58 MiB | 544 MiB 需求触发模型 OOM | 80 加 8 乘 58 得 544。没有交换、回收不掉的匿名需求超过 512 MiB，会在分配时触发 OOM，用量并不会稳定停在 544。 | 关联同一 cgroup 的上限事件、OOM 终止记录和任务时刻，单凭退出码 137 定不了因。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 内存上限（MiB） | 512 | 512 | 512 | 512 |
| 理论需求（MiB） | 160 | 312 | 240 | 544 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一个可丢弃的 Kubernetes 集群（kind 即可），能拉取 python:3.12-alpine。查看内核记录要登录节点，kind 里可以用 docker exec 进入节点容器，这一步只读。实验 Pod 的内存上限是 64Mi，OOM 只发生在它自己的 cgroup 里。动手前先跑 kubectl config current-context，看清楚指向的是本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NS=atlas-oom-$RUN && kubectl create namespace "$NS" && kubectl label namespace "$NS" atlas.example/lab-run="$RUN"
kubectl apply -n "$NS" -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: hog
spec:
  restartPolicy: Never
  containers:
  - name: hog
    image: python:3.12-alpine
    command: ["python3", "-c", "x = b'a' * (100 * 1024 * 1024); import time; time.sleep(600)"]
    resources:
      requests: {memory: 64Mi}
      limits: {memory: 64Mi}
EOF
sleep 20; kubectl get pod hog -n "$NS" -o wide
kubectl get pod hog -n "$NS" -o jsonpath='{.status.containerStatuses[0].state.terminated}{"\n"}'
# 在上一步显示的节点上执行，只读
journalctl -k --since '-10m' | grep 'Memory cgroup out of memory' | tail -1
```

预期与验证：Pod 进入 OOMKilled，terminated 里 reason 为 OOMKilled、exitCode 为 137。节点内核记下一条 Memory cgroup out of memory，anon-rss 接近 64 MiB。节点上同时还有别的 OOM 时，按时间和进程名 python3 找出本次那条。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的服务、数值、内核记录与输出为教学推演。memory.events 的语义以 Linux cgroup v2 文档为准。路径按 systemd cgroup 驱动示意，本案给定节点候选为 hn4x7，父层 memory.max 的样本为 512 MiB，实际 kubelet 配置、QoS 和层级可能不同。

探针没有展示 UID 关联结果、完整 OOM cgroup 路径或活动任务曲线，因此不能把节点日志、父层事件与单个容器重启直接合并。80 MiB 基础占用来自容量说明，单任务约 58 MiB 是一天窗口 p99，线性相加只表示模型需求，不是已测的并发峰值。

课程仓库 labs/linux 的 linux-memory-kinds 做过内存记账的单变量实测，不覆盖本案 OOM 终止。本页实验命令未经课程作者执行，属于未实测步骤，预期按官方文档与机制推演，实际结果以隔离环境为准。

本案容器状态的故障时样本取自 imgworker-7c4b9d8f5-hn4x7，修后样本按教学约定取自 imgworker-58d6f9c7b-4kx9p。节点 memory.events 使用运行时查询得到的 Pod cgroup；真实采集需独立核对其 Pod UID、所在节点与容器身份，才能与容器状态样本对应。

内容修订：1。

- [Kubernetes 文档：Assign Memory Resources to Containers and Pods](<https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/>)
- [Linux 内核文档：Control Group v2](<https://docs.kernel.org/admin-guide/cgroup-v2.html>)
- [Linux v5.14 源码：try\_charge\_memcg](<https://github.com/torvalds/linux/blob/v5.14/mm/memcontrol.c#L2582>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [进程以 137 退出，谁杀的？](memory-oom.md)
- [内存只给 50 MiB，怎么写完了 80 MiB 的文件？](page-cache.md)
- [Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md)
- [CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md)

</details>

上一篇：[发布 3.8.0 后，订单服务一直在重启](probe-loop.md) · 下一篇：[同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
