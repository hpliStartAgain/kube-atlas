<a id="监控显示内存充足新副本却排不上"></a>

# 内存还空着一大半，扩出来的副本却排不上

## 现场问题

01:00 报表任务 report-worker 按计划从 0 扩到 4 个副本，到 01:14 仍然全部 Pending。事件提示 Insufficient memory，节点内存使用率却在 38% 到 42% 之间。报表队列一直在积压。

影响：当天的报表生成不出来，队列里积压了 1,800 多个任务，早上的经营报表会缺失。

<details>
<summary>看案情提要</summary>

01:00 扩出的 4 个报表副本全部 Pending。事件说内存不足，节点内存使用率却只有四成左右。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/pending-fit) · 约 20 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看 report-worker 的 Pod

```bash
kubectl get pods -n batch -l app=report-worker
```

<details>
<summary>看检查线索</summary>

用 NAME、READY、STATUS、RESTARTS 和 AGE 记录每个副本当前的状态。Pending 可能涵盖等待调度以及调度后尚未完成的准备，是否已分配节点需另查 NODE 或 Pod 条件。前后名称中的模板哈希若不同，应先核对所属 ReplicaSet，分别跟踪两批对象。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME                             READY   STATUS    RESTARTS   AGE
report-worker-6d9f7c5b8-2nq4x    0/1     Pending   0          14m
report-worker-6d9f7c5b8-7kd8w    0/1     Pending   0          14m
report-worker-6d9f7c5b8-g5m2t    0/1     Pending   0          14m
report-worker-6d9f7c5b8-x2lqk    0/1     Pending   0          14m
```

</details>

<a id="查看调度失败事件"></a>

### 查看副本的调度与启动事件

```bash
kubectl describe pod report-worker-6d9f7c5b8-x2lqk -n batch | sed -n '/^Events:/,$p'
```

<details>
<summary>看检查线索</summary>

沿 Age、Reason 和 Message 读事件。若有 FailedScheduling，区分请求余量、污点等过滤原因，节点计数可能跨原因重叠。preemption 部分说明抢占是否有帮助。Scheduled、Created、Started 分别记录节点分配、容器创建和启动，业务是否工作还需另查。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Events:
  Type     Reason            Age                 From               Message
  ----     ------            ----                ----               -------
  Warning  FailedScheduling  2m (x4 over 14m)    default-scheduler  0/6 nodes are available: 3 Insufficient memory, 3 node(s) had untolerated taint {dedicated: gpu}. no new claims to deallocate, preemption: 0/6 nodes are available: 3 No preemption victims found for incoming pod, 3 Preemption is not helpful for scheduling.
```

</details>

### 查看节点实际资源使用

```bash
kubectl top nodes
```

<details>
<summary>看检查线索</summary>

按节点读取 MEMORY(bytes) 和 MEMORY(%)，区分通用节点与 GPU 节点的实际使用水位。调度用的是 requests，使用率低也不能证明新 Pod 放得下，需另查可分配量和已分配请求。GPU 节点是否允许本工作负载进入，还要看污点和容忍项。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME     CPU(cores)   CPU(%)   MEMORY(bytes)   MEMORY(%)
gpu-1    410m         1%       9801Mi          16%
gpu-2    388m         1%       9655Mi          16%
gpu-3    402m         1%       9720Mi          16%
node-a   1210m        30%      6230Mi          40%
node-b   1105m        28%      5990Mi          38%
node-c   1320m        33%      6512Mi          42%
```

</details>

### 查看 node-a 的可分配内存与已请求量

```bash
kubectl describe node node-a | grep -E '^Allocatable:|^Allocated resources:|^  memory'
```

<details>
<summary>看检查线索</summary>

Allocatable 下的 memory 是可分配总量，单位为 Ki，Allocated resources 的 memory 行依次列 requests 和 limits，单位按数值后缀读。先统一成 MiB，再用总量减去 requests，得到这台节点的请求余量。这里只查 node-a，不能代表其他节点，也没有展示新 Pod 的请求，比较时需另查模板。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Allocatable:
  memory:             15776596Ki
Allocated resources:
  memory             11520Mi (74%)  17408Mi (112%)
```

</details>

### 查看 Pod 模板中的资源设置与修订记录

```bash
kubectl get deploy report-worker -n batch -o jsonpath='{.spec.template.spec.containers[0].resources}{"\n"}'; kubectl rollout history deploy/report-worker -n batch | tail -2
```

<details>
<summary>看检查线索</summary>

第一行是当前 Pod 模板的 resources，看 requests.memory 和 limits.memory。后两行是最近两次修订，只有修订号和变更说明，没有时间。修订什么时候上线、之前的值是多少，要对照发布记录。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
{"limits":{"memory":"6Gi"},"requests":{"cpu":"250m","memory":"6Gi"}}
7         chart report-worker-1.8.3
8         chart report-worker-1.9.0 values-prod.yaml
```

</details>

### 查询 report-worker 过去 7 天的内存峰值

```bash
promtool query instant http://prometheus.ops.example:9090 'max(max_over_time(container_memory_working_set_bytes{namespace="batch",container="report-worker"}[7d]))'
```

<details>
<summary>看检查线索</summary>

数值是所选容器时间序列在过去 7 天内的最大工作集，单位为字节，除以 1024 的平方可换成 MiB，@ 后是查询时刻。与 requests 比较前，要确认窗口包含代表性负载和对应版本。工作集不等于全部被 cgroup 记账的内存，7 天样本也覆盖不了未出现过的高峰。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
{} => 451936256 @[1797268440]
```

</details>

### 查看报表队列

```bash
curl -s http://report-api.batch.svc.cluster.local/v1/queue
```

<details>
<summary>看检查线索</summary>

pending\_jobs 是待处理任务数，workers\_busy 是忙碌的 worker 数，oldest\_job\_age\_s 是最老任务的等待秒数。连续采样时，结合新任务进入的速度看积压和等待是否变化，单次读数说明不了处理趋势。它能补充 Pod 状态，却不能独自证明所有任务都处理成功。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
{"pending_jobs":1840,"workers_busy":0,"oldest_job_age_s":2710}
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 通用节点的内存真的不够
2. 内存 requests 设得过大
3. GPU 节点的污点挡住了调度
4. 调度器自身故障

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 给任务加 GPU 污点容忍

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl -n batch patch deployment report-worker --type=merge -p '{"spec":{"template":{"spec":{"tolerations":[{"key":"dedicated","operator":"Equal","value":"gpu","effect":"NoSchedule"}]}}}}'
```

</details>

2. 通用节点池扩容 3 台

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
# 演练模拟：通用节点池从 3 台扩到 6 台
```

</details>

3. 驱逐其他命名空间的低优先级 Pod

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
# 演练模拟：删除 analytics 命名空间中的若干 Pod 以腾出请求余量
```

</details>

4. 把内存请求改回实测所需值

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
helm upgrade report-worker ./charts/report-worker -n batch -f values-prod.yaml --set resources.requests.memory=640Mi --set resources.limits.memory=1Gi
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 通用节点的内存真的不够（不成立）：kubectl top 里通用节点只用了四成左右，worker 7 天的峰值也只有约 431 MiB。不够的是按 6Gi 算的请求余量，不是物理内存。要是 requests 和实测需求差不多，各节点余量仍然放不下，那才是真缺内存。
- 内存 requests 设得过大（成立）：模板请求 6Gi，约为 7 天峰值的 14 倍，node-a 只剩约 3.8 GiB 可分配余量，事件里另外两台通用节点也因内存被排除。调度器按 requests 判断，不看使用量，所以使用率四成的节点也会报 Insufficient memory。
- GPU 节点的污点挡住了调度（不成立）：污点只解释了 6 个节点里的 3 个，通用节点被排除的原因是内存。去掉污点会把报表任务挪到 GPU 节点上，问题只是换了地方。任务本身要用 GPU，或者通用节点各项条件都满足却仍失败，才回到污点上查。
- 调度器自身故障（不成立）：事件逐个节点给出了过滤原因，说明调度器在运行，也做出了判断。其他命名空间的新 Pod 能不能正常调度，可以另查一次作对照。Pod 长时间 Pending、却一条 FailedScheduling 事件都没有时，才该怀疑调度器本身或 schedulerName。

### 处置说明

- 给任务加 GPU 污点容忍（不采用）：副本会落到 GPU 节点上，每个照样占 6Gi 请求，贵的 GPU 节点被报表任务占住，GPU 任务反而可能排不上。任务确实要用 GPU，或者容量评审同意借用 GPU 节点时，才这样做。
- 通用节点池扩容 3 台（不采用）：Pod 能排上，但一个 6Gi 的 Pod 几乎吃掉一台节点的全部余量，等于为一个配置错误长期多养 3 台机器。requests 和实测需求相符、容量确实不够时，扩容才对。
- 驱逐其他命名空间的低优先级 Pod（不采用）：会波及不相干的团队。被删的 Pod 由控制器补建，马上又来抢资源，6Gi 的请求仍然要一大块余量。只有容量让渡经过批准，并且已经确认 requests 合理，才考虑这样腾位置。
- 把内存请求改回实测所需值（有效）：按 7 天峰值约 431 MiB 设 640Mi 请求、1Gi 上限，走 helm 发布流程改，避免和 Chart 漂移。改完再看 Pod 状态和报表队列。7 天之外的高峰没覆盖到，上线后继续盯一段内存曲线。

### 证据解释

**查看 report-worker 的 Pod**：用 NAME、READY、STATUS、RESTARTS 和 AGE 记录每个副本当前的状态。Pending 可能涵盖等待调度以及调度后尚未完成的准备，是否已分配节点需另查 NODE 或 Pod 条件。前后名称中的模板哈希若不同，应先核对所属 ReplicaSet，分别跟踪两批对象。

**查看副本的调度与启动事件**：沿 Age、Reason 和 Message 读事件。若有 FailedScheduling，区分请求余量、污点等过滤原因，节点计数可能跨原因重叠。preemption 部分说明抢占是否有帮助。Scheduled、Created、Started 分别记录节点分配、容器创建和启动，业务是否工作还需另查。

**查看节点实际资源使用**：按节点读取 MEMORY(bytes) 和 MEMORY(%)，区分通用节点与 GPU 节点的实际使用水位。调度用的是 requests，使用率低也不能证明新 Pod 放得下，需另查可分配量和已分配请求。GPU 节点是否允许本工作负载进入，还要看污点和容忍项。

**查看 node-a 的可分配内存与已请求量**：Allocatable 下的 memory 是可分配总量，单位为 Ki，Allocated resources 的 memory 行依次列 requests 和 limits，单位按数值后缀读。先统一成 MiB，再用总量减去 requests，得到这台节点的请求余量。这里只查 node-a，不能代表其他节点，也没有展示新 Pod 的请求，比较时需另查模板。

**查看 Pod 模板中的资源设置与修订记录**：第一行是当前 Pod 模板的 resources，看 requests.memory 和 limits.memory。后两行是最近两次修订，只有修订号和变更说明，没有时间。修订什么时候上线、之前的值是多少，要对照发布记录。

**查询 report-worker 过去 7 天的内存峰值**：数值是所选容器时间序列在过去 7 天内的最大工作集，单位为字节，除以 1024 的平方可换成 MiB，@ 后是查询时刻。与 requests 比较前，要确认窗口包含代表性负载和对应版本。工作集不等于全部被 cgroup 记账的内存，7 天样本也覆盖不了未出现过的高峰。

**查看报表队列**：pending\_jobs 是待处理任务数，workers\_busy 是忙碌的 worker 数，oldest\_job\_age\_s 是最老任务的等待秒数。连续采样时，结合新任务进入的速度看积压和等待是否变化，单次读数说明不了处理趋势。它能补充 Pod 状态，却不能独自证明所有任务都处理成功。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：昨天的 Chart 升级把 report-worker 的内存 requests 和 limits 从 640Mi 改成了 6Gi。今晚按计划扩容时，通用节点的请求余量放不下（node-a 只剩约 3.8 GiB），GPU 节点又带着不被容忍的污点，4 个副本没有一个节点放得下。

**机制**：调度器在过滤阶段用节点可分配资源减去已调度 Pod 的 requests 之和，判断能不能放下新 Pod，不看实际使用量。kubectl top 显示的是采样到的使用量，两个数可以差得很远。抢占只在节点上有更低优先级的 Pod 时才有用，本例没有可抢占的对象。

回头看证据。FailedScheduling 把 6 个节点分成两组：3 个通用节点内存不足，3 个 GPU 节点有本 Pod 不容忍的 dedicated=gpu 污点。node-a 可分配约 15,407 MiB，已请求 11,520 MiB，剩约 3,887 MiB，放不下 6 GiB，事件显示另外两台通用节点也因内存被排除。同一时刻通用节点的实际使用率只有 38% 到 42%。模板里 requests 和 limits 都是 6Gi，出自修订 8。修订历史里没有时间和旧值，据案例给定的发布记录，修订 8 于昨天 14:00 上线，此前的值是 640Mi，今晚是它上线后的第一次扩容。7 天工作集峰值 451936256 字节，约 431 MiB，6Gi 是它的 14 倍左右，640Mi 则留出约 50% 余量，这决定了改回多少，而不只是改小。队列里 1,840 个任务，没有 worker 在跑，最老的已经等了约 45 分钟。

修复后的复验分两层。状态层：修订 9 把请求改为 640Mi、上限 1Gi，新模板哈希的 4 个副本都已 Running，新 Pod 的事件显示已调度到 node-b 并启动，node-a 的已请求内存从 11,520Mi 增加到 12,160Mi，正好多一个 640Mi 的 worker。业务层：积压降到 12 个，4 个 worker 都在工作，最老任务只等了 38 秒。节点使用率小幅上升，是 worker 开始处理任务的正常结果。

**预防**：发布前比较新旧版本的 requests，变化超过一定倍数时要求写明理由。requests 按实测峰值加余量设置。Pod Pending 超过阈值时告警，告警里附上 FailedScheduling 的原因。

**边界与反例**：事件如果是 didn't match Pod's node affinity/selector，问题在调度条件，与资源无关，课程 Kubernetes 实验包的 k8s-pending-selector 观察记录过这种实测消息。requests 合理而余量确实不够时，扩容才是正解。一条 FailedScheduling 事件都没有时，应检查调度器本身或 schedulerName。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 报表队列 | 等待的是哪一批任务 |
| Deployment report-worker | 模板请求比旧版本大多少 |
| 调度器 | 逐个节点看过滤原因 |
| 通用节点 | 使用量和请求余量的区别 |
| GPU 节点 | 节点资格包含哪些条件 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查看副本的调度与启动事件、查看 node-a 的可分配内存与已请求量、查看 Pod 模板中的资源设置与修订记录。处置生效后重新检查：查看 report-worker 的 Pod、查看报表队列。

### 查看 report-worker 的 Pod

```bash
kubectl get pods -n batch -l app=report-worker
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                             READY   STATUS    RESTARTS   AGE
report-worker-5b7c9d4f6-4hz8q    1/1     Running   0          6m
report-worker-5b7c9d4f6-9wq2n    1/1     Running   0          6m
report-worker-5b7c9d4f6-m7t5c    1/1     Running   0          6m
report-worker-5b7c9d4f6-rk3vd    1/1     Running   0          6m
```

用 NAME、READY、STATUS、RESTARTS 和 AGE 记录每个副本当前的状态。Pending 可能涵盖等待调度以及调度后尚未完成的准备，是否已分配节点需另查 NODE 或 Pod 条件。前后名称中的模板哈希若不同，应先核对所属 ReplicaSet，分别跟踪两批对象。

</details>

### 查看报表队列

```bash
curl -s http://report-api.batch.svc.cluster.local/v1/queue
```

<details>
<summary>看修复后输出与读法</summary>

```text
{"pending_jobs":12,"workers_busy":4,"oldest_job_age_s":38}
```

pending\_jobs 是待处理任务数，workers\_busy 是忙碌的 worker 数，oldest\_job\_age\_s 是最老任务的等待秒数。连续采样时，结合新任务进入的速度看积压和等待是否变化，单次读数说明不了处理趋势。它能补充 Pod 状态，却不能独自证明所有任务都处理成功。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

<a id="查看调度失败事件-1"></a>

### 查看副本的调度与启动事件

故障时查询：

```bash
kubectl describe pod report-worker-6d9f7c5b8-x2lqk -n batch | sed -n '/^Events:/,$p'
```

处置后查询：

```bash
kubectl describe pod report-worker-5b7c9d4f6-4hz8q -n batch | sed -n '/^Events:/,$p'
```

<details>
<summary>看修复后输出与读法</summary>

```text
Events:
  Type    Reason     Age   From               Message
  ----    ------     ----  ----               -------
  Normal  Scheduled  6m    default-scheduler  Successfully assigned batch/report-worker-5b7c9d4f6-4hz8q to node-b
  Normal  Pulled     6m    kubelet            Container image "registry.example/atlas/report-worker:1.9.1" already present on machine
  Normal  Created    6m    kubelet            Created container: report-worker
  Normal  Started    6m    kubelet            Started container: report-worker
```

沿 Age、Reason 和 Message 读事件。若有 FailedScheduling，区分请求余量、污点等过滤原因，节点计数可能跨原因重叠。preemption 部分说明抢占是否有帮助。Scheduled、Created、Started 分别记录节点分配、容器创建和启动，业务是否工作还需另查。

</details>

### 查看节点实际资源使用

```bash
kubectl top nodes
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME     CPU(cores)   CPU(%)   MEMORY(bytes)   MEMORY(%)
gpu-1    415m         1%       9806Mi          16%
gpu-2    391m         1%       9660Mi          16%
gpu-3    400m         1%       9718Mi          16%
node-a   1580m        40%      6668Mi          43%
node-b   1490m        38%      6421Mi          41%
node-c   1702m        43%      6977Mi          45%
```

按节点读取 MEMORY(bytes) 和 MEMORY(%)，区分通用节点与 GPU 节点的实际使用水位。调度用的是 requests，使用率低也不能证明新 Pod 放得下，需另查可分配量和已分配请求。GPU 节点是否允许本工作负载进入，还要看污点和容忍项。

</details>

### 查看 node-a 的可分配内存与已请求量

```bash
kubectl describe node node-a | grep -E '^Allocatable:|^Allocated resources:|^  memory'
```

<details>
<summary>看修复后输出与读法</summary>

```text
Allocatable:
  memory:             15776596Ki
Allocated resources:
  memory             12160Mi (77%)  18432Mi (116%)
```

Allocatable 下的 memory 是可分配总量，单位为 Ki，Allocated resources 的 memory 行依次列 requests 和 limits，单位按数值后缀读。先统一成 MiB，再用总量减去 requests，得到这台节点的请求余量。这里只查 node-a，不能代表其他节点，也没有展示新 Pod 的请求，比较时需另查模板。

</details>

### 查看 Pod 模板中的资源设置与修订记录

```bash
kubectl get deploy report-worker -n batch -o jsonpath='{.spec.template.spec.containers[0].resources}{"\n"}'; kubectl rollout history deploy/report-worker -n batch | tail -2
```

<details>
<summary>看修复后输出与读法</summary>

```text
{"limits":{"memory":"1Gi"},"requests":{"cpu":"250m","memory":"640Mi"}}
8         chart report-worker-1.9.0 values-prod.yaml
9         chart report-worker-1.9.1 values-prod.yaml
```

第一行是当前 Pod 模板的 resources，看 requests.memory 和 limits.memory。后两行是最近两次修订，只有修订号和变更说明，没有时间。修订什么时候上线、之前的值是多少，要对照发布记录。

</details>

### 查询 report-worker 过去 7 天的内存峰值

```bash
promtool query instant http://prometheus.ops.example:9090 'max(max_over_time(container_memory_working_set_bytes{namespace="batch",container="report-worker"}[7d]))'
```

<details>
<summary>看修复后输出与读法</summary>

```text
{} => 451936256 @[1797270720]
```

数值是所选容器时间序列在过去 7 天内的最大工作集，单位为字节，除以 1024 的平方可换成 MiB，@ 后是查询时刻。与 requests 比较前，要确认窗口包含代表性负载和对应版本。工作集不等于全部被 cgroup 记账的内存，7 天样本也覆盖不了未出现过的高峰。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

资源请求和节点资格，分别会在哪一步挡住调度？

通用节点各剩约 3887 MiB 请求余量，GPU 污点未被容忍，没有可抢占对象，CPU 等其他条件都满足。只看一个副本，不推算整批放置结果。

| 组别 | 单 Pod 内存请求 | 允许的节点集合 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 640 MiB | 包含通用节点 | 通用节点通过内存和资格过滤 | 640 MiB 小于通用节点的请求余量。通过过滤只说明有候选节点，不保证马上绑定，也不代表运行期容量已经验证过。 | 核对 Pod 请求、节点可分配量和已分配请求，再看调度事件和绑定的节点。 |
| B | 640 MiB | 仅 GPU 节点 | GPU 污点挡住，Pod 等待 | 请求再小也越不过未容忍的污点，通用节点又不在允许范围内。这时调小内存改变不了节点资格。 | 一起核对节点选择条件、GPU 节点污点和 Pod 的容忍项。 |
| C | 6 GiB | 包含通用节点 | 通用节点请求余量放不下 | 6 GiB 大于单台通用节点的余量，GPU 节点仍因污点被排除。实际使用率低，替代不了按 requests 的调度计算。 | 逐台用可分配量减去已分配请求，和新 Pod 的请求比，再核对失败原因。 |
| D | 6 GiB | 仅 GPU 节点 | 节点资格挡住，资源另查 | 只允许 GPU 节点又不容忍它的污点，资格条件已经足以挡住调度。不能据此认定资源够用，也不能把失败全算到大请求头上。 | 先核对选择条件和污点，再单独核对 GPU 节点的请求余量，没查的项如实留着。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一个可丢弃的 Kubernetes 集群（kind 即可），能拉取 registry.k8s.io/pause:3.10。kubectl top 依赖集群装有 metrics-server，没装就跳过这一步。动手前用 kubectl config current-context 确认当前指向本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NS=atlas-sched-$RUN && kubectl create namespace "$NS" && kubectl label namespace "$NS" atlas.example/lab-run="$RUN"
kubectl apply -n "$NS" -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: big
spec:
  containers:
  - name: pause
    image: registry.k8s.io/pause:3.10
    resources:
      requests:
        memory: 512Gi
EOF
kubectl get pod big -n "$NS"
kubectl describe pod big -n "$NS" | sed -n '/^Events:/,$p'
kubectl top nodes
kubectl delete pod big -n "$NS" --wait=true
kubectl apply -n "$NS" -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: big
spec:
  containers:
  - name: pause
    image: registry.k8s.io/pause:3.10
    resources:
      requests:
        memory: 32Mi
EOF
kubectl wait -n "$NS" --for=condition=Ready pod/big --timeout=120s
```

预期与验证：请求 512Gi 时 Pod 停在 Pending，事件里有 Insufficient memory，节点实际使用量却很低。改成 32Mi 后 Pod 进入 Running。事件文本随 Kubernetes 版本略有差异。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

- [Pending 时，先确认 Pod 绑定了吗](observation-k8s-pending-selector.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。调度对照通过重建完成，各阶段的 Pod UID 不同，没有对已绑定 Pod 进行原地迁移。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的节点、数值、事件与命令输出为教学推演。FailedScheduling 消息的句式参照 Kubernetes v1.34 的格式：课程 Kubernetes 实验包于 2026-12-15 在 v1.34.10 单节点测试集群实测过节点选择条件不匹配导致的 Pending，消息同样带有 no new claims to deallocate 和 preemption 两段。本案的内存不足与污点原因没有在该实验中实测。

本页实验命令用内存请求制造 Pending，没有实测，已实测的只有节点选择条件不匹配，入口为课程仓库 labs/kubernetes/lab.py。预期结果按官方文档与机制推演。

本案调度与启动事件的故障时样本取自 report-worker-6d9f7c5b8-x2lqk，修后样本取自 report-worker-5b7c9d4f6-4hz8q；修后 Scheduled 消息同时给出该 Pod 名与节点。

内容修订：1。

- [Kubernetes 文档：Resource Management for Pods and Containers](<https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/>)
- [Kubernetes 文档：Taints and Tolerations](<https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/>)
- [Kubernetes 文档：Kubernetes Scheduler](<https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/>)
- [Kubernetes v1.34.0 源码：调度循环 ScheduleOne](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/scheduler/schedule_one.go#L66>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [给 Pod 换一个选节点条件](scheduler.md)
- [apply 成功后，Pod 还在等谁？](pod-journey.md)
- [节点有压力，先读条件和时间](node-pressure.md)
- [新租户刚上线，生产写入就开始大面积 503](priority-chain.md)

</details>

上一篇：[两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md) · 下一篇：[发布 3.8.0 后，订单服务一直在重启](probe-loop.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
