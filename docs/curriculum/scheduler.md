<a id="调度与绑定"></a>

# 给 Pod 换一个选节点条件

将独立 Pod schedule-check 删除重建，只增加一个不存在的节点标签条件作对照。先读 PodScheduled 与 nodeName，再解释资源过滤、污点、亲和性和绑定。

## 本课问题

schedule-check 原来能运行。重建时只增加一个 nodeSelector 条件，接下来该用哪些字段判断进度？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/scheduler) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1健康样本基线"></a>

## 步骤 1：记录能运行时的绑定状态

先看没有额外调度限制的 schedule-check 是否已绑定并运行，再用相同规格重建，只改变后面的节点选择条件。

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

投影里的 phase=Running、bound=true 表示这次基线已经绑定并运行。完整 JSON 中，可用 spec.nodeName 与 PodScheduled 条件核对绑定，而不只依赖 phase。

schedule-check 是通过 API 直接创建的独立 Pod，没有控制器归属。后续删除它时不会有 ReplicaSet 自动补位，便于比较各次重建。这里展示公开实测的字段投影。

证据说明：公开实验观察 k8s-pending-selector 第 1 步，采于 2026-12-15。环境为 Kubernetes v1.34.10、containerd 1.7.29、单节点测试集群。这里保留实际观察的字段投影，真实 Namespace 与 UID 已省略。

</details>

<a id="步骤-2重建并加入一个不存在的节点标签值"></a>

## 步骤 2：只加一个不存在的 nodeSelector 值

普通 Pod 的这项调度条件不能按此实验原地修改，因此先删除再创建。新对象只增加 nodeSelector，节点标签始终只读。

### 先预测

重建 schedule-check 时加入一个集群中不存在的节点标签值，节点标签保持不变。接下来会看到什么？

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

先找 PodScheduled：status=False，reason=Unschedulable。再看 bound=false，对应 spec.nodeName 为空。message 说明唯一节点不匹配 node affinity/selector，过滤没有找到候选节点，因此尚未进入容器启动。

同一条消息还写着 Preemption is not helpful。这里缺的是标签匹配，驱逐低优先级 Pod 也不会让标签出现。实验没有改节点标签，新增条件来自重建后的 Pod，其 UID 与基线不同。

答案：第 3 项。

过滤阶段找不到匹配节点，就不会继续为这个 Pod 选节点并绑定。它保持 Pending，PodScheduled=False、reason=Unschedulable，nodeName 为空，容器尚未开始启动。实测消息也明确说抢占无帮助：资源腾出来并不能补上节点标签。

调度器不会替 Pod 改节点标签。可对照实验前后的 kubectl get nodes --show-labels；若标签变了，应另查外部操作者或管理组件。CrashLoopBackOff 需要先绑定并启动过容器，可用 nodeName 与容器状态区分。调度器也不会等超时后强行忽略条件。若 Pod 已经到了节点，要核对是否指定了 nodeName，或它是否属于静态 Pod。

证据说明：公开实验观察 k8s-pending-selector 第 2 步，采于 2026-12-15。条件消息保留实测原文。实验脚本通过删除重建改变条件，各阶段 Pod UID 不同。

</details>

<a id="步骤-3确认故障范围只限于该-pod"></a>

## 步骤 3：这一个 Pod 等待时，其他请求怎样？

把 schedule-check 与已绑定的 web 后端分开检查，再发一次 Service 请求，确认这次实验中真正受影响的范围。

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

同一次对照中，schedule-check 为 Pending，web-a、web-b 仍是 Ready，端点也为 ready=true。客户端拿到了 atlas-web-b 正文，说明该次 Service 请求成功。

这些读数把本次影响范围限定到 schedule-check 的调度。已绑定 Pod 的 kubelet 调谐、现有端点与转发不需要等它绑定，不能从这一个 Pending 推断整个 Service 已中断。这里是实测投影，IP 使用教学映射。

证据说明：公开实验观察 k8s-pending-selector 第 3 步，采于 2026-12-15。端点计数、Ready 状态和请求正文为实测值，展示地址已作教学映射。

</details>

<a id="步骤-4去掉调度条件并重建验证恢复"></a>

## 步骤 4：去掉条件重建，再从新 Pod 发请求

先确认新对象完成绑定和启动，再从它访问 Service。状态恢复与一次实际请求成功，需要分别取得证据。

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

这次 phase=Running、bound=true，随后请求的 rc=0、body=atlas-web-a。去掉 nodeSelector 后，新 Pod 得以通过调度并启动，且本次从新 Pod 访问 Service 成功。

故障阶段与恢复阶段使用不同 UID。这里验证的是删除重建后的恢复，没有把已绑定 Pod 原地迁移到另一个节点。

证据说明：公开实验观察 k8s-pending-selector 第 4 步，采于 2026-12-15。Running、绑定结果与正文 atlas-web-a 均为实际观察。

</details>

<a id="步骤-5读懂-failedscheduling-事件与节点资源视图"></a>

## 步骤 5：用事件区分标签、资源和污点

上一步的 schedule-check 已恢复运行。这一步换成独立教学样例，把 FailedScheduling 事件与节点 allocatable、污点放在一起读，练习遇到其他 Pending 时怎样区分原因。样例中的失败事件不属于上一步恢复后的 Pod。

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

教学样例中的 FailedScheduling 来自调度器。Insufficient cpu/memory 指向资源过滤，didn't match node affinity/selector 指向标签或亲和性，had untolerated taint 指向未容忍的污点。

allocatable 是容量扣除 kube-reserved、system-reserved 与驱逐预留等后的可分配量。资源过滤比较的是已有 Pod 占用的 requests 账本与新 Pod 的 requests，而不是简单看 limits 或当前 CPU 使用率。

本步事件、cpu 1900m、memory 3Gi 和 Taints &lt;none&gt; 都是独立教学推演中的读数，实际排查时应读取目标 Pod UID 对应的事件与节点字段。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="scheduleone调度周期与绑定周期为什么分开"></a>

### 选好了节点，为什么绑定还会失败？

从 PodScheduled 与 nodeName 往实现里看，调度入口是 ScheduleOne（v1.34.0 pkg/scheduler/schedule\_one.go 第 66 行）。它从队列取 Pod，经 schedulingCycle（同文件第 150 行）执行 PreFilter、Filter、PostFilter、PreScore、Score、Reserve、Permit 等扩展点，再进入 bindingCycle（第 278 行），异步处理 PreBind、Bind、PostBind。PostFilter 等步骤按前面的结果进入，并非每个 Pod 都执行同一条直线流程。

选节点与绑定分开，是因为绑定还需要一次可能变慢或失败的 API 写入。等待绑定时，调度器可以继续处理下一个 Pod。绑定失败则按相应路径重试，不能把打分选中的节点当成已经写入的绑定事实。默认插件 DefaultBinder 通过 pods/binding 子资源提交节点名，调用者需要对应权限。

过滤没有候选节点时，PostFilter 可尝试抢占。驱逐低优先级 Pod 只有在能改变可调度条件时才有帮助。本课实测缺少标签匹配，所以消息明确说 not helpful。percentageOfNodesToScore 影响大集群中寻找足够候选节点的范围，后续为候选节点评分，不要求每轮给所有节点打分。

<a id="requests可分配资源污点与亲和性的判定边界"></a>

### 节点还有空闲，为什么 requests 放不进去？

资源过滤比较的是节点 allocatable 扣除已计入的 Pod requests 后，是否还能容纳新 Pod 的 requests。allocatable 来自 capacity 减去 kube-reserved、system-reserved 与驱逐预留等，所以实时监控看起来空闲，不代表调度账本仍有额度。limits 用于容器运行时的限流或内存限制，不能只把 limits 调小就认定资源过滤会通过，相关节点行为见 cpu-quota 与 memory-oom。

nodeSelector 与 required 节点亲和性给出硬条件，preferred 亲和性则影响偏好评分。污点也要按效果区分：NoSchedule 阻止未容忍的新 Pod 调度，NoExecute 还影响已运行 Pod。抢占可以改变资源占用，却不会创造标签或自动消除污点。

先确认 nodeName 再归因 Pending。未绑定的 Pod 不会由某个目标节点的 kubelet 启动，也不计入那个节点已绑定 Pod 的 requests 总和。手写 spec.nodeName 会绕过调度器的过滤，但不会取消节点侧的所有检查，NoExecute 也不能因此忽略。

本课实际观察的范围是：schedule-check 因标签条件未绑定时，已有 web 后端仍就绪，客户端仍能通过 Service 拿到正文。其他调度失败是否影响已有服务，还应分别检查对应的后端、端点与请求。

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

Pod 保持 Pending，事件为 0/3 nodes are available: 3 Insufficient cpu。哪项动作最可能改变调度判定？

1. 重启目标节点的 kubelet，重新上报容量
2. 把 imagePullPolicy 改为 IfNotPresent
3. 降低 Pod 的 CPU requests，或释放已有 requests 额度
4. 调低容器 CPU limits，减少资源占用

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

Insufficient cpu 指向资源过滤：allocatable 扣除已有 Pod requests 后，容不下新 Pod 的 CPU requests。降低请求量或释放已占用的请求额度，会直接改变这个判定的输入，仍需符合应用实际资源需求。

重启 kubelet 通常不会改变这份资源账本。若另有租约过期、容量上报异常或 NodeReady 异常，才应查节点状态。imagePullPolicy 影响拉取阶段，应结合 ErrImagePull 等事件判断。对这个 CPU 资源过滤问题，只降低 limits 不能替代降低 requests，limits 的影响要到实际限流等运行行为中核对。

</details>

## 独立复现与预检

使用可丢弃测试集群，kubectl 需获准创建临时 Namespace atlas-sched 与独立 Pod。节点已有 busybox:1.36.1 或等价镜像缓存，节点标签全程只读。先确认 Namespace 为本课独占创建。同名 Namespace 不属于本课、镜像不可用、准入拒绝，或 65 秒内未达到对应预期状态时停止，核对归属后清理。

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

预期与验证：基线应为 Running 且已绑定。加入不存在的 nodeSelector 值后重建，应为 Pending、PodScheduled reason=Unschedulable，nodeName 为空，节点标签不变。去掉条件再次重建后应运行，UID 与故障阶段不同，nslookup 应返回 kubernetes.default 的解析结果。下面的独立实验只验证这条 DNS 查询，正文的 Service 请求来自配套现场实验，不能混为同一次观察。


## 清理

核对 atlas-sched 归属后，执行 kubectl delete namespace atlas-sched --wait=true，再执行 kubectl get namespace atlas-sched --ignore-not-found，确认没有输出。只删除本课 Namespace，不修改节点标签、污点和既有对象。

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
- [沿着 Pod UID 找到节点上的进程](kubelet-sync.md)
- [节点有压力，先读条件和时间](node-pressure.md)
- [机器有空闲 CPU，任务却在等配额](cpu-quota.md)

上一篇：[ReplicaSet 怎样处理副本变化](controllers.md) · 下一篇：[沿着 Pod UID 找到节点上的进程](kubelet-sync.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
