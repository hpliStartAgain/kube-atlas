# 监控显示内存充足，新副本却排不上

夜间报表任务按计划从 0 扩到 4 个副本，全部停在 Pending。节点监控显示内存只用了四成，调度器却说内存不足。要分清调度器看的是哪一个数。

值班演练 · 第 7 项 · 预计 20 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/pending-fit) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 报表队列 | 等待的是哪一批任务 |
| Deployment report-worker | 模板请求与历史版本如何比 |
| 调度器 | 逐节点查看过滤原因 |
| 通用节点 | 使用量与请求余量如何区分 |
| GPU 节点 | 节点资格包含哪些条件 |

## 现场问题

01:00 报表任务 report-worker 按计划扩到 4 个副本，到 01:14 仍全部 Pending。事件提示 Insufficient memory，而节点内存使用率在 38% 至 42% 之间。报表队列持续积压。

影响：当日报表无法生成，队列积压超过 1,800 个任务，早上的经营报表将会缺失。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看 report-worker 的 Pod

```bash
kubectl get pods -n batch -l app=report-worker
```

<details>
<summary>展开故障时观察</summary>

```text
NAME                             READY   STATUS    RESTARTS   AGE
report-worker-6d9f7c5b8-2nq4x    0/1     Pending   0          14m
report-worker-6d9f7c5b8-7kd8w    0/1     Pending   0          14m
report-worker-6d9f7c5b8-g5m2t    0/1     Pending   0          14m
report-worker-6d9f7c5b8-x2lqk    0/1     Pending   0          14m
```

</details>

### 查看调度失败事件

```bash
kubectl describe pod report-worker-6d9f7c5b8-x2lqk -n batch | sed -n '/^Events:/,$p'
```

<details>
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

```text
{} => 451936256 @[1797268440]
```

</details>

### 查看报表队列

```bash
curl -s http://report-api.batch.svc.cluster.local/v1/queue
```

<details>
<summary>展开故障时观察</summary>

```text
{"pending_jobs":1840,"workers_busy":0,"oldest_job_age_s":2710}
```

</details>

## 提出判断与处置

### 判断候选

1. 通用节点的内存真的不够
2. 内存 requests 设得远超实际需要
3. GPU 节点的污点挡住了调度
4. 调度器自身故障

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 给任务加 GPU 污点容忍

```bash
kubectl -n batch patch deployment report-worker --type=merge -p '{"spec":{"template":{"spec":{"tolerations":[{"key":"dedicated","operator":"Equal","value":"gpu","effect":"NoSchedule"}]}}}}'
```

2. 通用节点池扩容 3 台

```bash
# 演练模拟：通用节点池从 3 台扩到 6 台
```

3. 驱逐其他命名空间的低优先级 Pod

```bash
# 演练模拟：删除 analytics 命名空间中的若干 Pod 以腾出请求余量
```

4. 把内存请求改回实测所需值

```bash
helm upgrade report-worker ./charts/report-worker -n batch -f values-prod.yaml --set resources.requests.memory=640Mi --set resources.limits.memory=1Gi
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 通用节点的内存真的不够（不成立）：推翻依据：节点实际使用只有约 40%，而且 7 天峰值说明 worker 只需约 431 MiB；不够的是按 6Gi 计算的请求余量。何时再考虑：requests 与实测需求相符，各节点可分配余量仍放不下。
- 内存 requests 设得远超实际需要（成立）：Pod 模板请求 6Gi，比 7 天峰值大约 14 倍；每个通用节点只剩约 3.8 GiB 可分配余量。调度器按 requests 而不是使用量判断，因此在使用率 40% 的节点上报告 Insufficient memory。
- GPU 节点的污点挡住了调度（不成立）：推翻依据：污点只解释了 6 个节点中的 3 个；通用节点的失败原因是内存。去掉污点会把报表任务放到 GPU 节点上，问题被转移而不是解决。何时再考虑：任务本身需要 GPU，或通用节点都满足条件却仍失败。
- 调度器自身故障（不成立）：推翻依据：事件给出了逐节点的明确原因，其他命名空间的新 Pod 在同一时段正常调度。何时再考虑：Pod 长时间 Pending 且没有任何 FailedScheduling 事件。

### 处置说明

- 给任务加 GPU 污点容忍（不采用）：副本会被放到 GPU 节点上，每个仍占 6Gi 请求，挤占昂贵的 GPU 节点，可能让 GPU 任务排不上。何时适用：任务确实需要 GPU，或经容量评审允许借用 GPU 节点。
- 通用节点池扩容 3 台（不采用）：可以让 Pod 调度，但每个 6Gi 的 Pod 几乎独占一台节点的余量，为一个配置错误长期支付 3 台机器。何时适用：requests 与实测需求相符，确实缺容量。
- 驱逐其他命名空间的低优先级 Pod（不采用）：影响无关团队，且被删的 Pod 会由控制器补建、再次争抢资源；6Gi 的请求仍需要大片连续余量。何时适用：经批准的容量让渡，并且已经确认 requests 合理。
- 把内存请求改回实测所需值（有效）：按 7 天峰值约 431 MiB 设置 640Mi 请求和 1Gi 上限，通过发布流程修改，避免与 Chart 漂移。改完重新查看 Pod 状态和报表队列。

### 证据解释

**查看 report-worker 的 Pod**：4 个副本都没有分配到节点，STATUS 只说明结果，原因要看事件。修复后 4 个副本 Running，名称中的模板哈希变了，因为修复更新了 Pod 模板。

**查看调度失败事件**：6 个节点里，3 个通用节点内存不足，3 个 GPU 节点有本 Pod 不容忍的污点；抢占也帮不上忙。调度器说的「内存不足」是按 requests 计算的可分配余量，而不是实际使用量。修复后另取一个新 Pod 查看，已调度并启动。

**查看节点实际资源使用**：通用节点的实际内存使用只有 38% 至 42%。这正是误导之处：调度器不看使用量，只看 requests。修复后使用量小幅上升，因为 4 个 worker 开始处理任务。

**查看 node-a 的可分配内存与已请求量**：可分配内存约 15,407 MiB，已请求 11,520 MiB，剩余约 3,887 MiB，放不下一个请求 6 GiB 的 Pod。node-b、node-c 的情况类似。修复后 node-a 多了一个请求 640 MiB 的 worker。

**查看 Pod 模板中的资源设置与修订记录**：昨天 14:00 的修订 8 把内存 requests 和 limits 都设成了 6Gi，此前是 640Mi。这次扩容是修订 8 之后的第一次扩容，所以问题今晚才暴露。修复后修订 9 恢复为 640Mi，limit 1Gi。

**查询 report-worker 过去 7 天的内存峰值**：7 天内单个容器的工作集峰值约 431 MiB。6Gi 的请求是实际峰值的 14 倍左右，640Mi 的请求留有约 50% 余量。这项证据决定了「改回多少」，而不只是「改小」。

**查看报表队列**：修复前没有 worker 在工作，最老的任务已等待 45 分钟。修复后积压降到 12 个，4 个 worker 都在工作，这是业务层复验。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：describe、alloc、spec。处置生效后重新检查：pods、queue。

### 查看 report-worker 的 Pod

```bash
kubectl get pods -n batch -l app=report-worker
```

<details>
<summary>展开修复后观察</summary>

```text
NAME                             READY   STATUS    RESTARTS   AGE
report-worker-5b7c9d4f6-4hz8q    1/1     Running   0          6m
report-worker-5b7c9d4f6-9wq2n    1/1     Running   0          6m
report-worker-5b7c9d4f6-m7t5c    1/1     Running   0          6m
report-worker-5b7c9d4f6-rk3vd    1/1     Running   0          6m
```

</details>

### 查看报表队列

```bash
curl -s http://report-api.batch.svc.cluster.local/v1/queue
```

<details>
<summary>展开修复后观察</summary>

```text
{"pending_jobs":12,"workers_busy":4,"oldest_job_age_s":38}
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看调度失败事件

```text
Events:
  Type    Reason     Age   From               Message
  ----    ------     ----  ----               -------
  Normal  Scheduled  6m    default-scheduler  Successfully assigned batch/report-worker-5b7c9d4f6-4hz8q to node-b
  Normal  Pulled     6m    kubelet            Container image "registry.example/atlas/report-worker:1.9.1" already present on machine
  Normal  Created    6m    kubelet            Created container: report-worker
  Normal  Started    6m    kubelet            Started container: report-worker
```

### 查看节点实际资源使用

```text
NAME     CPU(cores)   CPU(%)   MEMORY(bytes)   MEMORY(%)
gpu-1    415m         1%       9806Mi          16%
gpu-2    391m         1%       9660Mi          16%
gpu-3    400m         1%       9718Mi          16%
node-a   1580m        40%      6668Mi          43%
node-b   1490m        38%      6421Mi          41%
node-c   1702m        43%      6977Mi          45%
```

### 查看 node-a 的可分配内存与已请求量

```text
Allocatable:
  memory:             15776596Ki
Allocated resources:
  memory             12160Mi (77%)  18432Mi (116%)
```

### 查看 Pod 模板中的资源设置与修订记录

```text
{"limits":{"memory":"1Gi"},"requests":{"cpu":"250m","memory":"640Mi"}}
8         chart report-worker-1.9.0 values-prod.yaml
9         chart report-worker-1.9.1 values-prod.yaml
```

### 查询 report-worker 过去 7 天的内存峰值

```text
{} => 451936256 @[1797270720]
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：昨天的 Chart 升级把 report-worker 的内存 requests 和 limits 从 640Mi 写成了 6Gi。今晚按计划扩容时，每个通用节点只剩约 3.8 GiB 可分配余量，GPU 节点有不被容忍的污点，4 个副本都无法调度。

**机制**：调度器的过滤阶段按「节点可分配资源 − 已调度 Pod 的 requests 之和」判断能否放下新 Pod，不看实际使用量。kubectl top 显示的是采样到的使用量，两者可以相差很大。抢占只在存在更低优先级的 Pod 时有帮助，本例没有可抢占的对象。

**预防**：发布前比较新旧版本的 requests，超过一定倍数时要求说明；用实测峰值加余量设置 requests；对 Pending 超过阈值的 Pod 告警，并在告警中附上 FailedScheduling 的原因。

**边界与反例**：反例：如果事件是「didn't match Pod's node affinity/selector」，问题在调度条件而不是资源，课程 Kubernetes 实验包中的 k8s-pending-selector 观察记录了这种实测消息。若 requests 合理而余量确实不足，扩容才是正解。若没有任何 FailedScheduling 事件，应检查调度器本身或 schedulerName。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

资源请求与节点资格分别在哪一步挡住调度？

通用节点各剩约 3887 MiB 请求余量。GPU 污点未被容忍，无可抢占对象。CPU 等其他条件满足，只比较一个副本，不由此推算整批放置结果。

| 组别 | 单 Pod 内存请求 | 允许的节点集合 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 640 MiB | 包含通用节点 | 通用节点通过内存与资格过滤 | 640 MiB 小于通用节点请求余量。通过这些过滤仅表示存在候选，不保证立即绑定，也不说明运行期容量已经验证。 | 核对 Pod 请求、节点可分配量与已分配请求，再查看调度事件和绑定节点。 |
| B | 640 MiB | 仅 GPU 节点 | GPU 污点阻挡，Pod 等待 | 请求较小也不能越过未容忍的污点。通用节点又不在允许集合。此时调小内存无法改变节点资格。 | 同时核对节点选择条件、GPU 节点污点与 Pod 容忍项。 |
| C | 6 GiB | 包含通用节点 | 通用节点请求余量放不下 | 6 GiB 大于单个通用节点余量，GPU 节点仍因污点被排除。实际使用率低不能替代 requests 的调度计算。 | 按单节点减去已分配请求，与新 Pod 请求比较，并核对失败原因。 |
| D | 6 GiB | 仅 GPU 节点 | 节点资格阻挡，资源需另查 | 只允许 GPU 节点且不容忍其污点时，资格条件已足以阻止调度。不能据此认定资源足够，也不能把失败只归给大请求。 | 先核对选择与污点，再独立核对 GPU 节点的请求余量，保留未检查项。 |

</details>

## 独立复现与预检

可丢弃的 Kubernetes 集群（kind 即可），能拉取 registry.k8s.io/pause:3.10；kubectl top 需要集群已安装 metrics-server，没有时跳过该步。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。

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

预期与验证：请求 512Gi 时 Pod Pending，事件含 Insufficient memory，而节点实际使用量很低；改为 32Mi 后 Pod Running。事件文本随 Kubernetes 版本略有不同。

## 清理

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

## 关联实测

- [没有节点能匹配的 Pod 如何恢复](observation-k8s-pending-selector.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。 调度字段使用重建对照，各阶段为不同 Pod UID；不是对已绑定 Pod 原地迁移。

## 来源

教学推演：本案的节点、数值、事件与命令输出为教学推演。FailedScheduling 消息的句式参照 Kubernetes v1.34 的格式：课程 Kubernetes 实验包在 2026-12-15 于 v1.34.10 单节点测试集群实测了「节点选择条件不匹配」导致的 Pending，消息同样包含 no new claims to deallocate 与 preemption 两段；本案的内存不足与污点原因没有在该实验中实测。预期结果按官方文档与机制推演。本页实验命令用内存请求制造 Pending，没有实测；已实测的是节点选择条件不匹配，入口为课程仓库 labs/kubernetes/lab.py。预期结果按官方文档与机制推演。

- [Kubernetes 文档：Resource Management for Pods and Containers](<https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/>)
- [Kubernetes 文档：Taints and Tolerations](<https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/>)
- [Kubernetes 文档：Kubernetes Scheduler](<https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/>)
- [Kubernetes v1.34.0 源码：调度循环 ScheduleOne](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/scheduler/schedule_one.go#L66>)

## 关联课程与演练

- [scheduler](scheduler.md)
- [pod-journey](pod-journey.md)
- [node-pressure](node-pressure.md)
- [priority-chain](priority-chain.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
