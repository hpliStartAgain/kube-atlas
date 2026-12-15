# 新租户上线后，写入链路成片失败

为新租户部署一套写入组件后不到十分钟，生产写入开始大面积返回 503，生产 ingester 一个接一个消失。节点都健康，要从事件和 Pod 字段里找出是谁让它们离开的。

值班演练 · 第 5 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/priority-chain) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| PriorityClass | 默认值作用于何时创建的对象 |
| 调度器 | 逐节点比较请求余量 |
| 新租户 Pod | 按 UID 关联创建与事件 |
| 生产 ingester | 中断是否影响可写副本 |
| ReplicaSet 控制器 | 补建对象继承哪些字段 |

## 现场问题

10:02 新租户 tenant-b 的 ingester 上线；10:03 至 10:09，metrics 命名空间的生产 ingester 陆续终止并重建，新 Pod 多数 Pending。写入网关返回 503，提示可写副本不足。节点均为 Ready。

影响：生产指标写入大面积失败。客户端开始重试，写入网关的请求量快速上升。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 向写入网关连续推送 10 次样本

```bash
for i in $(seq 10); do curl -s -o /dev/null -w '%{http_code} ' -X POST -H 'Content-Encoding: snappy' --data-binary @sample.snappy http://ingest-gw.metrics.svc.cluster.local/api/v1/push; done; echo
```

<details>
<summary>展开故障时观察</summary>

```text
503 503 200 503 503 503 503 200 503 503
```

</details>

### 查看生产 ingester 的就绪数与 Pending 数

```bash
kubectl get deploy ingester -n metrics; kubectl get pods -n metrics -l app=ingester --field-selector=status.phase=Pending --no-headers | wc -l
```

<details>
<summary>展开故障时观察</summary>

```text
NAME       READY   UP-TO-DATE   AVAILABLE   AGE
ingester   3/9     9            3           214d
3
```

</details>

### 查看最近的抢占事件

```bash
kubectl get events -A --field-selector reason=Preempted --sort-by=.lastTimestamp | tail -6
```

<details>
<summary>展开故障时观察</summary>

```text
NAMESPACE   LAST SEEN   TYPE     REASON      OBJECT                         MESSAGE
metrics     11m         Normal   Preempted   pod/ingester-5d8f6c7b9-4hx2m   Preempted by pod 8f2c41d0-6b7e-4f19-a3c5-0e9d7b2a1f64 on node node-04
metrics     11m         Normal   Preempted   pod/ingester-5d8f6c7b9-w7c5d   Preempted by pod 2b6d93e1-8c4a-4d27-b1f0-7e3a9c5d4f82 on node node-05
metrics     8m          Normal   Preempted   pod/ingester-5d8f6c7b9-k9p3t   Preempted by pod 1c7e9a52-3d4f-4b8a-9e06-5f2a8c3d7b10 on node node-07
metrics     8m          Normal   Preempted   pod/ingester-5d8f6c7b9-j2r6s   Preempted by pod 5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b on node node-06
metrics     5m          Normal   Preempted   pod/ingester-5d8f6c7b9-7vq4n   Preempted by pod 6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a on node node-04
```

</details>

### 列出 ingester 的 UID、优先级与状态

```bash
kubectl get pods -A -l app=ingester -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,UID:.metadata.uid,PRIO:.spec.priority,CLASS:.spec.priorityClassName,PHASE:.status.phase
```

<details>
<summary>展开故障时观察</summary>

```text
NS         NAME                       UID                                    PRIO   CLASS    PHASE
metrics    ingester-5d8f6c7b9-7vq4n   0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d   0      <none>   Running
metrics    ingester-5d8f6c7b9-q2w8r   1c7e9a52-3d4f-4b8a-9e06-5f2a8c3d7b10   1000   medium   Running
metrics    ingester-5d8f6c7b9-m4x1z   5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b   1000   medium   Running
metrics    ingester-5d8f6c7b9-z8n6v   6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a   1000   medium   Running
metrics    ingester-5d8f6c7b9-b3k7p   9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d   1000   medium   Pending
tenant-b   ingester-7f4c9d8b6-a1b2c   8f2c41d0-6b7e-4f19-a3c5-0e9d7b2a1f64   1000   medium   Running
tenant-b   ingester-7f4c9d8b6-d3e4f   2b6d93e1-8c4a-4d27-b1f0-7e3a9c5d4f82   1000   medium   Running
```

</details>

### 查看集群中的 PriorityClass

```bash
kubectl get priorityclass
```

<details>
<summary>展开故障时观察</summary>

```text
NAME                      VALUE        GLOBAL-DEFAULT   AGE    PREEMPTIONPOLICY
critical                  100000000    false            18h    PreemptLowerPriority
high                      1000000      false            18h    PreemptLowerPriority
low                       100          false            18h    PreemptLowerPriority
medium                    1000         true             18h    PreemptLowerPriority
system-cluster-critical   2000000000   false            214d   PreemptLowerPriority
system-node-critical      2000001000   false            214d   PreemptLowerPriority
```

</details>

### 查看 metrics 节点池的内存请求占比

```bash
kubectl describe nodes -l pool=metrics | grep -E '^Name:|^  memory'
```

<details>
<summary>展开故障时观察</summary>

```text
Name:               node-04
  memory             58Gi (93%)  58Gi (93%)
Name:               node-05
  memory             59Gi (95%)  59Gi (95%)
Name:               node-06
  memory             57Gi (92%)  57Gi (92%)
Name:               node-07
  memory             59Gi (95%)  59Gi (95%)
```

</details>

## 提出判断与处置

### 判断候选

1. 新租户配置错误，打到了生产网关
2. 节点故障导致 ingester 被重建
3. 写入网关过载是根因
4. 新的默认优先级引发抢占级联

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 重启写入网关

```bash
kubectl -n metrics rollout restart deployment ingest-gw
```

2. 删除 Pending 的 ingester 让其重建

```bash
kubectl -n metrics delete pod ingester-5d8f6c7b9-b3k7p
```

3. 缩容新租户并扩容节点池

```bash
kubectl scale deployment ingester -n tenant-b --replicas=0
# 扩容 metrics 节点池 2 台（演练模拟，经云平台或集群自动伸缩完成）
kubectl get deploy ingester -n metrics -w
```

4. 为生产 ingester 加 PodDisruptionBudget

```bash
kubectl -n metrics create poddisruptionbudget ingester --selector=app=ingester --min-available=6
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 新租户配置错误，打到了生产网关（不成立）：推翻依据：写入失败的原因是可写副本不足，生产 ingester 被抢占后离开；tenant-b 的流量与生产网关无关。何时再考虑：网关日志中出现大量来自 tenant-b 的请求，且 ingester 数量正常。
- 节点故障导致 ingester 被重建（不成立）：推翻依据：事件原因是 Preempted，不是 Evicted 或 NodeNotReady，节点全部 Ready。何时再考虑：事件显示驱逐、节点失联或节点压力。
- 写入网关过载是根因（不成立）：推翻依据：网关的请求量是在 ingester 离开、客户端重试之后才上升的，时间上是结果。何时再考虑：ingester 全部就绪，网关仍然报错或资源耗尽。
- 新的默认优先级引发抢占级联（成立）：medium 是全局默认值，新建 Pod 为 1000，存量生产 ingester 为 0；资源接近满载时，新租户 Pod 先抢占生产 ingester，ReplicaSet 补建的 Pod 也获得 1000，又去抢占剩下的老 ingester，形成级联。

### 处置说明

- 重启写入网关（不采用）：网关不是可写副本不足的原因，重启后仍然 503，重启期间还会丢掉正在处理的请求。何时适用：ingester 已恢复，网关自身仍异常。
- 删除 Pending 的 ingester 让其重建（不采用）：补建的 Pod 依旧是 medium，资源仍不足时继续 Pending，一旦有位置还可能抢占别人；哈希环会因成员反复变化而更不稳定。何时适用：Pending 由已经消失的临时条件造成，例如节点短暂不可调度。
- 缩容新租户并扩容节点池（有效）：先停止新的抢占来源，再补足容量，让被抢占的生产 ingester 重新调度。生产恢复后，在维护窗口为生产 ingester 显式设置 high，再评审是否保留 globalDefault；不要在止血时修改生产 ingester 的模板，那会触发一次滚动重启。完成后复查 Preempted 事件、ingester 就绪数和写入结果。
- 为生产 ingester 加 PodDisruptionBudget（不采用）：Kubernetes 文档说明，抢占时会考虑 PDB，但不保证遵守；它无法阻止已经在进行的级联，也不改变优先级倒挂。何时适用：作为保护自愿中断的常规配置，与优先级治理一起使用。

### 证据解释

**向写入网关连续推送 10 次样本**：10 次里 8 次 503。写入需要多数副本可写，ingester 成片离开后，大部分序列凑不够副本。修复后 10 次全部 200，这是业务层复验。

**查看生产 ingester 的就绪数与 Pending 数**：期望 9 个，只有 3 个就绪，另有 3 个 Pending，其余在启动中。修复后 9/9 就绪、没有 Pending，这是状态复验。

**查看最近的抢占事件**：生产 ingester 是被抢占的，不是被驱逐或因节点故障重建。事件只给出抢占者的 UID，要和下一项的 Pod 列表对照才能知道抢占者是谁。修复后没有新增事件，最近一条已是 32 分钟前。

**列出 ingester 的 UID、优先级与状态**：节选。最早的两次抢占来自 tenant-b 的 Pod（UID 8f2c41d0…、2b6d93e1…），之后的抢占者是 metrics 自己补建的 ingester（1c7e9a52…、5e4d3c2b…、6d5c4b3a…）：控制器补建的 Pod 获得了默认的 medium（1000），又去抢占仍为 0 的老 ingester。7vq4n 是最后一个优先级为 0 的老 Pod，正在优雅终止。修复后列表只截取了 metrics 的前 4 行；全部生产 ingester 现在都带 medium，在维护窗口改为 high 之前，这一倒挂仍需跟进。

**查看集群中的 PriorityClass**：18 小时前新增了 4 个类，medium 是全局默认值。Kubernetes 文档说明：新增 globalDefault 不会改变已有 Pod 的优先级，只作用于之后创建的 Pod。于是新建对象为 1000，老对象仍是 0。止血阶段没有改动这些类。

**查看 metrics 节点池的内存请求占比**：内存请求已占 92% 至 95%，新的 ingester 放不下，调度器只能靠抢占腾位置。抢占只在资源不足时发生，容量是级联的放大条件。修复后新增 node-08、node-09，各节点占比下降。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：events、prio、pc。处置生效后重新检查：ingesters、events、write。

### 查看生产 ingester 的就绪数与 Pending 数

```bash
kubectl get deploy ingester -n metrics; kubectl get pods -n metrics -l app=ingester --field-selector=status.phase=Pending --no-headers | wc -l
```

<details>
<summary>展开修复后观察</summary>

```text
NAME       READY   UP-TO-DATE   AVAILABLE   AGE
ingester   9/9     9            9           214d
0
```

</details>

### 查看最近的抢占事件

```bash
kubectl get events -A --field-selector reason=Preempted --sort-by=.lastTimestamp | tail -6
```

<details>
<summary>展开修复后观察</summary>

```text
NAMESPACE   LAST SEEN   TYPE     REASON      OBJECT                         MESSAGE
metrics     38m         Normal   Preempted   pod/ingester-5d8f6c7b9-4hx2m   Preempted by pod 8f2c41d0-6b7e-4f19-a3c5-0e9d7b2a1f64 on node node-04
metrics     38m         Normal   Preempted   pod/ingester-5d8f6c7b9-w7c5d   Preempted by pod 2b6d93e1-8c4a-4d27-b1f0-7e3a9c5d4f82 on node node-05
metrics     35m         Normal   Preempted   pod/ingester-5d8f6c7b9-k9p3t   Preempted by pod 1c7e9a52-3d4f-4b8a-9e06-5f2a8c3d7b10 on node node-07
metrics     35m         Normal   Preempted   pod/ingester-5d8f6c7b9-j2r6s   Preempted by pod 5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b on node node-06
metrics     32m         Normal   Preempted   pod/ingester-5d8f6c7b9-7vq4n   Preempted by pod 6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a on node node-04
```

</details>

### 向写入网关连续推送 10 次样本

```bash
for i in $(seq 10); do curl -s -o /dev/null -w '%{http_code} ' -X POST -H 'Content-Encoding: snappy' --data-binary @sample.snappy http://ingest-gw.metrics.svc.cluster.local/api/v1/push; done; echo
```

<details>
<summary>展开修复后观察</summary>

```text
200 200 200 200 200 200 200 200 200 200
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 列出 ingester 的 UID、优先级与状态

```text
NS         NAME                       UID                                    PRIO   CLASS    PHASE
metrics    ingester-5d8f6c7b9-q2w8r   1c7e9a52-3d4f-4b8a-9e06-5f2a8c3d7b10   1000   medium   Running
metrics    ingester-5d8f6c7b9-m4x1z   5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b   1000   medium   Running
metrics    ingester-5d8f6c7b9-z8n6v   6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a   1000   medium   Running
metrics    ingester-5d8f6c7b9-b3k7p   9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d   1000   medium   Running
```

### 查看集群中的 PriorityClass

```text
NAME                      VALUE        GLOBAL-DEFAULT   AGE    PREEMPTIONPOLICY
critical                  100000000    false            19h    PreemptLowerPriority
high                      1000000      false            19h    PreemptLowerPriority
low                       100          false            19h    PreemptLowerPriority
medium                    1000         true             19h    PreemptLowerPriority
system-cluster-critical   2000000000   false            214d   PreemptLowerPriority
system-node-critical      2000001000   false            214d   PreemptLowerPriority
```

### 查看 metrics 节点池的内存请求占比

```text
Name:               node-04
  memory             51Gi (82%)  51Gi (82%)
Name:               node-05
  memory             50Gi (80%)  50Gi (80%)
Name:               node-06
  memory             51Gi (82%)  51Gi (82%)
Name:               node-07
  memory             50Gi (80%)  50Gi (80%)
Name:               node-08
  memory             38Gi (61%)  38Gi (61%)
Name:               node-09
  memory             38Gi (61%)  38Gi (61%)
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：前一天新增了 4 个 PriorityClass 并把 medium 设为 globalDefault，而生产 ingester 没有声明优先级，存量 Pod 为 0。新租户的 ingester 创建时获得 medium（1000），节点池内存请求已接近满载，调度器抢占了优先级为 0 的生产 ingester；ReplicaSet 补建的 Pod 同样获得 medium，又去抢占剩余的老 ingester，形成级联。写入需要多数副本可写，ingester 成片离开后写入失败。

**机制**：globalDefault 只在 Pod 创建时由准入写入 spec.priority，不追溯已有 Pod，造成「新对象 1000、老对象 0」的倒挂。抢占只在资源不足时发生。被抢占 Pod 的控制器补建新 Pod，新 Pod 继承新的默认优先级，故障由控制器自身放大，直到没有更低优先级的 Pod 可抢占为止。

**预防**：引入 globalDefault 前，先给关键工作负载显式设置更高优先级，并确认没有存量 Pod 会被倒挂；集群级对象变更经过评审并分阶段生效；对 Preempted 事件设置告警；为关键服务预留容量。

**边界与反例**：PodDisruptionBudget 在抢占时只尽力遵守，不能保证阻止抢占。若事件是 Evicted 或节点 NotReady 引起的重建，则不是本机制。删除 PriorityClass 不会改变已有 Pod 的优先级，不能撤销已经发生的倒挂。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

较高优先级何时会转化为抢占？

新旧 Pod 竞争同池。余量不足时移除一个旧 Pod 即可放下新 Pod，无其他过滤失败，新 Pod 允许抢占。优先级在对象创建时确定，不追溯旧对象。

| 组别 | 新旧 Pod 优先级 | 节点请求余量 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 新旧均为 1000 | 可容纳新 Pod | 新 Pod 可调度，无需抢占 | 请求余量充足时可直接放置。相同优先级没有产生本组抢占的必要。可调度仍不表示服务已就绪。 | 核对节点请求余量、Pod 绑定与就绪时刻，并检查同期抢占事件。 |
| B | 新旧均为 1000 | 不足以容纳 | 新 Pod 等待，不能抢占同级 | 余量不足不代表一定存在可抢占对象。默认调度器只选择更低优先级的受害者，同级旧 Pod 不满足条件。 | 比较 Pod 实际 priority 和失败事件，确认是否确有更低级候选。 |
| C | 新 1000 旧 0 | 可容纳新 Pod | 优先级倒挂存在，暂不需抢占 | 新高旧低与余量充足可同时成立。没有抢占事件不能证明默认优先级变更未生效，也不能证明存量已被追溯更新。 | 对照新旧 Pod 的创建时间与 priority，再独立核对节点请求余量。 |
| D | 新 1000 旧 0 | 不足以容纳 | 可触发抢占，旧副本数下降 | 新 Pod 可抢占低级旧对象来取得空间，控制器补建又可能获得新默认值。是否形成级联须按事件 UID 逐次关联。 | 把 Preempted 的抢占者 UID 对应到 Pod，并比较补建对象的优先级与业务就绪数。 |

</details>

## 独立复现与预检

专用的可丢弃集群（建议 kind，至少一个工作节点），能拉取 registry.k8s.io/pause:3.10。PriorityClass 是集群级对象，globalDefault 为 true 时会影响实验期间整个集群新建的 Pod，严禁在共享集群执行；观察完成后立即清理。预检要求：集群中没有 globalDefault 为 true 或名为 atlas-lab-medium 的 PriorityClass；选定工作节点上没有优先级低于 1000 的其他 Pod，否则它们可能被抢占。1Gi 按该节点可分配内存的约 40% 调整。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
kubectl get priorityclass -o custom-columns=NAME:.metadata.name,VALUE:.value,DEFAULT:.globalDefault --no-headers | grep -E ' true$|^atlas-lab-medium ' && echo '已有 globalDefault 或同名 PriorityClass，停止实验' || echo PRECHECK-OK
export NODE=$(kubectl get nodes -l '!node-role.kubernetes.io/control-plane' -o jsonpath='{.items[0].metadata.name}') && kubectl get node "$NODE" -o jsonpath='{.status.allocatable.memory}{"\n"}' && kubectl get pods -A --field-selector spec.nodeName="$NODE" -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,PRIO:.spec.priority --no-headers | awk '$3 < 1000'
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NA=atlas-prio-a-$RUN && kubectl create namespace "$NA" && kubectl label namespace "$NA" atlas.example/lab-run="$RUN"
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NB=atlas-prio-b-$RUN && kubectl create namespace "$NB" && kubectl label namespace "$NB" atlas.example/lab-run="$RUN"
kubectl create deployment old -n "$NA" --image=registry.k8s.io/pause:3.10 --replicas=2 && kubectl -n "$NA" patch deployment old -p "{\"spec\":{\"template\":{\"spec\":{\"nodeSelector\":{\"kubernetes.io/hostname\":\"$NODE\"}}}}}" && kubectl set resources deployment old -n "$NA" --requests=memory=1Gi && kubectl rollout status deployment old -n "$NA" --timeout=120s
kubectl create priorityclass atlas-lab-medium --value=1000 --global-default=true --description='atlas lab only' && kubectl label priorityclass atlas-lab-medium atlas.example/lab-run="$RUN"
kubectl create deployment new -n "$NB" --image=registry.k8s.io/pause:3.10 --replicas=1 && kubectl -n "$NB" patch deployment new -p "{\"spec\":{\"template\":{\"spec\":{\"nodeSelector\":{\"kubernetes.io/hostname\":\"$NODE\"}}}}}" && kubectl set resources deployment new -n "$NB" --requests=memory=1Gi
sleep 30; kubectl get events -n "$NA" --field-selector reason=Preempted --sort-by=.lastTimestamp
kubectl get pods -n "$NA" -o custom-columns=NAME:.metadata.name,PRIO:.spec.priority,PHASE:.status.phase; kubectl get pods -n "$NB" -o custom-columns=NAME:.metadata.name,PRIO:.spec.priority,PHASE:.status.phase
```

预期与验证：第 2 条输出 PRECHECK-OK；第 3 条在节点内存之后没有列出任何 Pod，否则停止。随后先出现 new 抢占 old 的事件；old 补建的 Pod 优先级为 1000，又抢占另一个优先级为 0 的 old Pod；最后一个补建 Pod 找不到更低优先级的牺牲者而 Pending。

## 清理

在同一终端依次执行：test "$(kubectl get priorityclass atlas-lab-medium -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete priorityclass atlas-lab-medium；test "$(kubectl get namespace "$NA" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NA" --wait=true；test "$(kubectl get namespace "$NB" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NB" --wait=true；确认 kubectl get priorityclass atlas-lab-medium 与两个命名空间均返回 NotFound。只删除带本次运行编号的对象；预检失败或创建失败时，不删除任何已有对象。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

公开复盘：原文事实：Grafana Labs 的 Tom Wilkie 记录了 2019 年 7 月的一次故障。新增 4 个 PriorityClass 并把 medium 设为默认后，为新客户新建的 Cortex 集群中的 ingester 获得 medium，抢占了尚无优先级的生产 ingester；ReplicaSet 补建的 Pod 继续抢占，最终全部生产 ingester 被抢占，写入失败约 26 至 30 分钟，恢复阶段另有反向代理 OOM。原作者通过扩容底层 Kubernetes 集群恢复。本演练的命名空间、节点、数值、事件、写入网关与命令输出为教学模拟，写入协议简化为「多数副本可写」。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

事实日期：2019-07-19（事故）；复盘页面元数据为 2019-07-25

适用环境：Kubernetes 版本未披露；演练输出为教学模拟

- [Grafana Labs：How a production outage was caused using Kubernetes pod priorities](<https://grafana.com/blog/how-a-production-outage-was-caused-using-kubernetes-pod-priorities/>)
- [Kubernetes 文档：Pod Priority and Preemption](<https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/>)

## 关联课程与演练

- [scheduler](scheduler.md)
- [controllers](controllers.md)
- [hpa-pdb](hpa-pdb.md)
- [pending-fit](pending-fit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
