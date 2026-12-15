# 图片任务每隔几十分钟中断一次

图片处理 worker 每隔 20 至 45 分钟重启一次，正在处理的任务随之失败。监控里内存一直在 limit 以下，重启间隔也不规律。要找到采样曲线之外的那一刻发生了什么。

值班演练 · 第 9 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/oom-restart) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 任务队列 | 任务是否同时处于峰值 |
| worker 进程 | 分开看进程与任务用量 |
| Pod cgroup memory.max | 读数属于哪层内存记账 |
| 内核 OOM killer | 终止记录对应哪个时刻 |
| kubelet | 区分本次与上次运行状态 |

## 现场问题

从 12 月 13 日晚开始，media 命名空间的 imgworker 每个副本每两小时重启 3 至 5 次。kubectl top 显示内存在 380 Mi 左右，limit 为 512Mi。每次重启都有几十个任务失败并重新排队。

影响：图片处理失败率约 15%，队列积压超过 5,000 个任务，商品图上新延迟数小时。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看 imgworker 的 Pod

```bash
kubectl get pods -n media -l app=imgworker
```

<details>
<summary>展开故障时观察</summary>

```text
NAME                        READY   STATUS    RESTARTS        AGE
imgworker-7c4b9d8f5-2vq8k   1/1     Running   71 (14m ago)    9d
imgworker-7c4b9d8f5-hn4x7   1/1     Running   74 (3m ago)     9d
imgworker-7c4b9d8f5-t6w2c   1/1     Running   69 (27m ago)    9d
```

</details>

### 查看上一次终止原因

```bash
kubectl describe pod imgworker-7c4b9d8f5-hn4x7 -n media | sed -n '/Last State:/,/Restart Count:/p;/Limits:/,/Requests:/p'
```

<details>
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

```text
{"queue":5230,"done_last_hour":1180,"failed_last_hour":212}
```

</details>

## 提出判断与处置

### 判断候选

1. 内存泄漏，随运行时间增长
2. 节点内存不足，Pod 被驱逐
3. 采样值低于 limit，是内核误杀
4. 并发调高后峰值超过 limit

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 并发降到 4，副本扩到 6

```bash
kubectl -n media patch configmap imgworker-config --type=merge -p '{"data":{"WORKER_CONCURRENCY":"4"}}'
kubectl -n media scale deployment imgworker --replicas=6
kubectl -n media rollout restart deployment imgworker
```

2. 把 memory limit 提到 4Gi

```bash
kubectl -n media set resources deployment imgworker --limits=memory=4Gi
```

3. 只提高 memory requests

```bash
kubectl -n media set resources deployment imgworker --requests=memory=512Mi
```

4. 每 30 分钟定时重启 worker

```bash
# 演练模拟：新增 CronJob，每 30 分钟执行 kubectl rollout restart deployment imgworker
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 内存泄漏，随运行时间增长（不成立）：推翻依据：每次运行时长从 20 到 45 分钟不等，被杀前的采样值并不随时间单调上升；超限与同时处理的大图数量有关。何时再考虑：工作集随运行时间稳定上升，重启间隔大致固定。
- 节点内存不足，Pod 被驱逐（不成立）：推翻依据：Reason 是 OOMKilled 而不是 Evicted，内核记录的是 Memory cgroup out of memory，即容器自身上限被触及。何时再考虑：事件出现 Evicted，或内核记录的是全局 Out of memory。
- 采样值低于 limit，是内核误杀（不成立）：推翻依据：kubectl top 是周期采样；memory.events 的 max 与 oom\_kill 计数、内核记录的 anon-rss 都说明进程确实触及了上限。何时再考虑：memory.events 中 oom\_kill 不增长，而容器仍以 137 退出。
- 并发调高后峰值超过 limit（成立）：12 月 13 日把并发从 2 调到 8，重启随即开始；按单任务峰值约 58 MiB 计算，8 个任务同时达到峰值时约 544 MiB，超过 512 MiB 的上限，触发 cgroup OOM。

### 处置说明

- 并发降到 4，副本扩到 6（有效）：每个 Pod 的峰值约 80 + 4 × 58 ≈ 312 MiB，在 512 MiB 上限内留有余量；总并发仍为 24，与调整前相同，吞吐不下降。生产中应通过配置仓库提交同样的改动。改完观察 oom\_kill 计数、重启次数和任务统计。
- 把 memory limit 提到 4Gi（不采用）：能止住 OOM，但每个 Pod 的上限扩大 8 倍，异常大图或缺陷时一个 Pod 就能吃掉节点大量内存；requests 不变时调度器仍按小请求放置 Pod，节点更容易整体内存不足。何时适用：按实测峰值计算后确实需要更高的上限，并同步调整 requests。
- 只提高 memory requests（不采用）：requests 只影响调度与驱逐顺序，OOM 由 limit 决定，上限仍是 512Mi，进程照样被杀。何时适用：Pod 因节点内存不足被驱逐，需要提高调度保障时。
- 每 30 分钟定时重启 worker（不采用）：这是针对内存泄漏的权宜之计，对并发峰值无效：OOM 可能在重启后几分钟内发生，定时重启还会额外中断正在处理的任务。何时适用：确认存在缓慢泄漏、修复前需要临时控制。

### 证据解释

**查看 imgworker 的 Pod**：自 12 月 13 日晚以来，3 个副本各重启约 70 次，单次运行 20 到 45 分钟不等，间隔不规律。修复后 6 个副本运行 2 小时 10 分钟没有重启，这是状态复验。

**查看上一次终止原因**：Reason 为 OOMKilled、退出码 137（128 + 9，SIGKILL），这次运行了约 37 分钟。可以确定是内存超限被内核终止，但还不知道为什么会超限、为什么时间不规律。修复后 limit 保持 512Mi，没有新的终止记录。

**查看 Pod 的内存使用**：kubectl top 读取的是周期采样的工作集，内存在几秒内冲高又被杀掉时，采样点很可能落在冲高之前或重启之后。380 Mi 的读数不能证明「从未超限」。修复后每个副本约 260 Mi。

**在节点上读取 Pod cgroup 的上限与内存事件**：Pod 级 cgroup 跨容器重启保留，memory.max 为 512 MiB。本节点上的 imgworker Pod 是 hn4x7。max 10417 表示用量 10,417 次触及上限并触发回收，oom\_kill 74 表示 74 次由 OOM killer 杀死进程，与该 Pod 的 74 次重启相符。修复后（新的 Pod，计数从零开始）运行 2 小时 max 与 oom\_kill 都是 0，这是节点层的状态复验。

**查看内核的 cgroup OOM 记录**：被杀时匿名内存约 500 MiB，加上文件页已触及 512 MiB 上限。匿名内存无法通过回收页缓存释放，只能由 OOM killer 终止进程。两小时内这个节点有 4 次。修复后两小时内为 0。

**查看并发配置的变更与单任务内存峰值**：12 月 13 日 18:20 把每个 Pod 的并发从 2 调到 8，与重启开始的时间吻合。单个任务的 p99 峰值约 58 MiB，进程基础占用约 80 MiB：8 个大图同时处理时约 80 + 8 × 58 ≈ 544 MiB，超过 512 MiB；多数时刻并发任务没有同时达到峰值，所以重启时间不规律。修复后每个 Pod 并发 4，峰值约 312 MiB。

**查看 worker 的任务统计**：每小时失败 212 个，都是进程被杀时正在处理的任务。修复后失败为 0、吞吐提高、积压基本清空，这是业务层复验。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：describe、memevents、config。处置生效后重新检查：memevents、pods、stats。

### 在节点上读取 Pod cgroup 的上限与内存事件

```bash
U=$(crictl pods --name imgworker -o json | jq -r '.items[0].metadata.uid' | tr - _); P=/sys/fs/cgroup/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod$U.slice; cat $P/memory.max $P/memory.events
```

<details>
<summary>展开修复后观察</summary>

```text
536870912
low 0
high 0
max 0
oom 0
oom_kill 0
oom_group_kill 0
```

</details>

### 查看 imgworker 的 Pod

```bash
kubectl get pods -n media -l app=imgworker
```

<details>
<summary>展开修复后观察</summary>

```text
NAME                        READY   STATUS    RESTARTS   AGE
imgworker-58d6f9c7b-4kx9p   1/1     Running   0          2h10m
imgworker-58d6f9c7b-8mq3z   1/1     Running   0          2h10m
imgworker-58d6f9c7b-c7v1n   1/1     Running   0          2h10m
imgworker-58d6f9c7b-d2r8w   1/1     Running   0          2h10m
imgworker-58d6f9c7b-p5t6j   1/1     Running   0          2h10m
imgworker-58d6f9c7b-w9h4s   1/1     Running   0          2h10m
```

</details>

### 查看 worker 的任务统计

```bash
curl -s http://imgworker.media.svc.cluster.local:9090/stats
```

<details>
<summary>展开修复后观察</summary>

```text
{"queue":40,"done_last_hour":2950,"failed_last_hour":0}
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看上一次终止原因

```text
Last State:     <none>
Ready:          True
Restart Count:  0
Limits:
  memory:  512Mi
Requests:
```

### 查看 Pod 的内存使用

```text
NAME                        CPU(cores)   MEMORY(bytes)
imgworker-58d6f9c7b-4kx9p   840m         262Mi
imgworker-58d6f9c7b-8mq3z   812m         255Mi
imgworker-58d6f9c7b-c7v1n   866m         270Mi
imgworker-58d6f9c7b-d2r8w   798m         249Mi
imgworker-58d6f9c7b-p5t6j   851m         266Mi
imgworker-58d6f9c7b-w9h4s   829m         258Mi
```

### 查看内核的 cgroup OOM 记录

```text
count=0
```

### 查看并发配置的变更与单任务内存峰值

```text
4
b37e5a1 12-15 10:31 imgworker: WORKER_CONCURRENCY 4 per pod, replicas 3 -> 6
e91b2d4 12-13 18:20 imgworker: raise WORKER_CONCURRENCY 2 -> 8 for holiday backlog
{} => 59244544 @[1797308400]
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：12 月 13 日为消化积压，把每个 imgworker Pod 的并发从 2 调到 8。多张大图同时处理时，进程匿名内存约 544 MiB，超过 512 MiB 的 limit，被 cgroup OOM killer 终止，正在处理的任务全部失败。

**机制**：limit 写入 cgroup v2 的 memory.max。用量触及上限时，内核先尝试回收（memory.events 的 max 计数增加）；匿名内存无法通过回收释放，回收失败后 OOM killer 在该 cgroup 内选择进程终止（oom\_kill 增加），容器以 137 退出，kubelet 记录 OOMKilled 并重启容器。kubectl top 的周期采样看不到短时间的峰值。

**预防**：按「基础占用 + 并发数 × 单任务峰值」设置 limit 或并发上限，并在配置变更评审中计算；对 memory.events 的 oom\_kill 或容器 OOMKilled 次数告警；应用侧对单任务内存设置保护，例如按图片尺寸限流。

**边界与反例**：反例：Reason 为 Evicted 时是节点内存压力驱逐，与 limit 无关；内核记录的是全局 Out of memory 时，问题在节点层。页缓存计入 memory.max 但可回收，单纯的大量读写文件通常不会导致 OOM。工作集随时间单调上升时，应按内存泄漏排查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

并发翻倍一定会触发 OOM 吗？

cgroup v2，上限 512 MiB，基础匿名用量 80 MiB。无交换或其他占用。所有任务同时持有各自的匿名内存，按线性加和估算需求。

| 组别 | 同时处理任务数 | 每任务模型用量 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 4 个 | 20 MiB | 模型总用量 160 MiB | 80 加 4 乘 20 得 160，低于模型上限。本格不因该组任务触发 OOM，现场还需核对其他被记账内存。 | 对齐活动任务数、同一 cgroup 的内存分类与上限，不能只看采样工作集。 |
| B | 4 个 | 58 MiB | 模型总用量 312 MiB | 80 加 4 乘 58 得 312，仍低于上限。单任务变大不必然导致终止，关键是同时记账的总量。 | 将任务并发时间与匿名内存变化关联，并检查同窗 OOM 事件增量。 |
| C | 8 个 | 20 MiB | 模型总用量 240 MiB | 80 加 8 乘 20 得 240，任务数增加后仍有模型余量。并发数本身不足以推断内存超限。 | 比较并发配置与实际活动任务数，再核对内存事件和终止时间。 |
| D | 8 个 | 58 MiB | 544 MiB 需求触发模型 OOM | 80 加 8 乘 58 得 544。无交换且无法回收的匿名需求超过 512 MiB，可在分配时触发 OOM，不表示用量必然稳定到 544。 | 关联同一 cgroup 的上限事件、OOM 终止记录与任务时刻，退出码 137 单独不足以定因。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 内存上限（MiB） | 512 | 512 | 512 | 512 |
| 理论需求（MiB） | 160 | 312 | 240 | 544 |

</details>

## 独立复现与预检

可丢弃的 Kubernetes 集群（kind 即可），能拉取 python:3.12-alpine；查看内核记录需要登录节点（kind 中可用 docker exec 进入节点容器），该步只读。实验 Pod 的内存上限为 64Mi，OOM 只发生在它自己的 cgroup 内。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。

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

预期与验证：Pod 进入 OOMKilled，terminated 中 reason 为 OOMKilled、exitCode 为 137；节点内核记录一条 Memory cgroup out of memory，anon-rss 接近 64 MiB。节点上同时有其他 OOM 时，按时间和进程名 python3 对应本次记录。

## 清理

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本案的服务、数值、内核记录与命令输出为教学推演，不是实测样本。memory.events 字段含义以 Linux 内核 cgroup v2 文档为准；kubelet 的 cgroup 路径按 systemd cgroup 驱动示意，不同节点配置可能不同。内存记账的单变量实测见课程仓库 labs/linux（观察项 linux-memory-kinds），它不覆盖 OOM 终止。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

- [Kubernetes 文档：Assign Memory Resources to Containers and Pods](<https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/>)
- [Linux 内核文档：Control Group v2](<https://docs.kernel.org/admin-guide/cgroup-v2.html>)
- [Linux v5.14 源码：try\_charge\_memcg](<https://github.com/torvalds/linux/blob/v5.14/mm/memcontrol.c#L2582>)

## 关联课程与演练

- [memory-oom](memory-oom.md)
- [page-cache](page-cache.md)
- [node-pressure](node-pressure.md)
- [cpu-latency](cpu-latency.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
