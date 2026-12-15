<a id="图片任务每隔几十分钟中断一次"></a>

# 内存没到上限，图片 worker 却隔一阵就重启

## 现场问题

从 12 月 13 日晚开始，media 命名空间的 imgworker 每个副本每两小时重启 3 到 5 次。kubectl top 显示内存在 380 Mi 左右，limit 是 512Mi。每次重启都有几十个任务失败，重新排队。按应用的容量说明，worker 进程本身空载时约占 80 MiB 内存。

影响：图片处理失败率约 15%，队列积压超过 5,000 个任务，商品图上新要晚好几个小时。

<details>
<summary>看案情提要</summary>

12 月 13 日晚起，图片 worker 隔 20 到 45 分钟就重启一次，监控内存却一直低于 limit。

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

对照 RESTARTS、最近一次重启距今的时间和 AGE，分别记录每个副本。累计次数除以对象年龄只能得到粗略的长期频率，最近一次时间错开也不能还原完整重启过程。若要找开始恶化的时刻或比较前后频率，需要重启历史，并先确认是否更换过 Pod。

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

先看 Last State 是否有终止记录。有记录时对照 Reason、Exit Code 与 Started、Finished，再看 Restart Count。Limits 是容器内存上限。终止记录说明那次运行怎样结束，具体原因还需其他证据；记录为空时按当前查询范围读取。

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

kubectl top 给的是周期采样的工作集。内存几秒内冲高又被杀掉时，采样点可能落在冲高之前或重启之后，读数低于 limit 证明不了从没超过。这一列适合看常态水位。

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

第一行是所选 Pod 层 cgroup 的 memory.max，单位为字节，memory.events 的 max、oom、oom\_kill 分别记录触及上限、进入 OOM 和被 OOM killer 杀死的进程次数。先把 crictl 选到的 Pod UID 与 Kubernetes 对象对上，确认路径、层级和计数范围，再与容器终止记录关联。计数会随 cgroup 生命周期变化，前后若换了 Pod，应各自在自己的观察窗口内比较增量，不能把归零当成旧计数减少。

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

按时间和 Killed process 后的 PID、进程名读取记录，total-vm 是虚拟地址空间，anon-rss 与 file-rss 是不同类型的驻留内存，单位按日志的 kB 读。Memory cgroup out of memory 提示发生了 cgroup 范围的 OOM，但这几行没有 Pod UID 或 cgroup 路径，仍需补查归属。count 覆盖整台节点最近两小时，不能直接当成某一个容器的终止次数。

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

三段依次是 ConfigMap 中的并发值、配置提交记录、单任务峰值指标在一天窗口内的 p99，指标单位为字节。提交和配置不代表进程已经采用它，关联重启时间前还需核对部署生效时间与实际并发。可用基础占用加并发数乘单任务读数粗估需求，但 p99 不是最大值，各任务也未必同时到峰值，不能当作确定的内存上界。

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

queue 是当前积压，done\_last\_hour 和 failed\_last\_hour 是最近一小时的完成数与失败数。比较前后先核对采样时间，滚动一小时窗口的变化不等于两个采样点之间的增量。要把某次失败归到重启上，仍需任务时间、失败原因和对应容器的终止记录。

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

- 内存泄漏，随运行时间增长（不成立）：重启与提高并发的时间接近，使任务并发成为优先核查项，但间隔不固定排除不了泄漏。这里没有给出同一进程从启动到终止的内存曲线。若要区分泄漏和任务峰值，应对照活动任务、内存分类与增长趋势，而不只看重启间隔。
- 节点内存不足，Pod 被驱逐（不成立）：上次终止记录是 OOMKilled，不是 Pod 的 Evicted 状态，支持先查 OOM。内核片段提示发生了 cgroup 范围的 OOM，但没有提供可直接关联该 Pod 的路径。容器层、Pod 父层或节点其他压力仍需按 UID、cgroup 和时间区分，不能据节点日志就认定是这个容器自己的上限。
- 采样值低于 limit，是内核误杀（不成立）：采样低于 limit 并不与 OOMKilled 矛盾，它可能错过短暂的内存压力。memory.events 的事件和内核 OOM 行还能提供线索，但必须先确认采样对象及层级，RSS 也不能直接当成整个 cgroup 的记账量。137 不是 OOM 的充分证明，计数不增长时还要核对是否换了 cgroup 或发生其他终止。
- 并发调高后峰值超过 limit（成立）：配置记录显示并发从 2 调到 8，时间与重启开始接近。用基础占用约 80 MiB 加上 8 × 单任务 p99 约 58 MiB，粗估需求约 544 MiB，提示可能超出 512 MiB 预算。p99 不是任务最大值，任务也未必同时到峰值，因此这个算式只支持优先假设，仍需活动任务与同层内存事件核实。

### 处置说明

- 并发降到 4，副本扩到 6（有效）：把每 Pod 并发降到 4 后，沿用原有读数粗估需求为 80 + 4 × 58 ≈ 312 MiB，相对 512 MiB 有更大余量，但不是确定上界。3 × 8 与 6 × 4 的配置总并发都是 24，实际吞吐仍取决于任务、CPU 和调度，需用完成数与失败数验证。实际变更还要同步配置仓库，复查同一对象的 OOM 事件、重启和队列。
- 把 memory limit 提到 4Gi（不采用）：更高的 limit 可能缓解触及当前预算的 OOM，但不能保证消除泄漏、祖先 cgroup 限制或节点压力。上限放大 8 倍时，还要评估大图峰值、requests 与节点可承载量。只有同对象的内存观察支持增加预算，并完成容量评估后，才适合调整。
- 只提高 memory requests（不采用）：仅提高 requests 没有直接提高已显示的 512Mi 容器上限，不能据此解决单次内存分配的预算问题。requests 会影响调度和部分资源压力处理，实际 OOM 还要核对容器及祖先 cgroup 的限制。若问题是节点资源保障不足，再结合事件评估请求量。
- 每 30 分钟定时重启 worker（不采用）：定时重启没有降低任务并发或单任务内存需求，还会主动打断正在处理的任务。只有同一进程的内存曲线支持缓慢泄漏，且暂时无法修复时，才可能作为经评估的临时措施。它不能代替本案对并发与内存预算的核查。

### 证据解释

**查看 imgworker 的 Pod**：对照 RESTARTS、最近一次重启距今的时间和 AGE，分别记录每个副本。累计次数除以对象年龄只能得到粗略的长期频率，最近一次时间错开也不能还原完整重启过程。若要找开始恶化的时刻或比较前后频率，需要重启历史，并先确认是否更换过 Pod。

**查看容器状态与内存上限**：先看 Last State 是否有终止记录。有记录时对照 Reason、Exit Code 与 Started、Finished，再看 Restart Count。Limits 是容器内存上限。终止记录说明那次运行怎样结束，具体原因还需其他证据；记录为空时按当前查询范围读取。

**查看 Pod 的内存使用**：kubectl top 给的是周期采样的工作集。内存几秒内冲高又被杀掉时，采样点可能落在冲高之前或重启之后，读数低于 limit 证明不了从没超过。这一列适合看常态水位。

**在节点上读取 Pod cgroup 的上限与内存事件**：第一行是所选 Pod 层 cgroup 的 memory.max，单位为字节，memory.events 的 max、oom、oom\_kill 分别记录触及上限、进入 OOM 和被 OOM killer 杀死的进程次数。先把 crictl 选到的 Pod UID 与 Kubernetes 对象对上，确认路径、层级和计数范围，再与容器终止记录关联。计数会随 cgroup 生命周期变化，前后若换了 Pod，应各自在自己的观察窗口内比较增量，不能把归零当成旧计数减少。

**查看内核的 cgroup OOM 记录**：按时间和 Killed process 后的 PID、进程名读取记录，total-vm 是虚拟地址空间，anon-rss 与 file-rss 是不同类型的驻留内存，单位按日志的 kB 读。Memory cgroup out of memory 提示发生了 cgroup 范围的 OOM，但这几行没有 Pod UID 或 cgroup 路径，仍需补查归属。count 覆盖整台节点最近两小时，不能直接当成某一个容器的终止次数。

**查看并发配置的变更与单任务内存峰值**：三段依次是 ConfigMap 中的并发值、配置提交记录、单任务峰值指标在一天窗口内的 p99，指标单位为字节。提交和配置不代表进程已经采用它，关联重启时间前还需核对部署生效时间与实际并发。可用基础占用加并发数乘单任务读数粗估需求，但 p99 不是最大值，各任务也未必同时到峰值，不能当作确定的内存上界。

**查看 worker 的任务统计**：queue 是当前积压，done\_last\_hour 和 failed\_last\_hour 是最近一小时的完成数与失败数。比较前后先核对采样时间，滚动一小时窗口的变化不等于两个采样点之间的增量。要把某次失败归到重启上，仍需任务时间、失败原因和对应容器的终止记录。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：提高并发后，同一个 worker 可能同时承担更多任务内存，因而是本案优先采用的 OOM 解释。已见的 OOMKilled 证明上一次容器终止与 OOM 有关，而 80 + 8 × 58 ≈ 544 MiB 只是基于单任务 p99 的需求估算。它既不是实测峰值，也不表示受限 cgroup 曾稳定占用 544 MiB，具体触发过程还需同一对象的任务与内存记录。

**机制**：cgroup v2 用 memory.max 限制对应层级的内存。触及限制时内核尝试回收，memory.events 的 max 可增加，无法满足分配时可能进入 OOM 并杀死进程。匿名页能否回收与交换等条件有关，文件页也可能因脏页回写等原因无法立即释放，不能按内存类别一概判断。

查到的容器 Last State 是 OOMKilled、退出码 137，运行约 37 分钟。kubectl top 的 371 至 392 Mi 是其他采样时刻的工作集，不是被杀瞬间的总记账量。本案给定 memevents 选中的 Pod 是 hn4x7，但命令本身只取本节点第一个匹配项，现场仍要把 crictl 的 UID 与 Kubernetes 对象对上。

命令读取 Pod 父 cgroup，而容器 Limits 来自容器层。所给父层 memory.max 为 536870912 字节，即 512 MiB，这是这个教学样本的读数，不能从容器 limit 自动推出其他环境的父层上限。max 为 10,417、oom\_kill 为 74，只能先归到所读 cgroup 的事件范围，不能把它与容器的 74 次重启当作一一对应。父子 cgroup 的限制、事件汇总方式与生命周期都需核实。

内核两小时计数为 4，日志中的进程有约 500 MiB anon-rss 和约 10 MiB file-rss。这些行没有 Pod UID 或 cgroup 路径，既不能直接认定四次都属于 imgworker，也不能把进程 RSS 相加当成整个 cgroup 的精确用量。需要完整 OOM 上下文与 PID、cgroup 归属来关联终止。

配置提交在 12 月 13 日 18:20 将并发从 2 调到 8，当前配置也为 8，但实际生效时间与活动任务数仍需进程记录。单任务指标在一天窗口内的 p99 为 60817408 字节，约 58 MiB。用基础占用 80 MiB 线性相加得到 544 MiB，说明预算可能偏紧，不能证明任务曾同时达到这个数。每小时失败 212 个也没有逐任务原因，不能全部归到 OOM。

复验中，新 Pod 的事件计数为 0，不能与旧 Pod 的累计值直接相减，需在新对象内观察后续增量。六个副本的快照显示运行 2 小时 10 分钟且零重启，每 Pod 约 260 Mi。当前并发为 4，单任务指标 p99 也略有变化，粗估需求约 312 MiB 仍只是预算参考。任务统计展示近一小时零失败、完成 2,950、积压 40，支持这些复验样本改善，持续性要在可比负载与完整窗口下继续确认。

**预防**：将基础占用、活动任务数和任务内存分布一起纳入并发预算，p99 估算用于筛查，另留高峰和异常输入的余量。监控时明确是容器还是 Pod 父层的内存事件，以 UID 和 cgroup 生命周期关联终止记录。应用侧可按图片尺寸限制任务并发，再用完成数、失败率与尾延迟验证容量。

**边界与反例**：OOMKilled、节点驱逐与全局 OOM 需分开核查。Evicted 也可能涉及临时存储等资源，不能只按内存解释。cgroup 范围 OOM 可能来自祖先限制，进程 RSS、工作集与 cgroup 总记账量不是同一口径。页缓存并非随时都能回收，匿名内存也受交换配置影响。泄漏、任务峰值和节点压力可以并存，应以同对象、同窗口的记录区分。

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

第一行是所选 Pod 层 cgroup 的 memory.max，单位为字节，memory.events 的 max、oom、oom\_kill 分别记录触及上限、进入 OOM 和被 OOM killer 杀死的进程次数。先把 crictl 选到的 Pod UID 与 Kubernetes 对象对上，确认路径、层级和计数范围，再与容器终止记录关联。计数会随 cgroup 生命周期变化，前后若换了 Pod，应各自在自己的观察窗口内比较增量，不能把归零当成旧计数减少。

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

对照 RESTARTS、最近一次重启距今的时间和 AGE，分别记录每个副本。累计次数除以对象年龄只能得到粗略的长期频率，最近一次时间错开也不能还原完整重启过程。若要找开始恶化的时刻或比较前后频率，需要重启历史，并先确认是否更换过 Pod。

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

queue 是当前积压，done\_last\_hour 和 failed\_last\_hour 是最近一小时的完成数与失败数。比较前后先核对采样时间，滚动一小时窗口的变化不等于两个采样点之间的增量。要把某次失败归到重启上，仍需任务时间、失败原因和对应容器的终止记录。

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

先看 Last State 是否有终止记录。有记录时对照 Reason、Exit Code 与 Started、Finished，再看 Restart Count。Limits 是容器内存上限。终止记录说明那次运行怎样结束，具体原因还需其他证据；记录为空时按当前查询范围读取。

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

kubectl top 给的是周期采样的工作集。内存几秒内冲高又被杀掉时，采样点可能落在冲高之前或重启之后，读数低于 limit 证明不了从没超过。这一列适合看常态水位。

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

按时间和 Killed process 后的 PID、进程名读取记录，total-vm 是虚拟地址空间，anon-rss 与 file-rss 是不同类型的驻留内存，单位按日志的 kB 读。Memory cgroup out of memory 提示发生了 cgroup 范围的 OOM，但这几行没有 Pod UID 或 cgroup 路径，仍需补查归属。count 覆盖整台节点最近两小时，不能直接当成某一个容器的终止次数。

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

三段依次是 ConfigMap 中的并发值、配置提交记录、单任务峰值指标在一天窗口内的 p99，指标单位为字节。提交和配置不代表进程已经采用它，关联重启时间前还需核对部署生效时间与实际并发。可用基础占用加并发数乘单任务读数粗估需求，但 p99 不是最大值，各任务也未必同时到峰值，不能当作确定的内存上界。

</details>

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
| C | 8 个 | 20 MiB | 模型总用量 240 MiB | 80 加 8 乘 20 得 240，任务数翻倍后仍有余量。只看并发数，推不出内存会超限。 | 比较并发配置和实际活动的任务数，再核对内存事件和终止时间。 |
| D | 8 个 | 58 MiB | 544 MiB 需求触发模型 OOM | 80 加 8 乘 58 得 544。没有交换、回收不掉的匿名需求超过 512 MiB，会在分配时触发 OOM，用量并不会稳定停在 544。 | 关联同一 cgroup 的上限事件、OOM 终止记录和任务时刻，单凭退出码 137 定不了因。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 内存上限（MiB） | 512 | 512 | 512 | 512 |
| 理论需求（MiB） | 160 | 312 | 240 | 544 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一个可丢弃的 Kubernetes 集群（kind 即可），能拉取 python:3.12-alpine。查看内核记录要登录节点，kind 里可以用 docker exec 进入节点容器，这一步只读。实验 Pod 的内存上限是 64Mi，OOM 只发生在它自己的 cgroup 里。动手前用 kubectl config current-context 确认当前指向本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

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

- [进程以 137 结束，从哪里查原因](memory-oom.md)
- [文件写了 80 MiB，内存只限 50 MiB](page-cache.md)
- [节点有压力，先读条件和时间](node-pressure.md)
- [CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md)

</details>

上一篇：[发布 3.8.0 后，订单服务一直在重启](probe-loop.md) · 下一篇：[同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
