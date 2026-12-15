<a id="新租户上线后写入链路成片失败"></a>

# 新租户刚上线，生产写入就开始大面积 503

## 现场问题

10:02，新租户 tenant-b 的 ingester 上线。10:03 至 10:09，metrics 命名空间的生产 ingester 陆续终止并重建，新建的 Pod 大多 Pending。写入网关返回 503，提示可写副本不足。所有节点都是 Ready。

影响：生产指标写入大面积失败。客户端开始重试，写入网关的请求量迅速上升。

<details>
<summary>看案情提要</summary>

10:02 新租户上线，几分钟内生产 ingester 接连终止重建，写入大面积返回 503，节点全都 Ready。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/priority-chain) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

<a id="向写入网关连续推送-10-次样本"></a>

### 向写入网关连推 10 次样本

```bash
for i in $(seq 10); do curl -s -o /dev/null -w '%{http_code} ' -X POST -H 'Content-Encoding: snappy' --data-binary @sample.snappy http://ingest-gw.metrics.svc.cluster.local/api/v1/push; done; echo
```

<details>
<summary>看检查线索</summary>

每个数字对应一次推送，分别数成功响应和 503 的占比。这里只打印状态码，没有错误正文，503 的具体含义需另查网关响应或日志，不能据此判断剩余可写副本数。前后比较时也要核对请求入口、样本和采样时间。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
503 503 200 503 503 503 503 200 503 503
```

</details>

<a id="查看生产-ingester-的就绪数与-pending-数"></a>

### 看生产 ingester 的就绪数和 Pending 数

```bash
kubectl get deploy ingester -n metrics; kubectl get pods -n metrics -l app=ingester --field-selector=status.phase=Pending --no-headers | wc -l
```

<details>
<summary>看检查线索</summary>

Deployment 表的 READY 是就绪数与期望数，AVAILABLE 是满足可用条件的副本数，最后单独一行是 Pending Pod 数。先看缺少多少就绪副本，再用 Pending 数缩小检查范围。Pending 不只发生在调度前，其他未就绪副本也未必都在启动，具体阶段需另看 Pod 的节点绑定、条件和事件。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME       READY   UP-TO-DATE   AVAILABLE   AGE
ingester   3/9     9            3           214d
3
```

</details>

<a id="查看最近的抢占事件"></a>

### 查最近的抢占事件

```bash
kubectl get events -A --field-selector reason=Preempted --sort-by=.lastTimestamp | tail -6
```

<details>
<summary>看检查线索</summary>

OBJECT 是被抢占的 Pod，MESSAGE 给出抢占者 UID 和节点，可据此逐次关联双方。LAST SEEN 是距最后记录的相对时间，比较两次查询要扣除查询间隔，不能只因这个数字变大就判断事件停止。确认有没有新增抢占，还需事件时间、次数和后续观察。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAMESPACE   LAST SEEN   TYPE     REASON      OBJECT                         MESSAGE
metrics     11m         Normal   Preempted   pod/ingester-5d8f6c7b9-4hx2m   Preempted by pod 8f2c41d0-6b7e-4f19-a3c5-0e9d7b2a1f64 on node node-04
metrics     11m         Normal   Preempted   pod/ingester-5d8f6c7b9-w7c5d   Preempted by pod 2b6d93e1-8c4a-4d27-b1f0-7e3a9c5d4f82 on node node-05
metrics     8m          Normal   Preempted   pod/ingester-5d8f6c7b9-k9p3t   Preempted by pod 1c7e9a52-3d4f-4b8a-9e06-5f2a8c3d7b10 on node node-07
metrics     8m          Normal   Preempted   pod/ingester-5d8f6c7b9-j2r6s   Preempted by pod 5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b on node node-06
metrics     5m          Normal   Preempted   pod/ingester-5d8f6c7b9-7vq4n   Preempted by pod 6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a on node node-04
```

</details>

<a id="列出-ingester-的-uid优先级与状态"></a>

### 列出 ingester 的 UID、优先级和状态

```bash
kubectl get pods -A -l app=ingester -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,UID:.metadata.uid,PRIO:.spec.priority,CLASS:.spec.priorityClassName,PHASE:.status.phase
```

<details>
<summary>看检查线索</summary>

按 UID 查找事件里的抢占者，记录它的 NS、PRIO 和 CLASS，再与被抢占对象对照。PRIO 是 Pod 实际的优先级数值，CLASS 是 PriorityClass 名称，同一工作负载的对象也可能不同。这份列表是节选且没有创建时间，缺失对象或新旧关系需另查，不能从名称猜。

</details>

<details>
<summary>看当时的原始输出</summary>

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

<a id="查看集群中的-priorityclass"></a>

### 看集群里的 PriorityClass

```bash
kubectl get priorityclass
```

<details>
<summary>看检查线索</summary>

对照 VALUE、GLOBAL-DEFAULT 和 PREEMPTIONPOLICY，分别看优先级数值、是否给未指定类的新 Pod 作默认值，以及是否允许抢占较低优先级对象。默认类不会追溯改写已有 Pod。AGE 是类对象的年龄，若要关联某批 Pod 的创建时间或默认值变更，还需查对象详情与变更记录。

</details>

<details>
<summary>看当时的原始输出</summary>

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

<a id="查看-metrics-节点池的内存请求占比"></a>

### 看 metrics 节点池的内存请求占比

```bash
kubectl describe nodes -l pool=metrics | grep -E '^Name:|^  memory'
```

<details>
<summary>看检查线索</summary>

每个节点的 memory 行先列 requests，再列 limits，括号内是占可分配内存的比例，这些都不是实际用量。按节点计算请求余量，再与待调度 Pod 的请求比较，不能把多台节点的空余拼成一块。能否调度或抢占，还受节点选择、污点和优先级等条件影响，需结合失败事件核对。

</details>

<details>
<summary>看当时的原始输出</summary>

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

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 新租户配置错了，写到了生产网关
2. 节点故障导致 ingester 重建
3. 写入网关过载是根因
4. 新的默认优先级引发抢占级联

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 重启写入网关

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl -n metrics rollout restart deployment ingest-gw
```

</details>

2. 删掉 Pending 的 ingester 让它重建

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl -n metrics delete pod ingester-5d8f6c7b9-b3k7p
```

</details>

3. 缩容新租户，扩容节点池

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
kubectl scale deployment ingester -n tenant-b --replicas=0
# 扩容 metrics 节点池 2 台（演练模拟，经云平台或集群自动伸缩完成）
kubectl get deploy ingester -n metrics -w
```

</details>

4. 给生产 ingester 加 PodDisruptionBudget

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
kubectl -n metrics create poddisruptionbudget ingester --selector=app=ingester --min-available=6
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 新租户配置错了，写到了生产网关（不成立）：当前事件能关联到生产 ingester 被抢占，却没有展示 tenant-b 的请求是否进入生产网关。按本案设定，可写副本不足是网关报错的原因，因此先处理副本损失。若要排除路由配置，还需核对网关日志里的租户身份和请求去向。
- 节点故障导致 ingester 重建（不成立）：事件原因是 Preempted，不是 Evicted 或 NodeNotReady，节点也全部 Ready。事件里出现驱逐、节点失联或节点压力时，才是这个方向。
- 写入网关过载是根因（不成立）：场景时间线给定先有副本终止重建，后有客户端重试和请求量上升，因而优先恢复 ingester。探针没有展示网关负载或完整请求时序，不能只凭 503 确认过载的因果顺序。副本恢复后仍有错误时，应补查网关资源和请求记录。
- 新的默认优先级引发抢占级联（成立）：当前 medium 是全局默认类，Pod 节选同时有优先级 0 和 1000，事件中的抢占者 UID 又能对应 tenant-b 和 metrics 的 Pod。本案给定 medium 在前一天创建时就设为默认，补建对象因此继承它。实际还需 Pod 创建时间、控制器归属和默认值变更记录，才能完整还原级联。

### 处置说明

- 重启写入网关（不采用）：可写副本不足不是网关造成的，重启后照样 503，重启期间还会丢掉正在处理的请求。ingester 已经恢复、网关自己仍然异常时，才需要重启。
- 删掉 Pending 的 ingester 让它重建（不采用）：补建的 Pod 还是 medium，资源不够时继续 Pending，一有位置还可能去抢别人。成员反复变化，哈希环会更不稳定。Pending 是由已经消失的临时条件造成的，比如节点短暂不可调度，删掉重建才有意义。
- 缩容新租户，扩容节点池（有效）：先停掉新的抢占来源，再补足容量，让被抢占的生产 ingester 重新调度上去。生产恢复以后，在维护窗口给生产 ingester 显式设置 high，再评审要不要保留 globalDefault。止血时不要改生产 ingester 的模板，那会触发一次滚动重启。做完后复查 Preempted 事件、ingester 就绪数和写入结果。
- 给生产 ingester 加 PodDisruptionBudget（不采用）：Kubernetes 文档说明，抢占时会考虑 PDB，但不保证遵守。它挡不住已经在进行的级联，也改变不了优先级倒挂。可以作为保护自愿中断的常规配置，和优先级治理一起用。

### 证据解释

**向写入网关连推 10 次样本**：每个数字对应一次推送，分别数成功响应和 503 的占比。这里只打印状态码，没有错误正文，503 的具体含义需另查网关响应或日志，不能据此判断剩余可写副本数。前后比较时也要核对请求入口、样本和采样时间。

**看生产 ingester 的就绪数和 Pending 数**：Deployment 表的 READY 是就绪数与期望数，AVAILABLE 是满足可用条件的副本数，最后单独一行是 Pending Pod 数。先看缺少多少就绪副本，再用 Pending 数缩小检查范围。Pending 不只发生在调度前，其他未就绪副本也未必都在启动，具体阶段需另看 Pod 的节点绑定、条件和事件。

**查最近的抢占事件**：OBJECT 是被抢占的 Pod，MESSAGE 给出抢占者 UID 和节点，可据此逐次关联双方。LAST SEEN 是距最后记录的相对时间，比较两次查询要扣除查询间隔，不能只因这个数字变大就判断事件停止。确认有没有新增抢占，还需事件时间、次数和后续观察。

**列出 ingester 的 UID、优先级和状态**：按 UID 查找事件里的抢占者，记录它的 NS、PRIO 和 CLASS，再与被抢占对象对照。PRIO 是 Pod 实际的优先级数值，CLASS 是 PriorityClass 名称，同一工作负载的对象也可能不同。这份列表是节选且没有创建时间，缺失对象或新旧关系需另查，不能从名称猜。

**看集群里的 PriorityClass**：对照 VALUE、GLOBAL-DEFAULT 和 PREEMPTIONPOLICY，分别看优先级数值、是否给未指定类的新 Pod 作默认值，以及是否允许抢占较低优先级对象。默认类不会追溯改写已有 Pod。AGE 是类对象的年龄，若要关联某批 Pod 的创建时间或默认值变更，还需查对象详情与变更记录。

**看 metrics 节点池的内存请求占比**：每个节点的 memory 行先列 requests，再列 limits，括号内是占可分配内存的比例，这些都不是实际用量。按节点计算请求余量，再与待调度 Pod 的请求比较，不能把多台节点的空余拼成一块。能否调度或抢占，还受节点选择、污点和优先级等条件影响，需结合失败事件核对。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：本案给定前一天新增 4 个 PriorityClass，并在创建时把 medium 设为 globalDefault，未声明类的生产 ingester 存量 Pod 保持优先级 0。新租户和补建的 ingester 取得 1000，在请求余量不足时抢占较低优先级副本，造成级联。本案的写入模型要求多数副本可写，副本减少后网关报错。

**机制**：默认优先级在 Pod 创建时确定，不追溯已有对象。若新 Pod 放不下，且移走较低优先级对象能满足过滤条件，调度器可以进行抢占。控制器补建的 Pod 又可能取得新的默认值，继续影响剩余旧对象，这就是本案采用的级联机制。

Deployment 期望 9 个副本，READY 为 3/9，AVAILABLE 为 3，另一次查询计到 3 个 Pending。仅这些数还不能把其余副本都归为正在启动。10 次写入有 8 次 503，具体的可写副本不足来自场景症状，状态码输出本身没有错误正文。

事件中的前两个抢占者 UID 能在 tenant-b 列表中找到，后续三个对应 metrics 的 Pod。列表只展示部分对象，没有创建时间、控制器归属或 deletionTimestamp。7vq4n 虽有被抢占事件，快照仍显示 Running，不能仅据此确认它正在优雅终止。实际应按 UID 读取创建、删除时间与 ownerReferences，再串联每次补建和抢占。

PriorityClass 表显示 medium 当前为全局默认，AGE 为 18 小时。AGE 只能说明类对象的年龄，不能证明何时设置过默认值。前一天创建时就设置 globalDefault、新补建 Pod 采用它，是案例给定背景。节点内存请求占可分配量的 92% 至 95%，提示余量紧张，但还要与新 Pod 请求及其他过滤条件逐节点比较，不能只看百分比就认定只能抢占。

复验里 ingester 为 9/9，Pending 查询为 0，10 次写入均为 200。列出的仍是相同抢占者 UID 的历史事件，最近一条距查询时约 32 分钟，持续无新增还需完整时间窗和事件次数。复验中的 Pod 节选有 4 个 medium，其他副本需全量核对。类表依旧把 medium 标为默认，后续优先级治理仍要跟进。

**预防**：引入 globalDefault 之前，先给关键工作负载显式设置更高的优先级，并确认没有存量 Pod 会被倒挂。集群级对象的变更要经过评审，分阶段生效。给 Preempted 事件配告警。为关键服务预留容量。

**边界与反例**：PodDisruptionBudget 在抢占时只是尽力遵守，不能保证挡住抢占。Preempted、Evicted 和节点 NotReady 需要分别关联对应对象与时刻，也可能在同一事故中并存。删除 PriorityClass 不会追溯改变现有 Pod 的优先级。要确认级联停止，应观察完整事件窗口、Pod 实际优先级、可用副本与业务响应。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| PriorityClass | 默认值管哪些新对象 |
| 调度器 | 逐个节点比请求余量 |
| 新租户 Pod | 按 UID 对上事件 |
| 生产 ingester | 中断影响几个可写副本 |
| ReplicaSet 控制器 | 补建对象拿到什么字段 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查最近的抢占事件、列出 ingester 的 UID、优先级和状态、看集群里的 PriorityClass。处置生效后重新检查：看生产 ingester 的就绪数和 Pending 数、查最近的抢占事件、向写入网关连推 10 次样本。

<a id="查看生产-ingester-的就绪数与-pending-数-1"></a>

### 看生产 ingester 的就绪数和 Pending 数

```bash
kubectl get deploy ingester -n metrics; kubectl get pods -n metrics -l app=ingester --field-selector=status.phase=Pending --no-headers | wc -l
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME       READY   UP-TO-DATE   AVAILABLE   AGE
ingester   9/9     9            9           214d
0
```

Deployment 表的 READY 是就绪数与期望数，AVAILABLE 是满足可用条件的副本数，最后单独一行是 Pending Pod 数。先看缺少多少就绪副本，再用 Pending 数缩小检查范围。Pending 不只发生在调度前，其他未就绪副本也未必都在启动，具体阶段需另看 Pod 的节点绑定、条件和事件。

</details>

<a id="查看最近的抢占事件-1"></a>

### 查最近的抢占事件

```bash
kubectl get events -A --field-selector reason=Preempted --sort-by=.lastTimestamp | tail -6
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAMESPACE   LAST SEEN   TYPE     REASON      OBJECT                         MESSAGE
metrics     38m         Normal   Preempted   pod/ingester-5d8f6c7b9-4hx2m   Preempted by pod 8f2c41d0-6b7e-4f19-a3c5-0e9d7b2a1f64 on node node-04
metrics     38m         Normal   Preempted   pod/ingester-5d8f6c7b9-w7c5d   Preempted by pod 2b6d93e1-8c4a-4d27-b1f0-7e3a9c5d4f82 on node node-05
metrics     35m         Normal   Preempted   pod/ingester-5d8f6c7b9-k9p3t   Preempted by pod 1c7e9a52-3d4f-4b8a-9e06-5f2a8c3d7b10 on node node-07
metrics     35m         Normal   Preempted   pod/ingester-5d8f6c7b9-j2r6s   Preempted by pod 5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b on node node-06
metrics     32m         Normal   Preempted   pod/ingester-5d8f6c7b9-7vq4n   Preempted by pod 6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a on node node-04
```

OBJECT 是被抢占的 Pod，MESSAGE 给出抢占者 UID 和节点，可据此逐次关联双方。LAST SEEN 是距最后记录的相对时间，比较两次查询要扣除查询间隔，不能只因这个数字变大就判断事件停止。确认有没有新增抢占，还需事件时间、次数和后续观察。

</details>

<a id="向写入网关连续推送-10-次样本-1"></a>

### 向写入网关连推 10 次样本

```bash
for i in $(seq 10); do curl -s -o /dev/null -w '%{http_code} ' -X POST -H 'Content-Encoding: snappy' --data-binary @sample.snappy http://ingest-gw.metrics.svc.cluster.local/api/v1/push; done; echo
```

<details>
<summary>看修复后输出与读法</summary>

```text
200 200 200 200 200 200 200 200 200 200
```

每个数字对应一次推送，分别数成功响应和 503 的占比。这里只打印状态码，没有错误正文，503 的具体含义需另查网关响应或日志，不能据此判断剩余可写副本数。前后比较时也要核对请求入口、样本和采样时间。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

<a id="列出-ingester-的-uid优先级与状态-1"></a>

### 列出 ingester 的 UID、优先级和状态

```bash
kubectl get pods -A -l app=ingester -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,UID:.metadata.uid,PRIO:.spec.priority,CLASS:.spec.priorityClassName,PHASE:.status.phase
```

<details>
<summary>看修复后输出与读法</summary>

```text
NS         NAME                       UID                                    PRIO   CLASS    PHASE
metrics    ingester-5d8f6c7b9-q2w8r   1c7e9a52-3d4f-4b8a-9e06-5f2a8c3d7b10   1000   medium   Running
metrics    ingester-5d8f6c7b9-m4x1z   5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b   1000   medium   Running
metrics    ingester-5d8f6c7b9-z8n6v   6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a   1000   medium   Running
metrics    ingester-5d8f6c7b9-b3k7p   9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d   1000   medium   Running
```

按 UID 查找事件里的抢占者，记录它的 NS、PRIO 和 CLASS，再与被抢占对象对照。PRIO 是 Pod 实际的优先级数值，CLASS 是 PriorityClass 名称，同一工作负载的对象也可能不同。这份列表是节选且没有创建时间，缺失对象或新旧关系需另查，不能从名称猜。

</details>

<a id="查看集群中的-priorityclass-1"></a>

### 看集群里的 PriorityClass

```bash
kubectl get priorityclass
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                      VALUE        GLOBAL-DEFAULT   AGE    PREEMPTIONPOLICY
critical                  100000000    false            19h    PreemptLowerPriority
high                      1000000      false            19h    PreemptLowerPriority
low                       100          false            19h    PreemptLowerPriority
medium                    1000         true             19h    PreemptLowerPriority
system-cluster-critical   2000000000   false            214d   PreemptLowerPriority
system-node-critical      2000001000   false            214d   PreemptLowerPriority
```

对照 VALUE、GLOBAL-DEFAULT 和 PREEMPTIONPOLICY，分别看优先级数值、是否给未指定类的新 Pod 作默认值，以及是否允许抢占较低优先级对象。默认类不会追溯改写已有 Pod。AGE 是类对象的年龄，若要关联某批 Pod 的创建时间或默认值变更，还需查对象详情与变更记录。

</details>

<a id="查看-metrics-节点池的内存请求占比-1"></a>

### 看 metrics 节点池的内存请求占比

```bash
kubectl describe nodes -l pool=metrics | grep -E '^Name:|^  memory'
```

<details>
<summary>看修复后输出与读法</summary>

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

每个节点的 memory 行先列 requests，再列 limits，括号内是占可分配内存的比例，这些都不是实际用量。按节点计算请求余量，再与待调度 Pod 的请求比较，不能把多台节点的空余拼成一块。能否调度或抢占，还受节点选择、污点和优先级等条件影响，需结合失败事件核对。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

优先级更高，什么时候才会变成抢占？

新旧 Pod 争同一个池。余量不足时，移走一个旧 Pod 就能放下新 Pod，没有其他过滤失败，新 Pod 允许抢占。优先级在对象创建时确定，不追溯旧对象。

| 组别 | 新旧 Pod 优先级 | 节点请求余量 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 新旧均为 1000 | 可容纳新 Pod | 新 Pod 直接调度，不用抢占 | 请求余量够，直接就能放下，同级之间也没有抢占的必要。能调度上去不代表服务已经就绪。 | 核对节点请求余量、Pod 绑定和就绪时刻，再看同期有没有抢占事件。 |
| B | 新旧均为 1000 | 不足以容纳 | 新 Pod 等待，同级抢不了 | 余量不够，也不一定有能抢的对象。默认调度器只挑优先级更低的受害者，同级的旧 Pod 不在候选里。 | 比较 Pod 实际的 priority 和调度失败事件，确认有没有更低优先级的候选。 |
| C | 新 1000 旧 0 | 可容纳新 Pod | 已经倒挂，暂时不用抢 | 新高旧低和余量充足可以同时成立。没有抢占事件，既证明不了默认优先级变更没生效，也证明不了存量已被追溯更新。 | 对照新旧 Pod 的创建时间和 priority，再单独核对节点请求余量。 |
| D | 新 1000 旧 0 | 不足以容纳 | 触发抢占，旧副本减少 | 新 Pod 可以抢占低优先级的旧对象腾出空间，控制器补建的对象又可能拿到新的默认值。是否形成级联，要按事件里的 UID 逐次关联。 | 把 Preempted 的抢占者 UID 对应到 Pod，比较补建对象的优先级和业务就绪数。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

一个专用的可丢弃集群（建议用 kind，至少一个工作节点），能拉取 registry.k8s.io/pause:3.10。PriorityClass 是集群级对象，globalDefault 为 true 时会影响实验期间整个集群新建的 Pod，严禁在共享集群执行，观察完立即清理。预检有两项要求：集群里没有 globalDefault 为 true 或名为 atlas-lab-medium 的 PriorityClass，选定的工作节点上没有优先级低于 1000 的其他 Pod，否则它们可能被抢占。这两项预检都靠 kubectl 读取集群，kubectl get priorityclass、get node 或 get pods 任何一处报错（连接失败、权限不足等），都要停止实验。读取失败时，第 2 条的 grep 匹配不到内容，照样会打印 PRECHECK-OK，第 3 条的 awk 也不会列出任何 Pod，这两种输出都不能当作通过。第 3 条还要确认 NODE 不为空，并且输出了节点的可分配内存。1Gi 按该节点可分配内存的约 40% 调整。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN、NODE、NA 和 NB 变量才能保留。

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

预期与验证：第 2 条输出 PRECHECK-OK，第 3 条先输出节点可分配内存，之后不列出任何 Pod。不符合，或者终端里出现任何 kubectl 报错，都按预检失败处理，停止实验。接着会先出现 new 抢占 old 的事件。old 补建的 Pod 优先级为 1000，又去抢占另一个优先级为 0 的 old Pod。最后一个补建的 Pod 找不到更低优先级的牺牲者，停在 Pending。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端依次执行：test "$(kubectl get priorityclass atlas-lab-medium -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete priorityclass atlas-lab-medium；test "$(kubectl get namespace "$NA" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NA" --wait=true；test "$(kubectl get namespace "$NB" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NB" --wait=true；确认 kubectl get priorityclass atlas-lab-medium 与两个命名空间均返回 NotFound。只删除带本次运行编号的对象；预检失败或创建失败时，不删除任何已有对象。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

公开复盘：原复盘写明的事实：Grafana Labs 的 Tom Wilkie 记录了 2019 年 7 月的一次故障。团队新增 4 个 PriorityClass 并把 medium 设为默认后，新客户的 Cortex ingester 取得 medium，抢占了没有优先级的生产 ingester。ReplicaSet 补建的 Pod 继续抢占，最终生产 ingester 全部被抢占，写入失败约 26 至 30 分钟，恢复阶段还出现反向代理 OOM。原作者通过扩容底层 Kubernetes 集群恢复。

本演练的命名空间、节点、数值、事件、网关与命令输出都是教学模拟，写入协议简化为多数副本可写。PriorityClass 创建时即设为默认、旧 Pod 为 0、补建对象采用新默认值，是案例给定背景。表格节选没有完整创建和删除时间，也没有默认值变更历史，实际需按 UID 和控制器归属补查。

实验命令未经课程作者在主机或集群上执行，属于未实测步骤，预期按官方文档与机制推演，实际输出以读者环境为准。

内容修订：1。

事实日期：2019-07-19（事故）；复盘页面元数据为 2019-07-25

适用环境：Kubernetes 版本未披露；演练输出为教学模拟

- [Grafana Labs：How a production outage was caused using Kubernetes pod priorities](<https://grafana.com/blog/how-a-production-outage-was-caused-using-kubernetes-pod-priorities/>)
- [Kubernetes 文档：Pod Priority and Preemption](<https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [给 Pod 换一个选节点条件](scheduler.md)
- [ReplicaSet 怎样处理副本变化](controllers.md)
- [HPA 在算什么，PDB 又在等什么](hpa-pdb.md)
- [内存还空着一大半，扩出来的副本却排不上](pending-fit.md)

</details>

上一篇：[CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md) · 下一篇：[两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
