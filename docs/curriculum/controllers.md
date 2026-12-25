<a id="控制器调谐"></a>

# 删掉一个 Pod，怎么又冒出来一个？

在 atlas-web 上做删除和扩缩容，对照 DESIRED、CURRENT、READY 和对象身份。再顺着事件、工作队列和缓存，跟一次期望变更是怎么被处理的。

## 本课问题

期望写的是 2，眼前的 Pod 数却对不上。控制器什么时候动手，现在处理到哪一步了？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/controllers) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1建立期望与实际的基线"></a>

## 步骤 1：先把三列副本数读明白

删除或扩容之前，先记下期望数、已观察到的副本数和就绪数，后面变了才有得比。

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

DESIRED、CURRENT、READY 都是 2，数量和期望一致，两个副本也就绪了。DESIRED 来自 spec.replicas，CURRENT 是控制器在状态里记下的、它看到的副本数，READY 是已经就绪的副本。

这份 manifest 没配就绪探针，所以 READY=2 不代表业务探测过了两次。配了探针以后，探针结果才会参与就绪判定。

</details>

<details>
<summary>补充说明</summary>

哈希、数值和等待时间都是教学推演。

</details>

<a id="步骤-2删除一个-pod观察事件驱动补位"></a>

## 步骤 2：删掉以后，盯住对象和事件

先看清命令会选中哪些对象再删，删完记下 Pod 名、UID 和事件，前后对比。这条命令会选中所有匹配且 Running 的 Pod。

### 先预测

ReplicaSet 的期望副本数不变，它管着的一个 Pod 被删了。控制器下一步会怎么做？

1. 把原 Pod 恢复回来，沿用原来的名字和 UID
2. 等到固定周期的全量同步之后才处理
3. 把 Deployment 的期望副本数减掉 1
4. 新建一个 Pod 补上数量，新对象换了 UID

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

旧 Pod 在 Terminating，新对象在 ContainerCreating，名字后缀和 UID 都不一样。控制器是补了一个新对象，原来那个并没有活过来。命令按标签选中了全部 Running 的 Pod，实际可能两个副本一起删了，补几个要按实际删了几个来算。

过程是这样的。Pod 删除事件经 informer 把对应 ReplicaSet 的 key 放进工作队列，调谐时发现活跃副本不够，就发起创建。事件驱动是主要的触发方式，周期性 resync 也能促成再调谐一次。

答案：第 4 项。

删除事件就能触发调谐。期望 2、活着 1，ReplicaSet 就建一个新 Pod，新对象有新的 UID。只是中间还要过队列和 API，事件触发不等于没有等待。

只有原 Pod 里的容器重启，Pod UID 才不变，这是最常和「恢复原 Pod」搞混的地方。resync 确实能触发再调谐，但控制器一般不用等它就会响应删除。控制器只按期望补数量，不会因为你删了一个就把期望减 1，改期望是用户或 HPA 这类上层的事。

</details>

<details>
<summary>补充说明</summary>

实际快慢受队列、API 请求和节点启动影响，这段输出没有实测时延。

</details>

<a id="步骤-3扩容观察慢启动批量创建"></a>

## 步骤 3：扩到 5，看数量怎么跟上来

把期望从 2 改成 5，对照副本读数和创建事件，再往深里看控制器为什么分批创建。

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

DESIRED 先变成 5，CURRENT 从 2 往 5 涨，READY 随着启动进度跟上。查询的时机可能让你错过某些中间值，别指望每次都看到 2→3→5。

ReplicaSet 用的是慢启动分批创建，从 1 个开始，一批全成功了下一批翻倍，1、2、4 这样往上。某一批失败了，后面的批次就不发了，碰到配额不足或者准入拒绝时，能少发很多注定失败的请求。对象建出来和 READY 是两个阶段，中间还隔着拉镜像、启动，配了探针的话还有探测等待。

</details>

<a id="步骤-4读失败事件与重试退避"></a>

## 步骤 4：看到 FailedCreate，再决定要不要重试

数量长期跟不上时，先看 Warning 事件和 ReplicaSet 的条件，分清是创建被拒了，还是对象建了但还没就绪。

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

健康时可能一条 Warning 都没有。要是出现 FailedCreate，消息里带 exceeded quota，那是创建请求被配额拒了，不能据此说控制器没在干活。ReplicaFailure 条件会记下对应的失败，出不出现要读实际的 status。

失败的 key 会重新进工作队列。client-go v0.34.0 默认的限速器把每个 key 的指数退避和整体的令牌桶组合起来，从 5 毫秒开始，单个 key 最多退到 1000 秒，整体 10 qps、突发 100。

</details>

<details>
<summary>补充说明</summary>

这些是所引源码的默认参数，不是对一次故障恢复时间的保证。

</details>

<a id="步骤-5核对状态字段与已观测代次"></a>

## 步骤 5：GET 和 scale 谁先谁后，按记录读

上一段把期望扩到了 5。这一步先读字段、再缩回 2，旁边那六个 2 是一份独立的状态样例。先看当前对象和代次，缩容后再读同一组字段，看哪些记录能说明进度。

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

样例里前两个 2 是 generation 和 observedGeneration，后面四个依次是期望、当前、就绪、可用副本。代次相同，说明控制器已经看到并处理了对应的期望。Ready 和 Available 还要分别看，后者还受 minReadySeconds 这些条件影响。

把这份样例放回命令的时间线上看。上一段已经扩到 5，这里的 GET 发生在 scale 回 2 之前，所以先读到的记录证明不了后面那次缩容做完了。先把那一刻的实际读数留下。缩容之后，再读一次同一个 Deployment 的同一组字段，看代次和副本都跟上了没有。

代次短暂落后可能只是异步处理还没轮到，长期不动再去查队列、事件和权限。

</details>

<details>
<summary>补充说明</summary>

这是一道按记录对时序的练习，六个 2 不是这个命令顺序下必然立刻得到的输出。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="syncreplicaset工作队列慢启动与-expectations"></a>

### 刚建的 Pod 还没进缓存，为什么不会再建一批？

ReplicaSet 的调谐入口是 syncReplicaSet（v1.34.0 pkg/controller/replicaset/replica\_set.go 第 702 行）。它从 informer 缓存里取出 ReplicaSet，按 selector 列出 Pod，筛掉不活跃的，再按期望和实际的差值去创建或删除对象。

创建走 slowStartBatch（同文件第 815 行，SlowStartInitialBatchSize=1）。一批全成功就翻倍，1、2、4 往上，任何一批失败就跳过后面的批次。这样配额或准入拦着创建时，不会把剩下的请求一口气全发出去。

缓存里暂时少一个 Pod，不一定是没建成。API 已经接受了创建，informer 可能还没收到对应的事件。UIDTrackingControllerExpectations（pkg/controller/controller\_utils.go 第 343 行）记着已经发出去、但还没观察到的创建和删除数量。收到 Pod 创建事件时，CreationObserved 把待观察数减一。expectations 没满足之前，控制器不会按旧缓存再调一次数量，免得重复创建。

队列会把同一个 key 去重合并。调谐失败时，client-go v0.34.0 的 DefaultTypedControllerRateLimiter（util/workqueue/default\_rate\_limiters.go 第 50 行）把每个 key 的指数退避和整体令牌桶组合起来，5 毫秒起、1000 秒封顶，整体 10 qps、突发 100。反复调谐应当把对象带向同一个期望结果。有了这种幂等，失败重试才行得通。

<a id="期望当前已观测代次与常见反例"></a>

### 副本数够了，为什么还不算服务恢复

spec.replicas 是期望数，status.replicas 是控制器看到的当前副本数。readyReplicas 数的是就绪副本，有就绪探针时要看探针结果。availableReplicas 还要满足 Deployment 的 minReadySeconds 这类可用条件。generation 和 observedGeneration 比的是期望的代次和处理进度，短暂不等可能是异步造成的，长期落后才要接着查控制器或权限。

控制循环由 informer 的 LIST/WATCH 维护缓存，事件把 key 放进队列，worker 读缓存算差值，再写 API 去调对象。失败了退避重试，周期性 resync 再给一次调谐的机会。期望和当前数量相等，不等于业务请求成功。READY 也要结合探针到底覆盖了什么来看。

想停掉受控的 Pod，得改上层的期望，或者删掉对应的控制器。只删 Pod 会被补回来，直接 scale 一个由 Deployment 管着的 ReplicaSet，也可能被 Deployment 调回去。看到积压先查队列和 FailedCreate。重启控制器可能带来一次重新列举，让创建失败的那个条件却不会自动修好。

控制器用各自的 ServiceAccount 经 RBAC 访问资源。FailedCreate 的消息里带 forbidden 的话，先按用户、动词、资源去查授权，别把权限缺口算到调谐逻辑头上。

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

ReplicaSet 的期望和当前副本都是 3，readyReplicas 却一直只有 1。先查哪项最能解释这个差距？

1. 把期望扩到 5，冲淡未就绪副本的影响
2. 查另外两个 Pod 的就绪探针和容器状态
3. 删掉 ReplicaSet，让 Deployment 重建
4. 重启 kube-controller-manager

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

数量已经到 3 了，差在就绪上。先看另外两个 Pod 的容器起没起来、是不是在反复重启，以及配好的 readiness 探针为什么失败，这能直接解释 READY 缺的那两个。

扩容要有容量不够的证据，不然只是多加几个同样不就绪的副本。删 ReplicaSet 会重新创建、重新调度，现场没了，就绪问题也未必解决。要重启控制器，得先有队列积压、observedGeneration 长期落后这类证据。这里数量已经对上了，不用先往这边查。

</details>

## 独立复现与预检

用可以丢的测试集群，kubectl 要有权限建临时 Namespace atlas-ctrl 以及里面的 Deployment 和 Pod。节点要能拉到 busybox:1.36.1，或者已经有等价的镜像缓存。先看这个 Namespace 是不是本课独占新建的。碰到这几种情况就先停下：同名 Namespace 不归本课，镜像拉不到，准入拒了，或者 90 秒还没 Available。弄清归属以后再清理。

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

预期与验证：删掉受控 Pod 后，会出现新名字、新 UID 的补位对象。删除命令会选中所有匹配且 Running 的 Pod，可能不止一个，按实际数量来对。扩到 5 以后 CURRENT 会慢慢跟上，能看到多条 SuccessfulCreate，但不保证一次查询能抓到每个中间值。缩回 2 以后，再看副本收敛、generation 和 observedGeneration 最终一致。


## 清理

确认 atlas-ctrl 归本课以后，执行 kubectl delete namespace atlas-ctrl --wait=true，再用 kubectl get namespace atlas-ctrl --ignore-not-found 看一眼，没有输出就清干净了。只删本课的 Namespace，不重启控制面组件。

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
- [请求一直成功，发布却卡住了](rollout.md)
- [CPU 早就超了目标，HPA 怎么一动不动？](hpa-pdb.md)
- [断线回来，拿旧的 resourceVersion 还接得上吗？](etcd-watch.md)
- [发布 3.8.0 后，订单服务一直在重启](probe-loop.md)

上一篇：[断线回来，拿旧的 resourceVersion 还接得上吗？](etcd-watch.md) · 下一篇：[Pod 一直 Pending，先看它绑没绑上节点](scheduler.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
