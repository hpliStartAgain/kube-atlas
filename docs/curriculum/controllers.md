# 控制器调谐

以 ReplicaSet 为例拆解控制循环：informer 事件进工作队列，调谐比较期望与实际，慢启动批量创建与 expectations 防止重复，失败按指数退避重试。

从 API 对象到请求成功 · 第 4 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/controllers) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：informer 缓存
- 1：工作队列
- 2：ReplicaSet 控制器
- 3：API Server
- 4：Pod

## 本课问题

删除一个 Pod 后，谁在几秒内补位，控制器如何避免重复创建或漏创建？

## 步骤 1：建立期望与实际的基线

控制器的输入是期望副本数，输出是实际副本。先读回两者，才能观察偏差如何被消除。

### 操作

```bash
kubectl create namespace atlas-ctrl
kubectl -n atlas-ctrl apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: atlas-web
spec:
  replicas: 2
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: busybox:1.36.1
        command: ["/bin/sh","-ec","exec httpd -f -p 8080 -h /tmp"]
EOF
kubectl -n atlas-ctrl wait --for=condition=Available deployment/atlas-web --timeout=90s
kubectl -n atlas-ctrl get replicaset -o wide
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
NAME                    DESIRED   CURRENT   READY   AGE
atlas-web-6f7d9c8b5f    2         2         2       30s
（教学推演样例，哈希为示意）
```

DESIRED 来自 spec.replicas，CURRENT 是控制器已创建的副本数，READY 是通过就绪探针的副本数。三者相等说明本轮调谐已收敛。输出为教学推演样例。

</details>

## 步骤 2：删除一个 Pod，观察事件驱动补位

制造一次偏差，验证补位是事件驱动而不是等待固定周期。

### 先预测

删除 ReplicaSet 管理的一个 Pod 后，先预测控制器会怎么做？

1. 恢复原 Pod 对象，保持原 UID 与名字不变
2. 等待下一个固定周期的全量同步才处理
3. 把 Deployment 的期望副本数减 1
4. 立即创建新 Pod 补足，UID 不同

### 操作

```bash
kubectl -n atlas-ctrl delete pod -l app=web --field-selector=status.phase=Running --wait=false
kubectl -n atlas-ctrl get pods -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,STATUS:.status.phase'
kubectl -n atlas-ctrl get events --sort-by=.lastTimestamp
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
原 Pod Terminating；新 Pod atlas-web-6f7d9c8b5f-<新后缀> ContainerCreating，UID 不同
Events: SuccessfulCreate  Created pod: atlas-web-6f7d9c8b5f-<新后缀>
（教学推演样例）
```

Pod 删除事件经 informer 进入 ReplicaSet 控制器的工作队列，调谐发现实际少于期望，立即创建新 Pod。新 Pod 名字后缀与 UID 都不同，不是原对象恢复。事件驱动是主路径，周期性 resync 只是兜底。输出为教学推演样例。

答案：第 4 项。

删除事件触发调谐，期望 2 实际 1，控制器创建新 Pod；API 对象删除后不可恢复，新对象有新 UID。如何区分其他选项：A 混淆了容器重启与对象重建，容器重启发生在原 Pod 内、UID 不变，对象删除则必然新建；B 不完全错——周期性 resync 确实存在，但它是兜底而非主路径，补位由删除事件即时触发，用事件时间戳与删除时间戳的接近程度即可区分；C 方向反了，控制器维持期望而不是修改期望，改期望是用户或 HPA 的动作。

</details>

## 步骤 3：扩容观察慢启动批量创建

一次创建大量 Pod 时控制器如何避免过冲与雪崩？扩容到 5 观察创建节奏。

### 操作

```bash
kubectl -n atlas-ctrl scale deployment/atlas-web --replicas=5
kubectl -n atlas-ctrl get replicaset -o wide
kubectl -n atlas-ctrl get events --sort-by=.lastTimestamp
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
DESIRED 5，CURRENT 逐步 2→3→5，READY 随后跟上
Events: 多条 SuccessfulCreate
（教学推演样例）
```

ReplicaSet 控制器用慢启动批量创建：批次从 1 开始，整批成功后下一批翻倍（1、2、4……），任一批失败就跳过后续批次。这样在配额不足或准入拒绝时不会一次性打出大量失败请求。CREATED 与 READY 的时间差来自镜像拉取、启动与就绪探针。输出为教学推演样例。

</details>

## 步骤 4：读失败事件与重试退避

调谐失败不会丢弃，而是按退避重试。失败事件是判断控制器是否在工作的直接证据。

### 操作

```bash
kubectl -n atlas-ctrl get events --field-selector type=Warning
kubectl -n atlas-ctrl get replicaset -o jsonpath='{.status.conditions}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（健康时无 Warning 事件；教学推演样例：若配额不足会出现 FailedCreate，消息含 exceeded quota）
ReplicaSet 条件：ReplicaFailure 仅在持续失败时出现
```

创建失败时控制器记录 FailedCreate 事件并把 key 放回工作队列重试。默认重试退避是每 key 指数增长（基础 5 毫秒、上限 1000 秒），叠加整体令牌桶（10 qps、突发 100）限速，避免故障时打爆 API Server。持续失败会体现在 ReplicaSet 的 ReplicaFailure 条件。本步输出为教学推演，退避参数引自 client-go v0.34.0 源码。

</details>

## 步骤 5：核对状态字段与已观测代次

值班读状态时要分清 spec、status 与代次，避免把滞后当故障。

### 操作

```bash
kubectl -n atlas-ctrl get deployment atlas-web -o jsonpath='{.metadata.generation} {.status.observedGeneration} {.spec.replicas} {.status.replicas} {.status.readyReplicas} {.status.availableReplicas}'
kubectl -n atlas-ctrl scale deployment/atlas-web --replicas=2
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
2 2 2 2 2 2
（教学推演样例）
```

generation 随 spec 变更递增，observedGeneration 是控制器已处理的代次；两者不等说明最新期望还没被调谐，短暂滞后正常，长期不等才需要查控制器。replicas/readyReplicas/availableReplicas 分别对应已创建、就绪、可用（就绪且满足最小就绪时间）副本。缩回 2 完成本课对照。输出为教学推演样例。

</details>

## 原理深读

### syncReplicaSet：工作队列、慢启动与 expectations

ReplicaSet 控制器的调谐入口是 syncReplicaSet（v1.34.0 pkg/controller/replicaset/replica\_set.go 第 702 行）：从 informer 缓存取 ReplicaSet，按 selector 列举 Pod，过滤出活跃副本，计算期望与实际的差值，再创建或删除。

创建走 slowStartBatch（同文件第 815 行，初始批次 SlowStartInitialBatchSize=1）：批次 1、2、4……整批成功才翻倍，任一批失败跳过后续批次，把失败控制在最小范围。

源码问题：已经列举了 Pod，为什么还需要 expectations？答案是 informer 缓存有滞后，刚创建的 Pod 可能还没出现在缓存里，若只按缓存差值创建会重复创建；UIDTrackingControllerExpectations（pkg/controller/controller\_utils.go 第 343 行）记录『已发出但未观察到』的创建/删除数量，Pod 事件到达时调用 CreationObserved 扣减，期望未满足前暂缓下一轮差值计算。

工作队列对同一 key 去重合并，失败 key 按指数退避重试：client-go v0.34.0 的 DefaultTypedControllerRateLimiter（util/workqueue/default\_rate\_limiters.go 第 50 行）组合每 key 指数退避（5 毫秒起、1000 秒封顶）与整体令牌桶（10 qps、突发 100）。调谐是幂等的：同一期望重复执行收敛到同一结果，这是控制器可以安全重试的前提。

### 期望、当前、已观测代次与常见反例

spec.replicas 是期望，status.replicas 是已创建，readyReplicas 是通过就绪探针，availableReplicas 还要求满足最小就绪时间（Deployment 的 minReadySeconds）。generation/observedGeneration 标记期望代次与处理进度，短暂不等是正常滞后，长期不等指向控制器卡住或权限不足。

控制循环的通用结构是：informer LIST/WATCH 维护缓存，事件转 key 入队，worker 取 key 调谐，读缓存算差值，写 API 消除差值，失败退避重试；周期性 resync 兜底处理丢失事件。

常见反例：手动删除受控 Pod 想『清理』它（控制器立即补位，应改期望或删控制器）；直接 scale ReplicaSet 而不改 Deployment（Deployment 控制器会把它调回）；把 CURRENT 等于 DESIRED 当作服务健康（READY 才反映就绪）；

把控制器重启当作修复调谐积压的默认手段（先看队列与失败事件，重启会触发全量重新列举）。权限边界：控制器用各自 ServiceAccount 经 RBAC 授权读写对应资源，FailedCreate 消息里的 forbidden 指向权限缺口而不是逻辑错误。

## 迁移练习

ReplicaSet 期望 3、当前 3，但 readyReplicas 长期只有 1。最有区分度的检查是什么？

1. 把期望副本扩到 5，稀释未就绪的影响
2. 检查两个未就绪 Pod 的就绪探针与容器状态
3. 删除该 ReplicaSet，让 Deployment 重建
4. 重启 kube-controller-manager

<details>
<summary>展开迁移题答案</summary>

答案：第 2 项。

期望等于当前说明控制器的数量职责已完成，readyReplicas 低是 Pod 级问题：查未就绪 Pod 的 readiness 探针失败事件、容器是否反复重启、启动是否未完成。其他选项何时再考虑：扩容在容量确实不足时有意义，但本题数量已满足，扩容只会多出同样未就绪的副本；删除 ReplicaSet 会触发重建与重新调度，破坏现场且不解决就绪根因，只有 RS spec 本身损坏时才考虑；重启控制器适用于调谐确实卡住（队列积压、observedGeneration 长期落后），本题控制器已收敛，重启无的放矢。

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，允许创建临时 Namespace atlas-ctrl 及其中 Deployment/Pod；节点可获取 busybox:1.36.1 或已缓存等价镜像。停止条件：Namespace 非本课所有、镜像不可用、准入拒绝或 90 秒未 Available 时停止并清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-ctrl
kubectl -n atlas-ctrl apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: atlas-web
spec:
  replicas: 2
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: busybox:1.36.1
        command: ["/bin/sh","-ec","exec httpd -f -p 8080 -h /tmp"]
EOF
kubectl -n atlas-ctrl wait --for=condition=Available deployment/atlas-web --timeout=90s
kubectl -n atlas-ctrl get replicaset -o wide
kubectl -n atlas-ctrl delete pod -l app=web --field-selector=status.phase=Running --wait=false
kubectl -n atlas-ctrl get pods -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,STATUS:.status.phase'
kubectl -n atlas-ctrl scale deployment/atlas-web --replicas=5
kubectl -n atlas-ctrl get events --sort-by=.lastTimestamp
kubectl -n atlas-ctrl get deployment atlas-web -o jsonpath='{.metadata.generation} {.status.observedGeneration} {.status.replicas} {.status.readyReplicas}'
kubectl -n atlas-ctrl scale deployment/atlas-web --replicas=2
```

预期与验证：删除一个 Pod 后出现新名字、新 UID 的补位 Pod；扩容到 5 时 CURRENT 逐步跟上、事件为多条 SuccessfulCreate；缩回 2 后副本收敛；generation 与 observedGeneration 最终一致。

## 清理

kubectl delete namespace atlas-ctrl --wait=true，再 kubectl get namespace atlas-ctrl --ignore-not-found 确认为空。只删除本课 Namespace；不重启控制面组件。

## 关联实测

- [Service 选择条件改变时，端点和请求如何变化](observation-k8s-service-selector.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。
- [服务仍回包，滚动发布却停住了](observation-k8s-rollout-stall.md)：现场实测，单次 Deployment 探针引用对照。output 是实际 JSON 字段投影，省略随机名称、UID、节点与地址；original/candidate 由同一 Deployment 下真实 ownerReferences 相等关系映射。命令为完整脚本阶段的阅读缩写。保留 generation、observedGeneration、条件、数量、就绪、重启、owner 相等校验、EndpointSlice 目标相等校验、请求退出码与正文；未采集独立 HTTP 状态码。恢复原模板时复用了原 ReplicaSet。未验证新镜像发布、跨节点、第三方控制器或生产业务。首个准备 Namespace 在 Deployment server dry-run 拒绝后已回收，没有创建工作负载；正式对照仅一次。

## 来源

教学推演：本课命令输出（哈希、事件、状态数值）为教学推演样例，未在真实集群执行；调谐入口、慢启动批次、expectations 与工作队列退避参数引自 v1.34.0 与 client-go v0.34.0 源码，控制循环结构依据官方控制器概念文档。配套现场实验使用独立 Pod，未创建 Deployment，控制器补位行为以本课 lab 在读者自有隔离环境复现为准。

- [Kubernetes 文档：控制器](<https://kubernetes.io/docs/concepts/architecture/controller/>)
- [Kubernetes 文档：ReplicaSet](<https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/>)
- [v1.34.0 源码：ReplicaSet 控制器 syncReplicaSet](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/replicaset/replica_set.go#L702>)
- [v1.34.0 源码：慢启动批量创建 slowStartBatch](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/replicaset/replica_set.go#L815>)
- [client-go v0.34.0 源码：默认工作队列限速器](<https://github.com/kubernetes/client-go/blob/v0.34.0/util/workqueue/default_rate_limiters.go#L50>)

## 关联课程与演练

- [pod-journey](pod-journey.md)
- [rollout](rollout.md)
- [hpa-pdb](hpa-pdb.md)
- [etcd-watch](etcd-watch.md)
- [probe-loop](probe-loop.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
