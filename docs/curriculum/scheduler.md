<a id="调度与绑定"></a>

# Pod 一直 Pending，先看它绑没绑上节点

把一个独立 Pod 删掉重建，只多加一个不存在的节点标签条件。先读 PodScheduled 和 nodeName，再顺着事件区分标签、资源和污点，最后看绑定这一步是怎么做的。

## 本课问题

schedule-check 原本能跑。重建时只多加了一个 nodeSelector 条件，接下来该看哪些字段判断它走到了哪一步？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/scheduler) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1健康样本基线"></a>

## 步骤 1：先记下能跑时的绑定状态

先看没有额外调度限制的 schedule-check 有没有绑定、有没有在跑，再用同样的规格重建，只改后面的节点选择条件。

### 操作

```bash
kubectl -n atlas-lab get pod schedule-check -o json
```

<details>
<summary>看输出与解释</summary>

```text
{
  "phase": "Running",
  "bound": true
}
```

投影里 phase=Running、bound=true，这次基线已经绑定并运行。完整的 JSON 里，绑定要看 spec.nodeName 和 PodScheduled 条件，光看 phase 不够。

schedule-check 是从 API 直接创建的独立 Pod，没有控制器管它。后面删了它，不会有 ReplicaSet 自动补一个，方便比较每次重建的结果。

证据说明：公开实验观察 k8s-pending-selector 第 1 步，采于 2026-12-15。环境是 Kubernetes v1.34.10、containerd 1.7.29、单节点测试集群。这里保留实际观察到的字段投影，真实 Namespace 和 UID 已省略。

</details>

<details>
<summary>补充说明</summary>

这里展示的是公开实测的字段投影。

</details>

<a id="步骤-2重建并加入一个不存在的节点标签值"></a>

## 步骤 2：只加一个不存在的 nodeSelector 值

普通 Pod 的这项调度条件，在这个实验里没法原地改，所以先删再建。新对象只多一个 nodeSelector，节点标签始终只读。

### 先预测

重建 schedule-check 时，加了一个集群里不存在的节点标签值，节点标签本身没动。接下来会看到什么？

1. 调度器给某个节点补上标签，然后绑定 Pod
2. Pod 已绑定，但容器启动失败并进入 CrashLoopBackOff
3. Pod 保持 Pending，原因是 Unschedulable，未绑定节点
4. 等待超时后，强制绑定到负载最低的节点

### 操作

```bash
kubectl -n atlas-lab delete pod schedule-check
kubectl -n atlas-lab apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: schedule-check
spec:
  restartPolicy: Never
  nodeSelector:
    atlas.example/zone: nonexistent
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 600"]
EOF
kubectl -n atlas-lab get pod schedule-check -o json
```

<details>
<summary>看输出与解释</summary>

```text
{
  "phase": "Pending",
  "bound": false,
  "condition": {
    "type": "PodScheduled",
    "status": "False",
    "reason": "Unschedulable",
    "message": "0/1 nodes are available: 1 node(s) didn't match Pod's node affinity/selector. no new claims to deallocate, preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling."
  }
}
```

先找 PodScheduled，status=False，reason=Unschedulable。再看 bound=false，对应的 spec.nodeName 是空的。message 说唯一的节点不匹配 node affinity/selector，过滤阶段一个候选节点都没找到，所以还没走到启动容器那一步。

同一条消息里还写着 Preemption is not helpful。这里缺的是标签匹配，把低优先级 Pod 赶走也变不出标签来。实验没动节点标签，新条件来自重建后的 Pod，它的 UID 和基线也不一样。

答案：第 3 项。

过滤阶段找不到匹配的节点，调度器就不会接着给这个 Pod 选节点、做绑定。它会一直 Pending，PodScheduled=False、reason=Unschedulable，nodeName 是空的，容器也还没开始启动。实测消息也写明了抢占没用，腾出资源补不上节点标签。

选 CrashLoopBackOff 的，是把「没调度上」和「起不来」混到了一起。CrashLoopBackOff 要先绑定、容器启动过才会出现，用 nodeName 和容器状态就能分开。调度器也不会替 Pod 改节点标签。可以对比实验前后的 kubectl get nodes --show-labels，标签要是变了，就去查外部操作者或管理组件。调度器也不会等到超时就无视条件硬绑。Pod 要是已经到了节点上，就看它是不是指定了 nodeName，或者是个静态 Pod。

证据说明：公开实验观察 k8s-pending-selector 第 2 步，采于 2026-12-15。条件消息保留实测原文。实验脚本靠删除重建来改条件，每个阶段的 Pod UID 都不同。

</details>

<a id="步骤-3确认故障范围只限于该-pod"></a>

## 步骤 3：这一个 Pod 在等，别的请求怎么样？

schedule-check 和已经绑定的 web 后端分开查，再发一次 Service 请求，看这次实验真正影响到了哪些。

### 操作

```bash
kubectl -n atlas-lab get pods -o wide
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>看输出与解释</summary>

```text
web-a   1/1   Running   192.0.2.11
web-b   1/1   Running   192.0.2.12
schedule-check   0/1   Pending   <none>
endpointslice: web-a(ready=true), web-b(ready=true)

atlas-web-b
```

同一次对照里，schedule-check 是 Pending，web-a、web-b 还是 Ready，端点也是 ready=true。客户端拿到了 atlas-web-b 的正文，这次 Service 请求是成功的。

从这些读数看，影响只落在 schedule-check 的调度上。已绑定 Pod 的 kubelet 调谐、现有的端点和转发，都不用等它绑定。一个 Pod 在 Pending，不代表整个 Service 都断了。

证据说明：公开实验观察 k8s-pending-selector 第 3 步，采于 2026-12-15。端点计数、Ready 状态和请求正文是实测值，展示的地址做了教学映射。

</details>

<details>
<summary>补充说明</summary>

这里是实测投影，IP 用的是教学映射。

</details>

<a id="步骤-4去掉调度条件并重建验证恢复"></a>

## 步骤 4：去掉条件再重建，从新 Pod 发请求

先看新对象绑定、启动完成，再从它去访问 Service。状态恢复了，和一次实际请求成功了，是两份证据。

### 操作

```bash
kubectl -n atlas-lab delete pod schedule-check
kubectl -n atlas-lab apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: schedule-check
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 600"]
EOF
kubectl -n atlas-lab wait --for=condition=Ready pod/schedule-check --timeout=65s
kubectl -n atlas-lab exec schedule-check -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>看输出与解释</summary>

```text
{
  "phase": "Running",
  "bound": true,
  "rc": 0,
  "body": "atlas-web-a"
}
```

这次 phase=Running、bound=true，随后请求的 rc=0、body=atlas-web-a。去掉 nodeSelector 以后，新 Pod 过了调度、起来了，从它访问 Service 也成功了。

故障阶段和恢复阶段用的是不同的 UID。这里验证的是删除重建之后的恢复，不是把一个已绑定的 Pod 原地挪到别的节点上。

证据说明：公开实验观察 k8s-pending-selector 第 4 步，采于 2026-12-15。Running、绑定结果和正文 atlas-web-a 都是实际观察。

</details>

<a id="步骤-5读懂-failedscheduling-事件与节点资源视图"></a>

## 步骤 5：用事件分清是标签、资源还是污点

上一步的 schedule-check 已经恢复运行了。这一步换成一份独立的教学样例，把 FailedScheduling 事件和节点的 allocatable、污点放在一起读，练习碰到别的 Pending 时怎么分原因。样例里的失败事件不属于上一步恢复后的那个 Pod。

### 操作

```bash
kubectl -n atlas-lab describe pod schedule-check
kubectl describe node <node-name>
kubectl get node <node-name> -o jsonpath='{.status.allocatable}'
```

<details>
<summary>看输出与解释</summary>

```text
Events: Warning  FailedScheduling  0/1 nodes are available: 1 node(s) didn't match Pod's node affinity/selector.
node: Taints <none>（教学样例）
allocatable: cpu 1900m, memory 3Gi（教学样例，以实际节点为准）
```

FailedScheduling 是调度器发的。Insufficient cpu/memory 指向资源过滤，didn't match node affinity/selector 指向标签或亲和性，had untolerated taint 指向没被容忍的污点。

allocatable 是容量扣掉 kube-reserved、system-reserved 和驱逐预留等以后能分配的量。资源过滤比的是已有 Pod 占掉的 requests 账本和新 Pod 的 requests，看的不是 limits，也不是当前的 CPU 使用率。

</details>

<details>
<summary>补充说明</summary>

本步的事件、cpu 1900m、memory 3Gi 和 Taints &lt;none&gt;，都是独立教学推演里的读数，实际排查时要读目标 Pod UID 对应的事件和节点字段。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="scheduleone调度周期与绑定周期为什么分开"></a>

### 节点都选好了，绑定为什么还会失败？

从 PodScheduled 和 nodeName 往实现里看，调度入口是 ScheduleOne（v1.34.0 pkg/scheduler/schedule\_one.go 第 66 行）。它从队列里取出 Pod，经 schedulingCycle（同文件第 150 行）走 PreFilter、Filter、PostFilter、PreScore、Score、Reserve、Permit 这些扩展点，再进 bindingCycle（第 278 行），异步处理 PreBind、Bind、PostBind。PostFilter 这类步骤要看前面的结果才会进入，并不是每个 Pod 都走同一条直线。

选节点和绑定分开，是因为绑定还要做一次 API 写入，这一步可能慢、也可能失败。等绑定的时候，调度器可以接着处理下一个 Pod。绑定失败就按对应的路径重试，打分选中的节点不等于已经写进去的绑定。默认插件 DefaultBinder 通过 pods/binding 子资源提交节点名，调用方要有对应权限。

过滤完一个候选节点都没有时，PostFilter 可以尝试抢占。赶走低优先级 Pod，只有在能改变可调度条件时才有用。本课实测缺的是标签匹配，所以消息里明确说 not helpful。percentageOfNodesToScore 影响大集群里找够候选节点要扫多大范围，之后再给候选节点打分，并不要求每轮把所有节点都打一遍分。

<a id="requests可分配资源污点与亲和性的判定边界"></a>

### 节点明明还有空闲，requests 怎么就放不进去？

资源过滤看的是，节点 allocatable 扣掉已经计入的 Pod requests 以后，还装不装得下新 Pod 的 requests。allocatable 是 capacity 减去 kube-reserved、system-reserved 和驱逐预留等，所以监控上看着空闲，不代表调度账本里还有额度。limits 是给容器运行时做限流或内存限制用的，只把 limits 调小，资源过滤不会因此通过，节点上的相关行为见 cpu-quota 和 memory-oom。

nodeSelector 和 required 节点亲和性是硬条件，preferred 亲和性只影响偏好打分。污点也要按效果分，NoSchedule 挡住没容忍它的新 Pod，NoExecute 还会影响已经在跑的 Pod。抢占能改变资源占用，但变不出标签，也不会自动去掉污点。

归因 Pending 之前，先看 nodeName。没绑定的 Pod 不会被哪个节点的 kubelet 启动，也不算进那个节点已绑定 Pod 的 requests 总和。手写 spec.nodeName 能绕过调度器的过滤，但节点那边的检查不会全部取消，NoExecute 也照样起作用。

本课实际观察到的范围是这样的：schedule-check 因为标签条件没绑上的时候，已有的 web 后端还是就绪的，客户端照样能通过 Service 拿到正文。别的调度失败会不会影响已有服务，要分别去看对应的后端、端点和请求。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- API Server
- 调度队列
- 过滤
- 打分
- 绑定
- kubelet

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

Pod 一直 Pending，事件是 0/3 nodes are available: 3 Insufficient cpu。哪项动作最可能改变调度结果？

1. 重启目标节点的 kubelet，重新上报容量
2. 把 imagePullPolicy 改为 IfNotPresent
3. 降低 Pod 的 CPU requests，或释放已有 requests 额度
4. 调低容器 CPU limits，减少资源占用

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

Insufficient cpu 指的是资源过滤，allocatable 扣掉已有 Pod 的 requests 以后，放不下新 Pod 的 CPU requests。降低请求量，或者释放已经占着的请求额度，直接改的就是这个判定的输入，当然还得符合应用真实的资源需要。

调低 limits 改不了调度账本，资源过滤只认 requests，limits 的影响要到实际限流这类运行行为里去看。重启 kubelet 一般改不了这份账本，除非另有租约过期、容量上报异常或 NodeReady 异常，那才去查节点状态。imagePullPolicy 影响的是拉镜像阶段，要结合 ErrImagePull 这类事件来判断。

</details>

## 独立复现与预检

用可丢弃的测试集群，kubectl 要有权限建临时 Namespace atlas-sched 和独立 Pod。节点已经缓存了 busybox:1.36.1 或等价镜像，节点标签全程只读。Namespace 必须由本课独占创建。碰到这几种情况就先停下：同名 Namespace 不归本课，镜像拉不到，准入拒绝，或者 65 秒内没到预期状态。弄清归属以后再清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-sched
kubectl -n atlas-sched run schedule-check --image=busybox:1.36.1 --restart=Never --command -- /bin/sh -ec 'exec sleep 600'
kubectl -n atlas-sched wait --for=condition=Ready pod/schedule-check --timeout=65s
kubectl -n atlas-sched get pod schedule-check -o jsonpath='{.metadata.uid} {.spec.nodeName} {.status.phase}'
kubectl -n atlas-sched delete pod schedule-check --wait=true
kubectl -n atlas-sched apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: schedule-check
spec:
  restartPolicy: Never
  nodeSelector:
    atlas.example/zone: nonexistent
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 600"]
EOF
kubectl -n atlas-sched get pod schedule-check -o jsonpath='{.status.phase} {.status.conditions[?(@.type=="PodScheduled")].reason}'
kubectl get nodes --show-labels
kubectl -n atlas-sched delete pod schedule-check --wait=true
kubectl -n atlas-sched run schedule-check --image=busybox:1.36.1 --restart=Never --command -- /bin/sh -ec 'exec sleep 600'
kubectl -n atlas-sched wait --for=condition=Ready pod/schedule-check --timeout=65s
kubectl -n atlas-sched exec schedule-check -- nslookup kubernetes.default
```

预期与验证：基线应当是 Running 且已绑定。加上不存在的 nodeSelector 值重建以后，应当是 Pending、PodScheduled reason=Unschedulable，nodeName 为空，节点标签不变。去掉条件再重建，应当能跑起来，UID 和故障阶段的不一样，nslookup 应返回 kubernetes.default 的解析结果。下面的独立实验只验证这条 DNS 查询，正文里的 Service 请求来自配套的现场实验，两者不是同一次观察。


## 清理

看清 atlas-sched 的归属后，执行 kubectl delete namespace atlas-sched --wait=true，再执行 kubectl get namespace atlas-sched --ignore-not-found，应当没有输出。只删本课的 Namespace，节点标签、污点和已有对象都不动。

## 关联实测

- [Pending 时，先确认 Pod 绑定了吗](observation-k8s-pending-selector.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。调度对照通过重建完成，各阶段的 Pod UID 不同，没有对已绑定 Pod 进行原地迁移。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：步骤 1–4 取自公开实验观察《Pending 时，先确认 Pod 绑定了吗》（k8s-pending-selector），事实日期为 2026-12-15。输出保留实际 JSON 的字段投影，真实 Namespace、地址与 UID 已省略或作教学映射。调度条件通过删除重建作对照，各阶段 Pod UID 不同，节点标签只读。

步骤 5 的事件与节点资源数据为教学推演，未在现场采集，不属于恢复后新 UID 的实测状态。实验使用 API 直接创建的独立 Pod，未创建 Deployment，也不是静态 Pod。下面的独立 lab 使用 atlas-sched，复现与正文公开实验的 Service 请求范围不同。

内容修订：1。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点可丢弃测试集群

- [Kubernetes 文档：kube-scheduler](<https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/>)
- [Kubernetes 文档：将 Pod 指派给节点](<https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/>)
- [Kubernetes 文档：污点与容忍](<https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/>)
- [Kubernetes 文档：Pod 优先级与抢占](<https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/>)
- [v1.34.0 源码：调度循环 ScheduleOne](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/scheduler/schedule_one.go#L66>)

</details>

## 关联课程与演练

- [内存还空着一大半，扩出来的副本却排不上](pending-fit.md)
- [apply 成功后，Pod 还在等谁？](pod-journey.md)
- [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)
- [Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md)
- [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)

上一篇：[删掉一个 Pod，怎么又冒出来一个？](controllers.md) · 下一篇：[API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
