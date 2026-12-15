<a id="控制器调谐"></a>

# ReplicaSet 怎样处理副本变化

在 atlas-web 上做删除和扩缩容对照，比较 DESIRED、CURRENT、READY 与对象身份。再沿事件、工作队列和缓存，追踪一次期望变更的处理过程。

## 本课问题

期望写了 2，眼下看到的 Pod 数量却不同。控制器何时处理这次变化，处理到哪一步了？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/controllers) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1建立期望与实际的基线"></a>

## 步骤 1：先把三列副本数读清楚

删除或扩容之前，先记录期望数量、已观察到的副本和就绪数量，后面的变化才有比较依据。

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
<summary>看输出与解释</summary>

```text
NAME                    DESIRED   CURRENT   READY   AGE
atlas-web-6f7d9c8b5f    2         2         2       30s
（教学推演样例，哈希为示意）
```

样例的 DESIRED、CURRENT、READY 都是 2，当前数量与期望一致，两个副本也已就绪。DESIRED 来自 spec.replicas，CURRENT 是控制器状态中观察到的副本数量，READY 对应已就绪副本。

本课 manifest 没有配置就绪探针，因此不能把 READY=2 解释成两次业务探测通过。配置探针后，探针结果会参与就绪判定。这里的哈希、数值和等待时间均为教学推演样例。

</details>

<a id="步骤-2删除一个-pod观察事件驱动补位"></a>

## 步骤 2：删除后跟踪对象与事件

核对命令选中的对象后再删除，随后记录 Pod 名称、UID 和事件，比较操作前后的变化。这条命令会选择所有匹配且 Running 的 Pod。

### 先预测

ReplicaSet 期望副本数不变，管理的一个 Pod 被删除。控制器下一步会怎样处理？

1. 恢复原 Pod 对象，沿用原来的名字和 UID
2. 等固定周期全量同步之后才处理
3. 把 Deployment 的期望副本数减少 1
4. 创建新 Pod 补足数量，新对象使用不同 UID

### 操作

```bash
kubectl -n atlas-ctrl delete pod -l app=web --field-selector=status.phase=Running --wait=false
kubectl -n atlas-ctrl get pods -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,STATUS:.status.phase'
kubectl -n atlas-ctrl get events --sort-by=.lastTimestamp
```

<details>
<summary>看输出与解释</summary>

```text
原 Pod Terminating；新 Pod atlas-web-6f7d9c8b5f-<新后缀> ContainerCreating，UID 不同
Events: SuccessfulCreate  Created pod: atlas-web-6f7d9c8b5f-<新后缀>
（教学推演样例）
```

样例里旧 Pod 正在 Terminating，新对象处于 ContainerCreating，名字后缀和 UID 都不同。它说明控制器补建了对象，原 Pod 并没有恢复。命令按标签选中全部 Running Pod，实际可能同时删除两个副本，补位数量也应按实际删除范围来判断。

Pod 删除事件经 informer 让对应 ReplicaSet 的 key 进入工作队列，调谐发现活跃副本不足后发起创建。事件驱动是主要触发方式，周期性 resync 也可促成再次调谐。具体速度会受队列、API 请求和节点启动影响，本段输出没有实测时延。

答案：第 4 项。

删除事件可以触发调谐。期望为 2、活跃副本为 1 时，ReplicaSet 会创建新 Pod，新对象有新的 UID。实际处理还要经过队列和 API，事件触发不表示没有等待时间。

原 Pod 内的容器重启才保留 Pod UID。周期性 resync 可以触发再次调谐，但控制器通常不需要等到它才响应删除。事件与删除时间可帮助观察处理顺序，单次时间接近本身不能证明全部触发原因。控制器按期望补足数量，不会因为删除就把期望减 1，修改期望的是用户或 HPA 等上层动作。

</details>

<a id="步骤-3扩容观察慢启动批量创建"></a>

## 步骤 3：扩到 5，观察数量怎样跟上

把期望从 2 改到 5，对照副本读数与创建事件，再深入看控制器为什么分批发起创建。

### 操作

```bash
kubectl -n atlas-ctrl scale deployment/atlas-web --replicas=5
kubectl -n atlas-ctrl get replicaset -o wide
kubectl -n atlas-ctrl get events --sort-by=.lastTimestamp
```

<details>
<summary>看输出与解释</summary>

```text
DESIRED 5，CURRENT 逐步 2→3→5，READY 随后跟上
Events: 多条 SuccessfulCreate
（教学推演样例）
```

教学样例里的 DESIRED 先变为 5，CURRENT 从 2 向 5 增长，READY 随启动进度跟上。查询时机可能让某些中间值看不见，不能要求每次都读到 2→3→5。

ReplicaSet 使用慢启动批量创建：从 1 个开始，整批成功后下一批翻倍，批次为 1、2、4……。某批失败会跳过后续批次，减少配额不足或准入拒绝时的失败请求。对象创建和 READY 是不同阶段，中间还可能有镜像拉取、启动，以及配置了就绪探针后的探测等待。

</details>

<a id="步骤-4读失败事件与重试退避"></a>

## 步骤 4：看 FailedCreate，再判断是否需要重试

数量长期跟不上时，先查 Warning 事件与 ReplicaSet 条件，区分创建遭拒和对象已经创建但尚未就绪。

### 操作

```bash
kubectl -n atlas-ctrl get events --field-selector type=Warning
kubectl -n atlas-ctrl get replicaset -o jsonpath='{.status.conditions}'
```

<details>
<summary>看输出与解释</summary>

```text
（健康时无 Warning 事件；教学推演样例：若配额不足会出现 FailedCreate，消息含 exceeded quota）
ReplicaSet 条件：ReplicaFailure 仅在持续失败时出现
```

健康时可能没有 Warning。教学样例中的 FailedCreate 与 exceeded quota 则指向创建请求被配额拒绝，不能据此认定控制器没有工作。ReplicaFailure 条件记录相应失败，具体是否出现要读实际 status。

失败的 key 会重新进入工作队列。client-go v0.34.0 默认限速器组合每 key 指数退避与整体令牌桶：从 5 毫秒开始，单 key 上限 1000 秒，整体为 10 qps、突发 100。这些是所引源码的默认参数，不是对一次故障恢复时间的保证。

</details>

<a id="步骤-5核对状态字段与已观测代次"></a>

## 步骤 5：按 GET 与 scale 的先后读记录

上一段把期望扩到 5。本步先读取字段，再缩回 2，旁边六个 2 是一份独立状态样例。先核对当前对象与代次，执行缩容后再读同组字段，判断哪些记录足以说明进度。

### 操作

```bash
kubectl -n atlas-ctrl get deployment atlas-web -o jsonpath='{.metadata.generation} {.status.observedGeneration} {.spec.replicas} {.status.replicas} {.status.readyReplicas} {.status.availableReplicas}'
kubectl -n atlas-ctrl scale deployment/atlas-web --replicas=2
```

<details>
<summary>看输出与解释</summary>

```text
2 2 2 2 2 2
（教学推演样例）
```

独立样例中的前两个 2 是 generation 与 observedGeneration，后四项依次是期望、当前、就绪与可用副本。相同代次表示控制器已经观察处理相应期望，Ready 与 Available 仍需分别检查，后者还受 minReadySeconds 等条件影响。

把这份样例放回命令时间线：上一段已扩到 5，此处 GET 发生在 scale 回 2 之前，不能用先读到的记录证明后一次缩容完成。先保留该时刻实际读数，缩容后再次读取同一个 Deployment 的同组字段，确认代次和副本都已跟上。

短暂代次落后可能只是异步处理，长期不变再查队列、事件和权限。这是一道按记录核对时序的练习，六个 2 不代表此命令顺序下的必然即时输出。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="syncreplicaset工作队列慢启动与-expectations"></a>

### 刚创建的 Pod 还没进缓存，为什么不会再建一批？

ReplicaSet 的调谐入口是 syncReplicaSet（v1.34.0 pkg/controller/replicaset/replica\_set.go 第 702 行）。它从 informer 缓存取 ReplicaSet，按 selector 列举 Pod，过滤活跃副本，再根据期望与实际的差值创建或删除对象。

创建过程使用 slowStartBatch（同文件第 815 行，SlowStartInitialBatchSize=1）。整批成功后翻倍，从 1 到 2、4……，任一批失败便跳过后续批次。这样配额或准入阻止创建时，不会把剩余创建请求一次发完。

缓存里暂时少一个 Pod，不一定表示创建没有成功。API 已接受创建后，informer 可能还没收到对应事件。UIDTrackingControllerExpectations（pkg/controller/controller\_utils.go 第 343 行）跟踪已发出但尚未观察到的创建与删除数量。收到 Pod 创建事件时，CreationObserved 扣减待观察数量。尚未满足 expectations 时，控制器会暂缓再次按旧缓存执行数量调整，避免重复创建。

队列会对同一个 key 去重合并。调谐失败时，client-go v0.34.0 的 DefaultTypedControllerRateLimiter（util/workqueue/default\_rate\_limiters.go 第 50 行）组合每 key 指数退避与整体令牌桶，参数为 5 毫秒起、1000 秒封顶，整体 10 qps、突发 100。重复调谐应把对象带向同一期望结果，这种幂等性让失败重试成为可行的处理方式。

<a id="期望当前已观测代次与常见反例"></a>

### 副本数够了，为什么还不能算服务恢复？

spec.replicas 表示期望数量，status.replicas 表示控制器观察到的当前副本。readyReplicas 统计就绪副本，有就绪探针时要看探针结果。availableReplicas 还要求满足 Deployment 的 minReadySeconds 等可用条件。generation 与 observedGeneration 比较的是期望代次和处理进度，短暂不等可由异步处理造成，长期落后才需继续查控制器或权限。

控制循环由 informer 的 LIST/WATCH 维护缓存，事件把 key 放进队列，worker 读取缓存计算差值，再写 API 调整对象。失败后退避重试，周期性 resync 提供再次调谐的机会。不能只凭期望与当前数量相等就推断业务请求成功，READY 也仍需结合探针覆盖范围。

想停掉受控 Pod，需要改变上层期望或删除对应控制器。只删除 Pod 会触发补位，直接 scale Deployment 管理的 ReplicaSet 也可能被 Deployment 调回。看到积压时先查队列与 FailedCreate，重启控制器可能带来重新列举，并不会自动修好导致创建失败的条件。

控制器用各自的 ServiceAccount 经 RBAC 访问资源。如果 FailedCreate 消息含 forbidden，先按用户、动词、资源核对授权，不能把权限缺口直接归因于调谐逻辑。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- informer 缓存
- 工作队列
- ReplicaSet 控制器
- API Server
- Pod

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

ReplicaSet 的期望与当前副本都是 3，readyReplicas 却长期只有 1。先查哪项最能解释这个差距？

1. 把期望扩到 5，减少未就绪副本的影响
2. 查另外两个 Pod 的就绪探针和容器状态
3. 删除 ReplicaSet，让 Deployment 重建
4. 重启 kube-controller-manager

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

数量已经达到 3，差距在就绪状态。先看另两个 Pod 的容器是否启动、是否反复重启，以及已配置的 readiness 探针为何失败，能直接解释 READY 缺少的部分。

扩容应建立在容量不足的证据上，否则可能只是增加同样未就绪的副本。删除 ReplicaSet 会重新创建与调度，既改变现场，也不一定解决就绪问题。重启控制器则应有队列积压、observedGeneration 长期落后等证据，这里的数量差已消除，不是首要检查方向。

</details>

## 独立复现与预检

使用可丢弃测试集群，kubectl 需获准创建临时 Namespace atlas-ctrl 及其中 Deployment/Pod。节点可获取 busybox:1.36.1，或已有等价镜像缓存。先核对 Namespace 为本课独占创建。同名 Namespace 不属于本课、镜像不可用、准入拒绝，或 90 秒未 Available 时停止，确认归属后清理。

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

预期与验证：删除受控 Pod 后，应出现新名字、新 UID 的补位对象。删除命令会选中全部匹配且 Running 的 Pod，可能不止一个，需按实际数量核对。扩到 5 后，CURRENT 应逐步跟上，可查看多条 SuccessfulCreate，但不保证一次查询能捕获每个中间值。缩回 2 后再确认副本收敛、generation 与 observedGeneration 最终一致。


## 清理

核对 atlas-ctrl 归属后，执行 kubectl delete namespace atlas-ctrl --wait=true，再执行 kubectl get namespace atlas-ctrl --ignore-not-found，确认没有输出。只删除本课 Namespace，不重启控制面组件。

## 关联实测

- [两个 Pod 都 Ready，再看 Service 选中了谁](observation-k8s-service-selector.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。
- [请求成功了，最新发布完成了吗](observation-k8s-rollout-stall.md)：这是一次 Deployment 探针引用的现场对照。output 保留实际 JSON 的 generation、observedGeneration、条件、数量、就绪、重启、owner 相等校验、EndpointSlice 目标相等校验、请求退出码与正文，省略随机名称、UID、节点和地址。original/candidate 按同一 Deployment 下真实 ownerReferences 的相等关系映射，命令只是完整脚本阶段的阅读缩写。请求未独立采集 HTTP 状态码。恢复原模板时复用了原 ReplicaSet，未验证新镜像发布、跨节点、第三方控制器或生产业务。首个准备 Namespace 在 Deployment server dry-run 被拒绝后已回收，未创建工作负载，正式对照只有一次。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本课的哈希、事件与状态数值均为教学推演样例，未在真实集群执行。syncReplicaSet、慢启动批次、expectations 和工作队列退避参数依据 v1.34.0、client-go v0.34.0 源码，控制循环依据官方概念文档。

配套现场实验使用独立 Pod，未创建 Deployment，不能证明本课的补位与扩缩容过程。步骤 5 的全为 2 输出也不是前述扩到 5 后立即读取的实测结果，复现时以实际命令顺序与采样为准。

内容修订：1。

- [Kubernetes 文档：控制器](<https://kubernetes.io/docs/concepts/architecture/controller/>)
- [Kubernetes 文档：ReplicaSet](<https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/>)
- [v1.34.0 源码：ReplicaSet 控制器 syncReplicaSet](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/replicaset/replica_set.go#L702>)
- [v1.34.0 源码：慢启动批量创建 slowStartBatch](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/replicaset/replica_set.go#L815>)
- [client-go v0.34.0 源码：默认工作队列限速器](<https://github.com/kubernetes/client-go/blob/v0.34.0/util/workqueue/default_rate_limiters.go#L50>)

</details>

## 关联课程与演练

- [apply 成功后，Pod 还在等谁？](pod-journey.md)
- [发布进度和业务响应，分别看](rollout.md)
- [HPA 在算什么，PDB 又在等什么](hpa-pdb.md)
- [WATCH 断了，旧版本还能接着用吗？](etcd-watch.md)
- [发布 3.8.0 后，订单服务一直在重启](probe-loop.md)

上一篇：[WATCH 断了，旧版本还能接着用吗？](etcd-watch.md) · 下一篇：[给 Pod 换一个选节点条件](scheduler.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
